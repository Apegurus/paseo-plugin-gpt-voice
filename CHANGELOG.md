# Candidate notes

## Unreleased · Phases 1–3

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

### Rollback

End the call, check pending submissions in Paseo and record the installed revision before updating. Choose the recovery target that matches the change you want to undo. Verify that the Git source can still supply that commit before proceeding.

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
