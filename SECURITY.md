# Security Policy

## Reporting a Vulnerability

Please report security issues privately rather than opening a public issue:

- **Email:** [michaelrapoport@gmail.com](mailto:michaelrapoport@gmail.com)
- **GitHub:** [Private Security Advisories](https://github.com/michaelrapoport/portable-gemini-session/security/advisories)

## Security Model

- Auth profiles store references (`apiKeyEnv`, `credentialsFile`, `tokenFile`, `authHeaderEnv`) rather than raw secrets, persisted with `0600` permissions.
- Exported `.gsession.json` bundles undergo recursive secret scrubbing (`scrubSecrets` / `assertNoSecrets`) so credentials never leak into shared conversation artifacts.
- OAuth PKCE `S256` flows bind strictly to `127.0.0.1` and validate `state` in constant time.
