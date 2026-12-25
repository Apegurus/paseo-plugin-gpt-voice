import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import https from "node:https";
import WebSocket from "ws";
import "./ts-loader.mjs";
const { createDirectGptLiveTransport } = await import("../server/gpt-live.ts");

const auth = { getCredentials: async () => ({ accountId: "synthetic", accessToken: "fixture" }) };
const openOptions = (signal = new AbortController().signal) => ({
  offerSdp: "v=0",
  instructions: "demo",
  initialItems: [],
  callbacks: {},
  signal,
});

const PROXY_ENV_KEYS = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"];

async function withCleanProxyEnv(run) {
  const saved = new Map(PROXY_ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of PROXY_ENV_KEYS) delete process.env[key];
  try {
    await run();
  } finally {
    for (const key of PROXY_ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function startSilentProxy() {
  const sockets = new Set();
  const requests = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.on("data", (chunk) => requests.push(chunk.toString()));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    requests,
    liveSocketCount: () => [...sockets].filter((socket) => !socket.destroyed).length,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("sideband WebSocket passes a native proxyEnv agent from process.env", async () => {
  await withCleanProxyEnv(async () => {
    process.env.HTTPS_PROXY = "http://127.0.0.1:7897";
    process.env.NO_PROXY = "example.com";
    let seenOptions;
    class FakeWs {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;
      readyState = FakeWs.CONNECTING;
      listeners = new Map();
      constructor(_url, options) {
        seenOptions = options;
      }
      on(event, handler) {
        this.listeners.set(event, [...(this.listeners.get(event) ?? []), handler]);
        return this;
      }
      once(event, handler) {
        return this.on(event, handler);
      }
      off(event, handler) {
        this.listeners.set(
          event,
          (this.listeners.get(event) ?? []).filter((h) => h !== handler),
        );
        return this;
      }
      emit(event, ...args) {
        for (const handler of this.listeners.get(event) ?? []) handler(...args);
      }
      open() {
        this.readyState = FakeWs.OPEN;
        this.emit("open");
      }
      send(_data, cb) {
        if (cb) cb(null);
      }
      close() {
        this.readyState = FakeWs.CLOSED;
        this.emit("close");
      }
      terminate() {
        this.close();
      }
    }
    const instances = [];
    class TrackingWs extends FakeWs {
      constructor(url, options) {
        super(url, options);
        instances.push(this);
      }
    }
    const transport = createDirectGptLiveTransport(auth, {
      WebSocketImpl: TrackingWs,
      fetchImpl: async () =>
        new Response("v=0", { status: 201, headers: { location: "/v1/live/rtc_sample" } }),
    });
    const pending = transport.open(openOptions());
    while (instances.length === 0) await new Promise((resolve) => setImmediate(resolve));
    instances[0].open();
    const session = await pending;
    try {
      assert.ok(seenOptions.agent instanceof https.Agent);
      assert.equal(seenOptions.agent.options.proxyEnv, process.env);
    } finally {
      session.close();
      seenOptions.agent.destroy();
    }
  });
});

test("native proxyEnv honors HTTPS_PROXY and NO_PROXY for sideband CONNECT", async () => {
  await withCleanProxyEnv(async () => {
    const proxy = await startSilentProxy();
    try {
      process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.port}`;
      // Use a reserved .invalid hostname for the NO_PROXY case so bypassing
      // the proxy fails DNS locally instead of reaching a real server.
      process.env.NO_PROXY = "unproxied.invalid";
      const agent = new https.Agent({ proxyEnv: process.env });
      try {
        const bypassSocket = new WebSocket("wss://unproxied.invalid/v1/live/test", {
          agent,
          handshakeTimeout: 1000,
        });
        bypassSocket.on("error", () => {});
        await new Promise((resolve) => bypassSocket.once("close", resolve));
        assert.equal(proxy.requests.length, 0);
      } finally {
        agent.destroy();
      }

      process.env.NO_PROXY = "example.com";
      const proxyAgent = new https.Agent({ proxyEnv: process.env });
      try {
        const proxiedSocket = new WebSocket("wss://api.openai.com/v1/live/test", {
          agent: proxyAgent,
          handshakeTimeout: 300,
        });
        proxiedSocket.on("error", () => {});
        await new Promise((resolve) => proxiedSocket.once("close", resolve));
        assert.match(proxy.requests.join(""), /CONNECT api\.openai\.com:443/);
      } finally {
        proxyAgent.destroy();
      }
    } finally {
      await proxy.close();
    }
  });
});

test("sideband handshake times out against a silent proxy and closes the proxy socket", async () => {
  await withCleanProxyEnv(async () => {
    const proxy = await startSilentProxy();
    try {
      process.env.HTTPS_PROXY = `http://127.0.0.1:${proxy.port}`;
      const agent = new https.Agent({ proxyEnv: process.env });
      const socket = new WebSocket("wss://api.openai.com/v1/live/test", {
        agent,
        handshakeTimeout: 300,
      });
      const error = await new Promise((resolve) => {
        socket.once("error", resolve);
        socket.once("close", () => resolve(null));
      });
      assert.match(String(error?.message), /timed out/i);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(proxy.liveSocketCount(), 0);
      assert.equal(
        Object.values(agent.sockets)
          .flat()
          .filter((s) => !s.destroyed).length,
        0,
      );
      agent.destroy();
    } finally {
      await proxy.close();
    }
  });
});
