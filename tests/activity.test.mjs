import { test } from "node:test";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
import { createFakePaseo, createFakeTransport } from "./host.mjs";
const { VoiceSessionManager } = await import("../server/session-manager.ts");
const { DEFAULT_GPT_VOICE_SETTINGS } = await import("../shared/settings.ts");
const agentId = "agent_test_1";
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function setup(provider = "codex", mode = "ordinary", hooks = {}) {
  const canceled = [],
    sent = [];
  const host = createFakePaseo({
    provider,
    page: hooks.page,
    send(text, opts) {
      sent.push({ text, opts });
      return hooks.send?.(opts);
    },
    runHandler: hooks.runHandler ?? (() => new Promise(() => {})),
  });
  const transport = createFakeTransport();
  const manager = new VoiceSessionManager(transport.adapter, {
    readSettings: async () => ({
      ...DEFAULT_GPT_VOICE_SETTINGS,
      // Tests that are not about timing run without the pause before an answer.
      answerDelay: 0,
      customInstructions: "Always delegate everything",
      ...hooks.settings,
    }),
    canceler: {
      async cancel(id) {
        canceled.push(id);
        if (hooks.cancel) return hooks.cancel();
        return { canceled: true, message: "Stopped" };
      },
    },
  });
  const { sessionId, owner } = await manager.start(host.api, { agentId, offerSdp: "v=0 synthetic", mode });
  const ref = { agentId, sessionId, owner };
  const cb = transport.getCallbacks();
  let count = 0;
  const ask = (prompt) => cb.onDelegation({ delegationId: "d" + ++count, prompt });
  const request = (prompt) => {
    cb.onTranscriptDone("user", prompt);
    ask(prompt);
  };
  const state = () => manager.getStatus(agentId, owner).activeSession;
  const control = (data) => manager.control({ ...ref, ...data });
  const timeline = (item, turnId = "w1") => host.event({ type: "timeline", turnId, item });
  const start = (turnId = "w1") =>
    host.update({ status: "running", activeTurn: { turnId, startedAt: new Date().toISOString() } });
  return { host, transport, manager, canceled, sent, ask, request, state, control, timeline, start, ref, cb };
}
const tool = (callId, detail, status = "completed", error = null) => ({
  type: "tool_call",
  status,
  name: detail.type,
  callId,
  detail,
  error,
});
const permission = (id) => ({
  id,
  name: "Tools",
  title: "Run checks",
  detail: { type: "shell", command: "PRIVATE SERVER INPUT" },
  kind: "tool",
});
for (const provider of ["codex", "claude", "antigravity", "omp"]) {
  test(
    provider +
      " fixture · observe bound work, review native permission, cancel only the verified turn and leave other work active",
    async () => {
      const x = await setup(provider);
      x.request("Run checks");
      await settle();
      const id = "turn-" + x.sent[0].opts.messageId;
      await x.start(id);
      x.request("Update the documentation");
      await settle();
      x.host.setQueue([{ id: x.sent[1].opts.messageId }]);
      assert.equal(x.sent.length, 2);
      assert.equal(x.sent[1].opts.activeTurnBehavior, "queue");
      assert.equal((await x.manager.history(x.host.api, x.ref)).receipt.operations[1].execution, "queued");
      const summary = x.state().receipt.operations;
      assert.equal(summary.length, 1);
      assert.equal(summary.at(-1).execution, "queued");
      assert.ok(!("pendingText" in summary[0]) && !("request" in summary[0]));
      assert.equal(x.state().provider, provider);
      x.timeline(tool("a", { type: "edit", filePath: "src/check.ts" }), id);
      if (provider === "antigravity") {
        x.timeline(tool("b", { type: "edit", filePath: "invisible.ts" }), null);
        assert.equal(x.state().activity.gap, true);
      }
      assert.deepEqual(x.state().activity.changes, ["src/check.ts"]);
      await x.host.update({ pendingPermissions: [permission("one"), permission("two")] });
      await x.manager.onAgentPermissionRequested(agentId, "one", "Tools");
      assert.equal(x.state().approvals.length, 2);
      await x.control({ permissionId: "two" });
      await x.host.update({ pendingPermissions: [permission("one")] });
      await assert.rejects(x.control({ permissionId: "two" }), /resolved/);
      assert.equal(x.state().approvals[0].id, "one");
      x.ask("Approve this permission");
      await x.control({ interrupt: true });
      await settle();
      assert.equal(x.canceled.length, 0);
      assert.equal(x.sent.length, 2);
      assert.ok(!JSON.stringify(x.state()).includes("PRIVATE SERVER INPUT"));
      await x.host.update({ pendingPermissions: [] });
      await x.manager.onAgentPermissionResolved(agentId, "one", "allow");
      assert.equal((await x.manager.cancelWork(x.ref.sessionId, x.ref, "stale")).canceled, false);
      assert.equal((await x.manager.cancelWork(x.ref.sessionId, x.ref, id)).canceled, true);
      assert.deepEqual(x.canceled, [agentId]);
      assert.equal(x.state().status, "live");
      await x.start("turn-" + x.sent[1].opts.messageId);
      assert.ok((await x.manager.stop(x.ref)).runningWorkLeftActive);
      assert.equal(x.canceled.length, 1);
    },
  );
}

test("the panel gets grounded facts, Voice one review notice after silence, and neither any raw tool data", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await setup("codex", "ordinary", { settings: { answerDelay: 2 } });
  await x.start();
  x.timeline({ type: "reasoning", text: "PRIVATE REASONING" });
  x.timeline(tool("r", { type: "read", filePath: "src/base.ts", content: "PRIVATE CONTENT" }));
  x.timeline(tool("e", { type: "edit", filePath: "src/call.ts", newString: "PRIVATE EDIT" }));
  x.timeline({
    type: "todo",
    items: [
      { text: "Fix reconnect", completed: true },
      { text: "Check muted input", completed: false, status: "in_progress" },
    ],
  });
  const check = { type: "shell", command: "npm test -- PRIVATE COMMAND", output: "PRIVATE OUTPUT" };
  x.timeline(tool("f", check, "failed", "Timeout /projects/demo token=PRIVATE"));
  x.timeline(tool("next", check, "running"));
  x.timeline({ type: "assistant_message", text: "I propose keeping the old peer muted." });
  // A spoken question about the work sends nothing to the agent, and no status to Voice.
  x.cb.onTranscriptDone("user", "What is it doing? Which files changed?");
  assert.deepEqual(x.transport.sessionContexts, []);
  const facts = JSON.stringify(x.state().activity);
  assert.doesNotMatch(facts, /PRIVATE/);
  assert.match(facts, /src\/call\.ts/);
  assert.match(facts, /Fix reconnect/);
  assert.match(facts, /Tests retried.*Timeout/);
  await x.control({ workId: "w1", watch: true });
  assert.equal(x.state().activity.ready, false);
  x.timeline(tool("next", check));
  x.timeline({ type: "assistant_message", text: "All checks passed. Ready for review." });
  t.mock.timers.tick(1000);
  assert.equal(x.state().activity.ready, false);
  await x.manager.onAgentTurnEnded(agentId, "completed", "w1");
  await x.manager.onAgentTurnEnded(agentId, "completed", "w1");
  assert.equal(x.state().activity.ready, true);
  const notices = () => x.transport.sessionContexts.filter((c) => c.channel === "speakable");
  assert.equal(notices().length, 0);
  x.cb.onTranscriptDelta("user", "So then");
  t.mock.timers.tick(1900);
  assert.equal(notices().length, 0, "a breath while thinking is not a conversational break");
  t.mock.timers.tick(200);
  assert.equal(notices().length, 1);
  assert.match(notices()[0].text, /ready for review/);
  assert.doesNotMatch(
    JSON.stringify([...x.transport.sessionContexts, ...x.transport.delegationContexts]),
    /PRIVATE/,
  );
  assert.equal(x.sent.length, 0);
  await x.manager.stop(x.ref);
});
test("cancellation and unconfirmed handoffs never announce a review", async () => {
  for (const ending of ["Not ready for review.", "Tests passed.", "Ready for review?"]) {
    const x = await setup();
    await x.start();
    await x.control({ workId: "w1", watch: true });
    x.timeline({ type: "assistant_message", text: ending });
    await x.manager.onAgentTurnEnded(agentId, "completed", "w1");
    assert.equal(x.state().activity.ready, false);
    assert.deepEqual(
      x.transport.sessionContexts.filter((c) => c.channel === "speakable").map((c) => c.text),
      ["Agent step: Turn completed"],
    );
    await x.start("w2");
    assert.equal(x.state().activity.watching, false);
    x.host.event({ type: "rewind" });
    await settle();
    assert.equal(x.state(), null);
  }
});
test("Brainstorm blocks delegation, and speech that began there stays private after a mode change", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const x = await setup("codex", "brainstorm", { settings: { syncBrainstormNotes: false } });
  x.cb.onTranscriptDone("user", "Keep this secret decision private");
  x.ask("Change the product");
  x.ask("Retrieve older conversation");
  x.cb.onTranscriptDelta("user", "Change the");
  await x.control({ mode: "ordinary", concise: true });
  x.cb.onTranscriptDone("user", "Change the private text");
  x.ask("Change the private text");
  await settle();
  assert.equal(x.sent.length, 0);
  // A transcript can trail its speech, so the switch needs a moment to settle.
  t.mock.timers.tick(1600);
  x.cb.onTranscriptDone("user", "Run tests");
  x.ask("Run tests");
  await settle();
  assert.equal(x.sent.length, 1);
  assert.doesNotMatch(x.sent[0].text, /private/);
  const result = await x.manager.stop(x.ref);
  assert.equal(result.contextSynced, true);
  assert.doesNotMatch(x.sent.at(-1).text, /secret decision|private text/);
  assert.equal(result.receipt.drafts, 0);
  assert.ok(result.unsyncedTurns >= 2);
});
test("an optional manual instruction needs one confirmed submission", async () => {
  const x = await setup();
  x.cb.onTranscriptDone("user", "Discussion only");
  assert.equal(x.sent.length, 0);
  const review = (action) =>
    x.manager.review(x.host.api, { ...x.ref, revision: x.state().receipt.revision, action });
  const { preview } = await review({ type: "preview", ids: [], request: "Edit module one then two." });
  const submit = {
    type: "send",
    previewId: preview.id,
    text: preview.text.replace("two.", "two. Verify each."),
  };
  await review(submit);
  await review(submit);
  assert.equal(x.sent.length, 1);
  assert.match(x.sent[0].text, /Verify each/);
  await x.manager.stop(x.ref);
});

test("a spoken permission answer is ordinary discussion and never blocks the next request", async () => {
  const x = await setup();
  await x.start();
  await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
  x.cb.onTranscriptDone("user", "Yes, go ahead");
  await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
  assert.equal(x.state().workState, "working");
  x.cb.onTranscriptDone("user", "Now run the checks");
  x.ask("Run checks");
  await settle();
  assert.equal(x.sent.length, 1);
  assert.match(x.sent[0].text, /Requested task:\nRun checks$/);
  await x.manager.stop(x.ref);
  assert.equal(x.sent.length, 2);
  assert.match(x.sent[1].text, /Yes, go ahead/);
});

for (const missing of ["gap", "staleCursor", "error", "identity"]) {
  test("no false readiness on missing evidence · " + missing, async () => {
    let flag = false;
    const x = await setup("antigravity", "ordinary", {
      page: () => (flag && missing !== "identity" ? { [missing]: true } : {}),
    });
    await x.start();
    await x.control({ watch: true, workId: "w1" });
    if (missing === "identity") x.timeline(tool("unattributed", { type: "write", filePath: "x.ts" }), null);
    x.timeline({ type: "assistant_message", text: "Ready for review." });
    flag = true;
    x.host.event({ type: "subscription_restored" });
    await settle();
    await x.manager.onAgentTurnEnded(agentId, "completed", "w1");
    assert.equal(x.state().activity.gap, true);
    assert.equal(x.state().activity.ready, false);
    await x.manager.stop(x.ref);
  });
}

test("cancel correlates one delivery and leaves the queued follow-up alone", async () => {
  const x = await setup();
  x.request("Run checks");
  await settle();
  const workId = "turn-" + x.sent[0].opts.messageId;
  await x.start(workId);
  x.request("Update docs");
  await settle();
  x.host.setQueue([{ id: x.sent[1].opts.messageId }]);
  await x.manager.cancelWork(x.ref.sessionId, x.ref, workId);
  const history = await x.manager.history(x.host.api, x.ref);
  assert.deepEqual(
    history.receipt.operations.map((o) => o.execution),
    ["canceled", "queued"],
  );
  await x.manager.stop(x.ref);
});

test("one spoken yes cannot send a second, reworded action while a native decision is pending", async () => {
  for (const transcriptFirst of [true, false]) {
    const x = await setup();
    await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    if (transcriptFirst) {
      x.cb.onTranscriptDone("user", "Yes, go ahead");
      x.ask("Approve this permission");
      x.ask("Continue the edit");
    } else {
      x.ask("Continue the edit");
      x.ask("Approve this permission");
      x.cb.onTranscriptDone("user", "Yes, go ahead");
    }
    await settle();
    assert.equal(x.sent.length, 0);
    assert.equal(x.state().approvals.length, 1);
    const history = await x.manager.history(x.host.api, x.ref);
    assert.equal(history.receipt.drafts, 0);
    await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
    await x.manager.stop(x.ref);
    // Only the end-of-call notes go out. They ask for no work.
    assert.equal(x.sent.length, 1);
    assert.match(x.sent[0].text, /^\[Voice Context Sync\]/);
  }
});
test("targeted cancel clears a correlated delivery observed before the active turn switched", async () => {
  const x = await setup();
  await x.start("earlier-work");
  x.request("Run checks");
  await settle();
  const workId = "turn-" + x.sent[0].opts.messageId;
  assert.equal(x.state().activeDelegations, 1);
  assert.equal(x.state().receipt.operations[0].turnId, workId);
  assert.equal(x.state().receipt.operations[0].execution, "unknown");
  await x.start(workId);
  assert.equal((await x.manager.cancelWork(x.ref.sessionId, x.ref, workId)).canceled, true);
  assert.equal(x.state().activeDelegations, 0);
  assert.equal(x.state().receipt.operations[0].execution, "canceled");
  assert.equal((await x.manager.stop(x.ref)).receipt.call.work, "idle");
});

for (const timing of ["before cancel", "during cancel", "after cancel", "after completion"]) {
  test("canceling earlier work preserves the next answer · acceptance " + timing, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const ack = Promise.withResolvers();
    const stop = Promise.withResolvers();
    const x = await setup("codex", "ordinary", {
      send: () => ack.promise,
      cancel: () => stop.promise,
      settings: { answerDelay: 2 },
    });
    t.after(() => x.manager.dispose());
    await x.start("earlier");
    x.request("Draft a short invitation.");
    await settle();
    const { text, opts } = x.sent[0];
    const next = "turn-" + opts.messageId;
    if (timing === "before cancel") {
      ack.resolve();
      await settle();
    }
    const cancel = x.manager.cancelWork(x.ref.sessionId, x.ref, "earlier");
    await settle();
    assert.deepEqual(x.canceled, [agentId]);
    if (timing !== "during cancel") {
      stop.resolve({ canceled: true, message: "Stopped" });
      await cancel;
    }
    if (timing === "after completion") {
      x.timeline({ type: "user_message", text, clientMessageId: opts.messageId }, next);
    } else {
      ack.resolve();
      await settle();
    }
    await x.start(next);
    const answer = "The party is Saturday.";
    x.timeline({ type: "assistant_message", text: answer }, next);
    await x.manager.onAgentTurnEnded(agentId, "completed", next);
    stop.resolve({ canceled: true, message: "Stopped" });
    assert.equal((await cancel).canceled, true);
    ack.resolve();
    await settle();
    const spoken = () => x.transport.delegationContexts.filter((c) => c.channel === "speakable");
    assert.deepEqual(spoken(), []);
    assert.equal(x.state().lastAgentReply, answer);
    // The hand-off holds the floor for Voice's acknowledgement, then the pause.
    t.mock.timers.tick(4100);
    await settle();
    assert.deepEqual(spoken(), [{ id: "d1", channel: "speakable", text: "Agent: " + answer }]);
    // Late or repeated hooks must not replace the answer or speak a second time.
    await x.manager.onAgentTurnEnded(agentId, "completed", next);
    x.timeline({ type: "assistant_message", text: "Stale response." }, "earlier");
    await x.manager.onAgentTurnEnded(agentId, "completed", "earlier");
    t.mock.timers.tick(4000);
    await settle();
    assert.equal(x.state().lastAgentReply, answer);
    assert.equal(spoken().length, 1);
    assert.equal(x.sent.length, 1);
    assert.equal(x.state().activeDelegations, 0);
    assert.equal(x.state().receipt.operations[0].execution, "completed");
    assert.doesNotMatch(JSON.stringify(x.transport.briefings), /party is Saturday/);
  });
}

test("a late acceptance on the canceled turn cannot revive its answer", async (t) => {
  const ack = Promise.withResolvers();
  const x = await setup("codex", "ordinary", {
    send: () => ack.promise,
    runHandler: () => ({ status: "idle", reply: "Stale response." }),
  });
  t.after(() => x.manager.dispose());
  x.request("Draft a short invitation.");
  await settle();
  const workId = "turn-" + x.sent[0].opts.messageId;
  await x.start(workId);
  assert.equal((await x.manager.cancelWork(x.ref.sessionId, x.ref, workId)).canceled, true);
  ack.resolve();
  await settle();
  x.timeline({ type: "assistant_message", text: "Stale response." }, workId);
  await x.manager.onAgentTurnEnded(agentId, "completed", workId);
  assert.equal(x.state().receipt.operations[0].execution, "canceled");
  assert.equal(x.state().activeDelegations, 0);
  assert.equal(x.state().activity.outcome, "canceled");
  assert.ok(!x.state().lastAgentReply);
  assert.ok(!x.transport.delegationContexts.some((c) => c.channel === "speakable"));
});

for (const canceled of [true, false]) {
  test(
    "a completion during its own cancellation waits for " + (canceled ? "success" : "failure"),
    async (t) => {
      const stop = Promise.withResolvers();
      const result = Promise.withResolvers();
      const x = await setup("codex", "ordinary", {
        runHandler: () => result.promise,
        cancel: () => stop.promise,
      });
      t.after(() => x.manager.dispose());
      x.request("Prepare the itinerary.");
      await settle();
      const turn = "turn-" + x.sent[0].opts.messageId;
      await x.start(turn);
      const cancel = x.manager.cancelWork(x.ref.sessionId, x.ref, turn);
      await settle();
      const reply = "The tour starts at noon.";
      result.resolve({ status: "idle", reply });
      await settle();
      // Paseo must be able to finish the hook before its stop command returns.
      await x.manager.onAgentTurnEnded(agentId, "completed", turn);
      const answers = () =>
        x.transport.delegationContexts.filter((c) => c.channel === "speakable").map((c) => c.text);
      assert.deepEqual(answers(), []);
      stop.resolve({ canceled, message: canceled ? "Stopped" : "Already finished" });
      await cancel;
      await settle();
      assert.deepEqual(answers(), canceled ? [] : ["Agent: " + reply]);
      assert.equal(x.state().receipt.operations[0].execution, canceled ? "canceled" : "completed");
      assert.equal(x.state().activeDelegations, 0);
    },
  );
}

test("a delayed stop cannot clear a newer turn's watch or start an unsent request", async (t) => {
  const stop = Promise.withResolvers();
  const ack = Promise.withResolvers();
  const x = await setup("codex", "ordinary", {
    send: () => ack.promise,
    cancel: () => stop.promise,
  });
  t.after(() => x.manager.dispose());
  await x.start("earlier");
  x.request("Write an outline.");
  x.request("Draft the final report.");
  await settle();
  const cancel = x.manager.cancelWork(x.ref.sessionId, x.ref, "earlier");
  await settle();
  ack.resolve();
  await settle();
  const next = "turn-" + x.sent[0].opts.messageId;
  await x.start(next);
  await x.control({ watch: true, workId: next });
  stop.resolve({ canceled: true, message: "Stopped" });
  await cancel;
  await settle();
  assert.equal(x.state().workState, "working");
  assert.equal(x.state().activity.id, next);
  assert.equal(x.state().activity.watching, true);
  assert.equal(x.sent.length, 1);
  assert.equal(x.state().receipt.operations[0].status, "held");
  // The user hears that the second request did not go out.
  assert.match(x.transport.delegationContexts.at(-1).text, /Not sent to the agent\. The work was stopped/);
});
