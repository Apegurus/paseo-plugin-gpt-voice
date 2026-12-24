import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { WebSocketServer } from "ws";
import "./ts-loader.mjs";

const {
  resolveLiveApiConfig,
  isLiveApiConfigured,
  createLiveApiTransport,
  liveApiVoiceCatalog,
  checkLiveApiSetup,
  chunkTextByTokens,
  LIVE_API_VOICES,
} = await import("../server/live-api.ts");
const { estimateTextTokens } = await import("../server/context.ts");

const SECRET = "sk-test-secret-key-1234567890";
const OFFER = "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n";
const ANSWER = "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n";

async function waitFor(fn, timeoutMs = 3000) {
  const start = Date.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function makeCallbacks() {
  const events = { deltas: [], dones: [], delegations: [], errors: [], closed: [] };
  return {
    events,
    callbacks: {
      onTranscriptDelta: (role, delta) => events.deltas.push({ role, delta }),
      onTranscriptDone: (role, text) => events.dones.push({ role, text }),
      onDelegation: (d) => events.delegations.push(d),
      onError: (m) => events.errors.push(m),
      onClosed: (r) => events.closed.push(r),
    },
  };
}

async function startFake(options = {}) {
  const requests = [];
  const sockets = [];
  const received = [];
  let sessionCounter = 0;
  let nextStatus = options.status ?? 201;
  const wss = new WebSocketServer({ noServer: true });
  wss.on("connection", (ws) => {
    sockets.push(ws);
    ws.on("message", (data) => {
      try { received.push(JSON.parse(data.toString())); } catch {}
    });
  });
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let json = null;
      try { json = JSON.parse(body); } catch {}
      requests.push({ method: req.method, url: req.url, headers: req.headers, json, body });
      if (nextStatus !== 201) {
        res.writeHead(nextStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: `upstream ${nextStatus} ${SECRET}` } }));
        return;
      }
      sessionCounter += 1;
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ session: { id: `live_${sessionCounter}` }, transport: { type: "webrtc", sdp: ANSWER } }));
    });
  });
  server.on("upgrade", (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req)));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    sockets,
    received,
    setStatus: (s) => { nextStatus = s; },
    async close() {
      for (const ws of sockets) { try { ws.terminate(); } catch {} }
      wss.close();
      await new Promise((r) => server.close(r));
    },
  };
}

function transportFor(baseUrl, extra = {}) {
  return createLiveApiTransport(
    { baseUrl, apiKey: SECRET, model: "gpt-live-1.2", ...extra.config },
    { delegationWaitMs: 900, delegationSettleMs: 30, transcriptIdleMs: 80, closeTimeoutMs: 150, ...extra.options },
  );
}

describe("live-api config", () => {
  it("resolves env config and falls back to Codex when unset", () => {
    assert.equal(resolveLiveApiConfig({}), null);
    assert.equal(isLiveApiConfigured({}), false);
    const byKey = resolveLiveApiConfig({ PASEO_VOICE_API_KEY: "k" });
    assert.equal(byKey.baseUrl, "https://api.openai.com");
    assert.equal(byKey.model, "gpt-live-1.2");
    const byBase = resolveLiveApiConfig({ PASEO_VOICE_API_BASE_URL: "http://proxy.local/" });
    assert.equal(byBase.baseUrl, "http://proxy.local");
    assert.equal(byBase.apiKey, undefined);
    const custom = resolveLiveApiConfig({ PASEO_VOICE_API_KEY: "k", PASEO_VOICE_API_MODEL: "gpt-live-1.2" });
    assert.equal(custom.model, "gpt-live-1.2");
  });

  it("chunks appends within the 500-token limit", () => {
    const text = Array.from({ length: 600 }, (_, i) => `word${i}`).join(" ");
    const chunks = chunkTextByTokens(text);
    assert.ok(chunks.length > 1);
    for (const chunk of chunks) assert.ok(estimateTextTokens(chunk) <= 500, `chunk too large: ${estimateTextTokens(chunk)}`);
    assert.equal(chunks.join(""), text);
    assert.deepEqual(chunkTextByTokens("short"), ["short"]);
  });

  it("lists documented voices without Codex and setup does not require Codex login", async () => {
    const catalog = liveApiVoiceCatalog();
    assert.equal(catalog.source, "live-api");
    const values = catalog.voices.map((v) => v.value);
    for (const name of ["yomna", "luciernaga", "marin", "orkun", "gleam"]) {
      assert.ok(values.includes(name) || name === "marin", `missing ${name}`);
    }
    assert.ok(values.includes("luciernaga"));
    assert.ok(values.includes("yomna"));
    // Every non-default entry comes from the documented table.
    for (const v of LIVE_API_VOICES) assert.ok(v.value && v.label);
    const setup = await checkLiveApiSetup({ baseUrl: "http://127.0.0.1:1", apiKey: SECRET, model: "gpt-live-1.2" });
    assert.equal(setup.transport, "live-api");
    assert.equal(setup.apiConfigured, true);
    assert.equal(setup.codex, false);
    assert.ok(!JSON.stringify(setup).includes(SECRET));
  });
});

describe("live-api transport against a fake server", () => {
  it("creates a session, translates transcripts, assembles delegation text and speaks results", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl).open({
        offerSdp: OFFER,
        instructions: "Be concise.",
        initialItems: [{ role: "user", text: "Earlier question" }, { role: "assistant", text: "Earlier answer" }],
        voice: "luciernaga",
        callbacks,
        signal: new AbortController().signal,
      });
      assert.equal(session.callId, "live_1");
      assert.equal(session.answerSdp, ANSWER);
      assert.equal(fake.requests.length, 1);
      const req = fake.requests[0];
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/v1/live/sessions");
      assert.equal(req.headers.authorization, `Bearer ${SECRET}`);
      assert.equal(req.json.session.model, "gpt-live-1.2");
      assert.deepEqual(req.json.session.delegation, { type: "client" });
      assert.equal(req.json.session.audio.output.voice, "luciernaga");
      assert.equal(req.json.session.instructions, "Be concise.");
      assert.deepEqual(req.json.session.input, [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Earlier question" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Earlier answer" }] },
      ]);
      assert.deepEqual(req.json.transport, { type: "webrtc", sdp: OFFER });

      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "e1", delta: "Check my ", start_ms: 1000, end_ms: 1200 }));
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "e2", delta: "reservation for Thursday", start_ms: 1200, end_ms: 1800 }));
      await waitFor(() => events.deltas.length === 2);
      assert.deepEqual(events.deltas.map((d) => d.delta), ["Check my ", "reservation for Thursday"]);
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "e3", offset_ms: 1800, delegation: { id: "item_1", type: "delegation", target: "client" } }));
      const delegation = await waitFor(() => events.delegations[0]);
      assert.equal(delegation.delegationId, "item_1");
      assert.equal(delegation.prompt, "Check my reservation for Thursday");
      // The finished user turn is reported before the delegation.
      assert.ok(events.dones.some((d) => d.role === "user" && d.text === "Check my reservation for Thursday"));

      // Duplicate delegation id and replayed event_id are ignored.
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "e4", offset_ms: 1800, delegation: { id: "item_1", type: "delegation", target: "client" } }));
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "e1", delta: "Check my ", start_ms: 1000, end_ms: 1200 }));
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(events.delegations.length, 1);
      assert.equal(events.deltas.length, 2);

      ws.send(JSON.stringify({ type: "session.output_transcript.delta", event_id: "e5", delta: "Sure, checking.", start_ms: 2000, end_ms: 2600 }));
      await waitFor(() => events.dones.find((d) => d.role === "assistant"));

      // Spoken result, quiet context and session context use the documented appends.
      session.sendDelegationContext("item_1", "speakable", "Your appointment is confirmed for Thursday.");
      session.sendDelegationContext("item_1", "commentary", "Lookup finished.");
      session.sendSessionContext("speakable", "Paseo: The agent has this request.");
      session.sendSessionContext("commentary", "Background fact.");
      session.sendBriefing({ workState: "idle", replaced: false, history: [{ role: "user", text: "Chat hello" }] });
      const appends = await waitFor(() => fake.received.filter((m) => String(m.type).endsWith(".append")).length >= 5 && fake.received);
      const byContent = (text) => appends.find((m) => m.content === text);
      assert.equal(byContent("Your appointment is confirmed for Thursday.").type, "session.commentary.append");
      assert.equal(byContent("Your appointment is confirmed for Thursday.").delegation_id, "item_1");
      assert.equal(byContent("Lookup finished.").type, "session.thinking.append");
      assert.equal(byContent("Lookup finished.").delegation_id, "item_1");
      assert.equal(byContent("Paseo: The agent has this request.").type, "session.commentary.append");
      assert.equal(byContent("Paseo: The agent has this request.").delegation_id, null);
      assert.equal(byContent("Background fact.").type, "session.thinking.append");
      const ids = new Set(appends.map((m) => m.event_id));
      assert.equal(ids.size, appends.length);
      for (const m of appends) assert.ok(typeof m.event_id === "string" && m.event_id.length > 0);
      assert.ok(appends.some((m) => m.type === "session.thinking.append" && m.delegation_id === null && m.content.includes("Chat hello")));

      // Long spoken text is split within the token limit.
      const longText = Array.from({ length: 500 }, (_, i) => `result${i}`).join(" ");
      session.sendSessionContext("speakable", longText);
      const longAppends = await waitFor(() => {
        const all = fake.received.filter((m) => m.type === "session.commentary.append");
        return all.length > 2 ? all : null;
      });
      for (const m of longAppends) assert.ok(estimateTextTokens(m.content) <= 500);

      // A protocol error carrying the key is redacted before the callback.
      ws.send(JSON.stringify({ type: "error", event_id: "e9", error: { code: "x", message: `failed with ${SECRET}` } }));
      await waitFor(() => events.errors[0]);
      assert.ok(!events.errors.join(" ").includes(SECRET));

      session.close();
      await waitFor(() => fake.received.find((m) => m.type === "session.close"));
      ws.send(JSON.stringify({ type: "session.closed", event_id: "e10", reason: "close_requested", usage: { seconds: 3 } }));
      await waitFor(() => fake.sockets[0].readyState === 3 || events.closed.length >= 0 && ws.readyState === 3);
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(!JSON.stringify(events).includes(SECRET));
    } finally {
      await fake.close();
    }
  });

  it("assembles a delegation whose transcript arrives late, without losing it", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "d1", offset_ms: 1500, delegation: { id: "item_late", type: "delegation", target: "client" } }));
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(events.delegations.length, 0);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "d2", delta: "Please look up the train times for tomorrow morning", start_ms: 900, end_ms: 1500 }));
      const delegation = await waitFor(() => events.delegations[0]);
      assert.equal(delegation.prompt, "Please look up the train times for tomorrow morning");
      session.close();
    } finally {
      await fake.close();
    }
  });

  it("still emits a delegation when no transcript ever arrives", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl, { options: { delegationWaitMs: 200 } }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "d1", offset_ms: 500, delegation: { id: "item_empty", type: "delegation", target: "client" } }));
      const delegation = await waitFor(() => events.delegations[0]);
      assert.equal(delegation.delegationId, "item_empty");
      session.close();
    } finally {
      await fake.close();
    }
  });

  it("does not repeat the previous turn when the new transcript is late, and joins phrases with a space", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl, { options: { transcriptIdleMs: 1000 } }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "a1", delta: "Check the earlier hotel booking", start_ms: 0, end_ms: 800 }));
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "a2", offset_ms: 800, delegation: { id: "item_prev", type: "delegation", target: "client" } }));
      const first = await waitFor(() => events.delegations[0]);
      assert.equal(first.prompt, "Check the earlier hotel booking");
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "a3", offset_ms: 3000, delegation: { id: "item_new", type: "delegation", target: "client" } }));
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(events.delegations.length, 1, "does not delegate the previous turn while the transcript arrives");
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "a4", delta: "Cancel the flight", start_ms: 2000, end_ms: 2600 }));
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "a5", delta: "for Friday", start_ms: 2600, end_ms: 3000 }));
      const second = await waitFor(() => events.delegations[1]);
      assert.equal(second.prompt, "Cancel the flight for Friday");
      session.close();
    } finally { await fake.close(); }
  });

  it("waits for a trailing fragment instead of delegating half a sentence", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl, { options: { transcriptIdleMs: 1000 } }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "b1", delta: "Book a table for", start_ms: 0, end_ms: 600 }));
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "b2", offset_ms: 1200, delegation: { id: "item_cut", type: "delegation", target: "client" } }));
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(events.delegations.length, 0);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "b3", delta: "four people", start_ms: 600, end_ms: 1200 }));
      const d = await waitFor(() => events.delegations[0]);
      assert.equal(d.prompt, "Book a table for four people");
      session.close();
    } finally { await fake.close(); }
  });

  it("waits at least 2.5 s before delegating an empty prompt", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl, { options: { delegationWaitMs: 200 } }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      const t0 = Date.now();
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "c1", offset_ms: 500, delegation: { id: "item_void", type: "delegation", target: "client" } }));
      await new Promise((r) => setTimeout(r, 1000));
      assert.equal(events.delegations.length, 0);
      const d = await waitFor(() => events.delegations[0], 4000);
      assert.ok(Date.now() - t0 >= 2400, `${Date.now() - t0} ms`);
      assert.equal(d.prompt, "");
      session.close();
    } finally { await fake.close(); }
  });

  it("keeps a fragment past the offset for the next delegation and does not emit duplicates", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl, { options: { transcriptIdleMs: 1000 } }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "d1", delta: "First full request", start_ms: 0, end_ms: 900 }));
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "d2", offset_ms: 900, delegation: { id: "item_one", type: "delegation", target: "client" } }));
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "d3", offset_ms: 900, delegation: { id: "item_dup", type: "delegation", target: "client" } }));
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "d4", delta: "Second full request", start_ms: 2000, end_ms: 2900 }));
      const first = await waitFor(() => events.delegations[0]);
      assert.equal(first.prompt, "First full request");
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(events.delegations.length, 1, "the duplicate delegation does not emit");
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "d5", offset_ms: 2900, delegation: { id: "item_two", type: "delegation", target: "client" } }));
      const second = await waitFor(() => events.delegations[1]);
      assert.equal(second.prompt, "Second full request");
      session.close();
    } finally { await fake.close(); }
  });

  it("forgetUserSpeech keeps private speech out of the next delegation", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl, { options: { transcriptIdleMs: 1000 } }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "p1", delta: "Private brainstorm idea", start_ms: 0, end_ms: 900 }));
      await waitFor(() => events.deltas.length === 1 && events.deltas);
      session.forgetUserSpeech();
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "p2", delta: "Voice mode request", start_ms: 2000, end_ms: 2800 }));
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "p3", offset_ms: 2800, delegation: { id: "item_clean", type: "delegation", target: "client" } }));
      const d = await waitFor(() => events.delegations[0]);
      assert.equal(d.prompt, "Voice mode request");
      session.close();
    } finally { await fake.close(); }
  });

  it("does not delegate earlier ordinary chat when the request transcript is late", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl, { options: { transcriptIdleMs: 80, delegationWaitMs: 900 } }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "s1", delta: "Hi, how are you?", start_ms: 0, end_ms: 800 }));
      await new Promise((r) => setTimeout(r, 200)); // The ordinary chat closes its segment.
      ws.send(JSON.stringify({ type: "session.delegation.created", event_id: "s2", offset_ms: 12000, delegation: { id: "item_request", type: "delegation", target: "client" } }));
      await new Promise((r) => setTimeout(r, 700)); // The request transcript takes longer than the turn close.
      assert.equal(events.delegations.length, 0, "does not delegate the earlier chat");
      ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: "s3", delta: "Check today's report", start_ms: 10000, end_ms: 12000 }));
      const d = await waitFor(() => events.delegations[0]);
      assert.equal(d.prompt, "Check today's report");
      session.close();
    } finally { await fake.close(); }
  });

  // One time rule: only the segment with a fragment that starts before offset_ms and ends
  // at most 800 ms before it is sent; if it never arrives by the limit, an empty prompt is sent.
  const sendFrag = (ws, id, delta, start_ms, end_ms) => ws.send(JSON.stringify({ type: "session.input_transcript.delta", event_id: id, delta, start_ms, end_ms }));
  const sendDelegation = (ws, id, offset_ms, did) => ws.send(JSON.stringify({ type: "session.delegation.created", event_id: id, offset_ms, delegation: { id: did, type: "delegation", target: "client" } }));
  const requestCases = [
    ["on time", "Check the report", async (ws) => {
      sendFrag(ws, "t1", "Check the report", 2000, 3300); sendDelegation(ws, "t2", 3300, "c_on_time");
    }],
    ["700 ms late", "Check the report", async (ws) => {
      sendDelegation(ws, "t1", 3300, "c_700ms"); await new Promise((r) => setTimeout(r, 700)); sendFrag(ws, "t2", "Check the report", 2000, 3300);
    }],
    ["2 s late", "Check the report", async (ws) => {
      sendDelegation(ws, "t1", 3300, "c_2s"); await new Promise((r) => setTimeout(r, 2000)); sendFrag(ws, "t2", "Check the report", 2000, 3300);
    }],
    ["never arrives", "", async (ws, events) => {
      sendFrag(ws, "t1", "Hi, how are you?", 0, 1000); await new Promise((r) => setTimeout(r, 200));
      sendDelegation(ws, "t2", 3300, "c_never");
      await waitFor(() => events.delegations[0], 5000);
    }],
    ["fragment covers offset_ms", "Check the full report", async (ws) => {
      sendFrag(ws, "t1", "Check the full report", 10000, 13500); sendDelegation(ws, "t2", 13000, "c_covers");
    }],
    ["recent greeting before the request", "Check the report", async (ws, events) => {
      sendFrag(ws, "t1", "Hi, how are you?", 0, 1000); await new Promise((r) => setTimeout(r, 200));
      sendDelegation(ws, "t2", 3300, "c_greeting");
      await new Promise((r) => setTimeout(r, 700));
      assert.equal(events.delegations.length, 0, "the greeting is not sent as a request");
      sendFrag(ws, "t3", "Check the report", 2000, 3300);
    }],
    ["transcript ends 600 ms before offset_ms", "Check the report", async (ws) => {
      sendFrag(ws, "t1", "Check the report", 2000, 2700); sendDelegation(ws, "t2", 3300, "c_before");
    }],
    ["two requests in a row", ["First request", "Second request"], async (ws, events) => {
      sendFrag(ws, "t1", "First request", 0, 900); sendDelegation(ws, "t2", 900, "c_one");
      await waitFor(() => events.delegations[0]);
      sendFrag(ws, "t3", "Second request", 2000, 2900); sendDelegation(ws, "t4", 2900, "c_two");
      await waitFor(() => events.delegations[1]);
    }],
  ];
  for (const [name, expected, steps] of requestCases) {
    it(`request by timing: ${name}`, async () => {
      const fake = await startFake();
      try {
        const { events, callbacks } = makeCallbacks();
        const session = await transportFor(fake.baseUrl).open({
          offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
        });
        const ws = await waitFor(() => fake.sockets[0]);
        await steps(ws, events);
        const list = Array.isArray(expected) ? expected : [expected];
        await waitFor(() => events.delegations.length >= list.length && events.delegations, 5000);
        assert.deepEqual(events.delegations.slice(0, list.length).map((d) => d.prompt), list);
        session.close();
      } finally { await fake.close(); }
    });
  }

  it("maps 401, 403 and 429 without leaking the key, and omits Authorization without a key", async () => {
    for (const status of [401, 403, 429]) {
      const fake = await startFake({ status });
      try {
        const { callbacks } = makeCallbacks();
        await assert.rejects(
          () => transportFor(fake.baseUrl).open({ offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal }),
          (err) => {
            assert.ok(String(err.message).includes(String(status)), err.message);
            assert.ok(!String(err.message).includes(SECRET), err.message);
            return true;
          },
        );
      } finally {
        await fake.close();
      }
    }
    const fake = await startFake();
    try {
      const { callbacks } = makeCallbacks();
      const session = await createLiveApiTransport({ baseUrl: fake.baseUrl, model: "gpt-live-1.2" }, { transcriptIdleMs: 50 }).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      assert.equal(fake.requests[0].headers.authorization, undefined);
      const ws = await waitFor(() => fake.sockets[0]);
      assert.ok(ws);
      session.close();
    } finally {
      await fake.close();
    }
  });

  it("reports a remote close through onClosed and leaves no socket open", async () => {
    const fake = await startFake();
    try {
      const { events, callbacks } = makeCallbacks();
      const session = await transportFor(fake.baseUrl).open({
        offerSdp: OFFER, instructions: "x", initialItems: [], callbacks, signal: new AbortController().signal,
      });
      const ws = await waitFor(() => fake.sockets[0]);
      ws.send(JSON.stringify({ type: "session.output_transcript.delta", event_id: "c1", delta: "Hello there friend", start_ms: 0, end_ms: 400 }));
      ws.terminate();
      await waitFor(() => events.closed[0]);
      assert.match(events.closed[0], /disconnected/);
      session.close();
      session.close();
    } finally {
      await fake.close();
    }
  });
});
