# Security and privacy

Paseo plugins run as trusted code. Install a reviewed commit on a host you trust. Use **Brainstorm** for discussion without delegation. Turn off **Include Brainstorm in the notes** to keep that discussion out of everything the plugin sends to the agent, and **Sync discussion notes on hang-up** for manual-only notes. All of these still allow voice processing and a stored conversation transcript.

| Destination | Data and limits |
| --- | --- |
| OpenAI voice service | Live WebRTC audio, negotiation, session behavior, voice choice, the selected conversation's title and its agent's provider and model, recent conversation text, bounded outline, live chat updates, permitted progress and result text. The daemon uses the private ChatGPT Codex realtime route and a sideband connection under `api.openai.com`. The plugin omits the workspace path and command inventory from its instructions. File paths that appear in the conversation or in agent answers are passed through. |
| Bound Paseo conversation | Final transcripts, receipts, pending instruction text, bookmarks and pins use plugin-owned timeline rows. This content inherits conversation access, history, exports and retention. Base64 chunking is for transport. It provides no encryption. Earlier revisions can remain in the host's underlying history. |
| Agent provider | Requests written by the voice service, reviewed instructions, attached Voice-mode discussion and queued notes. Automatic notes are sent when a live call ends for any reason, unless the conversation was archived, the host is not ready or sync is turned off. They include Brainstorm discussion unless **Include Brainstorm in the notes** is off. A manual selection can include earlier Brainstorm text after leaving that mode. |
| Device | Input and output identifiers, cue and compact preferences stay local. The owner capability and unsaved editor text are held in memory. The plugin makes no audio recording. |

## Hands-free delivery

In Voice, the voice service decides when to involve the agent and writes the request. The plugin sends it immediately with bounded recent discussion. It applies no phrase rules of its own, so a misheard or misjudged request can start work. For discussion without delegation, choose Brainstorm first. Turning off automatic notes leaves live Voice requests enabled.

Brainstorm with **Include Brainstorm in the notes** turned off is the only privacy control, and its boundary is what the plugin sends, not what the voice model knows. The plugin sends no request from Brainstorm, never attaches Brainstorm turns to a later request and leaves them out of the notes. The voice model still hears Brainstorm speech and keeps it for the rest of the same call, and it writes every later request, so after a switch back to Voice a request can restate a Brainstorm detail in the model’s own words. The plugin instructs the model not to and cannot verify it. Only a call that stays in Brainstorm from start to finish keeps that discussion from the agent. That option is on by default, so Brainstorm discussion reaches the agent in the end-of-call notes, though never in a live request. It is read when the call starts and when it ends, and Brainstorm is left out unless it is on both times. Everything said in Voice mode may be included in a request's context and in the end-of-call notes. Asking Voice to keep something to itself relies on the model and is not enforced. The host still stores the transcript, the voice service still processes speech and deliberate manual sharing remains possible. A later correction cannot withdraw a request already delivered.

Any end of a live call, including a dropped connection or an expired lease, can queue both sides of the conversation, including speech already used for live requests and, by default, Brainstorm discussion. The notes ask the agent to acknowledge the text only and to start no work. The provider controls how the agent responds to that prompt. It can consume a provider turn. Discarded text and unresolved attempts are excluded from automatic delivery, as is Brainstorm speech when its option is off. Earlier calls never replay automatically.

## Boundaries

Credentials are read by the daemon from `CODEX_AUTH_FILE`, `$CODEX_HOME/auth.json` or the default Codex home. Codex handles refresh. The daemon sends authorization and account headers to the voice service. CLI invocations use argument arrays. Do not copy sign-in files or voice service responses into bug reports.

Filtering of obvious credential patterns in text sent to the voice service is best effort. Local paths are not filtered. Live speech, chat, user edits, custom instructions, file names and public agent messages can contain sensitive data. Avoid speaking secrets. Closing a call, collapsing a transcript, discarding a request, unpinning, rewinding or rolling back cannot erase material already seen by a provider or retained by the host.

Only the owning client controls an active call. The lease prevents accidental concurrent control within a trusted host. It cannot isolate users who share access to the same daemon or conversation. On disconnect the plugin may be unable to determine whether work was accepted. Check the native queue and conversation before explicitly accepting the duplicate-work risk. Native Paseo permissions are the only approval mechanism.

## Reporting

Send a [private security advisory](https://github.com/Apegurus/paseo-plugin-gpt-voice/security/advisories/new) with a synthetic reproduction. Omit audio, transcripts, credentials, account identifiers, device identifiers, workspace paths, SDP and private agent output.
