# LLM Build Specification: Portable Gemini Session

## 1. Tech Stack

- **Language:** TypeScript (Node.js >= 22.5 LTS, ESM)
- **Official Gemini SDK:** `@google/genai`
- **Google Auth:** `google-auth-library`
- **Persistence:** Node.js built-in `node:sqlite` (`DatabaseSync` with WAL mode & synchronous transactions, avoiding native C++ addon compilation issues)
- **CLI:** `commander`
- **Validation:** `zod`
- **Testing:** `vitest`

> Before writing `auth/resolver.ts` and `engine/sessionRunner.ts`, inspect the installed `@google/genai` TypeScript definitions (`GoogleGenAIOptions`, `googleAuthOptions`, `GenerateContentParameters`) to match exact property names.

## 2. Phased Implementation Plan

### Phase 1: Core Schemas & SQLite Store
1. Initialize `package.json` (`"type": "module"`, bin `"pgs": "./dist/cli.js"`) and `tsconfig.json`.
2. Create `src/types.ts` with Zod schemas for `SessionRecord`, `TurnRecord`, `AuthProfile`, and `PortableSessionBundle` (`schemaVersion: 1`).
3. Implement `src/store/sqliteStore.ts`:
   - Auto-initialize tables (`sessions`, `turns`) with `PRAGMA foreign_keys = ON` and `PRAGMA journal_mode = WAL`.
   - `createSession(...)`, `appendTurn(...)`, `getBranchHistory(sessionId, headTurnId?)` (walks `parent_turn_id` chain from head back to root and reverses), `forkSession(sessionId, fromTurnId, newTitle)`.
4. Implement `src/store/bundleCodec.ts`:
   - `exportBundle(sessionId)` -> deterministic JSON excluding auth profiles/secrets.
   - `importBundle(bundleJson)` -> validates Zod schema and inserts as a new local session ID (preventing ID collisions).

### Phase 2: Auth Adapters
1. Implement `src/auth/apiKeyAdapter.ts` (reads `apiKeyEnv` via `process.env`).
2. Implement `src/auth/adcFileAdapter.ts` (passes `googleAuthOptions: { keyFilename }` or loads `authorized_user` into `GoogleAuth` for Vertex AI).
3. Implement `src/auth/oauthAdapter.ts`:
   - Loopback `127.0.0.1` + PKCE `S256` flow using `google-auth-library` `OAuth2Client`, saving refresh token to `tokenFile` (`0600`), and passing `authClient` to `@google/genai` Vertex AI options with `project` and `location`.
4. Implement `src/auth/resolver.ts`:
   - Maps an `AuthProfile` to `{ client: GoogleGenAI, backendKind }`, supporting dependency-injected mock clients for unit tests.

### Phase 3: Session Engine & Attachment Guard
1. Implement `src/engine/attachmentGuard.ts`:
   - Detects `fileData.fileUri` mismatches (`generativelanguage.googleapis.com` vs `gs://`) when `backendKind` changes across turns.
2. Implement `src/engine/sessionRunner.ts`:
   - `sendMessage({ sessionId, authProfile, prompt, modelOverride?, onChunk? })`:
     - Loads branch history, validates attachments against target `backendKind`, invokes `models.generateContentStream` (or `generateContent`), collects full model `Part[]` + `usageMetadata`, and atomically appends user + model turns inside a SQLite transaction.

### Phase 4: CLI Surface
Implement `src/cli.ts`:
- `pgs auth add-profile` / `pgs auth login <profile>` / `pgs auth list`
- `pgs new [--model gemini-2.5-flash] [--system "..."] [--title "..."]`
- `pgs chat <sessionId> --profile <authProfile>` (interactive REPL + single-shot `--prompt "..."`)
- `pgs fork <sessionId> --at-turn <turnId>`
- `pgs export <sessionId> --out session.gsession.json`
- `pgs import <file>`

### Phase 5: Verification & Testing
1. `tests/sqliteStore.test.ts`: Create session, append turns, fork mid-conversation, verify independent branch histories.
2. `tests/bundleCodec.test.ts`: Round-trip export/import and assert zero secret fields survive export.
3. `tests/authResolver.test.ts`: Test resolution of all profile types (`gemini-api-key`, `adc-file`, `oauth-user`) with mocked env/files.
4. `tests/sessionRunner.test.ts`: Mock `@google/genai` client to simulate streaming turn 1 on `gemini-api` and turn 2 on `vertexai`, plus verify `IncompatibleAttachmentError` when a mismatched file URI is present.

## 3. Acceptance Criteria

- [ ] `npm run build` (`tsc --noEmit`) passes cleanly.
- [ ] `npm test` (`vitest run`) passes all store, codec, auth, and runner tests.
- [ ] A session created under a `gemini-api-key` profile can be exported, imported, and continued under a `vertexai` OAuth/ADC profile cleanly.
- [ ] Exported `.gsession.json` bundles contain zero credentials.

## 4. Guardrails for the Implementing LLM

- **Do NOT** store API keys, `client_secret`, or `refresh_token` inside SQLite `sessions`/`turns` or `.gsession.json` exports.
- **Do NOT** silently drop mismatched file URIs when switching between Gemini API and Vertex AI—raise a clear, actionable error.
- **Do NOT** hold an open SQLite transaction while awaiting network LLM streaming responses; read history, stream from API, then write both turns in a brief transaction.
