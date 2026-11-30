# Software Architecture: Portable Gemini Session

## 1. System Context

```mermaid
flowchart TB
    CLI["pgs CLI / Library API"] --> SessionMgr["Session Manager"]
    SessionMgr --> Store["SQLite Session Store (Turns, Branches, Config)"]
    SessionMgr --> Exporter["Portable Bundle Exporter (.gsession.json)"]
    SessionMgr --> AuthResolver["Auth Adapter Resolver"]

    AuthResolver -->|"Adapter: oauth-user"| OAuth["User OAuth2Client (PKCE + Token Store)"]
    AuthResolver -->|"Adapter: adc-file"| ADCFile["Explicit JSON Key / authorized_user File"]
    AuthResolver -->|"Adapter: api-key"| ApiKey["GEMINI_API_KEY (Env / Keyring)"]
    AuthResolver -->|"Adapter: broker"| Broker["Local Credential Broker URL"]

    OAuth --> GenAI["Official @google/genai Client"]
    ADCFile --> GenAI
    ApiKey --> GenAI
    Broker --> GenAI

    GenAI -->|"Vertex AI Mode"| VertexAPI["Vertex AI Endpoint"]
    GenAI -->|"Developer API Mode"| GeminiAPI["Gemini Developer API Endpoint"]
```

## 2. Session Resume & Backend-Switch Sequence

```mermaid
sequenceDiagram
    participant U as User / Caller
    participant S as SessionManager
    participant DB as SQLite Store
    participant A as AuthAdapter
    participant G as "@google/genai Client"

    U->>S: resumeSession(sessionId, { authProfile: "work-vertex-oauth", model })
    S->>DB: Load session metadata, systemInstruction, ordered branch turns
    DB-->>S: Normalized Content[] history
    S->>A: resolveClientConfig("work-vertex-oauth")
    A-->>S: GoogleGenAI instance (Vertex AI + OAuth2Client + quotaProject)
    S->>S: Validate attachment URIs compatible with target backend
    U->>S: sendMessage("Continue analysis...")
    S->>G: models.generateContentStream(model, contents=[...history, userTurn], config)
    G-->>S: Stream chunks + usageMetadata
    S->>DB: Persist userTurn & modelTurn atomically in transaction
    S-->>U: Streamed text / tool call events
```

## 3. Target Repository Layout

```text
portable-gemini-session/
├── package.json
├── tsconfig.json
├── README.md
├── docs/
│   ├── 01-CONCEPT.md
│   ├── 02-ARCHITECTURE.md
│   └── 03-BUILD-SPEC.md
├── src/
│   ├── index.ts                 # Public library exports
│   ├── cli.ts                   # CLI: new, chat, fork, export, import, list, auth-profile
│   ├── types.ts                 # Canonical Session, Turn, AuthProfile, ExportBundle schemas (Zod)
│   ├── store/
│   │   ├── sqliteStore.ts       # better-sqlite3 schema, migrations, tree-branch queries
│   │   └── bundleCodec.ts       # .gsession.json export/import + secret scrubbing check
│   ├── auth/
│   │   ├── resolver.ts          # Factory returning configured GoogleGenAI instance
│   │   ├── oauthAdapter.ts      # Built-in PKCE OAuth login + local token cache for Vertex AI
│   │   ├── adcFileAdapter.ts    # Explicit authorized_user / service_account JSON loader
│   │   └── apiKeyAdapter.ts     # Env/config API key loader
│   └── engine/
│       ├── sessionRunner.ts     # Executes turns, streaming, and history reconstruction
│       └── attachmentGuard.ts   # Detects endpoint-bound file URIs when switching API <-> Vertex
└── test/
    ├── sqliteStore.test.ts
    ├── bundleCodec.test.ts
    ├── authResolver.test.ts
    └── sessionRunner.test.ts
```

## 4. Data Models

### 4.1 SQLite Schema
- `sessions`:
  - `id TEXT PRIMARY KEY` (UUIDv7/UUIDv4)
  - `title TEXT`
  - `default_model TEXT NOT NULL`
  - `system_instruction TEXT`
  - `generation_config_json TEXT`
  - `active_head_turn_id TEXT`
  - `created_at INTEGER NOT NULL`
  - `updated_at INTEGER NOT NULL`
- `turns`:
  - `id TEXT PRIMARY KEY`
  - `session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE`
  - `parent_turn_id TEXT` (enables branching/forking)
  - `role TEXT NOT NULL` (`'user' | 'model'`)
  - `parts_json TEXT NOT NULL` (serialized `@google/genai` `Part[]`)
  - `backend_kind TEXT` (`'vertexai' | 'gemini-api'`)
  - `model_used TEXT`
  - `usage_json TEXT` (prompt/candidates/total token counts)
  - `created_at INTEGER NOT NULL`

### 4.2 Auth Profile Config (`~/.config/pgs/profiles.json`, `0600`)
Stores **references**, preferring env vars or token-file paths over raw keys:
```json
{
  "profiles": {
    "personal-api": {
      "kind": "gemini-api-key",
      "apiKeyEnv": "GEMINI_API_KEY"
    },
    "work-vertex-oauth": {
      "kind": "oauth-user",
      "project": "my-gcp-project",
      "location": "us-central1",
      "clientId": "...",
      "clientSecretEnv": "PGS_OAUTH_CLIENT_SECRET",
      "tokenFile": "~/.config/pgs/tokens/work-vertex.json"
    },
    "ci-sa": {
      "kind": "adc-file",
      "project": "my-gcp-project",
      "location": "us-central1",
      "credentialsFile": "/run/secrets/vertex-sa.json"
    }
  }
}
```

## 5. Edge Cases & Security Controls

- **Cross-Endpoint File URI Guard:** A `https://generativelanguage.googleapis.com/v1beta/files/...` URI is invalid on Vertex AI, and a `gs://...` URI is invalid on Gemini Developer API. `attachmentGuard.ts` scans `parts_json` on backend switch and raises a clear `IncompatibleAttachmentError` (with guidance to inline small files or strip/re-upload).
- **Bundle Secret Scrubber:** `bundleCodec.ts` explicitly strips any accidental `apiKey`, `refresh_token`, or `authorization` metadata before writing `.gsession.json`.
- **Context Window & History Truncation:** Provide pluggable history windowing (e.g., last N turns or token-budget trim) without mutating stored SQLite turns.
