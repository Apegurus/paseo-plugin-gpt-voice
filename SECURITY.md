# Security Policy

## Credential handling

- ChatGPT OAuth credentials are read only on the Paseo daemon host from `~/.codex/auth.json` (`server/auth.ts`).
- Credentials are never sent to Paseo client bundles, logged, or persisted in transcripts or agent metadata.
- Bearer tokens, API keys, and JWT strings are stripped from error messages before being surfaced to clients.
- Subprocess invocations (`codex app-server --stdio`, `paseo stop <agentId>`) use explicit argument arrays without shell interpolation.

## Reporting a vulnerability

Please open a private security advisory on GitHub at https://github.com/Apegurus/paseo-plugin-gpt-voice/security/advisories/new rather than posting sensitive details in a public issue.
