# GPT Voice for Paseo

Talk to the coding agent already open in Paseo. Start from the **Voice** pill, confirm the conversation and choose **Start voice**. During a call, the panel and composer popover open on the live transcript. Use the sidebar footer for options or the last call. Each call belongs to one window and one conversation.

| Live call | Device and host checks |
| --- | --- |
| ![Live transcript with a speaker column, activity meter and three call controls](assets/voice-panel.png) | ![Setup results and local audio settings](assets/settings.png) |

These screenshots use the browser test host and synthetic examples. Paseo supplies the theme, shortcuts and settings controls.

## Before the first call

Use Paseo desktop or secure web (HTTPS or localhost) with plugins enabled. The manifest requires Paseo 0.20.3 or later. The daemon needs `codex` and `paseo` on its command path, a valid ChatGPT sign-in in Codex and access to the private voice service. Check **Settings → Plugins → GPT Voice → Check setup**. A local login check cannot establish upstream access.

OpenAI receives live audio, negotiation data, voice instructions and bounded conversation context. The selected Paseo conversation stores finalized transcripts, delivery receipts, pins and recovery text. Anyone with access to that conversation can read them. Eligible notes go to its coding provider on deliberate hang-up by default. Ending in Brainstorm or with draft capture active holds all unsent notes for review, including earlier discussion. For manual sync, open **Sharing and history**, turn off **Sync discussion notes on hang-up** and save changes before starting. Read [Security and privacy](SECURITY.md) before trusting a plugin on a shared daemon.

## Choose how voice works

Hover over a mode or tab to it for a preview. The selected mode stays highlighted. On touch, tap the information icon to compare all three without switching.

| Mode | A request such as “Run tests” | Sending from review |
| --- | --- | --- |
| Voice | Can go straight to your agent. Check the transcript for held requests. | Available |
| Brainstorm | Stays in the transcript. No new request goes to your agent. | Switch modes or end the call first |
| Draft | The plugin saves proposed requests as drafts. | Preview, edit and send explicitly |

Switching modes leaves existing work running and keeps unsent drafts for review. In any mode, a tool that needs approval still goes through Paseo.

**Voice instructions** apply to new calls across all modes and conversations on this host. Custom text replaces the built-in behavior prompt. Choose **Edit built-in prompt** to keep its guidance and add your preferences. These settings leave your coding agent's instructions and permissions unchanged.

## Try a call

The live view keeps **Mute**, **Interrupt** and **Hang up** in reach. The bars follow playback while Voice speaks and microphone input while you talk. Scroll back to pause following captions. Choose **Jump to live** to catch up.

Open **Voice live · Options** in the sidebar footer or type `/voice` in the bound chat during a call. Here you can choose devices, set large captions, change modes, inspect work and review older turns. Choose **Transcript** to return. Alerts appear in the live view when something needs attention.

1. Choose **Brainstorm** before starting to discuss an idea without sending work or notes. Its transcript stays in the conversation. Return to **Voice** and explicitly select anything you want to share.
2. Use **Draft** for a multi-step instruction. In **Review transcript**, expand a turn using its timestamp. Select context or choose **Draft quote**. Edit one instruction, verify the chat, queue or steer mode and outgoing text, then send once. The existing composer stays intact. A clear single request in ordinary mode can go straight to the bound agent.
3. Ask what changed, what failed or what remains blocked. **Agent activity** shows the last observed step, confirmed edits, the agent's public explanation when available, queue evidence and unresolved approvals. Choose one of four **Spoken updates** levels to hear progress on request, at important events, at milestones or in detail. This choice lasts for the call. Each new call starts at **Milestones**. **Watch for review** lasts for the current turn and call. **Open in Paseo** rechecks the request and opens the bound chat. Decide in the native card.
4. **Mute** disables input. **Interrupt** stops playback. **Cancel work** requires a separate target check and confirmation. **Hang up** ends voice and leaves accepted work in Paseo.
5. After a clean hang-up, look under **Previous call** for the transcript. Recovery details, unsent turns and unresolved deliveries appear above **New call** when they need attention. **Accepted** means Paseo acknowledged a message. The execution outcome is separate. In **Review transcript**, open **Search** and select **Unsent** for shortened or missing turns. Search only covers loaded pages. For uncertain delivery, **Check Paseo** first. A resend can repeat work. Review pending requests through the timeline's call card even after restarting the client.

The host owns the queue. Voice never schedules an independent task list. A note sync is a queued message and can start a provider turn. The prompt asks the agent to acknowledge the notes without doing work. Pinning a turn marks a decision in the call record. It does not imply a provider will remember it forever.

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

To roll back, use the same update command with the previous verified full SHA. Keep voice disabled if the older reader cannot verify settings or outstanding records. Downgrading cannot retract a delivered message. See [candidate notes](CHANGELOG.md).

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
