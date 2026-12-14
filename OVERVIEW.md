# GPT Voice

Talk with Voice and the agent in your selected Paseo conversation. Ask for research, a plan, a draft or any other work your agent supports. Read live captions as you talk. The panel and compact composer popover keep **Mute**, **Interrupt** and **Hang up** visible. Scroll back to read, then choose **Jump to live**.

## Setup

Use desktop or secure web with microphone permission. The daemon requires Paseo 0.20.3 or later with plugins enabled, the Paseo and Codex CLIs and a ChatGPT account with Codex voice access. In **Settings → Plugins → GPT Voice**, run **Check setup**. Native phone capture is unavailable.

Select the account voice or a preset, Explorer auto-follow, queue or steer behavior, optional instructions and recent history budget of 1,500, 2,500 or 3,500 estimated tokens. Open **Sharing and history** and use **Sync discussion notes on hang-up** to control automatic notes. Microphone, supported speaker, test audio, optional startup cue and concise start preferences are device-local.

**Voice instructions** apply to new calls in all conversations and both modes on this host. Custom instructions replace the built-in voice prompt. Routing, attribution, privacy and approval rules remain in effect. The selected agent retains its own instructions and permissions.

## During a call

Use the sidebar footer or type `/voice` in the bound chat for **Call options**. Choose **Transcript** to return to the conversation. After hang-up the footer opens **Last voice call**.

- **Voice** handles conversation and can ask the bound agent for facts or work in your own language. Follow-ups and multi-step requests can go straight through. **Sent to Paseo** confirms Paseo accepted the message. Wait for the agent’s reply for results.
- Voice answers general questions. Ask the agent explicitly or request work, verification or a follow-up about its work. Voice should clarify an ambiguous request first. Normal discussion can still appear in the debrief.
- Say “Don’t ask the agent” and check for **Handoffs paused** to keep an aside out of automatic messages and notes. Say “Resume handoffs” or use Call options to resume. Speech recognition can miss a request. For sensitive discussion select Brainstorm before speaking.
- **Brainstorm** blocks new requests and manual sends until you leave the mode or end the call. Existing work keeps running. Only Paseo can handle permission decisions. Repeat a blocked request after resolving the permission.
- **Agent activity** shows confirmed steps and available results. Ask “Read the agent’s last reply” or check the original chat for exact wording. Use the four stops under **Spoken updates** to go from Relay to Companion. The setting controls spoken updates and suggestions for this call. It grants no permissions. Choose **Concise updates** in Call options for shorter updates. Watch for an explicit review handoff while this call remains open. Check pending approvals in the bound Paseo conversation.
- In **Review transcript**, open the timestamp below a turn to bookmark, pin, copy, quote or select it. **Search** filters loaded pages. You can preview and send selected notes. **Decisions** shows excerpts you pin. The call card groups transcript and delivery history.
- **Interrupt** stops speech. **Cancel work** is in Agent activity and requires confirmation. Closing voice leaves accepted work with Paseo. For a missed connection, check the call summary before starting a replacement.

## Sharing

OpenAI receives voice audio, negotiation, instructions, bounded recent chat, an extractive outline, live chat and selected progress through the private Codex realtime service. The host uses your Codex sign-in for that service. It can change or become unavailable.

The Paseo timeline stores completed speech as text with receipts and unsent requests. People who can view the conversation can read them. The agent provider receives delegated messages with eligible discussion context and, by default, bounded notes queued on a deliberate hang-up. The debrief includes both speakers and repeats accepted live requests as background only. Long calls have a 36,000-character discussion budget. Review the counts for omissions. Ending in Brainstorm skips the debrief. Brainstorm turns, blocked speech and unresolved requests stay out of automatic sync even if you switch back. A sync can cause a provider turn. Review omitted or uncertain content before resending. Spoken secrets and sensitive chat may be transmitted. The plugin does not archive audio.
