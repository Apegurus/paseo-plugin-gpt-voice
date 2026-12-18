# GPT Voice

Talk with Voice and the agent in your selected Paseo conversation. Ask for research, a plan, a draft or any other work your agent supports. Read live captions as you talk. The panel and compact composer popover keep **Mute**, **Interrupt** and **Hang up** visible. Scroll back to read, then choose **Jump to live**.

## Setup

Use desktop or secure web with microphone permission. The daemon requires Paseo 0.20.3 or later with plugins enabled, the Paseo and Codex CLIs and a ChatGPT account with Codex voice access. In **Settings → Plugins → GPT Voice**, run **Check setup**. Native phone capture is unavailable.

Select the account voice or a preset, Explorer auto-follow, queue or steer behavior, optional instructions and recent history budget of 1,500, 2,500 or 3,500 estimated tokens. Open **Sharing and history** and use **Sync discussion notes on hang-up** to control automatic notes. Microphone, supported speaker, test audio, optional startup cue and concise start preferences are device-local.

**Voice instructions** apply to new calls in all conversations and both modes on this host. The built-in prompt holds how Voice behaves, including when it hands off. Your text is added after it and wins where they differ, or replaces it if you choose. Attribution, Brainstorm and approval rules remain in effect. The selected agent retains its own instructions and permissions.

## During a call

Use the sidebar footer or type `/voice` in the bound chat for **Call options**. Choose **Transcript** to return to the conversation. After hang-up the footer opens **Last voice call**.

- **Voice** handles conversation and can ask the bound agent for facts or work in your own language. Follow-ups and multi-step requests can go straight through. **Sent to Paseo** confirms Paseo accepted the message. Wait for the agent’s reply for results.
- Voice decides when the agent is needed and writes the request. It answers conversation, opinions and brainstorming itself, and should ask when it is unclear. Normal Voice-mode discussion travels with requests as context and appears in the end-of-call notes.
- To keep something from the agent, turn off **Include Brainstorm in the notes** in Settings and keep the whole call in **Brainstorm**. After a switch back to Voice in the same call, Voice still remembers it and may repeat it in a request. No phrase pauses handoffs. Speech recognition can miss or mishear a request.
- **Brainstorm** blocks new requests and manual sends until you leave the mode or end the call, and its turns never travel with a request, though Voice writes later requests and may repeat a detail in its own words. By default they join the notes when the call ends. Existing work keeps running. Only the Paseo card can decide a permission. A spoken approval is not sent as a request, though its words stay in the transcript like any others.
- **Agent activity** shows confirmed steps and available results. Ask Voice to read the agent’s last reply or check the original chat for exact wording. Use the four stops under **Spoken updates** to go from Relay to Companion. The setting controls spoken updates and suggestions for this call. It grants no permissions. Choose **Concise updates** in Call options for shorter updates. Watch for an explicit review handoff while this call remains open. Check pending approvals in the bound Paseo conversation.
- In **Review transcript**, open the timestamp below a turn to bookmark, pin, copy, quote or select it. **Search** filters loaded pages. You can preview and send selected notes. **Decisions** shows excerpts you pin. The call card groups transcript and delivery history.
- **Interrupt** stops speech. **Cancel work** is in Agent activity and requires confirmation. Closing voice leaves accepted work with Paseo. A dropped call still hands over its notes.

## Sharing

OpenAI receives voice audio, negotiation, instructions (including the conversation title and the agent's provider and model), bounded recent chat, an extractive outline, live chat and selected progress through the private Codex realtime service. The host uses your Codex sign-in for that service. It can change or become unavailable.

The Paseo timeline stores completed speech as text with receipts and unsent requests. People who can view the conversation can read them. The agent provider receives the requests Voice writes with recent Voice-mode discussion as context and, by default, bounded notes when the call ends or drops. The notes include both speakers and repeat accepted live requests as background only. Long calls have a 36,000-character discussion budget. Review the counts for omissions. Unresolved requests stay out of automatic sync. Brainstorm turns are part of the notes by default and stay out when **Include Brainstorm in the notes** is off. A sync can cause a provider turn. Review omitted or uncertain content before resending. Spoken secrets and sensitive chat may be transmitted. The plugin does not archive audio.
