# GPT Voice for Paseo · First roadmap release

**Approved candidate scope · 12 December 2026**

Apegurus/paseo-plugin-gpt-voice · integration branch `main` · baseline `5a0a0c20e14de373af94f0ec3ac169693e0fbcde` · plugin 0.1.0

## Conversation flow correction · 14 December 2026

This correction supersedes every requirement below that pairs a delegation with a transcript, matches or vetoes requests by phrase, pauses or resumes handoffs by voice, answers status questions locally, or limits the debrief to a healthy deliberate hang-up in Voice.

- The voice service decides when to involve the agent and writes the request. Send it immediately with recent Voice-mode discussion as context. Wait at most 1.5 seconds for the transcript of the triggering words. Tell Voice every time a request is not sent.
- Brainstorm blocks requests. Its discussion joins the end-of-call notes unless “Include Brainstorm in the notes” is off (owner decision of 14 December 2026, default on, superseding the earlier exclusion). With that option off, Brainstorm is the only privacy control, and it bounds what the plugin sends, not what the voice model remembers within the same call. A pending permission blocks only a spoken approval.
- Send the end-of-call notes whenever a live call ends, except for an archived conversation, an unready host or disabled sync. Present the user's statements as their decisions and preferences.
- Hold anything Voice is asked to say until nobody has spoken for the set pause, counted no earlier than its arrival, with no ceiling. The user's recognised words count as they arrive. Voice's words, the end of its turn and a hand-off count as if heard two seconds later, the delay with which the user's words are recognised, so the user has as long to answer Voice as to pause mid-sentence (owner decision of 22 December 2026). Give Voice the agent's answers, the spoken updates the user chose and the plugin's notices, but no running status of the work.

## Owner update · 14 December 2026

This update supersedes earlier Draft mode, mandatory multi-step review, single-action routing and incremental hang-up sync requirements below. Keep the original decisions for historical context.

- Voice may relay natural requests and answers in any language, including multi-step requests. Pair the service signal with the complete adjacent utterance. Confirm receipt only after Paseo accepts the message. Keep the worker's reply distinct. Use confirmed status evidence or consult the agent when evidence is missing.
- Offer Voice and Brainstorm. Keep manual composition and recovery available on demand. Never replay previous calls or attempt a native permission decision. Start protocol 3 requires a refreshed client. Stored settings stay at version 2.
- A normal connected hang-up in Voice with sync enabled queues one attributed, acknowledgment-only debrief including eligible turns already relayed. Keep private speech and unresolved attempts out. Use an independent 36,000-character discussion budget, show coverage and retain the transcript. Ending in Brainstorm skips the debrief.
- Verify with a bilingual check-in of 30 finalized turns and 11 delegation signals, a long answer, an incomplete proposal, duplicate events, failed delivery, an approval, mode changes, and manual-only sync. Roll back to the preceding PR candidate as documented in the changelog.

### Owner follow-up · Conversational handoffs

The selected agent can perform any supported role. Use role-neutral defaults. Report only evidenced capabilities and results. Voice answers general questions and recommendations itself. Consult the selected agent for explicit requests, actual work, verification and related follow-ups. Clarify genuinely ambiguous requests before a handoff. Attribute work to the selected agent. Preserve the final phrase, numbers, caveats, questions and instructions the user asked to hear. Offer a filtered source excerpt and a spoken readback. A recorded reply cannot prove that the synthesized voice said it faithfully.

A recognized request to keep an exchange with Voice pauses automatic handoffs. Exclude both sides of that aside from subsequent context and automatic notes. Make the pause visible and reversible in speech or Call options. A follow-up cannot silently resume sharing. Continue to show approved work and retain deliberate manual review. Preserve Brainstorm as the explicit privacy control.

Replay a guided exercise with a change of topic. The assistant’s travel advice should create no live requests. Explicitly asking the agent for the same advice should create one. Exercise both orders of the transcript and service proposal. On a combined spoken resume and request, report an unmatched request once after the five-second pairing window. Never relay an unmatched proposal. Expire each speaker’s unfinished caption hold independently, preserving the incomplete transcript flag.

The four update levels run from Relay to Companion with Milestones as the default. Keep results separate from optional suggestions. Report completion once per confirmed agent turn, group progress, ignore old running events, and allow time for a natural pause. Test a live conversation with unrelated talk while another agent works, then compare the attributed debrief with eligible completed turns.

## Release decision

A user should be able to hang up mid-task, come back to the same conversation and tell exactly what Paseo received, what is still running and what needs attention. During the call they should be able to ask what changed, hear a grounded answer and reach the right approval card without losing their place.

Ship **one release covering phases 1, 2 and 3**. Build and verify each phase in order. The first demonstration is a long call with a pending follow-up and a hang-up. It must leave an accurate receipt, a recoverable draft and the original work running. A polished call panel depends on this being true.

This document incorporates the 27 roadmap answers, the separate agreement on task ownership and three project reviews. The later outlines are outside the first release. The owner authorized a branch build with the proposed defaults, tests and two independent reviews, followed by installation of the reviewed candidate into the existing Paseo environment. No merge to main, tag, publication or paid adapter activation.

### Product decisions

| Area | Release behavior |
| --- | --- |
| Who owns work | Paseo owns execution, queue ordering, steering, permissions, cancellation and history. Voice observes, prepares an instruction and hands it to the selected conversation. |
| What the user can review | One editable instruction can contain several steps. Show the target and attached context before sending it once. Replace the proposed Tasks tab with **Agent activity**. M3 is excluded. |
| What gets remembered | Store the transcript, collapsed by call. Automatically sync eligible notes on normal hang-up. Only explicit pins count as saved decisions in this conversation. |
| How the user stays informed | Announce approvals, failures, completion and important milestones. Support concise updates and a separate Brainstorm mode with delegation disabled. Show evidence gaps plainly. |
| Where the call runs | Keep the current Codex sign-in and private voice route. Bind one call to one existing conversation, with deliberate switching. Prioritize the owner's RemoteCode and Paseo desktop and secure web setup. |
| What ships later | Extend pinned decisions and assess older-history recall in phase 4. Evaluate a paid adapter, phone web and a tagged GitHub distribution in phase 5. |

### Conflicts and proposed defaults

The task overlap is resolved. A multi-step draft is one proposed message. Editing it never creates jobs, reorders the host queue or starts a turn. A direct, clearly requested single action still uses the existing delegation path.

1. **Brainstorm and automatic sync.** A context sync is itself an agent message and may start a turn. I recommend excluding Brainstorm segments from automatic delivery, including on later mode changes. Keep them in the stored transcript and offer explicit review after leaving Brainstorm. This exception is included in the approved defaults. Ordinary hang-up sync stays on by default.
2. **Saved decisions and automatic notes.** The current sync prompt promotes every spoken preference to a decision. Send ordinary notes as attributed discussion and mark only explicit pins as decisions. This controls plugin behavior. A provider can still retain context it receives.
3. **Older history.** Keep the bound agent as the fallback for omitted facts. Whether a local search should assist the agent remains open for M2. Local transcript search in this release is a user interface feature and cannot silently answer for the agent.
4. **Reach.** The single-conversation choice rules out X3. Full phone-browser testing replaces the companion proposal. A pinned GitHub build is the distribution target. Prepare its instructions and evidence in this release. Tagging and publication remain separate actions.

The timing values, persistence design, event rules and compatibility fallbacks below are proposed engineering defaults. They can be adjusted during review without changing the owner decisions above.

## Evidence and design

### What the reviews found

| Evidence at the baseline | Consequence for this build |
| --- | --- |
| The workflow review found that unpinning can close the active panel, the footer can strand the user outside a workspace, and live controls update with every caption. | H5 and W3 share one set of controls, preserve the current panel and isolate high-frequency rendering. |
| The reliability review reported an 80-turn fixture where 17 turns fit but the receipt reported 80. A separate 30-short-turn probe sent 24 and reported 30, with a preview starting at the omitted first turn. | H1 derives counts, omissions and previews from the same formatted payload that is handed to Paseo. The 80-turn result depends on text length. |
| Fake-adapter probes reproduced a rejected run losing unsynced context, a failed steer dropping earlier context, and a pending follow-up disappearing on hang-up. An invalid settings result still allowed a sync. | H2 accounts for each request before awaiting submission. H3 distinguishes an invalid settings document from a valid default. |
| Both reviews wanted richer progress and disagreed about inline or spoken approvals. The owner selected the Paseo card. | W1 uses observed events. W2 only explains and navigates. |
| The baseline typecheck and 19 tests passed. The existing 205-turn test checks the final note. It does not account for every earlier turn. | H4 starts by making these failures reproducible. R4 adds browser and entry-point checks. No live call, provider matrix or phone behavior was verified in this assessment. |

### Implementation boundaries

- `server/context.ts` currently limits the discussion to 24 turns, 4,500 characters total and 1,200 per turn. Its preview and count use the pre-budget list. `server/session-manager.ts` retains 200 turns, exposes the last 20 in snapshots and advances a single sync marker before delivery. A larger budget alone would leave rejection and duplicate-delivery failures intact.
- Use a **per-request delivery record** and exact source ranges. A single high-water mark cannot represent gaps. A second scheduler would duplicate Paseo. Keep only the data required to explain, review and reconcile a handoff.
- The lockfile uses `@getpaseo/plugin` and client 0.20.3. The inspected environment had Paseo CLI 0.21.1, Codex CLI 0.177.1 and Node 24.24.0. In the installed client, `handle.send` resolves after acceptance and returns no queue detail. `run` combines submission and waiting. Queue state and projected timeline events provide separate evidence. Use the supported agent handle through the plugin context.
- The current transport emits transcript completions and delegation events separately. A delegation carries an ID and prompt, with no guaranteed source-turn ID. No dedicated status-query, confirmed pause or review-ready event is assumed. The browser peer and daemon sideband can fail independently.
- Keep the registered client and server entries, Zod contracts, host settings and `VoiceTransportAdapter`. Keep browser APIs in `client/web.ts`. Preserve the existing runtime import boundaries, bounded startup outline and recent window, string-safe chunking, and zero extra model calls at startup.
- Check feature availability on the target host. The [Paseo plugin reference](https://paseo.sh/docs/plugins/reference.md) describes timeline rows, navigation, actions and Git refs. The [hook reference](https://paseo.sh/docs/plugins/hooks.md) covers lifecycle events. The pinned SDK and tests decide which paths can ship.

### Build sequence

| Step | Work and prerequisites | Exit evidence |
| --- | --- | --- |
| 1. Reproduce | H4 fixtures first, then H1. H5 navigation can proceed independently. | A failing test exists for every observed loss. The format tests then pass for both delegation and sync. |
| 2. Account for delivery | H2 and H3 build on H1. Land the privacy rules and delivery changes together before enabling any new send path. Finish H4 and H5. | The same receipt survives stop, reconnect and a failed display write. Invalid settings cause no sends. |
| 3. Recover calls | R1 precedes R3. R2 needs H2 and H3. R4 extends H4 and tests the actual plugin entries. | One owner, bounded recovery and working device controls under injected failures. |
| 4. Make work visible | W1 needs H2 and H4. W2 needs H3 and R4. W3 needs H3, H5, R3 and the W1 events. W4 uses H3 and the H2 send checks. | Demonstrate all six live questions, the native approval path, an accessible compact panel and both modes. |
| 5. Qualify one candidate | Repeat H4 and R4 on the assembled build. Record the four provider results and release evidence. | Apply the release checks below. Keep untested combinations labeled. No automatic release. |

## Phase 1 · Reliable handoffs

### H1 · Report exactly what was sent

Create one pure formatter for the contextual part of delegation, steering, manual sync and hang-up sync. Take immutable source turns ordered by their call sequence, the selected ranges and the destination. Return the final text, request body if any, preview, included ranges, clipped ranges, omitted references and reasons. Freeze the result before I/O.

- Assign a stable turn ID to every completed turn. Use a transport ID if reliable, otherwise a call-scoped monotonic sequence. Partial captions are ineligible. Note a cut-off caption at close as incomplete. Never reconstruct speech that was not transcribed.
- Keep the current limits initially. Walk eligible turns newest first, budget labels, separators and omission markers, then present retained content chronologically. Preserve Unicode boundaries. Bound the discussion separately from the instruction. Never clip a user instruction silently. Return an oversized instruction for editing.
- Count a turn with some delivered text once as partial, distinct from full and omitted. Account for every excluded span. The preview is a prefix of the actual rendered discussion, up to 180 characters. It must not quote excluded text. The message warns when context was shortened. Offer **Review omitted** and explicit **Send selected**. Never automatically drain the rest in later messages.
- An empty or assistant-only remainder needs no standalone sync. Count eligible user and assistant context independently of an instruction sent as the main request. Link the latter to a source only with reliable attribution. Equal text in unrelated turns is never a delivery key.
- Calculate counts over all durable call turns, including those outside the 200-entry cache. Fetch older eligible rows by cursor for review. A failed page read is an explicit coverage gap. No estimate may appear as an exact count.

**Example receipt.** With 30 short, eligible user turns and no prior handoff, turns 7–30 fit. Show “Paseo accepted 24 turns. Review 6 omitted turns.” The preview begins at turn 7. A manual send of turns 1–2 leaves 3–6 reviewable. The next hang-up must not send 7–30 again.

### H2 · Protect pending requests and retries

Track three different facts for each handoff. The formatter establishes coverage. Paseo establishes acceptance. A correlated turn or queue update establishes execution. Keep those facts separate in storage, receipts and speech.

| Delivery state | Valid evidence and next action |
| --- | --- |
| Draft or held | Unsubmitted request, including a follow-up delayed by local ordering. Keep the text, target and source references. Offer review, explicit send or discard after hang-up. |
| Submitting | Persist a stable message ID and reserve the selected spans before calling Paseo. Concurrent sends and close cannot claim them. |
| Accepted | The agent handle acknowledged submission, or the exact message ID was observed on the bound host queue or projected timeline. Mark only the included ranges accepted. |
| Rejected | A definitive pre-send failure or explicit refusal proves no acceptance. Keep the complete request for review. Only a proven unsupported steer may fall back once to queue with the same frozen text and logical ID. |
| Unknown | Timeout, disconnect, ambiguous exception or interrupted submission. Keep ranges reserved. Reconcile by ID. An absent queue item alone proves nothing. Never replay automatically. |
| Skipped or discarded | Record the reason. A user discard suppresses future sends for that selection. It cannot revoke already submitted work or erase the host transcript. |

1. Capture the request before any local wait. Enforce uniqueness on host, agent, call and delegation ID. Reserve both instruction sources and preceding context. When the transport provides no reliable mapping, hold the ambiguous span for review instead of suppressing identical text or sending it as ordinary notes. Handle either order of transcript and delegation arrival.
2. Subscribe before sending, await subscription readiness, capture the projected epoch and cursor, then use `send` with `messageId` and the selected queue or steer behavior. Prefer host queueing to a private promise chain. Keep the initial submission ordered ahead of a follow-up. A transport duplicate cannot cause another call to `send`.
3. Reconcile with `handle.queue.list/subscribe` where available and `timeline.refetch` using `messageId` or `clientMessageId`. Label **Queued** only with queue evidence. An accepted item may be queued, running, awaiting permission, completed, failed, withdrawn, cancelled or of unknown execution state. An observed withdrawal never triggers resubmission.
4. Match the work by agent, message and observed turn identity. A timeout, an unrelated reply, the end of a previous turn or an empty queue cannot complete the request. Use `waitForFinish` only with corroborating evidence. Refetch on reconnect, subscription restoration, rewind or epoch replacement. Keep accepted delivery history even if a rewind later removes a prompt.
5. For an unknown outcome, show **Check Paseo** first. After reconciliation, offer an explicit resend only if still unresolved, with a duplicate-work warning and the target visible. A new user-authorized attempt gets a new ID linked to the prior attempt. Recheck immediately before sending. A proven rejection can be retried following review. A metadata or timeline write failure after acceptance may retry only the record write.
6. On hang-up stop capture immediately, freeze new dispatch, finish one idempotent close and leave accepted work alone. Save locally waiting requests for review. Exclude held, unresolved, discarded, previously clipped or omitted, and already delivered ranges from automatic sync. A late acknowledgement updates the original receipt without reopening audio. The return value, timeline card and reopenable call summary share the same record.

### H3 · Separate storage, sharing and sync

| Destination | Allowed by default | Boundaries |
| --- | --- | --- |
| Voice service | Live audio and negotiation, chosen voice and behavior, bounded recent chat, extractive outline, live chat updates and concise permitted progress or answers. | Use a neutral conversation label with minimal capability information. Omit automatically attached absolute paths, command lists, account identifiers in prompt text, raw tool logs and permission payloads. Keep title, provider/model and permission mode available in the local UI. |
| Bound Paseo conversation | Final transcripts grouped by call, plugin receipts and source references, explicitly saved pins, submitted work with eligible context, and bounded notes on normal hang-up. | A retained transcript is distinct from a message to the selected agent. Mark synced discussion as context only. Remove instructions to memorize every statement. Never treat a sync acknowledgement as task progress. |
| Device and diagnostics | Device preferences, current audio levels, local display preferences and unsubmitted edits. Export only allowlisted capability results and error categories. | No audio recordings, transcripts, device IDs, paths, prompts, access credentials, SDP or raw service errors in logs, exported diagnostics or CI. Keep provider credentials on the daemon and out of client state. |

- Before first use and after policy changes, explain what leaves the device, what is stored, who can view the conversation and how to change sync. User-supplied speech, custom prompts and chat can themselves contain sensitive data. Filter obvious secrets and unnecessary paths in generated text at every outbound boundary. Never promise that spoken audio is redacted.
- Make settings validity explicit in `index.server.ts`. A valid fresh document gets defaults. Invalid, stale during migration or unreadable settings suppress automatic sends. Block setup with a repair action. On a live invalidation stop capture and forwarding, preserve the existing receipt and surface the interruption. Do not fall back to permissive defaults, even with a legacy sync override.
- **Sync now** opens an editable, attributed preview with the bound target, omitted ranges and counts. Require confirmation for manual sends. Excluding text does not mark it sent. Explicitly defer or discard it. Use revision checks so stale previews cannot send newly appended turns. Never include a held request as a note.
- Normal deliberate hang-up runs at most one bounded queue-mode note sync when enabled and eligible. Trigger it from the explicit end action. A socket close alone cannot grant sync authority. Record the end intent before closing the signaling channel, while stopping local capture immediately. Manual-only settings survive migration. Unexpected loss, owner expiry, archive, setup failure and disposal keep unsent content for review without automatic delivery. Switching presents the old call's receipt or draft disposition before binding the new target.
- Keep the current conversation history subject to its normal sharing policy. Exclude raw recovery records, drafts, Brainstorm-only material held for review, discarded spans and duplicate sync wrappers from automatic startup or live projections. Hiding a rendered row changes no storage or sharing policy.

### H4 · Test first and define the data contracts

Start with synthetic transcripts and fake host, transport, clock and media adapters. Reproduce the baseline failures before extracting the formatter and delivery state. Extract lifecycle, activity and permissions only as those paths change. Preserve unrelated provider and auth behavior.

| Contract | Proposed shape and rules |
| --- | --- |
| Call and turn | Scope by host, agent and call. Each completed turn has a source ID, monotonic sequence, role, timestamp, mode, text and optional transport ID. Reference the projected epoch and row sequence for rewind handling. |
| Handoff | Record operation ID, revision, message ID, purpose, original target, source IDs and exact half-open text ranges, immutable request version, delivery and execution evidence, reason and timestamps. Use UTF-16 offsets with safe boundaries. Keep a separate revision for edited instructions. |
| Receipt | Return the operation IDs and current revision, full, partial, omitted and held counts, preview, reasons, recovery links and whether work remains active or unknown. Count full and partial once each as included turns. Count wholly omitted and held turns separately. A partially covered turn still needs review. Across sends, subtract accepted ranges by union. For stop, `contextSynced` means this close's note message was accepted, `unsyncedTurns` counts distinct turns still needing review and `runningWorkLeftActive` requires observed work. Show unknown work state separately. |
| Storage | Use plugin-owned timeline rows for the transcript, a per-call summary and inert delivery records. Save the minimal missing request text needed to recover an unsubmitted voice delegation with its source references. These rows inherit conversation visibility. Keep unsaved editor changes device-local. No separate task database, audio archive or prompt text in agent metadata. |
| Operations | Extend `shared/contracts.ts` with versioned start, event, status, stop and cancel contracts, owner renewal, call history and receipt reads, sync preview/commit, draft review/send/discard, reconciliation, mode, pin and setup results. Validate target, owner, operation revision and source eligibility server-side. Repeated commits return the same result. |
| Compatibility | Keep old transcript and sync renderers readable. New row shapes get distinct versions. Clients without owner-aware contracts must reconnect with matching bundles before mutating a call. Reject stale or unversioned commands explicitly. Version host settings with a tested migration preserving voice, budget, prompt, queue/steer, Explorer and sync choices. |

Persist an inert intent before dispatch and reconcile interrupted writes on restart. Pending states never start work on load. Reconstruct the frozen payload from immutable sources and saved instruction text, or flag it for fresh review if the source changed. Once resolved, drop unnecessary recovery text from the current plugin record. A failed durable write blocks new dispatch, shows **Recovery unavailable** and offers the still-available text for manual copy. Do not claim recovery after losing the only copy.

Render one collapsed call summary backed by paged, projected transcript rows. Reuse an ID only to update the same logical row. Keep serialized row data within the [Paseo timeline limit](https://paseo.sh/docs/plugins/reference.md) of 64 KiB, splitting oversized turns at safe boundaries with ordered part IDs. Do not overwrite all calls into a single row. Render subordinate rows through their call view and fall back to readable individual entries if the summary is missing. Never hide an unrelated user or assistant message based on its text alone.

#### Operation rules for the builder

Use a versioned contract family for the paired client and server. Names below are proposed. All mutations carry the target agent, call ID and operation ID, plus the active capability for live calls. Start is the exception that creates the binding. Use an expected revision for edits or sends from a preview. Reject mismatches without side effects and return a refetch action.

| Operations | Required inputs and results |
| --- | --- |
| `voice.start`, `voice.renew`, `voice.status`, `voice.events` | Start takes agent, offer, mode and voice choice. Return the answer, actual seed coverage, binding and private capability to the initiator. Renew checks owner and generation. Scoped subscriptions return a revisioned snapshot then deltas. Refetch on a gap. |
| `voice.stop`, `voice.cancel-work` | Stop takes an explicit end reason and optional sync suppression. Return the durable close result on repeat. Cancellation checks the observed work identity immediately before acting. A stale target returns conflict. |
| `voice.history`, `voice.reconcile` | Page projected turns, receipts, pending drafts and pins for the selected agent and call. Reconcile checks host evidence for a message ID and returns its latest state without sending a message. |
| `voice.preview`, `voice.commit`, `voice.discard` | Preview takes purpose, selected ranges and edits. Return the exact rendered content, omissions, target, revision and preview ID. Commit consumes that preview once. Discard takes the selected draft or ranges. Both return the updated receipt. |
| `voice.mode`, `voice.pin`, `voice.watch`, `voice.check-setup` | Return the effective mode, scoped pin change, readiness-watch state or redacted setup result. Setup has no call requirement. Pin changes reference an eligible source. Watch changes reference current work. |

Keep `voice.list-voices` with catalog provenance. Device settings own microphone, output and cues. Version 2 host settings preserve existing explicit values and default to minimal workspace disclosure, grouped transcripts and milestone updates. Keep the active mode and watch scoped to the call. For settings revision conflicts, reload and present the effective policy before accepting an edit.

### H5 · Fix navigation and everyday controls

- Pass the active workspace ID when unpinning. Close only auto-opened tabs in other workspaces. Preserve user-opened tabs and Explorer visibility. Offer Start from the idle panel when the target is unambiguous. From the footer, open the bound chat even outside a workspace using supported navigation, via a plugin screen if needed.
- Register four rebindable actions through Paseo and expose the current bindings in the UI. **Start/end voice**, **Mute/unmute**, **Interrupt speech** and **Show active work** must work from keyboard and Command Center. Check conflicts on the target client. An ambiguous target opens selection and cannot silently switch or hang up another call.
- Share controls between panel and popover. Identify the owning window. Release registrations, subscriptions, timers and media on teardown. Keep slash command, composer pill, footer and Command Center behavior consistent.
- Update the settings and panel screenshots, icon packaging check, settings list, privacy disclosures and troubleshooting guide. Use the package version for the reported client version. Prepare draft notes and a Git install pinned to the tested commit. Verify manifest assets against the package file list.

## Phase 2 · Call recovery and setup

### R1 · Explain setup failures

Add **Check setup** in Settings and link to it from start errors. Run local checks without starting a call, triggering a login, refreshing credentials or prompting for a microphone. Show untested checks honestly. Request microphone access only from an explicit device test or start action.

| Check | Expected guidance |
| --- | --- |
| Secure context, browser media APIs, WebRTC and microphone permission | Explain how to use HTTPS or localhost, grant permission or choose a supported client. Distinguish blocked, missing and untested devices. |
| Host settings, Codex CLI, Paseo CLI and sign-in state | Point to repair, daemon prerequisites or reauthentication. A locally readable credential cannot demonstrate access to the voice service. |
| Voice catalog | Label account results, cached results and preset fallback. Combine concurrent refreshes. Isolate by signed-in account and invalidate on account change. Exercise the CLI path without relying on the legacy realtime flag. |
| Actual start failure | Distinguish unauthorized, forbidden, upstream rejection, malformed answer and sideband loss with a sanitized remedy. Bound the existing auth refresh and seed-trim attempts. Report the seed that actually succeeded, including gaps after a retry. |

### R2 · Recover calls without replaying work

Maintain one daemon binding and one client that owns media. The pinned RPC handler exposes a Paseo handle without a guaranteed window identity. Issue an opaque, high-entropy owner capability only in the successful start response. Hold it in that window's memory. Never include it in broadcast events, logs, receipts, URLs or history. Use a generation check to invalidate old callbacks. An observer gets limited status and navigation, never live control rights from a session ID alone.

- Require current ownership for heartbeat, streaming private events, stop, mode changes, sync, send and task cancellation during a call. Keep post-call review available through the bound conversation under host access rules. Revalidate the target and revision for any post-call action. Use one exclusive review operation per draft. A lease is a concurrency guard within a trusted host. The owner window must stop capture locally when its renewal deadline passes, even if the daemon cannot reach it. On resume, validate ownership before enabling tracks.
- Proposed values for tests are a renewal every 10 seconds, expiry after 45 seconds without renewal, and a 10-second same-call recovery window. Use an injectable clock. A healthy owner can stay connected without an idle or maximum-duration timer. Long-running agent work and user silence are irrelevant to ownership.
- Observe peer state, data channel, sideband ping/pong and host subscription separately. Do not treat quiet audio as a network loss. On break, show the degraded link and countdown with Cancel. Suspend forwarding and new requests, keep the target and mute choice, and retry only a supported same-call channel at 1, 3 and 7 seconds within the window. An open socket alone cannot establish continuity.
- If the original call identity, media or event continuity cannot be restored, release resources and show **Start replacement call** with the target and pending receipt. Require a deliberate action before new negotiation or capture. A replacement gets a new identity, preserves mute and relevant settings, and reuses only the permitted conversation projection. Never repeat work or silently turn on a microphone.
- A blocked playback promise presents **Resume audio** for a user gesture on the existing stream. Audio interruption uses the playback gate. It cannot change mic mute or cancel agent work.
- Explicit hang-up, cancellation of recovery, archive, page exit and plugin cleanup preempt retries. Use best-effort page cleanup, lease expiry for crashes and `agent.archive.after` for the bound agent. Dispose tracks, timers, subscriptions and sockets exactly once. Reconcile unsent work on return, including after daemon restart. A late start or close cannot displace the current owner.

### R3 · Tune audio on each device

Offer local input selection, supported output selection, a live input meter, a playback test with a local sound, optional cues off by default and a quiet compact panel. Keep device identifiers in device-scoped storage. Use the actual sending and rendering paths for meters, including mute and the playback gate. Display unavailable output selection clearly and retain the system default.

On input change preserve mute before attaching any replacement track. Stop abandoned tracks. On removal, stay muted and ask for a replacement. Restore the user's prior mute choice only on a deliberate device action. A test must release media when dismissed. No push-to-talk, new gain controls or additional processing presets are required.

### R4 · Exercise real client and host boundaries

Use the actual plugin entries and a browser with synthetic media, stubbed signaling and a representative host. Test the production install in isolation with the host's runtime modules provided by a separate harness. Record each result by host, provider, SDK and browser version. Include a reference workflow for RemoteCode on Linux with desktop and secure web. The qualification section defines the required gates and what can be learned offline.

## Phase 3 · Agent presence and voice UI

### W1 · Make the selected agent feel genuinely present

Maintain an activity view from the bound agent's projected timeline, queue, current snapshot, permission hooks and turn outcomes. Track a work identity, latest confirmed step and time, observed changes, last error, retry evidence, public explanation, blockers and outcome. Refresh the displayed title, provider, model and permission mode when the agent changes. Invalidate stale evidence on a rewind, replacement or new turn. Keep a gap marker while refetching.

Use typed tool status, structured change details, public assistant messages, `todo` entries and lifecycle events. Ignore private reasoning, raw commands, tool output blobs and unrecognized payloads. Treat file names, errors and agent messages as untrusted data. Project only short, scrubbed facts. Retain source references for **Show in chat**. A file read, proposed edit and completed change are different facts.

| Spoken request | Required answer or behavior |
| --- | --- |
| “What is it doing? How far along is it?” | Give the current step, elapsed time and last confirmed progress. If events stopped, say when the last one arrived. No guessed percentages or ETAs. |
| “Which files changed and why?” | Show confirmed relative paths or safe labels. Give only reasons supported by a public explanation or linked change. Separate observed changes from the agent's own unverified report. |
| “Read the latest error. Why is it retrying?” | Read the relevant sanitized error, say what failed and identify the observed retry and reason if supplied. If none appeared, say so. |
| “Explain the proposed solution before continuing.” | Read the public proposal and assumptions. Hold an unsubmitted instruction for confirmation. For work already running, state whether it is still running. Offer a deliberate steer or use a real Paseo review gate. Never claim a pause without confirmation. |
| “Tell me when it's ready for review.” | Arm one watch for this work. Alert once on a correlated public handoff explicitly indicating readiness, with no known outstanding blocker or pending permission. Idle, a successful command or a failed test alone is insufficient. |
| “Recap what's done and what's blocked.” | Separate verified completions, current work, outstanding approvals, failures and unknowns. Name the next user action if one is known. |

Feed compact, attributed facts into the current adapter's background context before a question. Keep the panel and speech grounded in the same facts. Ordinary status queries must not launch work. A requested readiness watch is one per work identity and fires once even if both a hook and the timeline report completion. When evidence is missing, give the last known fact and offer an explicit lookup in the bound agent. The private transport may encode a lookup as a delegation. Treat uncertain requests as reviewable, never as authority to modify the workspace. Prove the routing with event replays and label any behavior that still requires live verification.

Replace the fixed 15-second “still working” message with changes of state. Group repeated tool events by turn, tool and outcome. Announce a meaningful transition once, including research, planning, drafting, review, retry, permission, failure and completion. Report edits or tests only when observed. Wait until speech is clear, merge redundant changes and discard stale queued speech on interruption, cancellation or switch. Keep connectivity probes silent. If speaking state is unreliable, show the update visually and wait for a question.

Use **Milestones** as the default. **Concise** shortens each update while retaining important events. Keep explicit questions available even with unsolicited updates silenced. Offer an in-call control to arm or clear the review watch when speech routing is unavailable. By default the watch ends on call close, cancellation, target change or archive. Show its lifetime. No background notification integration is assumed.

### W2 · Explain approvals and open Paseo

Show the bound conversation, safe request title, intended effect, target and outstanding count. Deduplicate per request ID. Recheck the live pending set on **Open in Paseo**. Navigate to the host approval card when supported. Otherwise open the correct conversation and identify the pending request for the user. If it has resolved, update status without targeting another request.

Paseo alone accepts approval decisions. Register no allow/deny handler, voice shortcut or automatic response. An echoed phrase, a model event, a stale button or a second window cannot authorize work. The native resolution hook or refreshed host state clears only the matching request. Avoid repeating a resolved request aloud.

### W3 · Give the interface a premium voice experience

**Owner selection E · Margin.** The default live panel and compact composer popover prioritize the real-time conversation. Keep just three persistent actions. Use the existing sidebar footer and `/voice` to open call options, with a return to the transcript. The work shortcut opens Agent activity. Preserve access to the bound chat, devices, review and decisions there. This selection leaves speech initiative, delegation and permission policy unchanged.

| Surface | Interaction contract |
| --- | --- |
| Call header | Show measured audio activity, state and elapsed call time. Put the bound chat, provider, model and separate mic and playback meters in call options. Identify ambiguous targets and observers explicitly. Use actual media, response and connection events to label Listening, Thinking, Speaking, Muted and Reconnecting. Show unavailable signals explicitly. Muting the mic does not stop playback. |
| Active work in Agent activity | Show the last confirmed step, work elapsed time, latest change and blocker. Keep Steer and a target-confirmed **Cancel work** beside the job. Cancellation uses the existing bound-agent stop path without reopening the session. Disable stale controls if work identity changes. |
| Transcript | Align You and Voice labels in a fixed column beside live captions. Neither compact sizing nor concise updates hide the transcript. Show exceptional states such as pending approval, disconnected audio, held requests and uncertain delivery when relevant. In review, group by call and support expansion, search across paged turns, copy, bookmark, delegation indicators, receipts and **Draft from selection**. Show when search covers only loaded content. Copy only on request. |
| Agent activity | Present the W1 evidence, changed files, native queue status when available, readiness watch and W2 approval link. A user can jump to the bound agent. The view has no separate queue editor. |
| Decisions | Display and remove explicitly pinned excerpts from this conversation with call, speaker, time and a source link. Save pins separately from bookmarks. Invalidate references to retired content. Corrections across calls and deliberate recall of pins are M1. |
| Persistent controls | Keep the three round actions **Mute**, **Interrupt** (speech only) and **Hang up** visible while scrolling. When the sidebar closes, provide a compact owner-aware panel through the footer or popover. Use a floating surface only if supported. Keep the final receipt reachable even after the active call disappears. |

- Reuse the host's colors and scaled type with fallbacks. Support a 320 px sidebar, wide layouts, large captions, dark and high-contrast themes, reduced motion, keyboard navigation, visible focus, screen-reader labels and text equivalents for meters. Announce finalized captions and significant status changes without reading each delta.
- Subscribe controls only to fields they use. Coalesce interim captions over roughly 50 ms, flush the final text immediately and preserve scroll position per view. Follow new text only at the live edge. Provide **Jump to live** when the user has scrolled back. Never move keyboard focus on a new event.
- **Switch voice here** names the old and new targets. Confirmation closes the old call under H2 and H3, presents its receipt and offers to keep drafts there. Start the new binding only after the prior owner is released. Clear captions, query evidence, watches, permissions, draft selections and pins from the active view. A cancelled switch keeps the original call. A failed new start leaves the old receipt accessible.

### W4 · Keep modes and submission independent

Ordinary voice remains the default. **Concise updates** changes verbosity. **Brainstorm** blocks delegation. They may coexist. Display the mode before capture and allow an explicit per-call change. The server applies the current mode at event intake and again immediately before dispatch. A custom prompt cannot bypass the restriction. Entering Brainstorm leaves already accepted work alone and holds unsubmitted work. Delayed callbacks from an earlier mode cannot start work.

- Brainstorm permits conversation, pins and draft preparation. Block workspace delegation, steering, agent-based recall, agent note sync and submission while active. Retain the transcript under the selected policy. After leaving, require an explicit selection to share any Brainstorm material. A later agent request cannot attach it implicitly. Explicit emergency controls for interrupt, hang-up and confirmed cancellation remain available.
- **Prepare instruction** collects a multi-step request or transcript selection into one editable message. Include order and constraints in ordinary text. Show the final target, attached context and queue or steer behavior. Require explicit review and Send. Preserve an existing composer draft. A user may instead copy or insert into the bound composer without submitting.
- Start review when the user invokes drafting, asks for a plan or a multi-step handoff, or intent is ambiguous. Use a server-side review state for the whole capture, including subsequent delegation events. Do not rely on keyword matching as a safety barrier. Without trustworthy intent metadata, route uncertain events to review. Never split one instruction into multiple sends.
- Direct single requests outside those states retain the existing queue or steer preference. Cancellation, speech interruption, muting and closing voice remain four separate actions. Exclude new coaching, dictation and architecture presets.

## Build and verification

### Affected files

| Area | Current files and intended change |
| --- | --- |
| H1–H4 | `server/context.ts` for range-aware formatting and projection. `server/session-manager.ts` for ordered dispatch, close and reconciliation. Extract pure delivery transitions into a small proposed `server/delivery.ts` once the failure tests exist. |
| H2–H4, R2, W1–W4 | `shared/contracts.ts`, `shared/settings.ts` and `index.server.ts` for versioned operations, migration, ownership, hooks, event filtering and cleanup. |
| R1–R3, W1 | `server/auth.ts` for CLI and catalog compatibility. `server/gpt-live.ts` for actual seed counts, projection, liveness and supported recovery. Keep the current adapter. `server/cancel.ts` remains the cancellation boundary. |
| H5, R2–R3, W1–W4 | `index.client.tsx`, `client/voice-store.ts`, `client/voice-ui.tsx`, `client/settings-screen.tsx`, `client/web.ts` and `client/playback-gate.ts` for registration, selectors, history, audio and accessible controls. |
| H4–H5, R4 | `tests/voice.test.mjs`, `tests/ts-loader.mjs`, proposed `tests/*.test.mjs` suites and synthetic fixtures, `.github/workflows/ci.yml`, `package.json`, `package-lock.json` and `paseo-plugin.json`. Keep browser tooling in development dependencies. |
| H3, H5, X4 preparation | `README.md`, `OVERVIEW.md`, `SECURITY.md`, `assets/settings.png`, `assets/voice-panel.png`, `assets/icon.png` and proposed release notes. Keep installation commands out of the listing overview. |

### Acceptance cases

Use deterministic clocks, synthetic transcripts, captured outbound requests and independent fake destinations. Compare rendered receipts to parsed outbound text. Never calculate expected values by calling the formatter under test. Each ID identifies a required observable result.

| ID | Exercise | Pass condition |
| --- | --- | --- |
| H1 | Replay short, 30, 80 and 205-turn calls, mixed languages, emoji, one long turn, repeated requests and partial final speech. Exercise delegation and both sync paths. | Reconstruct exact source spans from each payload. Counts, preview, clipping and omissions agree. The short 30-turn fixture sends 24, leaves 6 and begins at 7. All 205 remain accounted for after cache eviction. |
| H2 | Inject rejection, lost acceptance reply, proven unsupported steer, a delayed first send, duplicate events, an active first request and a held second request. Race stop with disconnect. | The original context survives rejection and steer fallback. A permission wait can end without a false completion. A late queue match resolves unknown without another send. Unmatched work remains reviewable. One close, one receipt and no automatic replay. |
| H2 recovery | Restart after persisting intent, after host acceptance and before receipt display. Fail a timeline write. Rewind, replace the epoch and send the same words again. | Rediscover acknowledged IDs. Missing evidence remains unknown. No unrelated message is hidden or suppressed. Unrecoverable storage is clearly identified. |
| H3 | Test valid defaults, manual-only, invalid reads, thrown errors, settings migration, policy change, stale preview and an explicit discard. Inspect audio setup, context, sync, timeline, logging and diagnostics separately. | No automatic transmission on invalid settings. Manual-only close sends no notes. No unapproved path, command list, draft or secret fixture appears outside its permitted destination. Automatic notes do not create pins. |
| H4 | Exercise both plugin entry points, schema versions, subscriptions, renderers, v1 fixtures, cleanup and 401/400 retries. Include row payloads above 64 KiB. | Strict parsing, correct post-trim counts, bounded split and reassembly, no leaked listeners, no retry loop, no duplicate call row. Replace the old test asserting that every utterance is an authoritative decision. |
| H5 | Pin in workspace A, move to B, manually open a tab, unpin in B, navigate from Settings, then use each of the four shortcuts. | B and user tabs remain open, other automatic tabs close, the footer reaches the bound chat and each action fires once. Idle Start requires an unambiguous target. |
| R1 | Simulate insecure origin, no media API, permission denial, missing CLI, expired sign-in, missing flag, empty catalog, concurrent refreshes and 403. | Each state gives a distinct remedy. Setup makes no call. One refresh runs per account, fallback is labeled and error output contains no sensitive fixture. |
| R2 | Test blocked autoplay, quiet audio, short network gap, silent socket, closed channel, extended outage, owner loss, two windows, page exit, reload, archive and explicit stop. | Local resume keeps the call. Recovery preserves mute and target, replacement requires consent, non-owners cannot control or read private events, expiry frees the binding and no closed generation restarts. A healthy silent owner remains connected. |
| R3 | Select and remove input, deny access, try unsupported output, test sound, toggle cues and interrupt playback. | Meter data follows actual tracks and playback gating. Device data stays local. No surprise unmute or abandoned stream. |
| R4 | Load both entries against the production tree, then render the sidebar, popover, settings, approval link and footer in an actual browser with synthetic media. | Entry registration and disposal, permission denial, interruption, delayed signaling, disconnect and reopening the receipt work with no real provider or microphone access. |
| W1 | Replay a missing speech signal, investigation, a file read, edit, failure, retry, permission, completion and explicit review handoff. Ask all six questions. Repeat with missing events, speech overlap, rewind and a cancelled watch. | Answers match the trace or disclose missing facts. No invented cause, progress or pause. One alert for confirmed readiness, none for mere idle or stale work. No new task from a status question. |
| W2 | Deliver two simultaneous requests, resolve one externally, speak an approval phrase and attempt stale navigation. | Only the intended live request is identified. Voice makes zero permission-response calls. Native resolution remains authoritative. |
| W3 | At 320 px and wide widths test a long transcript, keyboard-only input, scaled text, reduced motion, high contrast, bookmarks, pin/unpin, selection, scrolling and a switch between two conflicting conversations. | Controls remain reachable. Deltas do not rerender unchanged controls. No lost scroll position, focus theft, cross-conversation content or accidental submission. A missing signal has no invented value. |
| W4 | In Brainstorm inject direct, delayed, custom-prompt and older-history delegation requests, then switch to Concise, close and inspect sent messages. Review, edit, cancel and submit a multi-step instruction. | No Brainstorm turn or automatic carryover. Concise changes only verbosity. A reviewed send creates one message. Cancellation creates none. The plugin never owns an executable queue. |

### Release checks and evidence

Run from the candidate checkout with Node 24. Keep the existing typecheck, unit suite, import boundary, DOM isolation and listing checks. Add the new suites to the existing test discovery pattern and provision a browser in the test job. Use a fresh, isolated directory for the production install.

```sh
npm ci --no-audit --no-fund
npm run typecheck
npm test
npm audit --omit=dev --audit-level=high
npm pack --dry-run --ignore-scripts --json
```

**Required release gates.** In addition to the handoff and behavior regressions, block on both selected checks.

1. **Production-only install and package audit.** Export the candidate Git commit into a clean directory including its lockfile. Run `npm ci --omit=dev --ignore-scripts` there, matching the manifest. Bundle and load both entries with only actual runtime dependencies and documented host modules. Assert that the pack list contains each declared asset, entry, runtime source and listing file. Reject unexpected private files, missing assets and runtime dependencies accidentally provided by the test checkout. The Git install and npm pack inventory are separate checks.
2. **Browser and entry-point tests.** Exercise actual registration and disposal through the plugin harness and run the R4 browser flow. A skipped browser suite or test-only replacement of the plugin entry does not count as a pass. Include an offline simulation of the complete call from setup through the final receipt.

**Provider evidence.** Keep four distinct rows in the validation report. Run the common scenario for every row. Start from the existing conversation, hand off a request, issue a busy follow-up, observe native queue or steering behavior, encounter a permission, return to its card, see progress, interrupt speech, cancel a dedicated test turn and hang up while separate accepted work continues. Record supported, unavailable, failed or unverified per capability with versions and evidence type.

| Provider | Particular checks |
| --- | --- |
| Codex | Distinguish the agent provider from the Codex voice login. Verify that stopping work leaves the voice call intact. |
| Claude | Check correlated tool and permission events and actual busy-turn behavior. |
| Antigravity | Check partial progress, missing identifiers and accurate fallback when steering is unavailable. |
| OMP | Check whether a reason for a change is present. Never require extra tracing or infer a reason from a tool name. |

Run provider-specific fixture replays in the automated suite. Record live RemoteCode results separately when authorized. Unavailable live verification stays marked unverified. Synthetic results cannot justify a live support claim. A signed-in smoke test, new provider configuration, a new OS or SDK matrix and a long soak are outside the selected release gates.

**Candidate evidence** includes the exact commit, test and audit results, sanitized host matrix, production manifest check, screenshot review and rollback rehearsal. Prepare the pinned Git command for the README using the tested commit in place of the shell variable. The [Git install reference](https://paseo.sh/docs/plugins/reference.md) documents `--ref`. This is a future installation example, never a step in preparing this spec.

```sh
paseo plugin install git:Apegurus/paseo-plugin-gpt-voice --ref "$VERIFIED_COMMIT"
```

## Later phases · Outlines only

These outlines describe future decisions and experiments. They do not expand the release above. All target the same repository and `main`.

### Phase 4 · Decisions and older history

**M1 · Maintain pinned decisions with sources.** After H3 and W3, extend the basic Decisions view with corrections, supersession, forgetting and a reviewable recap. Keep each explicit pin tied to its source and conversation. Respect the current projected history and never extract decisions automatically. Use `server/context.ts`, `server/session-manager.ts`, `shared/contracts.ts` and `client/voice-ui.tsx`.

- Check a pinned decision, a later correction, a new call, a rewind before the correction, unpinning and a switch to an unrelated chat. The eligible version and source must always agree. No extra startup model call.
- Medium risk from stale or over-shared decisions. Disable enhanced recall and return to the basic pin list without rewriting history. Explain that removing a pin cannot retract previously transmitted text.

**M2 · Evaluate search-assisted recall.** After H1 and H3, keep the bound agent as the reference for older questions. Use a small labeled set of synthetic or separately approved conversation histories. Compare these three approaches on identical inputs.

| Approach | Use and trade-off |
| --- | --- |
| Agent only | Keep as the default. Preserves the agent's broader interpretation and incurs an agent turn when needed. |
| Search only | Evaluation baseline for exact quotes. A text match can miss a paraphrase or select a superseded decision. Do not ship it as the sole answer path. |
| Search plus agent | Recommended experiment. Fetch a bounded set of eligible excerpts with nearby context and source links. Give these as optional evidence to the same agent alongside the original question. Preserve the normal lookup when evidence is weak, absent or contradictory. |

Include exact quotes, paraphrases, revised decisions, similar names, rewinds, missing pages and unanswerable questions. Score correctness and source support against a manually labeled answer key. Record latency and agent turns separately. A gain in speed cannot compensate for a wrong decision. Require no lost correct answers on the agreed cases, no retired or cross-chat sources, and a demonstrated benefit before proposing a default change. Verify the adapter can distinguish lookup from execution. Otherwise keep agent-only recall. The final choice remains open.

Use `server/context.ts`, `server/gpt-live.ts`, `server/session-manager.ts` and synthetic replay tests. Medium risk from incomplete evidence. Never index unrelated conversations or send a full archive. Remove candidate retrieval to roll back. **M3 remains excluded.** Keep the single reviewed instruction and host-owned queue.

### Phase 5 · Reach and distribution

**X1 · Evaluate an official paid voice adapter.** Depends on H4 and R1. Compare the existing sign-in path with a separately selected billed adapter behind `VoiceTransportAdapter`. Map audio, interruption, grounded status, delegation, recall, failure handling and projected cost using synthetic contracts before considering authorized live work. Touch `server/gpt-live.ts`, `server/auth.ts`, `shared/settings.ts` and tests. High risk from billing and credential confusion. Require explicit account, consent and cost limits for any trial. Test that an outage never switches accounts or routes. Disable the experiment to restore the current default.

**X2 · Test full voice in a secure phone browser.** Depends on H3, R2 and R3. Exercise real iOS and Android browsers over HTTPS with touch targets, permission prompts, output routing, backgrounding, screen lock, interruptions and return to the call. Use `client/web.ts`, `client/voice-store.ts`, `client/voice-ui.tsx` and `index.client.tsx`. High risk from unintended capture. Record device and browser results, require no surprise unmute and keep unsupported clients on the capability notice. No paired remote or native microphone implementation.

**X3 · Outside the chosen scope.** No cross-agent briefing, agent discovery or routing. The existing switch flow is the only way to change the bound conversation. Revisit only if the owner changes the single-conversation constraint.

**X4 · Prepare a tagged GitHub distribution.** Depends on H5, R1 and R4. Use the verified commit, changelog, pinned installation and prior-version rollback instructions, support matrix, screenshots and disclosures in `README.md`, `OVERVIEW.md`, `SECURITY.md`, `assets/` and release checks. Rehearse a clean install and rollback on an isolated authorized host. Verify release materials contain only synthetic content and describe the private endpoint dependency. Medium risk from distribution of an unverified build. Hold publication on mismatch and fall back to the last verified pin. Obtain a separate publication decision. No registry submission, npm publish or claim of upstream policy clearance.

## Builder handoff

**Desired outcome.** Deliver phases 1–3 as one coherent candidate. Every completed spoken request is traceable to an accepted handoff, a visible unresolved state or an explicit user disposition. Every omission is accounted for. A user can recover a call, inspect evidence of work, open native approvals and resume the same conversation without replaying work.

**Target.** `Apegurus/paseo-plugin-gpt-voice` on `main`, planned from `5a0a0c20e14de373af94f0ec3ac169693e0fbcde`. Recheck the target diff and installed SDK before building. Install only the tested, independently reviewed candidate. Record the previous revision and rollback command before updating the plugin.

**Affected surfaces.** Client and server plugin entries, shared Zod contracts and settings migration, transcript projection, delivery state and timeline rows, Codex sign-in diagnostics, voice transport, call ownership, device audio, client store, panels, commands, tests, CI, packaging and documentation. Follow the file map and build sequence above. Begin with the 30-turn receipt mismatch, rejected request, failed steer, interrupted follow-up and invalid settings fixtures.

**Non-goals.** No independent task manager, editable executable queue, second agent, automatic decision extraction, new retrieval engine, spoken or plugin-side permission decision, new billing route, native phone client, healthy-call timeout, broad provider reconfiguration, registry publication or unrelated session-manager rewrite. No changes to Paseo core.

**Mechanical acceptance.** Run `npm run typecheck`, `npm test`, `npm audit --omit=dev --audit-level=high` and `npm pack --dry-run --ignore-scripts --json`. Pass H1–H5, R1–R4 and W1–W4, the isolated Git install with `npm ci --omit=dev --ignore-scripts`, both bundle loads and the real-browser suite. Record Codex, Claude, Antigravity and OMP results by evidence type. Rehearse a 205-turn call, review omissions, disconnect mid-submission, recover the original receipt, confirm native approval routing and switch conversations without leakage.

**Risk tier · High.** A delivery error can repeat agent work, a sharing mistake can expose private speech, and a stale media owner can keep a microphone active. Match stable IDs, validate ownership and settings before dispatch, and fail visibly on ambiguous state. A private endpoint change may remove a capability. Surface the limitation and keep the default account fixed.

**Rollback.** First stop new voice starts and automatic sends, release media and preserve pending receipts for review. Check accepted jobs in Paseo and never resubmit on downgrade. Revert client and server together to the prior verified commit and restore the compatible settings backup with automatic sync disabled. The baseline has known receipt and invalid-settings issues. If the previous build cannot respect the selected sharing policy or read unresolved records, leave voice disabled and keep using Paseo directly. Preserve the v2 records for recovery with a compatible reader. Recheck that no owner, pending retry, live track or background send survived. Never remove the installed plugin to reset settings.

**Privacy check.** Use synthetic fixtures, sanitized errors and screenshots without private chat, account, device or path details. Keep owner capabilities, sign-in files and credentials out of exports and history. Limit recovery rows to the bound conversation. Show how stored transcripts differ from material sent to each provider. Never assume that UI collapse, unpinning, rewind or rollback retracts data already shared.
