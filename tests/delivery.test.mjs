import { test } from "node:test";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
const { buildVoiceContextSyncPrompt } = await import("../server/context.ts");

const sample = (n, width = 0) =>
  Array.from({ length: n }, (_, i) => ({
    id: String(i + 1),
    sessionId: "session",
    role: "user",
    text: "note-" + (i + 1) + " 🌐 你好 " + "b".repeat(width),
    observedAt: "now",
  }));
for (const [n, size] of [
  [3, 0],
  [30, 0],
  [80, 220],
  [205, 0],
]) {
  test("receipt exactly matches its message for " + n + " turns", () => {
    const turns = sample(n, size);
    const result = buildVoiceContextSyncPrompt("session", turns);
    const sent = Array.from(result.prompt.matchAll(/- User \(voice\): note-(\d+)/g), (m) => m[1]);
    assert.equal(result.turnCount, sent.length);
    assert.ok(result.prompt.includes(result.preview));
    assert.deepEqual(
      result.included.map((x) => x.id),
      sent,
    );
    assert.equal(result.omitted.length + sent.length, n);
    if (n === 30)
      assert.deepEqual(
        sent,
        turns.slice(6).map((x) => x.id),
      );
  });
}
test("a long turn splits at a safe boundary and the pending suffix is identifiable", () => {
  const text = "a".repeat(1198) + "🎙️".repeat(100);
  const result = buildVoiceContextSyncPrompt("call", [{ ...sample(1)[0], text }]);
  const range = result.included[0];
  assert.ok(range.end < text.length && range.end > 1100);
  assert.ok(result.prompt.includes(text.slice(0, range.end)));
  assert.equal(result.prompt.isWellFormed(), true);
  assert.equal(result.partial, 1);
});

import { createFakePaseo, createFakeTransport } from "./host.mjs";
const { VoiceSessionManager } = await import("../server/session-manager.ts");
const { DEFAULT_GPT_VOICE_SETTINGS } = await import("../shared/settings.ts");
const { Journal } = await import("../server/journal.ts");
const { createCandidate, dispatch } = await import("../server/delivery.ts");

async function setup(options = {}, config = {}, mode = "ordinary") {
  const host = createFakePaseo(options),
    transport = createFakeTransport();
  const manager = new VoiceSessionManager(transport.adapter, config);
  const result = await manager.start(host.api, { agentId: "agent_test_1", offerSdp: "v=0", mode });
  const ref = { agentId: result.agentId, owner: result.owner, sessionId: result.sessionId };
  const cb = transport.getCallbacks();
  return {
    host,
    transport,
    manager,
    ref,
    cb,
    history: () => manager.history(host.api, ref),
    stop: () => manager.stop(ref),
  };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 12));
test("rejected work retains exact attached context and never becomes notes on hang-up", async () => {
  const x = await setup({
    send() {
      throw Error("sendAgentMessage rejected");
    },
  });
  x.cb.onTranscriptDone("user", "Use the blue variant");
  x.cb.onDelegation({ delegationId: "d", prompt: "Update colors" });
  await tick();
  const { receipt } = await x.stop();
  assert.equal(receipt.operations.length, 1);
  assert.equal(receipt.operations[0].status, "rejected");
  assert.match(receipt.operations[0].pendingText, /blue variant/);
  const fresh = new VoiceSessionManager(x.transport.adapter);
  const data = await fresh.history(x.host.api, x.ref);
  assert.equal(data.receipt.drafts, 1);
  assert.match(data.receipt.operations[0].pendingText, /blue variant/);
});
test("unsupported steer falls back once with identical text and message ID", async () => {
  const calls = [];
  const x = await setup(
    {
      send(text, opts) {
        calls.push([text, opts]);
        if (opts.activeTurnBehavior === "steer") throw Error("Steering is not supported");
      },
    },
    { readSettings: async () => ({ ...DEFAULT_GPT_VOICE_SETTINGS, activeTurnBehavior: "steer" }) },
  );
  x.cb.onTranscriptDone("user", "Keep blue");
  x.cb.onDelegation({ delegationId: "d", prompt: "Update colors" });
  x.cb.onDelegation({ delegationId: "d", prompt: "Update colors" });
  await tick();
  await x.stop();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], calls[1][0]);
  assert.equal(calls[0][1].messageId, calls[1][1].messageId);
  assert.match(calls[1][0], /Keep blue/);
});
test("a lost acknowledgement reconciles from the matching projected message, with no replay", async () => {
  let count = 0;
  const x = await setup({
    send(text, { messageId }) {
      count++;
      x.host.rows.push({ seq: 999, item: { type: "user_message", text, clientMessageId: messageId } });
      throw Error("timeout");
    },
  });
  x.cb.onTranscriptDone("user", "Use local time");
  const result = await x.stop();
  assert.equal(count, 1);
  assert.equal(result.receipt.operations[0].status, "accepted");
  assert.equal(result.unsyncedTurns, 0);
});
test("unknown delivery holds its sources and requires an explicit warning acknowledgement", async () => {
  let count = 0;
  const x = await setup({
    send() {
      count++;
      throw Error("socket lost");
    },
  });
  x.cb.onTranscriptDone("user", "Use local time");
  const result = await x.stop();
  const op = result.receipt.operations[0];
  assert.equal(op.status, "unknown");
  const base = { ...x.ref, revision: result.receipt.revision };
  const { preview } = await x.manager.review(x.host.api, {
    ...base,
    action: { type: "preview", ids: [], retryOf: op.id },
  });
  assert.ok(preview.risk);
  await assert.rejects(
    x.manager.review(x.host.api, {
      ...base,
      action: { type: "send", previewId: preview.id, text: preview.text },
    }),
    /repeat/,
  );
  assert.equal(count, 1);
});
test("late acknowledgement and locally held follow-up survive a concurrent close", async () => {
  let release;
  const first = new Promise((ok) => (release = ok));
  const x = await setup({
    send() {
      return first;
    },
  });
  x.cb.onDelegation({ delegationId: "first", prompt: "Run tests" });
  await tick();
  x.cb.onTranscriptDone("user", "Update docs");
  x.cb.onDelegation({ delegationId: "second", prompt: "Update docs" });
  const result = await x.stop();
  assert.equal(result.receipt.drafts, 1);
  assert.equal(result.receipt.uncertain, 1);
  assert.equal(x.host.runCalls.length, 1);
  release();
  await tick();
  const after = await x.history();
  assert.equal(after.receipt.drafts, 1);
  assert.equal(after.receipt.uncertain, 0);
  assert.equal(x.host.runCalls.length, 1);
  assert.equal(x.host.sentMessages.length, 0);
});
test("manual selection after restart excludes delivered turns and commits once", async () => {
  const x = await setup();
  for (const t of sample(205)) x.cb.onTranscriptDone("user", t.text);
  const result = await x.stop();
  assert.equal(result.receipt.pending, 181);
  assert.equal(result.receipt.operations[0].omitted.length, 181);
  const data = await x.manager.history(x.host.api, { ...x.ref, before: 6 });
  assert.equal(data.turns.length, 5);
  const base = { ...x.ref, revision: data.receipt.revision };
  const { preview } = await x.manager.review(x.host.api, {
    ...base,
    action: { type: "preview", ids: [data.turns[1].id] },
  });
  assert.match(preview.text, /note-2 /);
  const send = { ...base, action: { type: "send", previewId: preview.id, text: preview.text } };
  const sent = await x.manager.review(x.host.api, send);
  assert.equal(sent.receipt.pending, 180);
  await x.manager.review(x.host.api, send);
  assert.equal(x.host.sentMessages.length, 2);
});
test("partial text can be sent in pieces and large timeline entries remain readable", async () => {
  const x = await setup();
  const text = "🎙".repeat(22000);
  x.cb.onTranscriptDone("user", text);
  await x.stop();
  const data = await x.history();
  assert.equal(data.turns[0].text, text);
  assert.ok(data.turns[0].offset < 1200);
  assert.ok(x.host.appendedItems.every((i) => Buffer.byteLength(JSON.stringify(i.data)) < 65536));
});
test("a failed journal write blocks dispatch and preserves visible recovery error", async () => {
  const h = createFakePaseo().api.agents.ref("agent_test_1");
  h.timeline.append = async () => {
    throw Error("unavailable");
  };
  let sends = 0;
  h.send = async () => {
    sends++;
  };
  const j = Journal.create(h, "call", "ep_1");
  const candidate = createCandidate(j, "queue", "Run tests");
  await j.save(candidate.delivery);
  await dispatch(j, candidate, async () => true);
  assert.equal(sends, 0);
  assert.ok(j.receipt().unavailable);
});
test("an invalid setting at start or hang-up cannot fall back to automatic send", async () => {
  let valid = true;
  const readSettings = async () => {
    if (!valid) throw Error("settings invalid");
    return DEFAULT_GPT_VOICE_SETTINGS;
  };
  const x = await setup({}, { readSettings });
  x.cb.onTranscriptDone("user", "Do not sync");
  valid = false;
  assert.equal((await x.stop()).contextSynced, false);
  assert.equal(x.host.sentMessages.length, 0);
  await assert.rejects(setup({}, { readSettings }), /settings invalid/);
});

test("lease renewal protects a silent owner, expiration stops without syncing or replay", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const x = await setup({}, { leaseMs: 45000 });
  x.cb.onTranscriptDone("user", "Pending on lost lease");
  for (let i = 0; i < 60; i++) {
    t.mock.timers.tick(10000);
    await x.manager.control({ ...x.ref, renew: true });
  }
  assert.equal(x.transport.getClosedCount(), 0);
  t.mock.timers.tick(45001);
  await new Promise((resolve) => setImmediate(resolve));
  await x.stop();
  assert.equal(x.transport.getClosedCount(), 1);
  assert.equal(x.host.sentMessages.length, 0);
  assert.equal((await x.history()).receipt.pending, 1);
  const next = await x.manager.start(x.host.api, { agentId: x.ref.agentId, offerSdp: "v=0" });
  await assert.rejects(async () => x.manager.control({ ...x.ref, sessionId: next.sessionId, renew: true }));
  x.cb.onDelegation({ delegationId: "z", prompt: "Run stale work" });
  assert.equal(x.host.runCalls.length, 0);
  x.manager.dispose();
});
test("archive, invalidation and disposal preserve notes without delegating", async () => {
  for (const method of ["archive", "invalidate", "dispose"]) {
    const x = await setup();
    x.cb.onTranscriptDone("user", "Unsynced note");
    x.manager[method](x.ref.agentId);
    const closed = await x.stop();
    assert.equal(closed.unsyncedTurns, 1);
    assert.equal(x.host.sentMessages.length, 0);
    assert.equal(x.transport.getClosedCount(), 1);
    assert.equal(closed.receipt.call.interrupted, true);
  }
});
test("unpin leaves the current workspace and any manually opened tab alone", async () => {
  const { VoiceClientStore } = await import("../client/voice-store.ts");
  const store = new VoiceClientStore({ isSupported: () => true });
  const closed = [];
  store.setExplorerBridge({
    open(id) {
      return { tabId: id, wasHidden: true, priorTabIds: id === "manual" ? ["manual"] : [] };
    },
    close(id) {
      closed.push(id);
    },
  });
  for (const id of ["first", "second", "manual"]) store.openInExplorer(id);
  store.unpinExplorer("second");
  store.dispose();
  assert.deepEqual(closed, ["first"]);
});

test("reconciliation after a lost reply checks the queue before any user-approved replay", async () => {
  const x = await setup({
    send() {
      throw Error("transport lost");
    },
  });
  x.cb.onTranscriptDone("user", "Confirm a single receipt");
  const result = await x.stop(),
    op = result.receipt.operations[0];
  const review = async (revision, action) => x.manager.review(x.host.api, { ...x.ref, revision, action });
  const checked = await review(result.receipt.revision, { type: "reconcile", deliveryId: op.id });
  const { preview } = await review(checked.receipt.revision, { type: "preview", ids: [], retryOf: op.id });
  x.host.setQueue([{ id: op.id }]);
  await assert.rejects(
    review(checked.receipt.revision, {
      type: "send",
      text: preview.text,
      previewId: preview.id,
      acceptRisk: true,
    }),
    /changed/,
  );
  assert.equal((await x.history()).receipt.uncertain, 0);
  assert.equal(x.host.sentMessages.length, 1);
});
test("an edited instruction leaves the original source for deliberate disposition", async () => {
  const x = await setup({}, {}, "draft");
  x.cb.onTranscriptDone("user", "Change the example");
  const revision = (await x.history()).receipt.revision;
  const input = { ...x.ref, revision };
  const { preview } = await x.manager.review(x.host.api, {
    ...input,
    action: { type: "preview", request: "Change the example", ids: [x.ref.sessionId + ":1"] },
  });
  await x.manager.review(x.host.api, {
    ...input,
    action: { type: "send", previewId: preview.id, text: "Use a different example" },
  });
  const result = await x.stop();
  assert.equal(result.receipt.pending, 1);
  assert.equal(result.contextSynced, false);
  assert.equal((await x.history()).turns[0].delegated, false);
});
test("a later turn invalidates a preview without leaking its new content", async () => {
  const x = await setup();
  x.cb.onTranscriptDone("user", "original");
  const base = { ...x.ref, revision: (await x.history()).receipt.revision };
  const { preview } = await x.manager.review(x.host.api, {
    ...base,
    action: { type: "preview", ids: [x.ref.sessionId + ":1"] },
  });
  x.cb.onTranscriptDone("user", "other");
  await assert.rejects(
    x.manager.review(x.host.api, {
      ...base,
      action: { type: "send", previewId: preview.id, text: preview.text },
    }),
    /changed/,
  );
  assert.equal(x.host.sentMessages.length, 0);
  x.manager.dispose();
});
