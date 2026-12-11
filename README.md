# GPT Voice for Paseo

Continuous, interruptible GPT-Live voice mode bound directly to your selected Paseo conversation—using your existing ChatGPT Pro Codex sign-in, with no replacement coding agent and no separate API key.

## Features

- **Direct binding to the selected Paseo conversation:** Preserves the existing agent ID, provider, model, permissions, workspace, and session across Codex and non-Codex Paseo providers.
- **Natural brainstorming + selective delegation:** Ordinary conversation stays in GPT-Live (`gpt-live-1.1-codex`) over WebRTC without triggering coding-agent turns; workspace requests delegate directly to the selected agent.
- **Bidirectional context sync:**
  - **Chat → Voice:** Token-aware extractive outline + recent conversation window (~3.5–4k estimated tokens, zero extra startup LLM calls) + agent tool/permission-mode manifest + live chat & rewind briefings + on-demand older-history recall.
  - **Voice → Delegated work & later typed chat:** Unsynced spoken context rides along with delegations, and voice-only decisions queue back into the agent on hang-up (`activeTurnBehavior: "queue"`) without interrupting running work.
- **Pinned desktop right-sidebar UI:** Clicking **Start voice** on desktop opens a live Voice panel in the right-hand Explorer sidebar that follows you across workspaces, with live captions, transcript, **Go to active session**, **Mute**, **Interrupt speech**, **Cancel task**, **Hang up**, and a live-only sidebar footer indicator.
- **Dedicated cancellation:** Cancelling active work uses `paseo stop <agent-id>` (`DaemonClient.cancelAgent`), interrupting only the active turn without reopening the provider or ending the voice call.
- **Host settings screen:** Configure voice selection (live account voice catalog), Explorer auto-follow, hang-up sync, and startup token budget under **Settings → Plugins → GPT Voice**.

## Installation

### Direct from GitHub

```bash
paseo plugin add git:Apegurus/paseo-plugin-gpt-voice
```

### Local development

```bash
git clone https://github.com/Apegurus/paseo-plugin-gpt-voice.git
cd paseo-plugin-gpt-voice
npm install
npm run typecheck
npm test
paseo plugin install "$(pwd)"
```

## Requirements

- Paseo `>=0.20.3` with `pluginsEnabled: true`
- Active ChatGPT Pro login in Codex CLI (`codex login status`) on the daemon host
- `codex` and `paseo` available on the daemon host `PATH`
- Desktop (Electron) or browser Paseo Web UI over HTTPS or `localhost`

## Limitations & Disclosures

- **Native iOS / Android:** Not supported in Paseo `0.20.3` because the plugin client runtime only exposes `playAudio` on native clients (no microphone capture or WebRTC). Mobile displays a capability notice.
- **Private upstream endpoint:** Connects to OpenAI's ChatGPT-authenticated Codex realtime route (`chatgpt.com/backend-api/codex/realtime/calls` + `wss://api.openai.com/v1/live/<callId>`), the same backend used by official Codex V3 realtime. The transport is isolated behind `VoiceTransportAdapter` in `server/gpt-live.ts`.

## License

[MIT](LICENSE)
