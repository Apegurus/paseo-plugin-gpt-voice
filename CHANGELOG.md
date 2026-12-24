# Changelog

## Unreleased

### Public GPT-Live API transport

- Added an optional second transport for the public GPT-Live API. Set `PASEO_VOICE_API_KEY` (with `PASEO_VOICE_API_BASE_URL` defaulting to `https://api.openai.com`) or only `PASEO_VOICE_API_BASE_URL` for a compatible intermediary that adds the key, and `PASEO_VOICE_API_MODEL` (default `gpt-live-1.2`) on the daemon. When neither is set, the existing Codex sign-in route is unchanged.
- In API mode the voice list comes from the documented GPT-Live voices and **Check setup** does not require the Codex CLI or a ChatGPT sign-in. The API key never appears in errors or logs.

## v0.1.1 · 23 December 2026

### Interrupt no longer shows a false warning

- Pressing **Interrupt** while Voice spoke showed “Voice service unavailable.” until Voice finished that turn, 24 seconds in a test call, although the call was working. The plugin sent the voice service a stop message that it does not accept, and showed the refusal as an outage. The message is gone. **Interrupt** still silences the rest of what Voice is saying at once.
- The voice service accepts no message that stops Voice, so Voice finishes that turn unheard. An answer or alert that is waiting still follows the usual pause, so it normally plays after that turn.
- The README and the release specification no longer say that Voice receives a status block while the agent works. v0.1.0 had already removed it.

### Voice's own speech counts in the pause

- Anything Voice is asked to say (an agent answer, a refusal, a permission alert, a review notice, a spoken update) now waits while Voice itself is talking, and while it hands a request to the agent and acknowledges it. Until now only your words counted, so the pause could run out while Voice was still speaking and the result was handed over in the middle of its turn. Voice then ran on from its own question into the next answer, or packed several answers into one long turn, and you had to talk over it to answer.
- After Voice stops, the pause starts two seconds late, because your first words take about that long to reach the plugin. You get as long to start answering Voice as you have between your own words: 4 seconds in all with the default setting.
- The plugin log's `floor` line now also gives the time since Voice last spoke (`voice`).

## v0.1.0 · 18 December 2026

### Conversation flow restored · 14 December 2026

This entry supersedes the notes below wherever they describe phrase matching, pairing, spoken pause and resume, or a debrief limited to a clean hang-up.

- Voice decides when the agent is needed and writes the request, as in the first version. The plugin sends it at once with your recent words as context. It no longer matches the request against your transcript, waits in a five-second window, or vetoes requests by their wording. “Don’t use the old API, ask the agent to migrate it” is now simply sent.
- Spoken “pause handoffs” and “resume handoffs”, local status answers and the read-back rule are removed. Brainstorm is the one privacy switch. Speech during a pending permission, file paths and words such as “token” no longer make a turn private.
- Voice is told the conversation title and the agent's provider and model again. It always hears when a request was not sent, including when work was stopped while the request was on its way.
- End-of-call notes go out when a live call ends for any reason, including a drop, and after ending in Brainstorm. They again present your statements as your decisions and preferences. The “Voice context noted.” reply is hidden in the chat again.
- Providers that publish no turn identity now get their answers spoken. Earlier messages of an answered turn stay available to Voice as background.
- A start or an end that cannot reach the host no longer blocks later calls. One slow host reply no longer mutes the microphone. A failed record write stops further writes instead of producing a record that looks complete. A sidebar panel in a single-conversation workspace shows a call running elsewhere. A live review request renews itself when the call moves on and keeps your edits. A start timeout keeps its message and closes the tabs it opened.
- File paths are no longer replaced in text sent to the voice service. Credential patterns still are.
- A sentence that is open across a mode change, or still untranscribed when you leave Brainstorm, stays private and cannot become a request. An uncertain delivery is reported as unconfirmed, never as unsent. The stop call separates “interrupted” from “never usable”, so only the second skips the notes.
- A request Voice handed over just before you hang up is sent ahead of the notes instead of being dropped. One spoken approval can no longer release a differently worded request while a permission is pending or just after it is answered. An answer or alert is kept while the browser blocks playback. A close that timed out sends nothing later. Without turn identities, a request that ended silently no longer holds back the next one.
- Brainstorm no longer keeps its discussion out of the end-of-call notes by default. It still sends no requests and never travels with a later request. A new setting, **Include Brainstorm in the notes**, is on by default. Turn it off to keep Brainstorm between you and Voice. Hosts that saved settings earlier get the new default.
- The voice call card in the chat now says when the notes were sent and how many turns they held, since the notes and their acknowledgement are hidden. Voice is told to answer questions about itself, to treat “don’t ask the agent” as an instruction and never as a request, and to speak of the agent in the third person when relaying its answer.
- How Voice behaves is now entirely in the prompt you can edit: when to hand off, how to word a request, what to do while the agent works and how to relay an answer. The plugin adds only facts and the rules it enforces itself. Your own text is sent after the built-in prompt and wins where they differ. **Replace the built-in prompt** uses only your text, and **Show built-in prompt** lets you read it. A saved custom prompt from before now adds to the built-in one instead of replacing it.
- **Spoken updates** has a setting under **Voice**. New calls start at that level. Until now it could only be changed during a call under Agent activity.
- Everything Voice is asked to say (an agent answer, a refusal or failed delivery, a permission alert, a review notice, a spoken update) is handed over only after a pause: no word from you recognised for 2 seconds, or 3 or 4 under **Voice → Pause before an answer**, counted no earlier than the moment the item arrives. There is no upper limit, so an answer never cuts in while your words keep arriving. The plugin no longer uses microphone loudness or caption timers for this, because the voice service reports your speech only as recognised words. Interrupt restarts the pause. A saved pause of 1 second reads as 2.
- Agent answers are no longer garbled when spoken. Words such as “risk-assessment” and the phrase “bearer token” were being cut as if they were credentials.
- Everything the plugin gives Voice now names its source: **User**, **Voice**, **Agent** or **Paseo**. Until now the agent's chat messages reached Voice in the same form as Voice's own words, and the plugin's notices named no source. The rules that every note and chat update repeated are stated once in the instructions, so the text added during a call is less than half of what it was. The permission and Brainstorm sentences left the start prompt and travel with the permission alert and the mode switch. An earlier call's request comes back as the request alone, without its wrapper.
- Long notes from an earlier call keep their newest lines in the next call's history instead of dropping out whole. A caption no longer reappears after a turn that ended without text.
- The Brainstorm wording in the app, README and SECURITY now states the real boundary: the plugin sends nothing from Brainstorm, but Voice remembers it until the call ends and may repeat it in a later request. Only a call kept in Brainstorm keeps it from the agent.
- A request that was still on its way when you switched to Brainstorm and back is held for review instead of being sent. A request no longer carries Voice's own preamble or your words twice. Turning off **Include Brainstorm in the notes** while a call is ending keeps Brainstorm out of the notes.
- With providers that publish no turn identity, each end-of-turn notice settles one turn: the earliest waiting request that Paseo had already accepted and that shows work of its own. A request accepted after the notice, or one the agent has not started, waits for its own result. An earlier request with nothing of its own is closed with it, and its outcome stays open in the record instead of copying the later one.
- The call card is corrected once the notes are confirmed or sent later, through **Check Paseo** or a retry in Review. Text you write in place of the notes does not count as the notes. **Sent to Paseo** now appears when Voice rewords your request. A warning in the panel clears once the call is working again. After **Hang up**, the panel says the call is ending instead of “Voice in another window”, and a dropped call always frees the panel for a new one.
- A permission alert or review notice that takes the place of a waiting item gets its own full pause. A newer spoken update still takes the place of one that is waiting without starting the pause again. A short credential in an `Authorization: Bearer` header is removed from text sent to the voice service. A request you send from Review during a call reaches Voice in the chat update, marked as a request.
- A start that is retried never moves to a different Codex account. The conversation title is filtered for credentials like the rest of the text sent to the voice service. A long reviewed request can be edited and sent without hitting a second, lower limit.
- Short replies and the first words of an answer are no longer silenced. Playback used to be muted whenever your recognised words arrived, and they arrive about two seconds after you speak, so a reply that began in that time was cut or lost. The voice service itself stops Voice when you talk over it. **Interrupt** silences the rest of what Voice is saying and nothing after it.
- Voice is no longer given a running status of the agent's work. It gets the agent's answers, the spoken updates of the level you chose, and the plugin's notices. In test calls a status that arrived during a silence set Voice talking about the work in 7 of 17 calls, three times with a result or a question the agent never gave, against none of 28 without it. A status that arrived as you finished a short sentence kept your go-ahead from the agent in 12 of 12 calls, against 3 of 36 without it. Asked how the work is going, Voice now says what the agent has reported so far or passes the question on. The first version had no such status either. **Agent activity** still shows every step.
- While the agent works, Voice says at most once that the agent has the request and then leaves the floor to you. It is told never to state a result, a finding, a decision or a question the agent has not sent, nor that something is noted, saved or done. An answer to something the agent asked goes to the agent, however short. When the agent asks you to decide, Voice keeps each option with its recommendation and conditions and does not fold separate decisions into one approval. Milestones now passes on steps and decisions the agent or Paseo reported, not changes Voice infers.
- The same request handed over twice with nothing new said by you is sent once. If the first copy was not delivered, the second goes out.
- With providers that publish no turn identity, an answer is no longer lost when the turn ends while the plugin is still writing its record of the accepted request.
- The plugin log (`paseo plugin logs gpt-voice`) now holds one line for each text given to Voice, each request and its outcome, and the reason a call closed, with kinds, sizes and timings only.

- Voice answers general questions and recommendations. Explicit requests, work, verification and related follow-ups can reach the agent. Voice asks when the choice is unclear.
- If “Now ask the agent …” resumes handoffs but the request cannot be matched, the panel explains what happened and Voice asks for a repeat. Finishing a turn no longer renews the other speaker’s abandoned caption delay.
- A recognized “Don’t ask the agent” pauses handoffs and keeps that aside out of automatic messages. Use Call options or say “Resume handoffs” to resume.
- Live agent replies wait for a break in speech and no longer arrive early in background chat updates. Voice gets a shorter prompt, a source cue and one copy of the bounded answer. Ask for the last agent reply or check its excerpt in Agent activity.
- The four spoken levels run from Relay to Companion. Milestones remains the default. The agent can support any kind of work. File and test details remain available when observed.

- The live panel and composer popover use the Margin design. Read the transcript by default, with a speaker column, measured audio activity and three call controls. Open the sidebar footer or use `/voice` for options, agent activity and transcript review. The previous compact preference keeps concise spoken updates while leaving captions visible.
- Review bounded handoffs, omitted turns, submission uncertainty and unsent requests in the original conversation. Deliberate hang-up queues eligible discussion by default. Manual-only settings survive migration. Only explicitly pinned excerpts become plugin decisions.
- Check setup and device audio, resume blocked playback and recover a short connection gap without starting a replacement call automatically. One window owns media.
- Follow agent steps, confirmed edits, retries, public proposals and permission requests. Open the native approval conversation. Voice does not respond to approvals. Repeat any blocked request after resolving the permission. Use Brainstorm, concise updates, large captions and compact controls.
- Voice can relay questions, answers and multi-step requests hands-free. A matching delegation signal and a final user turn authorize one full utterance. The transcript marks accepted messages. Draft mode has been removed. Older unsent requests remain available for explicit recovery.
- Automatic sync now queues a single attributed debrief of eligible speech from both sides, including accepted live requests, with a separate 36,000-character discussion budget. Check the summary for omissions. Ending in Brainstorm skips the debrief. Reload the client after updating to use the new start protocol.
- Long replies keep their conclusions within the voice context budget. Voice checks the full public handoff for review readiness and waits for a pause before alerting you. After a short disconnect, it can report a result from the same call without resending the work.
- Keep the existing Codex voice route and bound Paseo agent. This candidate adds no independent task queue, paid adapter, new account integration or native phone capture.

### Margin across the plugin

- Setup, settings, call options, agent activity, decisions, recovery and conversation history now share the live transcript’s layout. Return to the live transcript by starting a new call, even if a previous command opened options or activity.
- Open a turn’s timestamp for its actions. Review one unsent request at a time and confirm a discard before removing it. Review keeps edits while switching views in the same mounted call. The last-call summary reflects reviewed sends.
- Choose one of four stops in **Agent activity → Spoken updates**. This changes the frequency of spoken progress for this call. Delegation and permissions are unchanged.
- Under **Audio on this device**, changes save locally as you make them. Other preferences have a save action while you edit. Reset asks for confirmation.
- Preview modes, spoken updates and Queue or Steer with a pointer or keyboard. Open the information icon to compare modes or learn about update levels on touch. Settings explain how custom voice instructions apply across modes.
- Keyboard focus follows the visible control. A clean hang-up puts **New call** first. Unsent items, recovery and conversation switches keep the previous summary in front.

### Compatibility evidence

The automated scenarios run on Linux with Node 24, plugin SDK 0.20.3, a representative host and synthetic Chromium media. Screenshots use that host. Provider names in the tests identify fixtures. Actual provider behavior, live audio, account eligibility, physical devices, keyboard conflicts and a desktop soak require separate owner verification.

| Provider fixture | What the common replay checks | Live evidence |
| --- | --- | --- |
| Codex | Bound handoff, queue, permission, progress and independent interruption, cancellation and close | Unverified |
| Claude | Same flow with concurrent permission IDs and matching tool updates | Unverified |
| Antigravity | Same flow with absent turn identity and an explicit evidence gap | Unverified |
| OMP | Same flow with a structured edit and no inferred reason | Unverified |

### Owner check

Start with a disposable conversation and synthetic phrases. Ask the agent a question, answer a follow-up in your language and ask for a recap. Check for one accepted message per handoff, the actual answers and one notes-only debrief. Try Brainstorm, a pinned decision, a native permission and a disconnect while muted. Compare the receipt with the conversation and queue. Check a long call for omitted turns. Test **Cancel work** only on a dedicated test turn. Confirm that a separate accepted job survives hang-up.

## Rollback

End the call, check pending submissions in Paseo and record the installed revision before updating. Choose the recovery target that matches the change you want to undo. Verify that the Git source can still supply that commit before proceeding.

**Undo v0.1.1.** v0.1.0 uses the same settings and call records.

```sh
paseo plugin update gpt-voice --ref 2a142535a9c8aed48bc57872670a4f3cd4095e75
```

**Undo conversational routing.** The previous hands-free build uses the same stored settings. It lacks spoken handoff pauses. Select Brainstorm for sensitive discussion.

```sh
paseo plugin update gpt-voice --ref 85da1bc2939fa04be1180fcb8c573630ca47fb5a
```

**Undo hands-free delivery.** This previous build restores the older review gates and Draft mode. It uses the same settings version. Reload the client when switching builds.

```sh
paseo plugin update gpt-voice --ref 934b5b208f67e7ce6cd0653754ed22572938f5cf
paseo plugin ls gpt-voice
```

**Undo the mode and focus refinements.** Restore the previous version of the full Margin interface. Settings and call data are compatible.

```sh
paseo plugin update gpt-voice --ref 7116dd9ac25a84088a9cadfbc604cce384c32620
paseo plugin ls gpt-voice
```

**Keep the original Margin call screen.** To undo the wider interface changes, restore the previously reviewed build. Settings and call data are compatible.

```sh
paseo plugin update gpt-voice --ref 681c9e49fa48c6024387e3f96b112071777476f6
paseo plugin ls gpt-voice
```

**Undo Margin only.** The previous phases 1–3 candidate uses the same settings and call record formats. This branch commit may become unavailable after a squash merge and branch removal.

```sh
paseo plugin update gpt-voice --ref f94651f00be7cff429929881bc92c751fd77d1d0
paseo plugin ls gpt-voice
```

**Undo all of phases 1–3.** The original installation used the main branch baseline below. Check compatibility before downgrading.

```sh
paseo plugin update gpt-voice --ref 5a0a0c20e14de373af94f0ec3ac169693e0fbcde
paseo plugin ls gpt-voice
```

Settings version 2 retains the original choices. The original version 1 reader cannot interpret v2 call records. If it cannot read newer settings, its defaults can turn automatic hang-up sync back on. Check and re-save your sync preference before the next call. Leave the plugin disabled if settings or receipts cannot be verified. Preserve the conversation for a compatible reader. Never replay ambiguous work on rollback.
