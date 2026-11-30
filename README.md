# Portable Gemini Session (`portable-gemini-session`)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js >= 22.5](https://img.shields.io/badge/Node.js-%3E%3D22.5-339933.svg)](https://nodejs.org/)

An auth-agnostic, persistent Gemini session engine, TypeScript library, and CLI (`pgs`) built on the official `@google/genai` SDK. It decouples **conversation state** (turns, tool calls/results, system instructions, token usage, and conversation branch trees) from **authentication & endpoint transport**—letting you start a session with one backend (such as a Gemini Developer API key) and seamlessly resume, fork, or export/import it on another (such as Vertex AI with your own OAuth 2.0 PKCE client, an ADC JSON file, or a local credential broker) without `gcloud` CLI dependencies.

## Features

- **SQLite Session & Branch Tree Store:** Uses Node.js built-in synchronous `node:sqlite` (`DatabaseSync`) with WAL journaling (`PRAGMA journal_mode = WAL`) and foreign-key enforcement (`PRAGMA foreign_keys = ON`)—zero native C++ addon builds required.
- **Pluggable Auth Adapters:** Supports `gemini-api-key`, `adc-file` (`authorized_user` / `service_account` / `external_account`), `oauth-user` (PKCE `S256` with `127.0.0.1` loopback), and `broker` (`local-credential-broker`). See [examples/profiles.example.json](examples/profiles.example.json).
- **Portable `.gsession.json` Bundles:** Export and import sessions across machines with automatic recursive secret scrubbing (`scrubSecrets` / `assertNoSecrets`).
- **Cross-Endpoint Attachment Guard:** Detects incompatible `fileData.fileUri` schemes (`generativelanguage.googleapis.com` vs. `gs://`) when switching backends mid-session.

## Installation & Quick Start

```bash
git clone https://github.com/michaelrapoport/portable-gemini-session.git
cd portable-gemini-session
npm install
npm run build
npm test
```

### Example Workflow

```bash
# 1. Register auth profiles (references only, no raw secrets saved)
node ./dist/cli.js auth add-profile personal-api --kind gemini-api-key --api-key-env GEMINI_API_KEY
node ./dist/cli.js auth add-profile work-vertex --kind adc-file \
  --credentials-file ~/.config/adc-emitter/credentials.json \
  --project my-gcp-project --location us-central1

# 2. Start a session on personal-api
node ./dist/cli.js new --model gemini-2.5-flash --title "Architecture Review"
node ./dist/cli.js chat <sessionId> --profile personal-api --prompt "Summarize key trade-offs."

# 3. Continue or fork the exact same conversation on Vertex AI
node ./dist/cli.js chat <sessionId> --profile work-vertex --prompt "Now write the Terraform plan."
node ./dist/cli.js export <sessionId> --out review.gsession.json
```

## CLI Reference (`pgs`)

| Command | Description |
|---|---|
| `pgs auth add-profile <name>` | Configure a named auth profile (`gemini-api-key`, `adc-file`, `oauth-user`, or `broker`). |
| `pgs auth login <profile>` | Complete interactive OAuth 2.0 PKCE browser login for an `oauth-user` profile. |
| `pgs auth list` / `remove <name>` | Inspect or delete configured auth profiles. |
| `pgs new` | Create a new session with optional `--model`, `--system`, and `--title`. |
| `pgs list` / `history <sessionId>` | List sessions or inspect branch turn history. |
| `pgs chat <sessionId> --profile <p>` | Interactive REPL or single-shot `--prompt` turn execution (`--no-stream` supported). |
| `pgs fork <sessionId> --at-turn <id>` | Fork a conversation at any prior turn into a new session branch. |
| `pgs export` / `import` | Export or import secret-scrubbed `.gsession.json` bundles. |

## Documentation

- [Concept & Use Cases](docs/01-CONCEPT.md)
- [Software Architecture](docs/02-ARCHITECTURE.md)
- [Build Specification](docs/03-BUILD-SPEC.md)
- [Security Policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)

## Support & Donations

If you find this project helpful and want to support ongoing open-source work:

- **Cash / Card (GitHub Sponsors):** [https://github.com/sponsors/michaelrapoport](https://github.com/sponsors/michaelrapoport)
- **Crypto:**
  - **Bitcoin (BTC):** `19ZDZWMcUYhwPaHSft7ghB1cuYctBA4VYS`
  - **Ethereum (ETH):** `0xEa467B363C4169eE5FcF2878afA2a97Bd75CB915`
  - **Solana (SOL):** `HwPfCHhCJPXCuTjYYBPqJFSX5TdsREhbCSkUjYdj1Vxq`
  - **Tezos (XTZ):** `tz1bWf2GpN49cxUujBs2rDd852bbDgjKbWWo`

## Author & License

- **Author:** **Michael Rapoport** — [michaelrapoport@gmail.com](mailto:michaelrapoport@gmail.com) · [github.com/michaelrapoport](https://github.com/michaelrapoport)
- **License:** [MIT License](LICENSE) — Copyright (c) 2026 Michael Rapoport
