![portable-gemini-session banner](assets/banner.png)

# portable-gemini-session

**Auth-agnostic, persistent Gemini session engine and CLI (`pgs`) built on `@google/genai` and `node:sqlite`.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg)](https://nodejs.org/)
[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa.svg)](https://github.com/sponsors/michaelrapoport)

`portable-gemini-session` decouples **Gemini conversation state** (multi-turn history, branch trees, system instructions, tool turns, and token usage) from **authentication and endpoint transport**. Prototype a conversation with a Gemini Developer API key, then resume, fork, or export that exact session to run on Vertex AI with your own OAuth 2.0 PKCE client, an ADC file, or a local credential broker—with no `gcloud` CLI required.

---

## What Makes It Different

- **Zero-Native-Build SQLite Persistence:** Uses Node.js built-in synchronous `node:sqlite` (`DatabaseSync`) with WAL journaling and parent-turn pointers for tree branching, avoiding C++ addon build failures across platforms.
- **Backend Switching Mid-Conversation:** Canonical `@google/genai` turn serialization lets turn 1 run on `gemini-api-key` and turn 2 resume seamlessly on `vertexai` OAuth or ADC.
- **Secret-Scrubbed `.gsession.json` Portability:** Bundles strip any credential or `Authorization` metadata (`scrubSecrets` / `assertNoSecrets`) and re-assign local session IDs on import.
- **Cross-Endpoint Attachment Guard:** Explicitly catches `fileData.fileUri` scheme mismatches (`generativelanguage.googleapis.com` vs. `gs://`) before sending a turn to a different backend.

## Key Capabilities

- **Branch & Fork Any Turn:** Create clean parallel branches at any historical `turnId` (`pgs fork`).
- **Interactive REPL & Scriptable Single-Shot CLI:** Stream tokens live or run `--prompt "..." --no-stream` in automation scripts.
- **Reference-Only Profile Storage:** `~/.config/pgs/profiles.json` (`0600`) stores env var names and file paths—never inline raw API keys or secrets (see [examples/profiles.example.json](examples/profiles.example.json)).

## Tech Stack

- **Runtime & CLI:** TypeScript (ESM), Node.js `>=22.5.0`, `commander`
- **AI & Auth SDKs:** `@google/genai`, `google-auth-library`
- **Storage & Validation:** Built-in `node:sqlite` (`DatabaseSync` WAL), `zod`
- **Testing:** `vitest` (store branching, bundle scrubbing, auth resolution, streaming runner, CLI)

## Quick Start

```bash
git clone https://github.com/michaelrapoport/portable-gemini-session.git
cd portable-gemini-session
npm install
npm run build
npm test
```

Create a session on a Gemini API key profile and resume it on Vertex AI:

```bash
node ./dist/cli.js auth add-profile personal-api --kind gemini-api-key --api-key-env GEMINI_API_KEY
node ./dist/cli.js auth add-profile work-vertex --kind adc-file \
  --credentials-file ~/.config/adc-emitter/credentials.json --project your-gcp-project --location us-central1

node ./dist/cli.js new --model gemini-2.5-flash --title "Architecture Review"
node ./dist/cli.js chat <sessionId> --profile personal-api --prompt "Summarize key trade-offs."
node ./dist/cli.js chat <sessionId> --profile work-vertex --prompt "Continue with Terraform modules."
node ./dist/cli.js export <sessionId> --out review.gsession.json
```

## Supported Auth Adapters

| Adapter (`--kind`) | Target Backend | Credential Source |
|---|---|---|
| `gemini-api-key` | Gemini Developer API | Environment variable (`apiKeyEnv`) |
| `adc-file` | Vertex AI | Explicit `authorized_user`, `service_account`, or `external_account` JSON path |
| `oauth-user` | Vertex AI | Built-in `127.0.0.1` PKCE `S256` login (`pgs auth login`) + `0600` token file |
| `broker` | Vertex AI or Gemini API | Local proxy URL (e.g., `local-credential-broker`) + optional auth header env var |

## Documentation

- [Concept & Use Cases](docs/01-CONCEPT.md)
- [Software Architecture](docs/02-ARCHITECTURE.md)
- [Build Specification](docs/03-BUILD-SPEC.md)
- [Security Policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Support

If this project helps keep your Gemini workflows portable, consider supporting its development:

- **GitHub Sponsors (Cash / Card):** [https://github.com/sponsors/michaelrapoport](https://github.com/sponsors/michaelrapoport)
- **Buy Me a Coffee:** [https://www.buymeacoffee.com/michaelrapoport](https://www.buymeacoffee.com/michaelrapoport)
- **Ko-fi:** [https://ko-fi.com/michaelrapoport](https://ko-fi.com/michaelrapoport)
- **Crypto:**
  - **Bitcoin (BTC):** `19ZDZWMcUYhwPaHSft7ghB1cuYctBA4VYS`
  - **Ethereum (ETH):** `0xEa467B363C4169eE5FcF2878afA2a97Bd75CB915`
  - **Solana (SOL):** `HwPfCHhCJPXCuTjYYBPqJFSX5TdsREhbCSkUjYdj1Vxq`
  - **Tezos (XTZ):** `tz1bWf2GpN49cxUujBs2rDd852bbDgjKbWWo`

## Author & License

- **Author:** **Michael Rapoport** — [michaelrapoport@gmail.com](mailto:michaelrapoport@gmail.com) · [github.com/michaelrapoport](https://github.com/michaelrapoport)
- **License:** [MIT License](LICENSE)
