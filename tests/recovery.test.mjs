import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
const { voiceCatalog } = await import("../server/auth.ts");
const { createDirectGptLiveTransport } = await import("../server/gpt-live.ts");
const { gptVoiceSettings } = await import("../shared/settings.ts");
const { inspectBrowser } = await import("../client/web.ts");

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
  assert.deepEqual(await gptVoiceSettings.migrate(choices, 1), choices);
  assert.throws(() => gptVoiceSettings.migrate({ ...choices, syncContextOnHangup: "true" }, 1));
  assert.throws(() => gptVoiceSettings.migrate(choices, 0));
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
