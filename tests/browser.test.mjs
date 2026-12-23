import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { chromium } from "playwright";
import esbuild from "esbuild";
import { boot, bundle, root } from "./bundles.mjs";

const dir = process.env.VOICE_PRODUCTION_TREE || root;
function browserPath() {
  if (process.env.VOICE_CHROMIUM) return process.env.VOICE_CHROMIUM;
  if (process.env.CI) return;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (!existsSync(cache)) return;
  return readdirSync(cache)
    .filter((d) => d.startsWith("chromium_headless_shell-"))
    .sort()
    .reverse()
    .map((d) => join(cache, d, "chrome-headless-shell-linux64/chrome-headless-shell"))
    .find(existsSync);
}
test("real server entry isolates observers, validates contracts, rejects invalid settings and releases hooks", async () => {
  const b = await boot(dir);
  const start = { agentId: "agent_test_1", offerSdp: "v=0", protocol: 3 };
  await assert.rejects(b.rpc("voice.start", { ...start, protocol: 1 }));
  await assert.rejects(b.rpc("voice.start", { ...start, protocol: 2 }));
  const { sessionId, owner } = await b.rpc("voice.start", start);
  const ref = { agentId: start.agentId, sessionId };
  b.transport.getCallbacks().onTranscriptDone("user", "owner only");
  const observer = await b.rpc("voice.status", {});
  assert.equal(observer.activeSession.recentTranscript.length, 0);
  assert.ok(!JSON.stringify(observer).includes(owner));
  for (const name of ["voice.stop", "voice.control", "voice.cancel-work", "voice.history"])
    await assert.rejects(b.rpc(name, { ...ref, owner: "wrong" }));
  b.invalidate();
  await assert.rejects(b.rpc("voice.start", start));
  assert.equal(b.host.sentMessages.length, 0);
  b.stop();
  assert.equal(b.hooks.size, 0);
});

function rejectFirst() {
  let first = true;
  return {
    send() {
      if (first) {
        first = false;
        throw Error("sendAgentMessage rejected");
      }
    },
  };
}

async function browserFixture(t, hasTouch = false, options = {}) {
  const b = await boot(dir, options);
  const browser = await chromium.launch({
    executablePath: browserPath(),
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  });
  t.after(async () => {
    b.stop();
    await browser.close();
  });
  const page = await browser.newPage({ hasTouch, viewport: { width: 390, height: 840 } });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(msg.text().slice(0, 200));
  });
  const subscriptions = new Map();
  await page.exposeFunction("bridge", b.rpc);
  await page.exposeFunction("observe", (input, id) => {
    const ac = new AbortController();
    subscriptions.set(id, ac);
    b.subscribe(
      input,
      (e) => page.evaluate(([k, event]) => window.emit(k, event), [id, e]).catch(() => {}),
      ac.signal,
    );
  });
  await page.exposeFunction("release", (id) => {
    subscriptions.get(id)?.abort();
    subscriptions.delete(id);
  });
  await page.route("**/*", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<style>body{margin:0;background:#142637;color:#eef5fb}#root{display:flex;height:100dvh;flex-direction:column}</style><div id="root"></div>',
    }),
  );
  await page.goto("https://voice.test/");
  await page.evaluate(() => {
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    window.mics = [];
    navigator.mediaDevices.getUserMedia = async (opts) => {
      if (window.deny) throw new DOMException("Denied", "NotAllowedError");
      const s = await gum(opts);
      window.mics.push(...s.getTracks());
      return s;
    };
    window.RTCPeerConnection = class extends EventTarget {
      constructor() {
        super();
        window.pc = this;
        this.connectionState = "new";
        this.iceGatheringState = "complete";
      }
      addTrack(t) {
        this.mic = t;
        return {
          replaceTrack: async (next) => {
            this.mic = next;
          },
        };
      }
      createDataChannel() {
        return (this.channel = {
          readyState: "open",
          send: (v) => (window.packet = JSON.parse(v)),
          close() {},
        });
      }
      async createOffer() {
        return { sdp: "v=0 fake", type: "offer" };
      }
      async setLocalDescription(d) {
        this.localDescription = d;
      }
      async setRemoteDescription() {
        this.state("connected");
        const track = this.mic.clone();
        window.speaker = track;
        this.ontrack({ streams: [new MediaStream([track])], track });
      }
      state(s) {
        this.connectionState = s;
        this.onconnectionstatechange?.();
      }
      close() {
        this.state("closed");
      }
    };
    let block = true;
    HTMLMediaElement.prototype.play = async () => {
      if (block) {
        block = false;
        throw new Error("blocked");
      }
    };
  });
  const harness = await esbuild.build({
    entryPoints: [join(root, "tests/browser-host.jsx")],
    write: false,
    bundle: true,
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  await page.addScriptTag({ content: harness.outputFiles[0].text });
  const registered = await page.evaluate((source) => window.install(source), await bundle("client", dir));
  assert.equal(registered.filter((k) => k.startsWith("addKeybinding:")).length, 4);
  const render = (id) => page.evaluate((id) => window.render(id), id);
  const button = (label) => page.getByRole("button", { name: label, exact: true });
  const click = (label) => button(label).click();
  const screen = async (name) => {
    if (process.env.VOICE_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.VOICE_SCREENSHOTS, name + ".png") });
  };
  return { page, render, click, button, screen, b, errors };
}

test("Chromium runs the client and server entries with synthetic audio and fake signaling", async (t) => {
  const { page, render, click, button, screen, b, errors } = await browserFixture(t);
  await render("addSettingsScreen:gpt-voice");
  await click("Check setup");
  await page.getByText("Codex CLI found.").waitFor();
  await click("Audio on this device");
  await button("Microphone").waitFor();
  await page.getByText("GPT Voice", { exact: true }).click();
  await screen("settings");
  await click("Test mic");
  await page.getByText(/Testing input/).waitFor();
  await click("Test playback");
  await render("addWorkspacePanel:voice");
  await page.waitForFunction(() => window.mics.length && window.mics.every((t) => t.readyState === "ended"));
  await page.evaluate(() => (window.deny = true));
  await click("Start voice");
  await page.getByText(/Allow microphone access in your browser/).waitFor();
  assert.equal(b.transport.getOpenCalls(), 0);
  await page.evaluate(() => {
    window.deny = false;
    localStorage.setItem("gpt-voice.devices.v1", JSON.stringify({ speaker: "removed" }));
    HTMLMediaElement.prototype.setSinkId = async (id) => {
      if (id === "removed" && !window.replugged) throw Error("Device not present");
      window.selectedOutput = id;
    };
  });
  await click("Start voice");
  await page.getByText(/Saved speaker unavailable/).waitFor();
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem("gpt-voice.devices.v1")).speaker),
    "removed",
  );
  await click("Resume audio");
  await button("Resume audio").waitFor({ state: "hidden" });
  await page.evaluate(() => window.action("mute-voice"));
  await button("Unmute").waitFor();
  await page.evaluate(() => window.slash());
  await click("Devices");
  await click("Microphone");
  await page.getByText("Updated this call.").waitFor();
  assert.equal(await page.evaluate(() => window.mics.at(-2).readyState), "ended");
  await click("Devices");
  await page.getByRole("progressbar", { name: "Output" }).waitFor();
  await click("Transcript");
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), false);
  assert.equal(await page.evaluate(() => window.speaker.enabled), true);
  await page.evaluate(() => window.action("interrupt-voice"));
  assert.equal(await page.evaluate(() => window.speaker.enabled), false);
  // The service answers a message it does not know with an error.
  assert.equal(await page.evaluate(() => window.packet), undefined);
  await page.evaluate(() => window.pc.state("disconnected"));
  const connection = page.getByText(/^Reconnecting · /);
  await connection.waitFor();
  const status = page.locator('[aria-live="polite"]').filter({ hasText: "Voice · Reconnecting" });
  await status.waitFor();
  const previous = await connection.innerText();
  await page.getByText(previous, { exact: true }).waitFor({ state: "hidden" });
  assert.equal(await status.innerText(), "Voice · Reconnecting");
  await page
    .locator('[role="progressbar"][aria-valuetext="Unavailable"]:visible:not([aria-valuenow])')
    .waitFor();
  await page.getByText("Audio levels unavailable", { exact: true }).waitFor();
  await page
    .getByText(/Reconnecting/)
    .first()
    .waitFor();
  await page.evaluate(() => window.pc.state("connected"));
  await page
    .getByText(/Reconnecting/)
    .first()
    .waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), false);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page
    .getByText(/Reconnecting/)
    .first()
    .waitFor({ state: "hidden" });
  await click("Unmute");
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), true);
  const cb = b.transport.getCallbacks();
  cb.onTranscriptDone("user", "Start with the call recovery tests.");
  cb.onTranscriptDone("assistant", "I’ll check how the call behaves when audio is blocked.");
  await page.getByText("Start with the call recovery tests.").first().waitFor();
  await b.host.update({
    title: "Voice recovery",
    status: "running",
    activeTurn: { turnId: "w", startedAt: new Date(Date.now() - 12000).toISOString() },
  });
  b.host.event({
    type: "timeline",
    turnId: "w",
    item: {
      type: "tool_call",
      callId: "e",
      status: "completed",
      name: "edit",
      detail: { type: "edit", filePath: "client/audio.tsx" },
      error: null,
    },
  });
  b.host.event({
    type: "timeline",
    turnId: "w",
    item: {
      type: "todo",
      items: [{ text: "Testing microphone recovery", status: "in_progress", completed: false }],
    },
  });
  await page.evaluate(() => window.action("show-work"));
  await page.getByText("Testing microphone recovery").waitFor();
  await click("Call options");
  await button("Devices").waitFor();
  await page.evaluate(() => window.action("show-work"));
  await click("Watch for review");
  await button("Clear watch").waitFor();
  await click("Cancel work");
  await click("Keep running");
  await click("Transcript");
  await b.host.update({
    pendingPermissions: [{ id: "perm1", title: "Run checks", name: "shell", kind: "tool" }],
  });
  await click("Approval needed · See details");
  await click("Open in Paseo");
  assert.equal(await page.evaluate(() => window.destination), "agent_test_1");
  await b.host.update({ pendingPermissions: [] });
  await button("Open in Paseo").waitFor({ state: "hidden" });
  await click("Call options");
  await click("Large captions");
  await click("Transcript");
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  await page.setViewportSize({ width: 320, height: 670 });
  assert.ok(
    await page
      .getByRole("progressbar")
      .evaluate(
        (el) =>
          el.children.length === 6 &&
          [...el.children].every((bar) => getComputedStyle(bar).borderWidth === "1px"),
      ),
  );
  await button("Mute").focus();
  await page.keyboard.press("Enter");
  await button("Unmute").waitFor();
  await click("Unmute");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 320));
  for (let i = 1; i <= 27; i++)
    cb.onTranscriptDone("user", "Test turn " + i + " for scrolling on a narrow panel.");
  await page.getByText(/Test turn 27/).waitFor();
  await page.getByText(/Test turn 27/).hover();
  await page.mouse.wheel(0, -510);
  await button("Jump to live").waitFor();
  const transcript = page.getByLabel("Live transcript");
  const prior = await transcript.innerText();
  const priorScroll = await transcript.evaluate((el) => el.scrollTop);
  await b.host.update({
    pendingPermissions: [{ id: "perm2", title: "Run tests", name: "shell", kind: "tool" }],
  });
  await click("Approval needed · See details");
  await b.host.update({ pendingPermissions: [] });
  await click("Transcript");
  await button("Jump to live").waitFor();
  assert.equal(await transcript.evaluate((el) => el.scrollTop), priorScroll);
  cb.onTranscriptDone("user", "One more turn while reading earlier messages.");
  cb.onTranscriptDelta("assistant", "The audio device ");
  assert.equal(await transcript.innerText(), prior);
  await click("Jump to live");
  await page.getByText("The audio device", { exact: true }).waitFor();
  cb.onTranscriptDone("assistant", "The audio device reconnected.");
  await page.emulateMedia({ forcedColors: "none" });
  await page.setViewportSize({ width: 720, height: 920 });
  await page.evaluate(() => window.slash());
  await click("Review transcript");
  await button("Actions for turn 1").click();
  await button("Bookmark").first().click();
  await button("Unbookmark").first().waitFor();
  await click("Search");
  await click("Bookmarks");
  await button("Use quote").first().click();
  assert.ok((await page.getByLabel("Instruction text").inputValue()).length > 0);
  assert.equal(b.host.runCalls.length, 0);
  await click("Call options");
  await click("Open chat");
  assert.equal(await page.evaluate(() => window.destination), "agent_test_1");
  await page.evaluate(() => window.action("toggle-voice"));
  await page
    .getByText(/Paseo accepted/)
    .first()
    .waitFor();
  assert.equal(b.host.sentMessages.length, 1);
  assert.ok(await page.evaluate(() => window.mics.every((t) => t.readyState === "ended")));
  await render("addSidebarFooterItem:voice-live");
  await page.getByText("Last voice call").click();
  await click("Review transcript");
  await button("Actions for turn 1").click();
  await button("Pin decision").first().click();
  await button("Unpin decision").first().waitFor();
  await button("Unpin decision").first().click();
  await button("Unpin decision").first().waitFor({ state: "hidden" });
  await render("addComposerPillItem:gpt-voice-pill");
  await page.getByText("Voice", { exact: true }).click();
  await button("Start voice").waitFor();
  await page.evaluate(() => {
    window.replugged = true;
  });
  await click("Start voice");
  await button("Hang up").waitFor();
  assert.equal(await page.evaluate(() => window.selectedOutput), "removed");
  await page.getByText(/Saved speaker unavailable/).waitFor({ state: "hidden" });
  await page.evaluate(() => window.render("voice-home", { agentId: "second", workspaceId: "wks_test_1" }));
  await click("Switch voice here");
  await click("Keep current call");
  await click("Switch voice here");
  await click("End call and review");
  await click("Keep notes there and continue");
  await click("Start voice");
  await button("Hang up").waitFor();
  await page.getByText(/Test turn 27/).waitFor({ state: "hidden" });
  assert.equal((await b.rpc("voice.status", {})).activeSession.agentId, "second");
  assert.equal(b.second.runCalls.length, 0);
  await page.evaluate(() => window.pc.mic.onended());
  await page.getByText(/Microphone removed/).waitFor();
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), false);
  await click("Choose microphone");
  await click("Retry default microphone");
  await page.getByText(/Microphone removed/).waitFor({ state: "hidden" });
  await button("Unmute").waitFor();
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), false);
  await page.evaluate(() => window.pc.channel.onclose());
  await page.getByText("Call interrupted", { exact: true }).first().waitFor();
  await button("Start replacement call").waitFor();
  assert.ok(await page.evaluate(() => window.mics.every((t) => t.readyState === "ended")));
  await click("Start replacement call");
  await button("Unmute").waitFor();
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), false);
  const interrupted = b.transport.getCallbacks();
  interrupted.onTranscriptDelta("user", "unfinished thought");
  interrupted.onClosed();
  await button("Start replacement call").waitFor();
  assert.ok(await page.evaluate(() => window.mics.every((t) => t.readyState === "ended")));
  await page
    .getByText(/Last caption incomplete/)
    .first()
    .waitFor();
  assert.equal(b.second.runCalls.length, 0);
  assert.equal(b.second.sentMessages.length, 0);
  await click("Start replacement call");
  await button("Unmute").waitFor();
  assert.equal(await page.evaluate(() => window.pc.mic.enabled), false);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.ok(await page.evaluate(() => window.mics.every((t) => t.readyState === "ended")));
  assert.equal(await page.evaluate(() => window.uninstall()), 0);
  assert.deepEqual(errors, []);
});

test("live call keeps a two-column transcript and three controls in both panel sizes", async (t) => {
  const { page, render, click, button, screen, b, errors } = await browserFixture(t);
  await page.setViewportSize({ width: 360, height: 620 });
  await page.evaluate(() => {
    window.light = true;
    localStorage.setItem("gpt-voice.devices.v1", JSON.stringify({ quiet: true }));
    // Known peaks on each audio path, independent of Chromium's fake-device waveform.
    let channel = 0;
    const analyser = AudioContext.prototype.createAnalyser;
    AudioContext.prototype.createAnalyser = function () {
      const node = analyser.call(this);
      const input = channel++ === 0;
      if (input)
        Object.defineProperty(this, "state", { get: () => (window.missing ? "suspended" : "running") });
      node.getByteTimeDomainData = (values) => values.fill(input ? 156 : 128 + window.peak);
      return node;
    };
    window.peak = 0;
    HTMLMediaElement.prototype.play = async function () {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
    };
  });
  const healthy = async (muted = false) => {
    await button(muted ? "Unmute" : "Mute").waitFor();
    assert.deepEqual(await page.getByRole("button").allTextContents(), [
      muted ? "Unmute" : "Mute",
      "Interrupt",
      "Hang up",
    ]);
    const result = await page.evaluate(() => {
      const area = document.querySelector('[aria-label="Live transcript"]').getBoundingClientRect();
      return (
        area.height > innerHeight * 0.62 &&
        document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('[role="button"]')]
          .filter((control) => control.getClientRects().length)
          .every((control) => {
            const rect = control.getBoundingClientRect();
            return (
              rect.top >= area.bottom && rect.bottom <= innerHeight && rect.height >= 44 && rect.width >= 44
            );
          })
      );
    });
    assert.ok(result, "Transcript gets most of the panel and controls stay within reach");
  };
  await render("addWorkspacePanel:voice");
  await click("Start voice");
  await page.getByText("Listening", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.conciseAtStart), true);
  await page.evaluate(() => window.pc.state("unavailable"));
  await page.getByText("Connection status unavailable", { exact: true }).waitFor();
  assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), null);
  await page.evaluate(() => {
    window.missing = true;
    window.pc.state("connected");
  });
  await page.getByText("Mic level unavailable", { exact: true }).waitFor();
  assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuetext"), "Unavailable");
  await page.evaluate(() => (window.missing = false));
  await page.locator('[aria-label="Mic"][aria-valuenow="22"]').waitFor();
  await healthy();
  const cb = b.transport.getCallbacks();
  cb.onTranscriptDelta("user", "How’s our trip planning");
  await page.getByText("You", { exact: true }).waitFor();
  const question = "How’s our trip planning going?";
  const answer = "Your agent found two direct trains to Lisbon. Both arrive before dinner.";
  cb.onTranscriptDone("user", question);
  cb.onTranscriptDone("assistant", answer);
  cb.onTranscriptDone("user", "Which one would you take?");
  cb.onTranscriptDone("assistant", "I’d take the earlier one. You’d have time to explore.");
  cb.onTranscriptDone("user", "Can the agent check the fare?");
  const last = "Your agent says it’s €42 per person, including a seat reservation.";
  cb.onTranscriptDelta("assistant", last);
  await page.getByText(last).waitFor();
  await b.host.update({
    status: "running",
    activeTurn: { turnId: "job", startedAt: new Date().toISOString() },
  });
  await page.evaluate(() => (window.peak = 113));
  await page.getByText("Speaking", { exact: true }).waitFor();
  await page.locator('[aria-label="Playback"][aria-valuenow="88"]').waitFor();
  assert.equal(await page.getByText("Voice", { exact: true }).count(), 3);
  assert.equal(await page.getByText("You", { exact: true }).count(), 3);
  const x = async (text) => (await page.getByText(text).boundingBox()).x;
  assert.equal(await x(question), await x(answer));
  assert.ok((await x(question)) >= 65);
  await healthy();
  await screen("voice-panel");
  const spoken = page.locator('[aria-live="polite"]').filter({ hasText: "Voice · Speaking" });
  await spoken.waitFor();
  const finals = page.getByLabel("Live transcript").locator('[aria-live="polite"]');
  assert.match(await finals.innerText(), /How’s our trip planning/);
  assert.ok(!(await finals.innerText()).includes(last));
  for (const peak of [0, 113, 0, 113]) {
    await page.evaluate((peak) => (window.peak = peak), peak);
    await page.getByText(peak ? "Speaking" : "Listening", { exact: true }).waitFor();
    assert.equal(await spoken.count(), 1, "a short pause must not change the live announcement");
  }
  await page.evaluate(() => {
    window.light = false;
  });
  await page.setViewportSize({ width: 320, height: 430 });
  await render("addComposerPillItem:gpt-voice-pill");
  await page.getByText("Voice live", { exact: true }).click();
  await page.getByText(last).waitFor();
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Live transcript"]')?.clientHeight > 280,
  );
  await healthy();
  await screen("voice-compact");
  await click("Interrupt speech");
  assert.equal(await page.evaluate(() => window.speaker.enabled), false);
  assert.equal(await page.evaluate(() => window.packet), undefined);
  assert.equal((await b.rpc("voice.status", {})).activeSession.agentId, "agent_test_1");
  await page.evaluate(() => (window.peak = 0));
  await click("Mute");
  await page.getByText("Muted", { exact: true }).waitFor();
  await page.locator('[aria-label="Mic"][aria-valuenow="0"]').waitFor();
  await healthy(true);
  await screen("voice-muted");
  await click("Unmute");
  await render("addSidebarFooterItem:voice-live");
  await page.getByText("Voice live · Options").click();
  await click("Large captions");
  await click("Transcript");
  await page.getByText("Bound to Existing Test Chat").waitFor();
  await page.evaluate(() => (window.multiple = true));
  await render("addWorkspacePanel:voice");
  await page.getByText("Bound to Existing Test Chat").waitFor();
  await page.evaluate(() => (window.multiple = false));
  await render("addWorkspacePanel:voice");
  await page.getByText("Bound to Existing Test Chat").waitFor({ state: "hidden" });
  await page.getByText(last).waitFor();
  assert.equal(await page.getByText(last).evaluate((el) => getComputedStyle(el).fontSize), "21px");
  // The new workspace panel measures its height after the first render.
  // Wait for the compact layout, just as on the composer surface above.
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Live transcript"]')?.clientHeight > 280,
  );
  await healthy();
  cb.onTranscriptDone("assistant", last);
  await page.evaluate(() => window.slash());
  await click("Agent activity");
  await button("Cancel work").waitFor();
  await page.evaluate(() => window.slash());
  await click("Brainstorm");
  await page
    .getByText(/Brainstorm · No requests, notes when the call ends/)
    .first()
    .waitFor();
  await click("Transcript");
  await click("Brainstorm · No requests, notes when the call ends");
  await click("Review transcript");
  await button("Actions for turn 1").click();
  await button("Select").first().click();
  await click("Review selection · 1");
  const draft = page.getByLabel("Instruction text");
  await draft.fill("Keep this draft when I leave Brainstorm");
  assert.ok(await button("Review instruction").isDisabled());
  const review = page.getByLabel("Review", { exact: true });
  const scrollY = await review.evaluate((el) => (el.scrollTop = 180));
  assert.equal(scrollY, 180);
  await click("Call options");
  await click("Voice");
  await page
    .getByText(/Brainstorm · No requests, notes when the call ends/)
    .first()
    .waitFor({ state: "hidden" });
  await click("Transcript");
  await page.evaluate(() => window.slash());
  await click("Decisions");
  await click("Call options");
  await click("Review transcript");
  await page.getByText("Selected turns · 1").waitFor();
  assert.equal(await review.evaluate((el) => el.scrollTop), scrollY);
  assert.equal(await draft.inputValue(), "Keep this draft when I leave Brainstorm");
  await click("Review instruction");
  await page.getByLabel("Outgoing message").fill("An edited preview");
  await click("Call options");
  await click("Review transcript");
  assert.equal(await page.getByLabel("Outgoing message").inputValue(), "An edited preview");
  await click("Back to selection");
  await click("Back to turns");
  await button("Selected").waitFor();
  await click("Call options");
  assert.equal(await button("Draft").count(), 0);
  await click("Transcript");
  const prompt = "Cambia el mensaje de error, por favor";
  // Speech heard right after leaving Brainstorm still counts as private.
  await page.waitForTimeout(1600);
  cb.onDelegation({ delegationId: "direct", prompt });
  cb.onTranscriptDone("user", prompt);
  await page
    .getByText(/Sent to Paseo/)
    .first()
    .waitFor();
  assert.equal(b.host.runCalls.length, 1);
  assert.equal(await button("Unsent requests · Review").count(), 0);
  await click("Hang up");
  await button("Start voice").waitFor();
  assert.ok(await page.evaluate(() => window.mics.every((t) => t.readyState === "ended")));
  await page.evaluate(() => {
    window.conciseAtStart = null;
    return window.action("toggle-voice");
  });
  await button("Hang up").waitFor();
  assert.equal(await page.evaluate(() => window.conciseAtStart), true);
  await page.evaluate(() => window.slash());
  await click("Review transcript");
  await click("Prepare instruction");
  await draft.waitFor();
  assert.equal(await draft.inputValue(), "");
  assert.equal(await button("Selected").count(), 0);
  await click("Hang up");
  await button("Start voice").waitFor();
  assert.equal(await page.evaluate(() => window.uninstall()), 0);
  assert.deepEqual(errors, []);
});

async function checkSurface(page, live = false) {
  const clipped = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('[role="button"],input,textarea')].filter(
      (el) => el.getClientRects().length,
    );
    const bad = visible
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.left < -1 || r.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 2;
      })
      .map((el) => el.getAttribute("aria-label"));
    if (document.documentElement.scrollWidth > innerWidth) bad.push("page");
    return bad;
  });
  assert.deepEqual(clipped, []);
  if (live)
    for (const label of ["Mute", "Interrupt speech", "Hang up"]) {
      const bounds = await page.getByRole("button", { name: label, exact: true }).boundingBox();
      assert.ok(
        bounds && bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height,
        label + " stays visible",
      );
    }
}

test("settings separate device preferences, host edits, conflicts and confirmed resets", async (t) => {
  const { page, render, click, button, screen, errors } = await browserFixture(t);
  await page.setViewportSize({ width: 360, height: 680 });
  await page.evaluate(() => (window.light = true));
  await render("addWorkspacePanel:voice");
  await click("Settings");
  await button("Check setup").waitFor();
  await checkSurface(page);
  await screen("preferences");
  await click("Audio on this device");
  await click("Call start cue");
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem("gpt-voice.devices.v1")).cues),
    true,
  );
  assert.equal(await button("Save changes").count(), 0);
  await click("Audio on this device");
  // The level new calls start at is a setting, next to the speaking voice.
  await click("Voice");
  await page.getByText("Spoken updates", { exact: true }).waitFor();
  await page.getByText("Pause before an answer", { exact: true }).waitFor();
  await click("Voice");
  await click("Sharing and history");
  // Brainstorm notes are their own switch. It is on by default.
  await click("Include Brainstorm in the notes");
  await click("Sync discussion notes on hang-up");
  await click("Recent history");
  await button("Save changes").waitFor();
  await checkSurface(page);
  await screen("sharing");
  await click("Save changes");
  await button("Save changes").waitFor({ state: "hidden" });
  assert.deepEqual(
    await page.evaluate(() => [
      window.hostSettings.values.syncContextOnHangup,
      window.hostSettings.values.syncBrainstormNotes,
      window.hostSettings.values.recentTokenBudget,
    ]),
    [false, false, 1500],
  );
  await page.setViewportSize({ width: 320, height: 430 });
  await page.evaluate(() => {
    window.base = 17;
    window.light = false;
  });
  await render("addSettingsScreen:gpt-voice");
  await click("Sharing and history");
  await click("Voice instructions");
  const field = page.getByRole("textbox", { name: "Voice instructions" });
  await field.fill("Answer in a few words.");
  await click("Voice instructions");
  await click("Voice instructions");
  assert.equal(await field.inputValue(), "Answer in a few words.");
  await checkSurface(page);
  await page.evaluate(() => {
    window.hostSettings.revision = "3";
    window.render("addSettingsScreen:gpt-voice");
  });
  await button("Reload latest").waitFor();
  assert.equal(await button("Save changes").count(), 0);
  await click("Reload latest");
  assert.equal(await field.inputValue(), "");
  await click("Reset to defaults");
  await click("Keep settings");
  assert.equal(await page.evaluate(() => window.hostSettings.values.syncContextOnHangup), false);
  await click("Reset to defaults");
  await click("Reset settings");
  await button("Reset to defaults").waitFor();
  assert.equal(await page.evaluate(() => window.hostSettings.values.syncContextOnHangup), true);
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem("gpt-voice.devices.v1")).cues),
    true,
  );
  await page.evaluate(() => {
    window.hostSettings.status = "invalid";
    window.hostSettings.error = "Unreadable preferences";
  });
  await render("addSettingsScreen:gpt-voice");
  await page.getByText("Settings unavailable").waitFor();
  await checkSurface(page);
  await click("Reset to defaults");
  await click("Reset settings");
  await button("Check setup").waitFor();
  assert.deepEqual(errors, []);
});

test("secondary screens keep the call controls, protect drafts and return new calls to Transcript", async (t) => {
  const { page, render, click, button, screen, b, errors } = await browserFixture(t);
  await page.evaluate(() => {
    window.light = true;
    HTMLMediaElement.prototype.play = async function () {
      Object.defineProperty(this, "paused", { configurable: true, value: false });
    };
    AudioContext.prototype.createAnalyser = new Proxy(AudioContext.prototype.createAnalyser, {
      apply(target, self, args) {
        const node = Reflect.apply(target, self, args);
        node.getByteTimeDomainData = (values) => values.fill(128);
        return node;
      },
    });
  });
  await page.setViewportSize({ width: 360, height: 620 });
  await render("addWorkspacePanel:voice");
  await button("Start voice").waitFor();
  await checkSurface(page);
  await screen("start");
  await click("Start voice");
  const cb = b.transport.getCallbacks;
  await button("Hang up").waitFor();
  const question = "How should we handle expired links?";
  cb().onTranscriptDone("user", question);
  cb().onTranscriptDone("assistant", "Offer a fresh link on the same screen.");
  cb().onTranscriptDone("user", "Keep the original email address filled in.");
  await b.host.update({
    title: "Sign-in recovery",
    status: "running",
    activeTurn: { turnId: "job", startedAt: new Date(Date.now() - 120000).toISOString() },
  });
  const event = (item) => b.host.event({ type: "timeline", turnId: "job", item });
  event({
    type: "tool_call",
    callId: "change",
    status: "completed",
    name: "edit",
    detail: { type: "edit", filePath: "src/ExpiredLink.tsx" },
    error: null,
  });
  event({
    type: "todo",
    items: [{ text: "Testing the new sign-in link", status: "in_progress", completed: false }],
  });
  await page.evaluate(() => window.slash());
  await button("Agent activity").waitFor();
  await checkSurface(page, true);
  await screen("options");
  await click("Agent activity");
  await page.getByText("Testing the new sign-in link").waitFor();
  await checkSurface(page, true);
  await screen("activity");
  await click("Relay");
  await page
    .getByText(/Hear requested answers/)
    .filter({ visible: true })
    .waitFor();
  await click("Companion");
  await page
    .getByText(/Hear individual steps/)
    .filter({ visible: true })
    .waitFor();
  await click("Milestones");
  await page
    .getByText(/Hear meaningful progress/)
    .filter({ visible: true })
    .waitFor();
  await screen("speech");
  await page.setViewportSize({ width: 320, height: 430 });
  await checkSurface(page, true);
  await click("Call options");
  await click("Devices");
  await button("Test playback").waitFor();
  await checkSurface(page, true);
  await screen("devices");
  await click("Review transcript");
  await button("Actions for turn 1").waitFor();
  assert.equal(await button("Copy").count(), 0);
  await checkSurface(page, true);
  await page.setViewportSize({ width: 360, height: 740 });
  await screen("review");
  await click("Search");
  await page.getByLabel("Search transcript").fill("email");
  assert.equal(await button("Actions for turn 1").count(), 0);
  await button("Actions for turn 3").waitFor();
  await click("Close search");
  await click("Actions for turn 2");
  await click("Pin decision");
  await button("Unpin decision").waitFor();
  await click("Call options");
  await click("Decisions");
  await button("Source and actions for turn 2").waitFor();
  assert.equal(await page.getByText(question, { exact: true }).filter({ visible: true }).count(), 0);
  await screen("decisions");
  await click("Source and actions for turn 2");
  await page.getByText(question, { exact: true }).filter({ visible: true }).waitFor();
  await checkSurface(page, true);
  await click("Review transcript");
  await click("Use quote");
  const field = page.getByLabel("Instruction text");
  assert.equal(await field.inputValue(), "Offer a fresh link on the same screen.");
  await checkSurface(page, true);
  await screen("draft");
  await click("Review instruction");
  await button("Send to Paseo").waitFor();
  await screen("preview");
  await click("Back to selection");
  await click("Back to turns");
  await click("Select");
  await click("Review selected · 1");
  await click("Discard selected");
  await click("Keep");
  assert.equal(await field.inputValue(), "Offer a fresh link on the same screen.");
  await click("Back to turns");
  await click("Selected");
  await click("Continue writing");
  await click("Review instruction");
  assert.equal(b.host.sentMessages.length + b.host.runCalls.length, 0);
  await click("Send to Paseo");
  await page
    .getByText(/Paseo accepted/)
    .first()
    .waitFor();
  assert.equal(b.host.runCalls.length, 1);
  assert.equal(b.host.sentMessages.length, 0);
  await click("Delivery history");
  await page.setViewportSize({ width: 920, height: 730 });
  await checkSurface(page, true);
  await click("Call options");
  await click("Transcript");
  await click("Hang up");
  await button("Start voice").waitFor();
  await page.setViewportSize({ width: 360, height: 690 });
  await checkSurface(page);
  const before = async (labelA, labelB) =>
    (await button(labelA).boundingBox()).y < (await button(labelB).boundingBox()).y;
  assert.ok(await before("Voice", "Review transcript"));
  await page.getByText("Previous call", { exact: true }).waitFor();
  await screen("ended");
  await click("Start voice");
  await button("Hang up").waitFor();
  await page.getByLabel("Live transcript").waitFor();
  await page.evaluate(() => window.action("show-work"));
  await button("Transcript").waitFor();
  await page.evaluate(() => window.pc.channel.onclose());
  await button("Start replacement call").waitFor();
  assert.ok(await before("Review transcript", "Voice"));
  await screen("recovery");
  await click("Start replacement call");
  await button("Hang up").waitFor();
  await page.getByLabel("Live transcript").waitFor();
  await page.evaluate(() => window.render("voice-home", { agentId: "second" }));
  await click("Switch voice here");
  await checkSurface(page, true);
  await screen("switch");
  await click("Keep current call");
  await click("Hang up");
  await button("Start voice").waitFor();
  const item = b.host.appendedItems.find((item) => item.kind === "voice-call");
  await page.evaluate((item) => window.render("addTimelineRenderer:voice-call", { item }), {
    ...item,
    data: { ...item.data, interrupted: false },
  });
  await click("Voice call");
  await button("Actions for turn 1").waitFor();
  await click("Voice call");
  assert.equal(await button("Actions for turn 1").count(), 0);
  assert.deepEqual(errors, []);
});

test("closed call review preserves drafts on collapse and refreshes the matching summary", async (t) => {
  // Brainstorm is kept out of the notes here, so the call ends with an unsent turn.
  const settings = { syncBrainstormNotes: false };
  const { page, render, click, button, screen, b, errors } = await browserFixture(t, false, { settings });
  await page.evaluate((values) => Object.assign(window.hostSettings.values, values), settings);
  await page.setViewportSize({ width: 320, height: 430 });
  await render("addWorkspacePanel:voice");
  await click("Brainstorm");
  await checkSurface(page);
  await page.getByText("Brainstorm notes held for review", { exact: true }).waitFor();
  await screen("start-dark");
  await click("Start voice");
  await click("Resume audio");
  b.transport.getCallbacks().onTranscriptDone("user", "Keep this here until I select it.");
  await page.getByText("Keep this here until I select it.").waitFor();
  await click("Hang up");
  await button("Start voice").waitFor();
  await page.getByText(/1 turn · 1 unsent/).waitFor();
  assert.ok(
    (await button("Review transcript").boundingBox()).y < (await button("Brainstorm").boundingBox()).y,
  );
  await screen("unsent");
  await click("Review transcript");
  await click("Actions for turn 1");
  await click("Select");
  await click("Review selected · 1");
  const input = page.getByLabel("Instruction text");
  await input.fill("Keep the demo local.");
  await click("Back to call summary");
  await click("Review transcript");
  assert.equal(await input.inputValue(), "Keep the demo local.");
  await input.fill("");
  await click("Review notes · 1");
  await button("Send to Paseo").waitFor();
  assert.equal(b.host.sentMessages.length, 0);
  await click("Send to Paseo");
  await page
    .getByText(/Paseo accepted/)
    .filter({ visible: true })
    .waitFor();
  await click("Back to call summary");
  await page
    .getByText(/Paseo accepted/)
    .filter({ visible: true })
    .waitFor();
  assert.equal(b.host.sentMessages.length, 1);
  assert.equal(b.host.runCalls.length, 0);
  await checkSurface(page);
  const item = b.host.appendedItems.findLast((i) => i.kind === "voice-call");
  await page.evaluate((item) => window.render("addTimelineRenderer:voice-call", { item }), item);
  await click("Voice call");
  await click("Prepare instruction");
  await input.fill("Retain my changes");
  await click("Voice call");
  await click("Voice call");
  assert.equal(await input.inputValue(), "Retain my changes");
  assert.deepEqual(errors, []);
});

test("observer shortcuts expire with the other call and setup distinguishes device from host", async (t) => {
  const { page, render, click, button, b, errors } = await browserFixture(t);
  await page.evaluate(() => {
    const rpc = window.bridge;
    window.bridge = (name, input) =>
      name === "voice.check-setup" ? Promise.reject(Error("offline")) : rpc(name, input);
  });
  await render("addSettingsScreen:gpt-voice");
  await click("Check setup");
  await page.getByText("Host", { exact: true }).waitFor();
  await page.getByText("Device", { exact: true }).waitFor();
  await page.getByText(/Setup check unavailable/).waitFor();
  await page.getByText(/Microphone (permission|allowed)/).waitFor();
  const active = await b.rpc("voice.start", { agentId: "agent_test_1", offerSdp: "v=0", protocol: 3 });
  await render("addWorkspacePanel:voice");
  await page.getByText("Voice in another window").waitFor();
  await page.evaluate(() => window.action("show-work"));
  await page.getByText("Voice in another window").waitFor();
  assert.equal(await page.getByRole("progressbar").count(), 0);
  assert.equal(await button("Hang up").count(), 0);
  await b.rpc("voice.stop", { sessionId: active.sessionId, owner: active.owner, agentId: active.agentId });
  await click("Start voice");
  await click("Resume audio");
  await page.getByLabel("Live transcript").waitFor();
  await b.host.update({ status: "running", activeTurn: { turnId: "job" } });
  await page.evaluate(() => window.action("show-work"));
  await click("Watch for review");
  await button("Clear watch").waitFor();
  await click("Cancel work");
  await page.getByText("Watching this turn during this call only.").waitFor();
  await click("Keep running");
  await b.hooks.get("agent.turn.after")({
    agent: { id: "agent_test_1" },
    outcome: { kind: "completed" },
    turnId: "job",
  });
  await button("Cancel work").waitFor({ state: "hidden" });
  await page.getByText("Watching this turn during this call only.").waitFor();
  await click("Clear watch");
  await page.getByText("Watching this turn during this call only.").waitFor({ state: "hidden" });
  await click("Hang up");
  assert.deepEqual(errors, []);
});

test("Steer overrides confirmations, and a failed reload drops confirmations but keeps the instruction", async (t) => {
  const { page, render, click, button, b, errors } = await browserFixture(t, false, rejectFirst());
  await page.evaluate(() => {
    const rpc = window.bridge;
    window.bridge = async (name, input) => {
      if (name === "voice.history" && window.offline) throw Error("offline");
      const result = await rpc(name, input);
      if (name === "voice.history") {
        const op = result.receipt.operations.find((item) => item.status === "rejected");
        if (op)
          window.discardElsewhere = () =>
            rpc("voice.review", {
              ...input,
              revision: result.receipt.revision,
              action: { type: "discard", ids: [], deliveryId: op.id },
            });
      }
      return result;
    };
  });
  await render("addWorkspacePanel:voice");
  await click("Start voice");
  await click("Resume audio");
  const cb = b.transport.getCallbacks();
  cb.onTranscriptDone("user", "A detail to review.");
  await b.host.update({ status: "running", activeTurn: { turnId: "work" } });
  const steer = async () => {
    await page.evaluate(() => window.action("show-work"));
    await click("Steer");
    await page.getByText("Steer active work", { exact: true }).waitFor();
    assert.equal(await button("Confirm discard").count(), 0);
    assert.equal(await button("Send to Paseo").count(), 0);
  };
  const failedReload = async () => {
    await click("Call options");
    await page.evaluate(() => (window.offline = true));
    await click("Review transcript");
    await button("Reload call").waitFor();
    await page.evaluate(() => (window.offline = false));
    await click("Reload call");
    await button("Back to turns").waitFor();
    assert.equal(await button("Confirm discard").count(), 0);
    assert.equal(await button("Send to Paseo").count(), 0);
  };
  await page.evaluate(() => window.slash());
  await click("Review transcript");
  await click("Actions for turn 1");
  await click("Select");
  await click("Review selection · 1");
  await click("Discard selected");
  await button("Confirm discard").waitFor();
  await steer();
  await click("Back to turns");
  await click("Use quote");
  assert.equal(await button("Queue").getAttribute("aria-pressed"), "true");
  await click("Review instruction");
  await button("Send to Paseo").waitFor();
  await steer();
  const field = page.getByLabel("Instruction text");
  assert.equal(await field.inputValue(), "A detail to review.");
  await click("Back to turns");
  await click("Continue writing");
  assert.equal(await button("Queue").getAttribute("aria-pressed"), "true");
  await click("Review instruction");
  await button("Send to Paseo").waitFor();
  await failedReload();
  assert.equal(await field.inputValue(), "A detail to review.");
  await click("Discard selected");
  await button("Confirm discard").waitFor();
  await failedReload();
  await click("Clear selection");
  assert.equal(await button("Discard selected").count(), 0);
  await click("Back to turns");
  await click("Select");
  await click("Review selected · 1");
  await click("Discard selected");
  await button("Confirm discard").waitFor();
  cb.onDelegation({ delegationId: "consume", prompt: "A detail to review." });
  await button("Confirm discard").waitFor({ state: "hidden" });
  assert.equal(await button("Discard selected").count(), 0);
  await field.fill("A new independent instruction");
  await click("Review instruction");
  await button("Send to Paseo").waitFor();
  // A failed send is retained with its source. Resolve it in another view.
  assert.equal(b.host.runCalls.length, 1);
  await click("Back to selection");
  await click("Back to turns");
  await click("Discard unsent request");
  await button("Confirm discard").waitFor();
  await page.evaluate(async () => {
    await window.discardElsewhere();
  });
  await button("Confirm discard").waitFor({ state: "hidden" });
  await button("Discard unsent request").waitFor({ state: "hidden" });
  cb.onTranscriptDone("user", "Run checks");
  await click("Actions for turn 2");
  await click("Select");
  await click("Review selected · 1");
  cb.onDelegation({ delegationId: "direct", prompt: "Run checks" });
  await button("Discard selected").waitFor({ state: "hidden" });
  await click("Back to turns");
  await page
    .getByText(/Paseo accepted/)
    .filter({ visible: true })
    .waitFor();
  assert.equal(b.host.runCalls.length, 2);
  assert.equal(b.host.sentMessages.length, 0);
  await click("Hang up");
  assert.deepEqual(errors, []);
});

// Preserve the hit area, but count the actual drawn indicators. A Chromium
// "auto" outline can still paint even when its computed width is zero.
async function focusRings(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="button"]'))
      .filter((e) => e.getClientRects().length)
      .flatMap((target) =>
        [target, ...target.querySelectorAll("*")].flatMap((el) => {
          const css = getComputedStyle(el);
          return css.outlineStyle === "auto" ||
            (css.outlineStyle !== "none" && parseFloat(css.outlineWidth) > 0)
            ? [[target.getAttribute("aria-label"), target === el ? "outer" : "inner", css.outlineStyle]]
            : [];
        }),
      ),
  );
}

test("mode tips preview without changing delivery, and keyboard focus follows one visible control", async (t) => {
  const { page, render, click, button, screen, b, errors } = await browserFixture(t);
  await page.setViewportSize({ width: 360, height: 650 });
  await page.evaluate(() => {
    window.light = true;
  });
  await render("addWorkspacePanel:voice");
  const isSelected = (label) => button(label).getAttribute("aria-pressed");
  const text = (pattern) => page.getByText(pattern).filter({ visible: true });
  await button("Brainstorm").hover();
  await text(/Brainstorm · Talk it through/).waitFor();
  assert.equal(await isSelected("Voice"), "true");
  assert.equal(await button("Draft").count(), 0);
  assert.equal(
    await button("Voice").evaluate(
      (el) => document.getElementById(el.getAttribute("aria-describedby"))?.textContent,
    ),
    "Speak naturally. Voice can send your requests directly to your agent.",
  );
  await click("Compare modes");
  await text(/What reaches your agent/).waitFor();
  await checkSurface(page);
  await screen("modes");
  assert.equal(b.transport.getOpenCalls(), 0);
  await click("Compare modes");
  await click("Voice");
  await page.mouse.move(0, 0);
  await page.keyboard.press("Tab");
  await text(/Brainstorm · Talk it through/).waitFor();
  assert.equal(await isSelected("Voice"), "true");
  assert.deepEqual(await focusRings(page), [["Brainstorm", "outer", "solid"]]);
  await click("Brainstorm");
  assert.deepEqual(await focusRings(page), []);
  await click("Voice");
  await click("Start voice");
  await click("Resume audio");
  await page.evaluate(() => window.slash());
  await button("Brainstorm").hover();
  await text(/Brainstorm · Talk it through/).waitFor();
  await click("Compare modes");
  await text(/What reaches your agent/).waitFor();
  assert.equal(await isSelected("Voice"), "true");
  await click("Compare modes");
  await click("Agent activity");
  await button("Companion").hover();
  await text(/Companion · Hear/).waitFor();
  assert.equal(await isSelected("Milestones"), "true");
  await click("Important");
  await page.waitForFunction(() => document.querySelector('[aria-label="Important"][aria-pressed="true"]'));
  await click("Milestones");
  await page.waitForFunction(() => document.querySelector('[aria-label="Milestones"][aria-pressed="true"]'));
  await click("Interrupt speech");
  await page.mouse.move(0, 0);
  assert.deepEqual(await focusRings(page), []);
  await page.keyboard.press("Shift+Tab");
  assert.deepEqual(await focusRings(page), [["Mute", "inner", "solid"]]);
  await screen("keyboard");
  // A click after Tab can leave :focus-visible set on the same button.
  await click("Mute");
  await button("Unmute").waitFor();
  assert.deepEqual(await focusRings(page), []);
  await page.keyboard.press("Shift");
  await page.keyboard.press("Control+Shift+C");
  assert.deepEqual(await focusRings(page), []);
  await page.keyboard.press("Enter");
  await button("Mute").waitFor();
  assert.deepEqual(await focusRings(page), [["Mute", "inner", "solid"]]);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift+Tab"); // About spoken updates
  await page.keyboard.press("Shift+Tab"); // Companion
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('[aria-label="Companion"][aria-pressed="true"]'));
  assert.deepEqual(await focusRings(page), [["Companion", "inner", "solid"]]);
  await page.emulateMedia({ forcedColors: "active" });
  await page.keyboard.press("Shift+Tab");
  assert.deepEqual(await focusRings(page), [["Milestones", "inner", "solid"]]);
  await page.emulateMedia({ forcedColors: "none" });
  await click("About spoken updates");
  await page.setViewportSize({ width: 390, height: 900 });
  await text(/For shorter reports/).scrollIntoViewIfNeeded();
  await screen("update-help");
  await click("Hang up");
  await page.getByText("Previous call", { exact: true }).waitFor();
  assert.match(await button("Review transcript").innerText(), /No completed turns/);
  assert.equal(b.host.runCalls.length + b.host.sentMessages.length, 0);
  await click("Settings");
  await click("Voice instructions");
  await text(/Your text is added after it and wins where the two differ/).waitFor();
  // The built-in prompt can be read without editing anything.
  await click("Show built-in prompt");
  await text(/Hand off to the agent whenever the user wants it to act/).waitFor();
  await click("Hide built-in prompt");
  await button("Replace the built-in prompt").scrollIntoViewIfNeeded();
  await screen("instructions");
  // Editing the built-in prompt means replacing it.
  await click("Edit built-in prompt");
  assert.match(
    await page.getByRole("textbox", { name: "Voice instructions" }).inputValue(),
    /Hand off to the agent whenever the user wants it to act/,
  );
  await text(/Your text is used instead of it/).waitFor();
  assert.equal(await page.evaluate(() => window.hostSettings.values.customInstructions), "");
  assert.deepEqual(errors, []);
});

test("the timeline explains why Brainstorm blocks sending while the call is live", async (t) => {
  const { page, render, click, button, b, errors } = await browserFixture(t);
  await page.setViewportSize({ width: 320, height: 430 });
  await render("addWorkspacePanel:voice");
  await click("Brainstorm");
  await click("Start voice");
  await click("Resume audio");
  b.transport.getCallbacks().onTranscriptDone("user", "A thought to save.");
  await page.getByText("A thought to save.").waitFor();
  const item = b.host.appendedItems.findLast((i) => i.kind === "voice-call");
  await page.evaluate((item) => window.render("addTimelineRenderer:voice-call", { item }), item);
  await button("Voice call").waitFor();
  await page.keyboard.press("Tab");
  assert.deepEqual(await focusRings(page), [["Voice call", "outer", "solid"]]);
  // The host may give a timeline entry its full width with no outside padding.
  assert.ok(
    await button("Voice call").evaluate((el) => {
      const style = getComputedStyle(el);
      const edge = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const box = el.getBoundingClientRect();
      return box.left >= edge && box.right + edge <= innerWidth;
    }),
  );
  await page.keyboard.press("Enter");
  await click("Prepare instruction");
  await page.getByText(/Brainstorm blocks sending/).waitFor();
  await page.getByLabel("Instruction text").fill("Run tests");
  assert.ok(await button("Review instruction").isDisabled());
  assert.equal(b.host.runCalls.length + b.host.sentMessages.length, 0);
  assert.deepEqual(errors, []);
});

test("touch users can compare modes before starting, then recover a rejected request", async (t) => {
  const { page, render, button, screen, b, errors } = await browserFixture(t, true, rejectFirst());
  await page.setViewportSize({ width: 320, height: 430 });
  await page.evaluate(() => {
    window.base = 17;
  });
  await render("addWorkspacePanel:voice");
  const tap = (label) => button(label).tap();
  await tap("Compare modes");
  await page.getByText("What reaches your agent?").waitFor();
  assert.equal(await button("Voice").getAttribute("aria-pressed"), "true");
  assert.equal(b.transport.getOpenCalls(), 0);
  assert.deepEqual(await focusRings(page), []);
  await checkSurface(page);
  await tap("Compare modes");
  assert.equal(await button("Draft").count(), 0);
  await tap("Start voice");
  await tap("Resume audio");
  const cb = b.transport.getCallbacks();
  cb.onTranscriptDone("user", "Run tests");
  cb.onDelegation({ delegationId: "d", prompt: "Run tests" });
  await button("Unsent requests · Review").waitFor();
  await tap("Hang up");
  await button("Start voice").waitFor();
  await page.getByText("1 unsent request", { exact: true }).waitFor();
  assert.ok((await button("Review transcript").boundingBox()).y < (await button("Voice").boundingBox()).y);
  await checkSurface(page);
  await page.setViewportSize({ width: 390, height: 820 });
  await screen("held");
  await tap("Review transcript");
  await page.getByText("Latest delivery · rejected").waitFor();
  await button("Review request").waitFor();
  assert.equal(b.host.runCalls.length + b.host.sentMessages.length, 1);
  assert.deepEqual(errors, []);
});

test("a live selection that rolls off the loaded page survives until it can be checked", async (t) => {
  const { page, render, click, button, b, errors } = await browserFixture(t);
  await render("addWorkspacePanel:voice");
  await click("Start voice");
  await click("Resume audio");
  const cb = b.transport.getCallbacks();
  cb.onTranscriptDone("user", "Important earlier context");
  await page.evaluate(() => window.slash());
  await click("Review transcript");
  await click("Actions for turn 1");
  await click("Select");
  await click("Review selection · 1");
  await click("Call options");
  for (let i = 0; i < 100; i++) cb.onTranscriptDone("assistant", "Note " + i);
  await click("Review transcript");
  await button("Load earlier turns").waitFor();
  assert.ok(await button("Review notes · 1").isDisabled());
  assert.ok(await button("Discard selected").isDisabled());
  await click("Load earlier turns");
  await page.getByText("Important earlier context", { exact: true }).filter({ visible: true }).waitFor();
  await click("Review notes · 1");
  assert.match(await page.getByLabel("Outgoing message").inputValue(), /Important earlier context/);
  assert.equal(b.host.sentMessages.length, 0);
  await click("Hang up");
  assert.deepEqual(errors, []);
});

test("a muted listener gets the pending approval alert without a speech-start event", async (t) => {
  const { render, click, button, page, b, errors } = await browserFixture(t);
  await render("addWorkspacePanel:voice");
  await click("Start voice");
  await button("Resume audio").waitFor();
  // Chromium clones the synthetic mic (including its periodic tone) for output.
  await page.evaluate(() => (window.speaker.enabled = false));
  await click("Mute");
  await button("Unmute").waitFor();
  const notify = () =>
    b.hooks.get("agent.permission.before")({
      agent: { id: "agent_test_1" },
      request: { id: "p", name: "shell" },
    });
  await notify();
  await notify();
  await new Promise((resolve) => setTimeout(resolve, 650));
  assert.equal(b.transport.sessionContexts.filter((c) => c.channel === "speakable").length, 0);
  await click("Resume audio");
  await new Promise((resolve) => setTimeout(resolve, 1850));
  const alerts = b.transport.sessionContexts.filter((c) => c.channel === "speakable");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /^Paseo: The agent is waiting for a permission\./);
  assert.equal(b.host.runCalls.length, 0);
  await click("Hang up");
  assert.deepEqual(errors, []);
});

test("no wording pauses handoffs, and the agent's answer is shown only to the owner", async (t) => {
  const { render, click, button, page, b, errors, screen } = await browserFixture(t);
  await page.setViewportSize({ width: 360, height: 620 });
  await render("addWorkspacePanel:voice");
  await click("Start voice");
  await button("Hang up").waitFor();
  const cb = b.transport.getCallbacks();
  cb.onTranscriptDone("user", "No le digas nada a Ana todavía, pero pedile al agente el horario.");
  cb.onDelegation({ delegationId: "schedule", prompt: "Revisá el horario de trenes." });
  await page.getByText(/pedile al agente el horario/).first().waitFor();
  assert.equal(await page.getByText(/Handoffs paused/).count(), 0);
  await checkSurface(page);
  await screen("request");
  await page.evaluate(() => window.slash());
  await click("Agent activity");
  await page.getByText("Last agent reply", { exact: true }).waitFor();
  assert.equal(b.host.runCalls.length, 1);
  assert.match(b.host.runCalls[0].text, /Requested task:\nRevisá el horario de trenes\.$/);
  const observer = await b.rpc("voice.status", {});
  assert.equal(observer.activeSession.lastAgentReply, undefined);
  await checkSurface(page, true);
  await click("Hang up");
  assert.deepEqual(errors, []);
});
