import { test } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
const { createDirectGptLiveTransport } = await import("../server/gpt-live.ts");
const { webSocketProxyAgent } = await import("../server/proxy.ts");

const auth = { getCredentials: async () => ({ accountId: "synthetic", accessToken: "fixture" }) };
const openOptions = () => ({
  offerSdp: "v=0",
  instructions: "demo",
  initialItems: [],
  callbacks: {},
  signal: new AbortController().signal,
});

test("sideband proxy agent reads HTTP(S)_PROXY and honors NO_PROXY", () => {
  const target = "wss://api.openai.com/v1/live/rtc_1";
  assert.equal(
    webSocketProxyAgent(target, { HTTPS_PROXY: "http://127.0.0.1:7897" })?.proxy.href,
    "http://127.0.0.1:7897/",
  );
  assert.equal(
    webSocketProxyAgent(target, { https_proxy: "http://127.0.0.1:7897" })?.proxy.href,
    "http://127.0.0.1:7897/",
  );
  // WSS falls back to HTTP_PROXY, like Paseo's own proxy helper.
  assert.equal(
    webSocketProxyAgent(target, { http_proxy: "http://127.0.0.1:7897" })?.proxy.href,
    "http://127.0.0.1:7897/",
  );
  assert.equal(webSocketProxyAgent(target, {}), undefined);
  assert.equal(webSocketProxyAgent(target, { HTTPS_PROXY: "socks5://127.0.0.1:7897" }), undefined);
  assert.equal(webSocketProxyAgent(target, { HTTPS_PROXY: "not a valid url" }), undefined);

  // Host, domain suffix, wildcard and port-aware NO_PROXY rules.
  assert.equal(
    webSocketProxyAgent(target, { HTTPS_PROXY: "http://127.0.0.1:7897", NO_PROXY: "api.openai.com" }),
    undefined,
  );
  assert.equal(
    webSocketProxyAgent(target, { HTTPS_PROXY: "http://127.0.0.1:7897", NO_PROXY: ".openai.com" }),
    undefined,
  );
  assert.equal(
    webSocketProxyAgent(target, { HTTPS_PROXY: "http://127.0.0.1:7897", NO_PROXY: "*" }),
    undefined,
  );
  assert.equal(
    webSocketProxyAgent(target, {
      HTTPS_PROXY: "http://127.0.0.1:7897",
      NO_PROXY: "api.openai.com:8443",
    })?.proxy.href,
    "http://127.0.0.1:7897/",
  );
  assert.equal(
    webSocketProxyAgent("wss://api.openai.com:8443/v1/live/rtc_1", {
      HTTPS_PROXY: "http://127.0.0.1:7897",
      NO_PROXY: "api.openai.com:8443",
    }),
    undefined,
  );
});

test("sideband WebSocket receives the proxy agent and omits it when bypassed", async () => {
  const keys = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  let seenOptions;
  class FakeWs extends EventEmitter {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    readyState = FakeWs.CONNECTING;
    constructor(_url, options) {
      super();
      seenOptions = options;
      queueMicrotask(() => {
        this.readyState = FakeWs.OPEN;
        this.emit("open");
      });
    }
    send(_data, cb) {
      if (cb) cb(null);
    }
    close() {
      this.readyState = FakeWs.CLOSED;
      this.emit("close");
    }
    terminate() {
      this.readyState = FakeWs.CLOSED;
      this.emit("close");
    }
  }
  const transport = createDirectGptLiveTransport(auth, {
    WebSocketImpl: FakeWs,
    fetchImpl: async () => new Response("v=0", { status: 201, headers: { location: "/v1/live/rtc_sample" } }),
  });
  try {
    for (const key of keys) delete process.env[key];
    process.env.HTTPS_PROXY = "http://127.0.0.1:7897";
    const session = await transport.open(openOptions());
    assert.equal(seenOptions.agent?.proxy.href, "http://127.0.0.1:7897/");
    session.close();

    for (const key of keys) delete process.env[key];
    process.env.HTTPS_PROXY = "http://127.0.0.1:7897";
    process.env.NO_PROXY = "api.openai.com";
    seenOptions = undefined;
    const bypassed = await transport.open(openOptions());
    assert.equal(seenOptions.agent, undefined);
    bypassed.close();
  } finally {
    for (const key of keys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
