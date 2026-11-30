# Concept Document: Portable Gemini Session

## 1. Problem Statement

Developers working with Gemini across multiple environments encounter two recurring friction points:
1. **Ephemeral In-Memory Sessions:** Standard `ai.chats.create()` instances vanish when a process exits and cannot easily be inspected, forked, or migrated across machines.
2. **Auth & Endpoint Coupling:** Prototyping often starts with a Gemini Developer API key (`ai.google.dev`), while later work moves to Vertex AI (`aiplatform.googleapis.com`) using OAuth 2.0 (`authorized_user`) or a Service Account—each with slightly different client initialization, rate limits, and billing/quota rules.

## 2. Core Concept

`portable-gemini-session` separates **Session State** from **Auth & Transport Adapters**:

- **Canonical Session Store (SQLite + JSON Bundle Export):**
  - Stores ordered conversation `Content` turns (text, function calls, function responses, file/inline references), `systemInstruction`, generation config (`temperature`, `maxOutputTokens`, thinking/tool configs), model ID, and parent-turn pointers for tree branching.
  - Supports exporting/importing a self-contained `.gsession.json` bundle (explicitly excluding any credentials or secrets).
- **Pluggable Auth Adapters (All Sanctioned Google Paths):**
  1. `oauth-user`: Uses your own Google Cloud OAuth 2.0 Client (`OAuth2Client` / `google-auth-library`) with Vertex AI (`vertexai: true`), optionally setting `x-goog-user-project` for quota/billing.
  2. `adc-file`: Reads a specific `authorized_user` or `service_account` JSON file path (`googleAuthOptions.keyFilename` or `authClient`) without touching global `gcloud` config.
  3. `gemini-api-key`: Uses a Google AI Studio `GEMINI_API_KEY` against the Gemini Developer API.
  4. `broker-proxy`: Points `httpOptions.baseUrl` at a local `local-credential-broker` endpoint.

Because the canonical session store uses the unified `@google/genai` `Content`/`Part` schema, switching `--auth-profile` when resuming a session replays the exact normalized history into the newly initialized client.

## 3. Useful Circumstances ("When to Use")

| Circumstance | Why Portable Sessions Help |
|---|---|
| **Proto-to-Prod Handoff** | Start a complex prompt/tool session with a personal Gemini API key; export `.gsession.json` and resume it under a team Vertex AI OAuth or Service Account profile. |
| **Failover Between Auth Contexts** | If one GCP project hits quota or needs a different billing account, switch the `--auth-profile` on resume without losing multi-turn context. |
| **Deterministic Replay & Forking** | Fork a session at turn #12 to A/B test system instructions or different Gemini models on identical prior context. |
| **Zero-`gcloud` Environments** | Pairs with `oauth-user` or `adc-emitter` files directly inside Node/TS apps without requiring `gcloud` installed. |

## 4. Security Boundaries & Non-Goals

- **Strict Credential Exclusion from Session Files:** `.gsession.json` exports and SQLite session tables MUST NEVER store API keys, OAuth tokens, or client secrets. Auth profiles live separately (referencing env vars, OS keyring, or explicit file paths).
- **Sanctioned Backends Only:** Supports only official Google Gemini Developer API and Google Cloud Vertex AI endpoints via `@google/genai` and `google-auth-library`.
- **Attachment Handling:** Local binary attachments (images/PDFs) are stored as content hashes + metadata; when switching between AI Studio Files API and Vertex AI GCS/inline bytes, the adapter transparently warns or re-uploads if a remote file URI belongs to a different endpoint.
- **Non-Goals:** Extracting or importing proprietary session formats from third-party IDE internals, or proxying traffic through undocumented endpoints.
