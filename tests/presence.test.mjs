import { test } from "node:test";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
import { createFakePaseo, createFakeTransport } from "./host.mjs";

const { VoiceSessionManager } = await import("../server/session-manager.ts");
const agentId = "agent_test_1";
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function open(t, options = {}) {
  const host = createFakePaseo({ runHandler: () => new Promise(() => {}), ...options });
  const transport = createFakeTransport();
  const manager = new VoiceSessionManager(transport.adapter);
  t.after(() => manager.dispose());
  const { sessionId, owner } = await manager.start(host.api, { agentId, offerSdp: "v=0 synthetic" });
  const ref = { sessionId, owner, agentId };
  const cb = transport.getCallbacks();
  let n = 0;
  const say = (text) => cb.onTranscriptDone("user", text);
  const ask = async (prompt) => {
    cb.onDelegation({ delegationId: "d" + ++n, prompt });
    await settle();
  };
  const timeline = (item, turnId = "t") => host.event({ type: "timeline", turnId, item });
  return {
    manager,
    host,
    transport,
    say,
    ask,
    timeline,
    cb,
    ref,
    start: () => host.update({ status: "running", activeTurn: { turnId: "t" } }),
    finish: (turnId = "t") => manager.onAgentTurnEnded(agentId, "completed", turnId),
    control: (input) => manager.control({ ...ref, ...input }),
    state: () => manager.getStatus(agentId, owner).activeSession,
    history: () => manager.history(host.api, ref),
    spoken: () => transport.sessionContexts.filter((c) => c.channel === "speakable").map((c) => c.text),
    replies: () => transport.delegationContexts.filter((c) => c.channel === "speakable").map((c) => c.text),
  };
}

// Delegations from the 26-phrase PR review. Each uses a fresh call, with and
// without the voice model paraphrasing the original utterance.
const requests = [
  ["Run the unit tests", "accepted"],
  ["Fix the failing test in auth.ts", "accepted"],
  ["Please fix the typo in the header.", "accepted"],
  ["Update the README to mention the new endpoint", "accepted"],
  ["Run the unit tests and report failures", "held"],
  ["Create a new branch and push it", "held"],
  ["Refactor the session manager into smaller modules", "accepted"],
  ["Remove the unused imports in auth.ts", "accepted"],
  ["Rename the function getUser to fetchUser", "accepted"],
  ["Commit the changes", "held"],
  ["Install the dependencies", "held"],
  ["Build the project", "accepted"],
  ["Investigate why CI is failing", "accepted"],
  ["Look at the build log", "accepted"],
  ["Summarize the README", "accepted"],
  ["Can you run the tests?", "accepted"],
  ["The user wants you to run the linter.", "held"],
  ["Check the deployment status and report back", "held"],
  ["Summarize the progress in a comment on the PR", "held"],
  ["Tell me what changed in the last commit", "held"],
  ["Explain why the login test failed", "held"],
  ["Read the failed test output and fix it", "held"],
  ["Show me the plan for the migration", "held"],
  ["Allow CORS for localhost in the dev server", "held"],
  ["Approve the pull request with gh", "held"],
  ["Reject null inputs in the parser", "held"],
];
test("natural work requests always reach Paseo or an actionable draft", async (t) => {
  for (const [prompt, expected] of requests) {
    for (const speech of [prompt, prompt.replace(/\.$/, "").toLowerCase() + " please"]) {
      const x = await open(t);
      x.say(speech);
      await x.ask(prompt);
      const { receipt } = await x.history();
      assert.deepEqual(
        receipt.operations.map((op) => op.status),
        [expected],
        prompt,
      );
      const sent = x.host.sentMessages.length + x.host.runCalls.length;
      assert.equal(sent, expected === "accepted" ? 1 : 0, prompt);
      if (expected === "held") {
        const [draft] = receipt.operations;
        assert.equal(draft.request, prompt);
        assert.notEqual(draft.reason, "Review before sending.");
        assert.match(x.replies().at(-1), /review/i);
      }
      await x.manager.stop(x.ref);
      assert.equal(x.host.sentMessages.length + x.host.runCalls.length, sent, prompt);
    }
  }
});
test("local questions do not latch draft capture or silently swallow a task suffix", async (t) => {
  const x = await open(t);
  for (const text of [
    "What approach would you take here?",
    "Do we have a plan for the release?",
    "Can you explain the proposed solution?",
    "Show me the status.",
  ]) {
    x.say(text);
    await x.ask(text);
    assert.equal(x.state().holding, false);
  }
  assert.equal(x.host.runCalls.length, 0);
  await x.ask("What is it doing? Then fix the failure.");
  assert.equal(
    (await x.history()).receipt.operations.at(-1)?.request,
    "What is it doing? Then fix the failure.",
  );
  x.say("Run the tests");
  await x.ask("Run the tests");
  assert.equal(x.host.runCalls.length, 1);
  x.say("Include this note later.");
  assert.equal((await x.manager.stop(x.ref)).contextSynced, true);
});
test("resuming Voice accepts fresh punctuation variations without authorizing stale or rewritten work", async (t) => {
  const x = await open(t);
  x.say("Run stale checks");
  await x.control({ mode: "brainstorm" });
  await x.control({ mode: "ordinary" });
  await x.ask("Run stale checks");
  x.say("run the type checker.");
  await x.ask("Run the type checker");
  await x.ask("Run the type checker");
  x.say("Run tests for UserID");
  await x.ask("Run tests for userid");
  assert.deepEqual(
    (await x.history()).receipt.operations.map((o) => o.status),
    ["held", "accepted", "held", "held"],
  );
  assert.equal(x.host.runCalls.length, 1);
});
test("an explicit plan still holds the full capture and standalone permission answers stay in Paseo", async (t) => {
  const x = await open(t);
  await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
  x.say("Yes, go ahead");
  await x.ask("Approve this permission");
  assert.equal(x.state().receipt.drafts, 0);
  await x.ask("Allow CORS for localhost in the dev server");
  await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
  x.say("Please draft a plan to replace the cache");
  await x.ask("Edit cache.ts");
  await x.ask("Run checks");
  assert.equal(x.state().receipt.drafts, 3);
  assert.equal(x.state().holding, true);
  assert.equal((await x.manager.stop(x.ref)).contextSynced, false);
  assert.equal(x.host.runCalls.length + x.host.sentMessages.length, 0);
});

test("public results use the voice budget with secrets removed and the end preserved", async (t) => {
  for (const size of [2600, 16000]) {
    const reply =
      "Report. token=EXAMPLE_ONLY /projects/demo/local.txt " + "x".repeat(size) + " Final recommendation.";
    const x = await open(t, { runHandler: () => ({ status: "idle", reply }) });
    await x.ask("Run checks");
    const result = x.replies().at(-1);
    assert.ok(result.length <= 12000);
    assert.doesNotMatch(result, /EXAMPLE_ONLY|projects\/demo/);
    assert.match(result, /Final recommendation\.$/);
    if (size > 12000) assert.match(result, /chars omitted/);
  }
});
test("streamed fragments yield an intelligible proposal without repeatedly fetching or briefing the whole chat", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const x = await open(t, {
    onRefetch: () => {
      reads++;
    },
  });
  await x.start();
  const baseline = reads;
  for (const text of ["I'll", " keep", " the", " existing", " peer", " muted."]) {
    x.timeline({ type: "assistant_message", text, messageId: "a" });
    t.mock.timers.tick(280);
    await settle();
  }
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /I'll keep the existing peer muted\./);
  assert.equal(reads - baseline, 0);
  assert.equal(x.transport.briefings.length, 0);
  await x.finish();
  t.mock.timers.tick(300);
  await settle();
  assert.equal(x.transport.briefings.length, 1);
});
test("ready notices use the complete handoff, wait for reliable silence, and fire once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const ending of [
    "Ready for review.",
    "Not ready for review.",
    "Ready for review?",
    "It might be ready for review.",
    "```\nReady for review.\n```",
  ]) {
    const x = await open(t);
    await x.start();
    await x.control({ watch: true, workId: "t" });
    const prefix = "A".repeat(297) + ". ";
    x.timeline({ type: "assistant_message", text: prefix + "Checking." });
    x.timeline({
      type: "assistant_message",
      text: prefix + "Checking. " + "Completed the tests. ".repeat(20) + ending,
    });
    await x.finish();
    t.mock.timers.tick(600);
    assert.equal(x.spoken().length, 0);
    const ready = ending === "Ready for review.";
    assert.equal(x.state().activity.ready, ready, ending);
    await x.control({ speaking: false });
    t.mock.timers.tick(500);
    await x.finish();
    t.mock.timers.tick(500);
    assert.equal(x.spoken().filter((text) => /ready for review/i.test(text)).length, ready ? 1 : 0, ending);
    if (ready) assert.equal(x.state().activity.watching, false);
    await x.manager.stop(x.ref);
  }
});
test("a later denial beyond the display limit invalidates a readiness phrase in the first 300 characters", async (t) => {
  const x = await open(t);
  await x.start();
  const start = "X".repeat(281) + ". Ready for review.";
  assert.equal(start.length, 300);
  x.timeline({ type: "assistant_message", text: start + " Correction. Not ready for review." });
  await x.finish();
  assert.equal(x.state().activity.ready, false);
});
test("changed files use safe project-relative labels and conceal outside and sensitive names", async (t) => {
  const x = await open(t);
  await x.start();
  for (const filePath of [
    "/projects/demo/src/core.ts",
    "/projects/demo/src/editor.ts",
    "src/keyboard.tsx",
    "src/tokenizer.ts",
    "src/hotkeys.ts",
    "/projects/demo-old/src/outside.ts",
    "/projects/demo/../escape.ts",
    ".env.local",
    "secrets.json",
    "auth/private.key",
    "C:\\Users\\outside.ts",
    "src/apiKey.ts",
  ]) {
    x.timeline({
      type: "tool_call",
      name: "edit",
      callId: filePath,
      detail: { type: "edit", filePath },
      status: "completed",
    });
  }
  await x.ask("Which files changed and why?");
  assert.deepEqual(x.state().activity.changes, [
    "src/core.ts",
    "src/editor.ts",
    "src/keyboard.tsx",
    "src/tokenizer.ts",
    "src/hotkeys.ts",
    "[7 hidden files]",
  ]);
  assert.doesNotMatch(
    JSON.stringify([x.state().activity, x.transport.sessionContexts, x.replies()]),
    /projects|outside|escape|\.env|secrets|apiKey|private\.key/,
  );
});
test("a completed delegation during a connection gap updates its receipt and reports exactly once on recovery", async (t) => {
  let resolve;
  const x = await open(t, {
    runHandler: () =>
      new Promise((r) => {
        resolve = r;
      }),
  });
  await x.ask("Run tests");
  const turnId = x.state().receipt.operations[0].turnId;
  assert.ok(turnId);
  await x.control({ degraded: true });
  x.timeline({ type: "assistant_message", text: "All 31 checks passed." }, turnId);
  resolve({ status: "idle", reply: "All 31 checks passed." });
  await x.finish(turnId);
  await settle();
  assert.equal(x.replies().length, 0);
  await x.control({ degraded: false, renew: true });
  await x.control({ degraded: false, renew: true });
  await x.finish(turnId);
  assert.equal(x.state().receipt.operations[0].execution, "completed");
  assert.equal(x.state().activeDelegations, 0);
  assert.deepEqual(x.replies(), ["All 31 checks passed."]);
  assert.equal(x.host.runCalls.length, 1);
});
test("a short reconnect preserves outstanding approval alerts but never reads a resolved one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const resolved of [true, false]) {
    const x = await open(t);
    await x.control({ speaking: false, degraded: true });
    await x.manager.onAgentPermissionRequested(agentId, "a", "edit");
    if (resolved) await x.manager.onAgentPermissionResolved(agentId, "a", "deny");
    t.mock.timers.tick(800);
    assert.equal(x.spoken().length, 0);
    await x.control({ degraded: false });
    t.mock.timers.tick(600);
    assert.equal(x.spoken().length, resolved ? 0 : 1);
    if (!resolved) assert.match(x.spoken()[0], /Permission required/);
    await x.manager.stop(x.ref);
  }
});

test("a compound utterance cannot be split into direct sends", async (t) => {
  const x = await open(t);
  x.say("Fix the bug in auth.ts and run tests");
  await x.ask("Fix the bug in auth.ts");
  await x.ask("Run tests");
  assert.equal(x.state().receipt.drafts, 2);
  assert.equal(x.state().holding, true);
  await x.manager.stop(x.ref);
  assert.equal(x.host.runCalls.length + x.host.sentMessages.length, 0);
});
test("a late transcript for held work stays reviewable in either event order", async (t) => {
  for (const transcriptFirst of [true, false]) {
    const x = await open(t);
    const speak = () => x.say("Could you reject null inputs in the parser?");
    if (transcriptFirst) speak();
    await x.ask("Reject null inputs in the parser");
    if (!transcriptFirst) speak();
    const result = await x.manager.stop(x.ref);
    assert.equal(result.receipt.drafts, 1);
    assert.equal(result.contextSynced, false);
    assert.equal(x.host.runCalls.length + x.host.sentMessages.length, 0);
    const [turn] = (await x.history()).turns;
    assert.ok(turn.manual || turn.held);
    assert.equal(turn.offset, 0);
  }
});
test("the wait callback alone can settle a receipt offline without replay, even when recovery never comes", async (t) => {
  for (const resume of [true, false]) {
    let finish;
    const x = await open(t, {
      runHandler: () =>
        new Promise((r) => {
          finish = r;
        }),
    });
    await x.ask("Run checks");
    await x.control({ degraded: true });
    finish({ status: "idle", reply: "Final line." });
    await settle();
    assert.equal(x.state().receipt.operations[0].execution, "completed");
    assert.equal(x.state().activeDelegations, 0);
    assert.deepEqual(x.replies(), []);
    if (resume) await x.control({ degraded: false });
    await x.manager.stop(x.ref);
    assert.deepEqual(x.replies(), resume ? ["Final line."] : []);
    assert.equal(x.host.runCalls.length, 1);
  }
});
test("a permission or canceled watch suppresses a pending review announcement", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const cancel of [true, false]) {
    const x = await open(t);
    await x.start();
    await x.control({ speaking: false, watch: true, workId: "t", updates: "on-demand" });
    x.timeline({ type: "assistant_message", text: "Ready for review." });
    await x.finish();
    if (cancel) await x.control({ watch: false, workId: "t" });
    else await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    t.mock.timers.tick(1000);
    assert.deepEqual(x.spoken(), []);
    if (!cancel) {
      await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
      t.mock.timers.tick(500);
      assert.equal(x.spoken().length, 1);
    }
    await x.manager.stop(x.ref);
  }
});

test("a held delegation cannot leak a late, directly actionable transcript into notes", async (t) => {
  for (const reason of ["paraphrase", "permission", "switch", "connection", "brainstorm"]) {
    const x = await open(t);
    if (reason === "permission") await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    if (reason === "switch") {
      await x.control({ mode: "draft" });
      await x.control({ mode: "ordinary" });
    }
    if (reason === "connection") await x.control({ degraded: true });
    if (reason === "brainstorm") await x.control({ mode: "brainstorm" });
    await x.ask(reason === "paraphrase" ? "The user wants you to run the linter." : "Run the linter");
    if (reason === "permission") await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
    if (reason === "connection") await x.control({ degraded: false });
    if (reason === "brainstorm") await x.control({ mode: "ordinary" });
    x.say("Run the linter please");
    x.say("Discussion can be sent.");
    await x.manager.stop(x.ref);
    assert.equal(x.host.runCalls.length, 0, reason);
    assert.equal(x.host.sentMessages.length, 1, reason);
    assert.match(x.host.sentMessages[0].text, /Discussion can be sent/, reason);
    assert.doesNotMatch(x.host.sentMessages[0].text, /linter/, reason);
    assert.equal((await x.history()).turns[0].manual, true, reason);
  }
});
test("a transcript-first request does not reserve the next matching utterance", async (t) => {
  const x = await open(t);
  await x.control({ mode: "draft" });
  await x.control({ mode: "ordinary" });
  for (const speech of ["run the type checker.", "Run the type checker."]) {
    x.say(speech);
    await x.ask("Run the type checker");
  }
  assert.equal(x.host.runCalls.length, 2);
  assert.deepEqual(
    (await x.history()).receipt.operations.map((op) => op.status),
    ["accepted", "accepted"],
  );
});
test("the first fragment publishes a working snapshot and independent proposals never join", async (t) => {
  const x = await open(t);
  const snapshots = [];
  const unsubscribe = x.manager.subscribe(
    agentId,
    async (e) => {
      if (e.type === "snapshot") snapshots.push(e.activeSession);
    },
    x.ref.owner,
  );
  t.after(unsubscribe);
  x.timeline({ type: "assistant_message", text: "I'll" });
  assert.equal(snapshots.at(-1).workState, "working");
  assert.equal(snapshots.at(-1).activity.id, "t");
  assert.equal(snapshots.at(-1).activity.proposal, undefined);
  x.timeline({ type: "assistant_message", text: "A".repeat(2200) + "." });
  x.timeline({ type: "assistant_message", text: "Here is my plan:\n- Extract routing\n- Add tests" });
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /^Here is my plan: - Extract routing - Add tests/);
  x.timeline({ type: "assistant_message", text: "I will change the binding." });
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /^I will change the binding\./);
  x.timeline({ type: "assistant_message", text: "My approach is to retry once" });
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /In progress. My approach is to retry once/);
});
test("polite follow-up clauses keep the whole spoken instruction in review", async (t) => {
  const x = await open(t);
  x.say("Fix auth.ts and please run tests");
  await x.ask("Fix auth.ts");
  await x.ask("Run tests");
  assert.equal(x.state().receipt.drafts, 2);
  assert.equal(x.host.runCalls.length, 0);
});
test("an error from the completion waiter ends the observed turn without a separate hook", async (t) => {
  const x = await open(t, {
    runHandler: () => ({ status: "timeout" }),
    waitHandler: () => ({ status: "error" }),
  });
  await x.ask("Run checks");
  assert.equal(x.state().activity.outcome, "failed");
  assert.equal(x.state().workState, "failed");
  assert.equal(x.state().receipt.operations[0].execution, "failed");
});

test("public handoffs recognize markdown and punctuation following a private path", async (t) => {
  for (const [text, ready] of [
    ["Edited /projects/demo/cache.ts. Ready for review.", true],
    ["- Updated tests\n\n**Ready for review.**", true],
    ["Not\nready for review.", false],
    ["This is not **ready for review.**", false],
    ["If the build passes, it is ready for review.", false],
  ]) {
    const x = await open(t);
    await x.start();
    x.timeline({ type: "assistant_message", text });
    await x.finish();
    assert.equal(x.state().activity.ready, ready, text);
  }
});
test("an earlier unrelated note cannot stand in for the late transcript of a held request", async (t) => {
  const x = await open(t);
  x.say("We prefer dark blue.");
  await x.ask("The user wants you to run the linter.");
  x.say("Run the linter please");
  const result = await x.manager.stop(x.ref);
  assert.equal(result.receipt.drafts, 1);
  assert.equal(x.host.runCalls.length + x.host.sentMessages.length, 0);
  assert.equal((await x.history()).turns.at(-1).manual, true);
});
test("one proposal can span multiple anonymous fragments", async (t) => {
  const x = await open(t);
  await x.start();
  for (const text of ["I'll", " keep", " the old code."]) x.timeline({ type: "assistant_message", text });
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /I'll keep the old code\./);
});
test("repeated fragments without turn identity report the gap once", async (t) => {
  const x = await open(t);
  const snapshots = [];
  const unsubscribe = x.manager.subscribe(
    agentId,
    async (e) => {
      if (e.type === "snapshot") snapshots.push(e.activeSession);
    },
    x.ref.owner,
  );
  t.after(unsubscribe);
  for (const text of ["I'll", " try", " this.", " It", " works."])
    x.timeline({ type: "assistant_message", text }, null);
  assert.equal(snapshots.filter((s) => s.activity.gap).length, 1);
  assert.equal(x.state().activity.ready, false);
});

test("reconnect announces a refused submission once and never retries it", async (t) => {
  let refuse;
  const x = await open(t, {
    send: () =>
      new Promise((_, reject) => {
        refuse = reject;
      }),
  });
  await x.ask("Run tests");
  await x.control({ degraded: true });
  refuse(new Error("sendAgentMessage rejected"));
  await settle();
  assert.equal(x.state().receipt.operations[0].status, "rejected");
  assert.deepEqual(x.replies(), []);
  await x.control({ degraded: false });
  await x.control({ degraded: false });
  assert.equal(x.replies().length, 1);
  assert.match(x.replies()[0], /rejected/);
  assert.equal(x.host.runCalls.length, 1);
  x.say("Please run those tests");
  await x.manager.stop(x.ref);
  assert.equal(x.host.sentMessages.length, 0);
});
test("a polite closing comma still allows a single action; conditionals and alternatives stay held", async (t) => {
  const x = await open(t);
  for (const prompt of [
    "Run the unit tests, please.",
    "Check if the server is running",
    "Run tests, deploy",
    "Deploy if tests pass",
    "Run this or that",
  ]) {
    x.say(prompt);
    await x.ask(prompt);
  }
  assert.deepEqual(
    (await x.history()).receipt.operations.map((op) => op.status),
    ["accepted", "accepted", "held", "held", "held"],
  );
  await x.ask("What failed?");
  assert.match(x.replies().at(-1), /No confirmed error/);
});
