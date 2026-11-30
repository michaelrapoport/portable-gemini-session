# Contributing to `portable-gemini-session`

Thank you for contributing to `portable-gemini-session`!

## Development Setup

```bash
npm install
npm run build
npm test
```

*(Requires Node.js >= 22.5.0 for built-in `node:sqlite`.)*

## Guidelines

1. Never store raw API keys, `client_secret`, or `refresh_token` inside SQLite session tables or `.gsession.json` bundles.
2. Keep `attachmentGuard.ts` strict so endpoint-bound file URIs (`generativelanguage.googleapis.com` vs `gs://`) are never silently dropped.
3. Never hold open SQLite transactions across async `@google/genai` network calls.
4. Keep `tsc --noEmit` and `vitest run` passing cleanly.

## Maintainer

- **Michael Rapoport** — [michaelrapoport@gmail.com](mailto:michaelrapoport@gmail.com) · [GitHub](https://github.com/michaelrapoport)
