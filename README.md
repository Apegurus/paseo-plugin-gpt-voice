# GPT Voice for Paseo

Talk with Voice and the agent in your selected Paseo conversation. The agent can help with research, planning, writing or any other work it supports. Start from the **Voice** pill, confirm the conversation and choose **Start voice**. During a call, the panel and composer popover open on the live transcript. Use the sidebar footer for options or the last call. Each call belongs to one window and one conversation.

| Live call | Device and host checks |
| --- | --- |
| ![Live transcript with a speaker column, activity meter and three call controls](assets/voice-panel.png) | ![Setup results and local audio settings](assets/settings.png) |

These screenshots use the browser test host and synthetic examples. Paseo supplies the theme, shortcuts and settings controls.

## Before the first call

Use Paseo desktop or secure web (HTTPS or localhost) with plugins enabled. The manifest requires Paseo 0.20.3 or later. The daemon needs `codex` and `paseo` on its command path, a valid ChatGPT sign-in in Codex and access to the private voice service. Check **Settings → Plugins → GPT Voice → Check setup**. A local login check cannot establish upstream access.

OpenAI receives live audio, negotiation data, voice instructions and bounded conversation context. The selected Paseo conversation stores finalized transcripts, delivery receipts, pins and recovery text. Anyone with access to that conversation can read them. Eligible notes go to its agent provider on deliberate hang-up by default. Ending in Brainstorm skips the entire debrief. Returning to Voice keeps Brainstorm turns out of automatic delivery. For manual sync, open **Sharing and history**, turn off **Sync discussion notes on hang-up** and save changes before starting. Read [Security and privacy](SECURITY.md) before trusting a plugin on a shared daemon.

## Choose how voice works

Hover over a mode or tab to it for a preview. The selected mode stays highlighted. On touch, tap the information icon to compare both modes without switching.

| Mode | A request such as “Compare the itineraries” | Sending from review |
| --- | --- | --- |
| Voice | Voice can ask the agent, pass on answers and start work hands-free. **Sent to Paseo** confirms acceptance. | Available |
| Brainstorm | Stays in the transcript. No new request goes to your agent. | Switch modes or end the call first |

**Who answers?** Voice answers general questions and can give rough estimates from general knowledge, even while the agent is busy. Ask for verification when you need current information. “What should I look for in a train?” stays with Voice. “Check my reservation” or “Ask the agent which train it recommends” involves the agent. Follow-ups about its work can go back to it. When the intended recipient is unclear, Voice should ask you first. These choices depend on speech recognition and model behavior. The plugin also checks common English and Spanish phrases against the final transcript.

**Private asides.** Ordinary conversation can still enter later context or the debrief. For a private aside, say “Don’t ask the agent” or “Sin preguntarle al agente”. Wait for **Handoffs paused**. From the recognized request onward, both sides stay out of automatic delivery. Earlier work can still finish. Use **Resume handoffs** in Call options or say “Resume handoffs” or “Volvé al agente”. A direct “Now ask the agent …” can resume with a new request. If the service fails to provide a matching signal within five seconds, the panel reports the miss and Voice asks you to repeat it at a pause. The earlier aside remains excluded. Voice still processes the audio and the transcript stays in this chat.

The service interprets natural speech. Extra checks recognize common English and Spanish directions in the finalized transcript. Recognition can fail or arrive late. For sensitive discussion, choose **Brainstorm** before speaking. No spoken correction can retract an earlier delivery.

Switching modes leaves accepted work running. Approvals happen in Paseo. While a permission is pending, Voice blocks new spoken requests. Resolve the card and repeat the request if needed. If a blocked request is still being transcribed when you resume, Voice keeps the next completed utterance private. If the caption never arrives, this can also protect a fresh request. Repeat it in Voice if you hear “Nothing sent.”

**Voice instructions** apply to new calls across all modes and conversations on this host. Custom text replaces the built-in style and behavior prompt. The plugin still supplies its routing, attribution, sharing and permission rules. Choose **Edit built-in prompt** to keep its guidance and add your preferences. These settings leave your agent's instructions and permissions unchanged.

## Try a call

The live view keeps **Mute**, **Interrupt** and **Hang up** in reach. The bars follow playback while Voice speaks and microphone input while you talk. Scroll back to pause following captions. Choose **Jump to live** to catch up.

Open **Voice live · Options** in the sidebar footer or type `/voice` in the bound chat during a call. Here you can choose devices, set large captions, change modes, inspect work and review older turns. Choose **Transcript** to return. Alerts appear in the live view when something needs attention.

1. Choose **Brainstorm** before starting to discuss an idea without sending work or notes. Its transcript stays in the conversation. Return to **Voice** and explicitly select anything you want to share.
2. In **Voice**, try “Ask the agent to compare the two offers and explain the tradeoffs.” Follow up in your own language. Voice can answer from confirmed context or consult the agent and relay the result. If it cannot match a proposed request to your finalized speech, it asks you to repeat it.
3. Ask what changed, what failed or what remains blocked. **Agent activity** shows the last observed step, available results, the agent’s public explanation, queue evidence and unresolved approvals. Specific actions such as a file edit appear only when confirmed. Choose one of four **Spoken updates** levels to hear progress on request, at important events, at milestones or in detail. This choice lasts for the call. Each new call starts at **Milestones**. **Watch for review** lasts for the current turn and call. **Open in Paseo** rechecks the request and opens the bound chat. Decide in the native card.
4. **Mute** disables input. **Interrupt** stops playback. **Cancel work** requires a separate target check and confirmation. **Hang up** ends voice and leaves accepted work in Paseo.
5. After a clean hang-up, look under **Previous call** for the transcript. Recovery details, unsent turns and unresolved deliveries appear above **New call** when they need attention. **Accepted** means Paseo acknowledged a message. The execution outcome is separate. In **Review transcript**, open **Search** and select **Unsent** for shortened or missing turns. Search only covers loaded pages. For uncertain delivery, **Check Paseo** first. A resend can repeat work. Review pending requests through the timeline's call card even after restarting the client.

### Hearing the result

**Relay** answers on request, including requested results. **Important** adds failures, approvals and completions. **Milestones** adds meaningful changes. **Companion** can volunteer individual steps and one relevant next suggestion. These choices affect initiative in speech only. Each new call starts at Milestones. Use **Concise updates** for shorter reports.

Agent results wait through active speech and unfinished captions. A longer quiet interval after a hesitation gives you time to finish. Timing uses media activity and caption signals, so it can misjudge a pause. The plugin keeps live requests and their agent turns out of background chat updates for that call. It sends the filtered result with a cue to credit the agent and preserve the ending. Spoken timing and phrasing still depend on the voice service. Look under **Agent activity → Last agent reply** for a text excerpt, ask “Read the agent’s last reply” or check the bound chat for the full source. **Interrupt** stops current speech. A result still waiting for its first pause can play afterward. If a partial caption stops updating for eight seconds, it stops holding back replies. It remains incomplete and stays out of automatic delivery.

### What reaches the agent

**During the call** the voice service signals when to involve the bound agent. The plugin pairs that signal with the adjacent final user turn within five seconds. It sends the entire utterance once, even if the signal contains only the end of the sentence. Multiple steps stay together. The agent can also get recent eligible context within 24 turns, 4,500 characters and 1,200 characters per turn. The host owns the queue.

**On hang-up** Voice queues one attributed debrief if sync is enabled, the connection is healthy, the call ends in Voice and eligible user speech exists. This includes both speakers and accepted live requests, so the agent can follow the conversation. The debrief asks for an acknowledgment only. It can start a provider turn. The discussion budget is 36,000 characters, independent of the live limit. The summary counts omitted and shortened turns. Private, discarded and unresolved material stays out. The stored transcript remains available separately.

**If something went wrong**, use **Review transcript** in the original conversation. Failed attempts and older unsent requests remain recoverable. No previous call is sent automatically. For a manual message, open a turn's timestamp, select context or choose **Use quote**, then review the destination, Queue or Steer and outgoing text. Sending requires a separate action. Pinning marks a decision in the call record.

### Controls and recovery

| Rebindable action | Default |
| --- | --- |
| Start or end voice in the current chat | `Mod+Alt+Shift+V` |
| Mute or unmute | `Mod+Alt+Shift+M` |
| Interrupt speech | `Mod+Alt+Shift+I` |
| Show active work | `Mod+Alt+Shift+W` |

The first start opens the disclosure. For repeat calls with the same settings, expand **Sharing details** to read it again. Recheck shortcuts in Paseo Settings for conflicts. Use `/voice` to open controls or `/voice stop` to end the call in that conversation. Switch chats by ending the original call, reviewing the call summary and then starting the next one.

- **No sound** — choose **Resume audio**, check the speaker and run **Test playback**. Browsers without output selection use the system output.
- **Missing input** — reconnect or select a microphone, then unmute deliberately. Open **Audio on this device** in settings and run **Test mic** for up to four seconds. Device choices, concise updates at call start and optional startup cues are local to the device.
- **Connection loss** — the original peer can recover for ten seconds. A broken data channel or lost call identity ends voice. A replacement needs a click. A healthy silent owner has no idle cutoff. A crashed window loses its lease after 45 seconds.
- **Access denied** — check local sign-in and the account's voice entitlement. An empty voice catalog falls back to labeled presets. This plugin uses a private upstream service that may change independently of Paseo.
- **Recovery unavailable** — copy unsent text while available and compare with the bound chat. Avoid submitting until the record is verified.

## Pinned installation

Use the full, independently verified candidate commit from the build receipt. Check the previous revision and end any active voice call first.

```sh
paseo plugin install git:Apegurus/paseo-plugin-gpt-voice --ref "$VERIFIED_COMMIT"
# For an existing managed Git installation use this command instead
paseo plugin update gpt-voice --ref "$VERIFIED_COMMIT"
paseo plugin ls gpt-voice
```

To roll back, use the same update command with the previous verified full SHA. Reload the client after updating. A downgrade to the original version 1 reader can restore automatic sync if settings cannot be read. Verify the sync choice before calling and leave Voice disabled if you cannot confirm it. Downgrading cannot retract a delivered message. See [candidate notes](CHANGELOG.md).

## Development checks

Use Node 24 and a clean, committed checkout. The production test exports `HEAD`, compares packaged files with the checkout, installs only runtime dependencies in isolation, then runs the real plugin entries against a separate simulated host and Chromium.

```sh
npm ci --no-audit --no-fund
npx --no-install playwright install chromium
npm run typecheck
npm test
npm run test:production
npm audit --omit=dev --audit-level=high
npm pack --dry-run --json --ignore-scripts
```

Set `VOICE_CHROMIUM` to a compatible local browser executable if needed. The test harness uses a synthetic microphone and simulated signaling. See the [release specification](docs/specs/2026-12-12-gpt-voice-first-release-spec.md) for acceptance cases and limits.

[MIT license](LICENSE)
