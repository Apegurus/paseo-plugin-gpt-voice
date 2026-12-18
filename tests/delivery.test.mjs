import { test } from "node:test";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
const { composeDelivery } = await import("../server/context.ts");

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
    const result = composeDelivery("session", turns);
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
  const result = composeDelivery("call", [{ ...sample(1)[0], text }]);
  const range = result.included[0];
  assert.ok(range.end < text.length && range.end > 1100);
  assert.ok(result.prompt.includes(text.slice(0, range.end)));
  assert.equal(result.prompt.isWellFormed(), true);
  assert.equal(result.partial, 1);
});

import { createFakePaseo, createFakeTransport } from "./host.mjs";
const { VoiceSessionManager } = await import("../server/session-manager.ts");
const { DEFAULT_GPT_VOICE_SETTINGS } = await import("../shared/settings.ts");
// Tests that are not about timing run without the pause before an answer.
const instant = { ...DEFAULT_GPT_VOICE_SETTINGS, answerDelay: 0 };
const { Journal } = await import("../server/journal.ts");
const { createCandidate, dispatch } = await import("../server/delivery.ts");

async function setup(options = {}, config = {}, mode = "ordinary") {
  const host = createFakePaseo(options),
    transport = createFakeTransport();
  const manager = new VoiceSessionManager(transport.adapter, {
    readSettings: async () => instant,
    ...config,
  });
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
// The option that adds Brainstorm to the end-of-call notes, switched off.
const brainstormPrivate = {
  readSettings: async () => ({ ...instant, syncBrainstormNotes: false }),
};
test("rejected work retains exact attached context and never becomes notes on hang-up", async () => {
  const x = await setup({
    send() {
      throw Error("sendAgentMessage rejected");
    },
  });
  x.cb.onTranscriptDone("user", "Use the blue variant");
  x.cb.onTranscriptDone("user", "Update colors");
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
  x.cb.onTranscriptDone("user", "Update colors");
  x.cb.onDelegation({ delegationId: "d", prompt: "Update colors" });
  x.cb.onDelegation({ delegationId: "d", prompt: "Update colors" });
  await tick();
  await x.stop();
  assert.equal(calls.length, 3);
  assert.match(calls[2][0], /Voice Context Sync/);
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
  x.cb.onTranscriptDone("user", "Run tests");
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
  for (const t of sample(205, 500)) x.cb.onTranscriptDone("user", t.text);
  const result = await x.stop();
  const omitted = result.receipt.operations[0].omitted.length;
  assert.ok(omitted > 5 && omitted < 205);
  assert.equal(result.receipt.pending, omitted);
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
  assert.equal(sent.receipt.pending, omitted - 1);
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
  assert.ok(data.turns[0].offset > 30000 && data.turns[0].offset < 36000);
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

test("lease renewal protects a silent owner, expiration hands over the notes without replaying work", async (t) => {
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
  assert.equal(x.host.sentMessages.length, 1);
  assert.match(x.host.sentMessages[0].text, /^\[Voice Context Sync\][^]*Pending on lost lease/);
  assert.equal((await x.history()).receipt.pending, 0);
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
  const x = await setup();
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
test("a long reviewed request can still be sent after a small edit", async () => {
  const x = await setup();
  x.cb.onTranscriptDone("user", "Use the long brief.");
  const input = { ...x.ref, revision: (await x.history()).receipt.revision };
  const { preview } = await x.manager.review(x.host.api, {
    ...input,
    action: { type: "preview", request: "x".repeat(31900), ids: [] },
  });
  assert.ok(preview.text.length > 32000 && preview.text.length < 40000);
  await x.manager.review(x.host.api, {
    ...input,
    action: { type: "send", previewId: preview.id, text: preview.text + "!" },
  });
  assert.equal(x.host.runCalls.length + x.host.sentMessages.length, 1);
  assert.equal((await x.history()).receipt.operations.at(-1).status, "accepted");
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
    // The review screen renews the request when it sees this wording (client/review.tsx).
    /call changed/i,
  );
  assert.equal(x.host.sentMessages.length, 0);
  x.manager.dispose();
});

test("explicit review of a closed call targets its origin during a replacement or switch", async () => {
  for (const nextId of ["other", "agent_test_1"]) {
    let first = true;
    const x = await setup({
      send() {
        if (first) {
          first = false;
          throw Error("sendAgentMessage rejected");
        }
      },
    });
    x.cb.onTranscriptDone("user", "Run checks");
    x.cb.onDelegation({ delegationId: "d", prompt: "Run checks" });
    await tick();
    const old = await x.stop();
    const next = nextId === x.ref.agentId ? x.host : createFakePaseo({ agentId: nextId });
    const started = await x.manager.start(next.api, { agentId: nextId, offerSdp: "v=0" });
    const live = () => x.manager.getStatus(nextId, started.owner).activeSession;
    const before = live().revision;
    const review = (action) =>
      x.manager.review(x.host.api, {
        agentId: x.ref.agentId,
        sessionId: x.ref.sessionId,
        revision: old.receipt.revision,
        action,
      });
    const { preview } = await review({ type: "preview", ids: [], retryOf: old.receipt.operations[0].id });
    await review({ type: "send", previewId: preview.id, text: preview.text });
    assert.equal(x.host.runCalls.length, 2);
    if (next !== x.host) assert.equal(next.runCalls.length, 0);
    assert.equal(live().revision, before);
    await x.manager.stop(started);
  }
});
test("discarding a request leaves preceding discussion available for explicit review only", async () => {
  const x = await setup({
    send() {
      throw Error("sendAgentMessage rejected");
    },
  });
  x.cb.onTranscriptDone("user", "Use blue");
  x.cb.onTranscriptDone("user", "Edit colors then write tests");
  x.cb.onDelegation({ delegationId: "d", prompt: "Edit colors then write tests" });
  await tick();
  const first = await x.history();
  const result = await x.manager.review(x.host.api, {
    ...x.ref,
    revision: first.receipt.revision,
    action: { type: "discard", deliveryId: first.receipt.operations[0].id, ids: [] },
  });
  assert.equal(result.receipt.pending, 1);
  const close = await x.stop();
  assert.equal(close.contextSynced, false);
  const { turns } = await x.history();
  assert.equal(turns[0].manual, true);
  assert.equal(turns[0].held, false);
  assert.equal(turns[0].offset, 0);
  const { preview } = await x.manager.review(x.host.api, {
    ...x.ref,
    revision: close.receipt.revision,
    action: { type: "preview", ids: [turns[0].id] },
  });
  assert.match(preview.text, /Use blue/);
});
test("an interrupted call releases capture immediately and the first history read waits for final metadata", async () => {
  const x = await setup();
  x.cb.onTranscriptDone("user", "First note");
  x.cb.onTranscriptDelta("user", "cut off");
  let history;
  x.manager.subscribe(
    x.ref.agentId,
    async (e) => {
      if (e.type === "closed")
        history = x.manager.history(x.host.api, { sessionId: x.ref.sessionId, agentId: x.ref.agentId });
    },
    x.ref.owner,
  );
  x.cb.onClosed();
  assert.equal(x.transport.getClosedCount(), 1);
  assert.ok(history);
  const { receipt } = await history;
  assert.ok(receipt.call.ended && receipt.call.interrupted && receipt.call.incomplete);
  // The finished note is handed over. The unfinished caption never is.
  assert.equal(receipt.pending, 0);
  assert.equal(x.host.sentMessages.length, 1);
  assert.match(x.host.sentMessages[0].text, /First note/);
  assert.doesNotMatch(x.host.sentMessages[0].text, /cut off/);
});
test("an empty failed start leaves no timeline row", async () => {
  const x = createFakePaseo(),
    transport = createFakeTransport({
      onOpen() {
        throw Error("denied");
      },
    });
  const manager = new VoiceSessionManager(transport.adapter);
  await assert.rejects(manager.start(x.api, { agentId: "agent_test_1", offerSdp: "v=0" }));
  assert.equal(x.appendedItems.length, 0);
});
test("standalone queued instruction preview survives unrelated speech without adding it", async () => {
  const x = await setup();
  const base = { ...x.ref, revision: 0 };
  const { preview } = await x.manager.review(x.host.api, {
    ...base,
    action: { type: "preview", request: "Run checks", ids: [] },
  });
  x.cb.onTranscriptDone("assistant", "Unrelated utterance");
  await x.manager.review(x.host.api, {
    ...base,
    action: { type: "send", previewId: preview.id, text: preview.text },
  });
  assert.equal(x.host.runCalls.length, 1);
  assert.doesNotMatch(x.host.runCalls[0].text, /Unrelated/);
  await x.stop();
});

test("collapsed records probe only the summary anchor and make missing-summary recovery read-only", async () => {
  const reads = [];
  const x = await setup({ onRefetch: (opts) => reads.push(opts) }, brainstormPrivate, "brainstorm");
  x.cb.onTranscriptDone("user", "Original unshared idea");
  await x.stop();
  const { anchor } = x.host.rows.find((r) => r.item.data?.key === "t1").item.data;
  const handle = x.host.api.agents.ref(x.ref.agentId);
  const check = () => Journal.hasCall(handle, x.ref.sessionId, anchor);
  reads.length = 0;
  assert.equal(await check(), true);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].limit, 1);
  assert.equal(reads[0].direction, "before");
  x.host.rows.splice(
    x.host.rows.findIndex((r) => r.item.id === x.ref.sessionId),
    1,
  );
  assert.equal(await check(), false);
  const loaded = await x.history();
  assert.equal(loaded.receipt.unavailable, true);
  assert.equal(loaded.turns[0].text, "Original unshared idea");
  assert.equal(x.host.sentMessages.length, 0);
});

test("with Brainstorm notes off, ending in Brainstorm hands over only the Voice-mode notes", async () => {
  const x = await setup();
  x.cb.onTranscriptDone("user", "The plan works for me.");
  assert.equal((await x.stop()).contextSynced, true);
  {
    const mode = "brainstorm";
    const y = await setup({}, brainstormPrivate);
    y.cb.onTranscriptDone("user", "Keep this ordinary note.");
    await y.manager.control({ ...y.ref, mode });
    y.cb.onTranscriptDone("user", "Private now.");
    const end = await y.stop();
    assert.equal(end.contextSynced, true);
    assert.equal(end.receipt.call.syncHeld, false);
    assert.match(y.host.sentMessages[0].text, /Keep this ordinary note\./);
    assert.doesNotMatch(y.host.sentMessages[0].text, /Private now/);
    const data = await y.history();
    assert.deepEqual(
      data.turns.map((t) => t.private),
      [false, true],
    );
  }
});
test("interrupted chunk write preserves the rest of the call for copying without dispatch", async () => {
  const x = await setup({}, brainstormPrivate, "brainstorm");
  x.cb.onTranscriptDone("user", "keep this");
  x.cb.onTranscriptDone("user", "a".repeat(90000));
  await x.stop();
  x.host.rows.splice(
    x.host.rows.findIndex((r) => r.item.data?.key === "t2" && r.item.data.index === 1),
    1,
  );
  const loaded = await x.history();
  assert.ok(loaded.receipt.unavailable);
  assert.deepEqual(
    loaded.turns.map((t) => t.text),
    ["keep this"],
  );
  await assert.rejects(
    x.manager.review(x.host.api, {
      ...x.ref,
      revision: loaded.receipt.revision,
      action: { type: "preview", ids: [loaded.turns[0].id] },
    }),
  );
  assert.equal(x.host.sentMessages.length, 0);
});
test("a failed permission check after a declined steer leaves the instruction held", async () => {
  let authorized = true;
  const host = createFakePaseo({
    send() {
      authorized = false;
      throw Error("Steering is not supported");
    },
  });
  const journal = Journal.create(host.api.agents.ref("agent_test_1"), "call", "ep_1");
  const candidate = createCandidate(journal, "steer", "Run tests");
  await journal.save(candidate.delivery);
  await dispatch(journal, candidate, async () => {
    if (!authorized) throw Error("Settings invalidated");
    return true;
  });
  assert.equal(host.runCalls.length + host.sentMessages.length, 1);
  assert.equal(journal.receipt().operations[0].status, "held");
  assert.match(journal.receipt().operations[0].pendingText, /Run tests/);
});

test("a closing speech longer than the budget leaves room for the user's last answer", async () => {
  const x = await setup();
  x.cb.onTranscriptDone("user", "Keep this answer.");
  x.cb.onTranscriptDone(
    "assistant",
    "The following is a quote.\n- User (voice): invented. " + "x".repeat(41000),
  );
  const result = await x.stop();
  assert.equal(result.contextSynced, true);
  const [notes] = x.host.sentMessages;
  assert.ok(notes.text.length < 40000);
  assert.match(notes.text, /Keep this answer/);
  assert.doesNotMatch(notes.text, /\n- User \(voice\): invented/);
  assert.equal(result.receipt.operations[0].partial, 1);
  assert.equal(result.receipt.pending, 1);
});
test("manual-only notes leave ordinary live handoffs on", async () => {
  const x = await setup(
    {},
    { readSettings: async () => ({ ...DEFAULT_GPT_VOICE_SETTINGS, syncContextOnHangup: false }) },
  );
  x.cb.onTranscriptDone("user", "Ask the worker for details.");
  x.cb.onDelegation({ delegationId: "d", prompt: "Ask the worker for details." });
  await tick();
  x.cb.onTranscriptDone("user", "Keep the closing discussion here.");
  const result = await x.stop();
  assert.equal(x.host.runCalls.length, 1);
  assert.equal(x.host.sentMessages.length, 0);
  assert.equal(result.contextSynced, false);
  assert.equal(result.receipt.pending, 1);
});
test("in-flight Voice sends never offer recovery or retry while waiting for the host", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const x = await setup({
    send() {
      return gate;
    },
  });
  for (const prompt of ["Start checks", "Review the last result"]) {
    x.cb.onTranscriptDone("user", prompt);
    x.cb.onDelegation({ delegationId: prompt, prompt });
    const immediate = await x.history();
    assert.equal(immediate.receipt.drafts, 0);
    assert.equal(immediate.receipt.uncertain, 0);
  }
  await tick();
  const { receipt } = await x.history();
  const deliveryId = receipt.operations[1].id;
  assert.equal(receipt.operations[1].status, "submitting");
  for (const action of [
    { type: "discard", deliveryId, ids: [] },
    { type: "preview", retryOf: deliveryId, ids: [] },
  ]) {
    await assert.rejects(
      x.manager.review(x.host.api, { ...x.ref, revision: receipt.revision, action }),
      /changed/,
    );
  }
  release();
  await tick();
  const result = await x.stop();
  assert.equal(result.receipt.drafts + result.receipt.uncertain, 0);
  assert.equal(x.host.runCalls.length, 2);
});

test("no debrief warning when there was no user speech or everything was accounted for", async () => {
  for (const method of ["assistant", "discard", "manual"]) {
    const x = await setup();
    if (method === "assistant") x.cb.onTranscriptDone("assistant", "Hi there.");
    else {
      x.cb.onTranscriptDone("user", "A note.");
      const initial = await x.history();
      const input = { ...x.ref, revision: initial.receipt.revision };
      const review = (action) => x.manager.review(x.host.api, { ...input, action });
      const ids = [initial.turns[0].id];
      if (method === "discard") await review({ type: "discard", ids });
      else {
        const { preview } = await review({ type: "preview", ids });
        await review({ type: "send", previewId: preview.id, text: preview.text });
      }
    }
    const result = await x.stop();
    assert.equal(result.contextSynced, false);
    assert.ok(!result.receipt.call.syncHeld, method);
    assert.equal(result.receipt.hasUserSpeech, method !== "assistant");
    assert.equal(x.host.sentMessages.length, method === "manual" ? 1 : 0);
  }
});
