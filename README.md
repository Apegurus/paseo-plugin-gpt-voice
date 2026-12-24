# GPT Voice for Paseo

Talk with Voice and the agent in your selected Paseo conversation. The agent can help with research, planning, writing or any other work it supports. Start from the **Voice** pill, confirm the conversation and choose **Start voice**. During a call, the panel and composer popover open on the live transcript. Use the sidebar footer for options or the last call. Each call belongs to one window and one conversation.

| Live call | Device and host checks |
| --- | --- |
| ![Live transcript with a speaker column, activity meter and three call controls](assets/voice-panel.png) | ![Setup results and local audio settings](assets/settings.png) |

These screenshots use the browser test host and synthetic examples. Paseo supplies the theme, shortcuts and settings controls.

## Before the first call

Use Paseo desktop or secure web (HTTPS or localhost) with plugins enabled. The manifest requires Paseo 0.20.3 or later. The daemon needs `codex` and `paseo` on its command path, a valid ChatGPT sign-in in Codex and access to the private voice service. Check **Settings → Plugins → GPT Voice → Check setup**. A local login check cannot establish upstream access.

### Public GPT-Live API (optional)

By default the daemon uses the Codex sign-in route above. To use the public GPT-Live API instead, set environment variables for the daemon and restart it: `PASEO_VOICE_API_KEY` for a project API key, `PASEO_VOICE_API_BASE_URL` for the API root (default `https://api.openai.com` when a key is set, without a trailing `/v1`), and `PASEO_VOICE_API_MODEL` (default `gpt-live-1.2`). With only a base URL, the plugin sends no `Authorization` header, because a compatible intermediary adds the key. In this mode **Check setup** and the voice list do not use Codex or a ChatGPT sign-in. When neither variable is set, nothing changes and the Codex route is used. The key is kept on the daemon and never appears in plugin errors or logs.

OpenAI receives live audio, negotiation data, voice instructions (including the selected conversation's title and its agent's provider and model) and bounded conversation context. The selected Paseo conversation stores finalized transcripts, delivery receipts, pins and recovery text. Anyone with access to that conversation can read them. When a call ends, including one that drops, the notes of what was said go to the conversation's agent by default, Brainstorm included. To keep Brainstorm out of them, open **Sharing and history** and turn off **Include Brainstorm in the notes**. For manual sync, turn off **Sync discussion notes on hang-up**. Save changes before starting. Read [Security and privacy](SECURITY.md) before trusting a plugin on a shared daemon.

## Choose how voice works

Hover over a mode or tab to it for a preview. The selected mode stays highlighted. On touch, tap the information icon to compare both modes without switching.

| Mode | A request such as “Compare the itineraries” | Sending from review |
| --- | --- | --- |
| Voice | Voice can ask the agent, pass on answers and start work hands-free. **Sent to Paseo** confirms acceptance. | Available |
| Brainstorm | Stays in the transcript. No new request goes to your agent. By default it joins the notes when the call ends. | Switch modes or end the call first |

**Who answers?** Voice decides. It handles conversation, opinions and brainstorming itself, and hands off to the agent when you ask for work, for something to be checked or looked up, or for an answer it cannot give from what it already has. “What should I look for in a train?” stays with Voice. “Check my reservation” or a short “yes, do that” involves the agent. When it is unclear, Voice should ask you first. The plugin does not second-guess that choice by matching phrases. It sends the request Voice wrote, tells Voice whether Paseo accepted it and speaks the agent's answer.

**Brainstorm.** Choose **Brainstorm** to talk something through without starting work. The plugin sends no request from Brainstorm and never attaches Brainstorm speech to a later request, even after you switch back. Voice itself still remembers what you said there and writes the wording of later requests, so one can repeat a Brainstorm detail in its own words. The plugin tells Voice not to, but cannot check it. Start a new call if that matters. By default it does join the notes when the call ends, so the agent knows what you discussed.

**Keeping something private.** Turn off **Include Brainstorm in the notes** in **Sharing and history**. The plugin then sends nothing you said in Brainstorm unless you select turns yourself. The boundary is the plugin, not the call: Voice heard it, remembers it until the call ends and writes later requests, so a request made after you switch back can repeat a Brainstorm detail in Voice’s own words. For something the agent must never see, use a call that stays in Brainstorm from start to finish. The option is read when the call starts and again when it ends, and Brainstorm is left out unless it is on both times. In Voice mode everything you say can be used as context for a request and in the notes. You can ask Voice to keep something between the two of you, and it will normally not hand it off, but only a call kept in Brainstorm, with that option off, guarantees it. A transcript can trail its speech, so anything that reaches the plugin within a second and a half of leaving Brainstorm is still treated as Brainstorm speech. After that, a request goes out once you have said something new in Voice mode. Voice still processes the audio and the transcript stays in this chat.

The voice service interprets natural speech, and recognition can fail or arrive late. No spoken correction can retract an earlier delivery.

Switching modes leaves accepted work running. Approvals happen only in the Paseo permission card. A spoken “yes” or “approve it” while a permission is pending never grants it and is not sent as a request, and Voice tells you to use the card. Like the rest of what you say in Voice mode, those words can still travel as context with a later request and in the notes. Any other request still goes to the agent and waits in its queue.

**Voice instructions** apply to new calls across all modes and conversations on this host. The built-in prompt holds everything about how Voice behaves: when it hands off to your agent, how it words a request, what it does while the agent works and how it relays the answer. Choose **Show built-in prompt** to read it. Text you add is sent after the built-in prompt and wins where the two differ. Turn on **Replace the built-in prompt**, or choose **Edit built-in prompt**, to use only your own text. The plugin itself adds only facts and the rules it enforces: who the agent is, what history was cut and who each text comes from. Every text it gives Voice names who it is from, **User**, **Voice**, **Agent** or **Paseo**, so Voice can tell your words, its own, the agent's and the plugin's notices apart. The permission and Brainstorm rules are told to Voice when they apply, with the permission alert and the mode switch. These settings leave your agent's instructions and permissions unchanged.

## Try a call

The live view keeps **Mute**, **Interrupt** and **Hang up** in reach. The bars follow playback while Voice speaks and microphone input while you talk. Scroll back to pause following captions. Choose **Jump to live** to catch up.

Open **Voice live · Options** in the sidebar footer or type `/voice` in the bound chat during a call. Here you can choose devices, set large captions, change modes, inspect work and review older turns. Choose **Transcript** to return. Alerts appear in the live view when something needs attention.

1. Choose **Brainstorm** before starting to discuss an idea without sending work. Its transcript stays in the conversation and, by default, joins the notes when the call ends. With **Include Brainstorm in the notes** off, return to **Voice** and explicitly select anything you want to share.
2. In **Voice**, try “Ask the agent to compare the two offers and explain the tradeoffs.” Follow up in your own language. Voice can answer from confirmed context or consult the agent and relay the result. If a request could not be sent, Voice says so and the request is kept under **Review transcript**.
3. Check what changed, what failed or what remains blocked under **Agent activity**. It shows the last observed step, available results, the agent’s public explanation, queue evidence and unresolved approvals. Specific actions such as a file edit appear only when confirmed. Choose one of four **Spoken updates** levels to hear results on request only, or also important events, milestones or individual steps. Voice is given the agent's answers and those spoken steps, not a running status, so asked how the work is going it can only say what the agent has reported so far. This choice lasts for the call. **Watch for review** lasts for the current turn and call. **Open in Paseo** rechecks the request and opens the bound chat. Decide in the native card.
4. **Mute** disables input. **Interrupt** silences the rest of what Voice is saying. **Cancel work** requires a separate target check and confirmation. **Hang up** ends voice and leaves accepted work in Paseo.
5. After a clean hang-up, look under **Previous call** for the transcript. Recovery details, unsent turns and unresolved deliveries appear above **New call** when they need attention. **Accepted** means Paseo acknowledged a message. The execution outcome is separate. In **Review transcript**, open **Search** and select **Unsent** for shortened or missing turns. Search only covers loaded pages. For uncertain delivery, **Check Paseo** first. A resend can repeat work. Review pending requests through the timeline's call card even after restarting the client.

### Hearing the result

**Relay** answers on request, including requested results. **Important** adds failures, approvals and completions. **Milestones** adds agent steps and decisions that need you, once the agent or Paseo has reported them. **Companion** can volunteer individual steps and one relevant next suggestion. These choices affect initiative in speech only. Each new call starts at the level set under **Settings → Voice → Spoken updates**, which is Milestones unless you change it. Use **Concise updates** for shorter reports.

An agent result is handed to Voice only after a pause in which nobody has spoken: the set time must pass without a recognised word from you or a word from Voice, counted no earlier than the moment the result arrives. The time is 2 seconds unless you change **Settings → Voice → Pause before an answer** (2, 3 or 4 seconds). While your words keep arriving the result waits, with no upper limit. A result that arrives while Voice is talking, or while it hands a request to the agent and acknowledges it, waits until Voice has finished. Voice then no longer runs on from its own question into the next answer, or packs several answers into one turn. Permission alerts, review notices and spoken updates follow the same rule. A newer spoken update takes the place of one still waiting without starting the pause again. While the browser blocks playback, all of them are kept until you resume it. The voice service reports your words one to two seconds after you say them and sends no other sign that you are speaking, so a silence longer than about the setting minus one second can let a result start just as you resume. For the same reason the pause after Voice stops starts two seconds late, which gives you as long to start answering Voice as you have between your own words: 4 seconds with the default setting. Choose a longer pause if you often stop to think mid-sentence. The plugin keeps the answer to a live request out of background chat updates for that call and sends it once, with a cue to credit the agent. Spoken timing and phrasing still depend on the voice service. Look under **Agent activity → Last agent reply** for a text excerpt, ask Voice to read the agent’s last reply or check the bound chat for the full source. **Interrupt** silences the rest of what Voice is saying and restarts the pause. The voice service accepts no message that stops Voice, so Voice finishes that turn unheard. A result still waiting follows the usual pause, so it normally plays after that turn.

### What reaches the agent

**During the call** the voice service signals when to involve the bound agent and writes the request. The plugin sends that request at once, together with the recent Voice-mode discussion that the agent has not seen yet (up to 24 turns, 4,500 characters and 1,200 characters per turn), so your own words travel with it. If the signal arrives before the transcript of what you just said, the plugin waits up to 1.5 seconds for it. A request still waiting when the call ends is sent first, followed by the notes. The host owns the queue. While the agent works, Voice gets the spoken updates you chose and the plugin's notices, not a running status. New chat messages follow as background once the agent finishes or waits for a permission.

**When the call ends** Voice queues one attributed set of notes if sync is enabled and you said something that the notes may include. This also happens when the call drops, the window closes or the lease expires. It does not happen when the conversation was archived or the host is not ready. The notes include both speakers and accepted live requests, and tell the agent to treat your statements as your decisions and preferences, to start no work and to reply only “Voice context noted.” That reply is hidden in the chat. The notes can start a provider turn. The discussion budget is 36,000 characters, independent of the live limit. The summary counts omitted and shortened turns. Discarded and unresolved material stays out, and so does Brainstorm when **Include Brainstorm in the notes** is off. The stored transcript remains available separately.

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
- **Connection loss** — the original peer can recover for ten seconds. One slow host reply no longer mutes the microphone; a stall of eight seconds does. A broken data channel or lost call identity ends voice, and the notes so far are still handed over. A replacement needs a click. A healthy silent owner has no idle cutoff. A crashed window loses its lease after 45 seconds. A start or an end that cannot reach the host gives up after 45 and 20 seconds so the next call can begin.
- **A call that went wrong** — run `paseo plugin logs gpt-voice` on the host. It holds one line for each text the plugin gave Voice, each request Voice handed over and its outcome, and why the call closed. The lines carry kinds, sizes and timings, never what was said.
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

To roll back, use the same update command with the previous verified full SHA. Reload the client after updating. A downgrade to the original version 1 reader can restore automatic sync if settings cannot be read. Verify the sync choice before calling and leave Voice disabled if you cannot confirm it. Downgrading cannot retract a delivered message. See the [changelog](CHANGELOG.md#rollback).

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
