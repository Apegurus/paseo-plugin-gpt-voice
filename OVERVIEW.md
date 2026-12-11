GPT Voice adds continuous, interruptible voice mode directly to the selected Paseo conversation without creating a replacement agent.

## How it works

When you start voice from a conversation, the Paseo desktop or web client opens a WebRTC audio connection to OpenAI's GPT-Live V3 service (`gpt-live-1.1-codex`) negotiated by the daemon host using your existing ChatGPT Pro Codex sign-in. Ordinary discussion and brainstorming stay inside the voice session without triggering turns on the bound agent.

When you ask for workspace work—or ask about older conversation details omitted from the startup window—GPT-Live delegates over the daemon's sideband WebSocket directly to the selected existing Paseo agent, preserving its agent ID, provider, model, permissions, and session. Completed voice turns are appended to the Paseo timeline, and unsynced voice-only decisions are queued back into the selected agent when the call ends so later typed turns can use them.

On desktop and wide web layouts, clicking Start voice opens a pinned Voice panel in the right-hand Explorer sidebar with live captions, transcript history, mute, speech interruption, task cancellation, hang-up, and a Go to active session button. While pinned, the panel follows you as you navigate across workspaces, and a live indicator in the sidebar footer lets you return from non-workspace screens.

## Setup

- Paseo 0.20.3 or later with plugins enabled on the daemon host.
- An active ChatGPT Pro sign-in in Codex CLI (`codex login status`) on the daemon host. No separate OpenAI API key is required.
- Codex CLI (`codex`) and Paseo CLI (`paseo`) on the daemon host's command path (used for managed OAuth token refresh, reading available account voices, and stopping active turns cleanly).
- Desktop (Electron) or a browser web UI over HTTPS or localhost with microphone permission. Native iOS and Android apps are not supported because Paseo plugins do not have access to native microphone capture or WebRTC on mobile.
- Tested on Linux daemon hosts with desktop and browser clients; macOS and Windows daemon hosts are supported via standard CLI invocation without a shell, though Windows has not been physically tested.

## Settings

Configure preferences under **Settings → Plugins → GPT Voice**:

- **Voice:** Use your ChatGPT account default voice or select a specific GPT-Live V3 voice.
- **Auto-open and follow in right Explorer sidebar:** Open the Voice panel in the Explorer sidebar automatically on desktop when starting a call and follow across workspaces.
- **Sync voice-only decisions on hang-up:** Queue a concise `[Voice Context Sync]` message into the selected agent when ending a call with unsynced spoken turns.
- **When the agent is busy:** Choose whether follow-up voice delegations queue behind an active turn (`queue`, default) or send immediately with steering (`steer`; providers without native steering may interrupt or queue depending on the provider).
- **Startup recent-history budget:** Choose the token budget (`1,500`, `2,500`, or `3,500` estimated tokens) for recent conversation turns seeded alongside the extractive outline.
- **Voice behavior prompt (optional):** Customize the voice assistant's conversational tone, pacing, or delegation guidance while runtime agent binding, truncation safety, and silent background-briefing rules remain enforced automatically.

## Where your data goes

- **To OpenAI (`chatgpt.com` and `api.openai.com`):** Your live WebRTC audio, WebRTC SDP offer, session instructions containing the bound agent's title, provider/model, local workspace path (`cwd`), permission-mode label, and up to 15 loaded command names, a bounded startup excerpt of the selected conversation's timeline (extractive outline plus recent messages, capped safely below the 8,192-token startup limit), live chat updates during the call, and delegated tool progress/results.
- **To the selected Paseo agent's provider:** Delegated work prompts (with unsynced spoken context leading into the request) and optional end-of-call `[Voice Context Sync]` summaries, which flow through Paseo to whatever provider that conversation uses (Codex, Antigravity, Claude, Pi, OpenCode, or others).
- **Credentials on the daemon host:** The server reads ChatGPT OAuth tokens from `CODEX_AUTH_FILE`, `$CODEX_HOME/auth.json`, or `~/.codex/auth.json` on the daemon host, calls `codex app-server` to refresh expiring tokens, and sends the bearer token and `ChatGPT-Account-Id` header directly from the daemon to OpenAI's realtime call and sideband endpoints. Credentials are never sent to the client bundle, logs, or transcripts and are redacted from error messages.
- **No runtime downloads:** The plugin does not download binaries or models at runtime.

## Capabilities, permissions, and limits

- Reads the selected agent's bounded timeline history, queries loaded commands/capabilities, subscribes to live timeline updates, appends plugin voice transcript rows, and sends delegated or queued context-sync messages.
- Interrupting speech, muting, hanging up, steering work, and cancelling work are separate actions. Hanging up leaves running coding work active unless cancellation is requested. Cancelling work runs `paseo stop <agent-id>` without reopening the provider session or ending the voice call.
- Existing Paseo permission prompts remain authoritative; voice alerts you when approval is needed in Paseo.
- Uses OpenAI's private ChatGPT-authenticated Codex realtime endpoint (`chatgpt.com/backend-api/codex/realtime/calls` + `wss://api.openai.com/v1/live/<callId>`), which is experimental and may change upstream.
- Does not support native iOS or Android microphone capture in Paseo 0.20.3.
