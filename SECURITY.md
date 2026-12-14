# Security and privacy

Paseo plugins run as trusted code. Install a reviewed commit on a host you trust. Use **Brainstorm** for discussion without delegation, and turn off **Sync discussion notes on hang-up** for manual-only notes. Both settings still allow voice processing and a stored conversation transcript.

| Destination | Data and limits |
| --- | --- |
| OpenAI voice service | Live WebRTC audio, negotiation, session behavior, voice choice, recent conversation text, bounded outline, live chat updates, permitted progress and result text. The daemon uses the private ChatGPT Codex realtime route and a sideband connection under `api.openai.com`. The plugin omits the automatic workspace path and command inventory. |
| Bound Paseo conversation | Final transcripts, receipts, pending instruction text, bookmarks and pins use plugin-owned timeline rows. This content inherits conversation access, history, exports and retention. Base64 chunking is for transport. It provides no encryption. Earlier revisions can remain in the host's underlying history. |
| Agent provider | Direct or reviewed instructions, attached eligible discussion and queued notes. Automatic sync requires a normal end action and eligible user speech. A manual selection can include earlier Brainstorm text after leaving that mode. |
| Device | Input and output identifiers, cue and compact preferences stay local. The owner capability and unsaved editor text are held in memory. The plugin makes no audio recording. |

## Hands-free delivery

In Voice, a delegation signal matched to a final user utterance can initiate work immediately. The plugin sends the full utterance, including any qualifications, and bounded discussion context. For discussion without delegation, choose Brainstorm first. Turning off automatic notes leaves live Voice requests enabled.

Voice can handle conversation independently. Conversation may still be included in later context. A recognized request to pause handoffs marks that aside private for automatic delivery, including the hang-up debrief. Check for **Handoffs paused**. The host still stores the transcript, the voice service still processes speech and deliberate manual sharing remains possible. English and Spanish speech safeguards are best effort. Use Brainstorm before discussing private material. A later correction cannot withdraw a request already delivered.

A healthy, deliberate hang-up in Voice can queue both sides of the eligible conversation, including speech already used for live requests. The debrief asks the agent to acknowledge the text only. The provider controls how the agent responds to that prompt. It can consume a provider turn. Brainstorm, pending-permission and disconnected speech, discarded text and unresolved attempts are excluded from automatic delivery. Earlier calls never replay automatically.

## Boundaries

Credentials are read by the daemon from `CODEX_AUTH_FILE`, `$CODEX_HOME/auth.json` or the default Codex home. Codex handles refresh. The daemon sends authorization and account headers to the voice service. CLI invocations use argument arrays. Do not copy sign-in files or voice service responses into bug reports.

Filtering of obvious credential patterns and local paths in generated text is best effort. Live speech, chat, user edits, custom instructions, file names and public agent messages can contain sensitive data. Avoid speaking secrets. Closing a call, collapsing a transcript, discarding a request, unpinning, rewinding or rolling back cannot erase material already seen by a provider or retained by the host.

Only the owning client controls an active call. The lease prevents accidental concurrent control within a trusted host. It cannot isolate users who share access to the same daemon or conversation. On disconnect the plugin may be unable to determine whether work was accepted. Check the native queue and conversation before explicitly accepting the duplicate-work risk. Native Paseo permissions are the only approval mechanism.

## Reporting

Send a [private security advisory](https://github.com/Apegurus/paseo-plugin-gpt-voice/security/advisories/new) with a synthetic reproduction. Omit audio, transcripts, credentials, account identifiers, device identifiers, workspace paths, SDP and private agent output.
