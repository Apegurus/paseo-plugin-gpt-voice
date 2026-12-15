import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
const { voiceCatalog } = await import("../server/auth.ts");
const { createDirectGptLiveTransport } = await import("../server/gpt-live.ts");
const { gptVoiceSettings } = await import("../shared/settings.ts");
const { inspectBrowser, isTalking, SPEECH_HOLD_MS } = await import("../client/web.ts");

test("catalog requests share a refresh, with distinct provenance on account change and sign-out", async () => {
  let id = "A",
    calls = 0;
  const read = voiceCatalog(
    async () => id,
    async () => {
      calls++;
      return { source: "account", voices: [], accountSelected: id };
    },
  );
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(calls, 1);
  assert.equal(a.source, "account");
  assert.equal(b.source, "cached");
  id = "B";
  assert.equal((await read()).accountSelected, "B");
  assert.equal(calls, 2);
  id = undefined;
  assert.equal((await read()).source, "presets");
});
test("migration keeps explicit manual-only choices and rejects invalid stored values", async () => {
  const choices = {
    voice: "spruce",
    autoOpenExplorer: false,
    activeTurnBehavior: "steer",
    customInstructions: "Short",
    recentTokenBudget: 1500,
    syncContextOnHangup: false,
  };
  // An option added later takes its default.
  assert.deepEqual(await gptVoiceSettings.migrate(choices, 1), {
    ...choices,
    syncBrainstormNotes: true,
    customInstructionsMode: "add",
    spokenUpdates: "milestones",
  });
  assert.throws(() => gptVoiceSettings.migrate({ ...choices, syncContextOnHangup: "true" }, 1));
  assert.throws(() => gptVoiceSettings.migrate(choices, 0));
});
test("speech heard at the microphone counts as talking even after the service ended the turn", () => {
  const now = 100000;
  const quiet = { muted: false, level: 0, heardAt: 0, now };
  // The service says the turn is over, but the microphone heard speech a moment ago.
  assert.equal(isTalking({ ...quiet, service: false, level: 2, heardAt: now - 200 }), true);
  assert.equal(isTalking({ ...quiet, service: false, level: 40, heardAt: now }), true);
  // Real silence, once the gap between words has passed.
  assert.equal(isTalking({ ...quiet, service: false, heardAt: now - SPEECH_HOLD_MS }), false);
  assert.equal(isTalking({ ...quiet, service: false, level: 3 }), false);
  // The service hearing speech is enough on its own, and a muted microphone never talks.
  assert.equal(isTalking({ ...quiet, service: true }), true);
  assert.equal(isTalking({ ...quiet, service: true, muted: true, level: 40, heardAt: now }), false);
  // Without service events the meter decides, and without a meter the service does.
  assert.equal(isTalking({ ...quiet, service: undefined, level: 2 }), true);
  assert.equal(isTalking({ ...quiet, service: undefined }), false);
  assert.equal(isTalking({ ...quiet, service: undefined, level: null }), null);
  assert.equal(isTalking({ ...quiet, service: false, level: null }), false);
});
test("setup distinguishes insecure origins from missing media without opening a device", async () => {
  globalThis.isSecureContext = false;
  assert.match(await inspectBrowser(), /HTTPS/);
  globalThis.isSecureContext = true;
  assert.match(await inspectBrowser(), /WebRTC/);
  delete globalThis.isSecureContext;
});
const auth = { getCredentials: async () => ({ accountId: "synthetic", accessToken: "fixture" }) };
const options = () => ({
  offerSdp: "v=0",
  instructions: "demo",
  initialItems: [],
  callbacks: {},
  signal: new AbortController().signal,
});
test("forbidden and invalid SDP surface only sanitized remediation", async () => {
  for (const status of [403, 201]) {
    const transport = createDirectGptLiveTransport(auth, {
      fetchImpl: async () =>
        new Response("private response", { status, headers: { location: "/rtc_sample" } }),
    });
    await assert.rejects(
      transport.open(options()),
      (err) =>
        !err.message.includes("private response") &&
        (status === 403 ? /403/ : /invalid SDP/).test(err.message),
    );
  }
});
test("a silent sideband is probed without speech and fails once on missing pong", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let closed = 0,
    pings = 0,
    socket;
  class Ws extends EventEmitter {
    static OPEN = 1;
    constructor() {
      super();
      socket = this;
      this.readyState = 1;
      queueMicrotask(() => this.emit("open"));
    }
    ping() {
      pings++;
    }
    send() {
      assert.fail("no spoken keepalive");
    }
    terminate() {
      this.emit("close");
    }
  }
  const transport = createDirectGptLiveTransport(auth, {
    WebSocketImpl: Ws,
    fetchImpl: async () => new Response("v=0", { status: 201, headers: { location: "/rtc_sample" } }),
  });
  await transport.open({
    ...options(),
    callbacks: {
      onClosed() {
        closed++;
      },
    },
  });
  t.mock.timers.tick(10000);
  assert.equal(pings, 1);
  socket.emit("pong");
  t.mock.timers.tick(10000);
  assert.equal(pings, 2);
  assert.equal(closed, 0);
  t.mock.timers.tick(10000);
  t.mock.timers.tick(20000);
  assert.equal(closed, 1);
});

test("a heartbeat repairs a lost recovery signal and ownership loss clears the local mute icon", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  const { VoiceClientStore } = await import("../client/voice-store.ts");
  let onMedia,
    lose,
    closed = false,
    degraded = false,
    lostReply = false;
  const peer = {
    offerSdp: "v=0",
    async acceptAnswer() {},
    isMuted: () => true,
    close() {
      closed = true;
    },
  };
  const store = new VoiceClientStore({
    isSupported: () => true,
    createPeer: async (options) => {
      onMedia = options.onMedia;
      return peer;
    },
  });
  const started = { owner: "owner", sessionId: "session", agentId: "agent", answerSdp: "v=0" };
  store.attach({
    subscribe(_def, _input, _handler, options) {
      lose = options.onClosed;
      return { ready: Promise.resolve(), release: async () => {} };
    },
    async rpc(def, input) {
      if (def.name === "voice.control") {
        if (input.degraded === false && !input.renew) {
          lostReply = true;
          throw Error("lost");
        }
        if (input.degraded !== undefined) degraded = input.degraded;
        return { ...started, receipt: { call: started } };
      }
      return { stopped: true, receipt: { call: started } };
    },
  });
  await store.startForAgent(
    "agent",
    async () => started,
    async () => ({ stopped: true }),
  );
  onMedia({ reconnectUntil: Date.now() + 10000 });
  onMedia({});
  assert.equal(lostReply, true);
  assert.equal(degraded, true);
  // Let the first renewal finish and clear its slow-response timer before advancing time.
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(10000);
  assert.equal(degraded, false);
  lose();
  assert.equal(closed, true);
  assert.equal(store.getSnapshot().muted, false);
  assert.equal(store.getSnapshot().replacement.muted, true);
  store.dispose();
});

test("a late call refresh cannot replace a newer reviewed summary or cross calls", async () => {
  const { VoiceClientStore } = await import("../client/voice-store.ts");
  const store = new VoiceClientStore({ isSupported: () => true });
  const ref = { agentId: "agent_test_1", sessionId: "vs_old" };
  const live = { call: ref, revision: 1 };
  const closed = { call: { ...ref, ended: "2026-12-12T12:00:00Z" }, revision: 1 };
  const next = { ...closed, revision: 2 };
  const last = () => store.getSnapshot().receipt;
  store.setRemoteSession({ ...ref, receipt: live });
  store.updateLastCall(next);
  assert.equal(last(), live);
  store.setRemoteSession(null);
  await store.refreshInterrupted(ref, Promise.resolve({ receipt: closed }));
  assert.equal(last(), closed, "a terminal receipt may finalize a live revision");
  const pending = store.refreshInterrupted(ref, Promise.resolve({ receipt: closed }));
  store.updateLastCall(next);
  await pending;
  assert.equal(last(), next);
  for (const stale of [
    live,
    { ...next },
    { ...next, revision: 3, call: { ...ref, agentId: "other" } },
    { ...next, revision: 3, call: { ...ref, sessionId: "other" } },
  ]) {
    store.updateLastCall(stale);
    assert.equal(last(), next);
  }
  store.dispose();
});
