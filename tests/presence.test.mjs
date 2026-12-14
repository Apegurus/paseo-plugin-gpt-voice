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

// A delegation is the model's decision to consult the agent, regardless of
// the language or complexity of the request. The final speech is authoritative.
test("ordinary Voice relays natural work and questions in either event order", async (t) => {
  for (const prompt of [
    "Ask the agent to draft an itinerary without asking Sam.",
    "Ask the agent to draft an invitation, don't send it.",
    "Ask the agent to draft the announcement without telling anyone.",
    "Tell the agent to never share keys with anyone.",
    "Ask the agent to stop using the background worker.",
    "Ask the agent to stop using the worker.",
    "Ask the agent to fix it without delegating to another agent.",
    "Pedile al agente que lo arregle sin delegar a otro agente.",
    "Is the server running?",
    "Does the build pass now?",
    "Why did the deploy fail?",
    "What's in the README?",
    "Which branch are we on?",
    "What time does my flight leave?",
    "Can you check how long this will take in current conditions?",
    "¿Cuánto demora la segunda opción que encontraste?",
    "Ask the agent for a rough estimate.",
    "¿Qué dice el informe?",
    "¿Hay errores en el log?",
    "How much did we spend last month?",
    "What does this reservation cost?",
    "Can you tell me what our return policy says?",
    "¿Cuándo vence la factura?",
    "Which of the offers you found has the best price?",
    "What car do you recommend? Check the latest prices first.",
    "Can you verify whether an invoice was sent?",
    "¿Podés verificar si hay un vuelo sin escalas?",
    "Why did the tests fail?",
    "Are the tests passing?",
    "Is CI green?",
    "Why is auth.ts returning 401?",
    "What errors are in the logs?",
    "How many tests failed?",
    "Where is SessionManager defined?",
    "What's in package.json?",
    "What branch are we on?",
    "Explain how the retry logic in server/speech.ts works.",
    "What does the contract say about termination?",
    "Can you tell me what's in the spreadsheet?",
    "¿Qué cambió en el archivo de configuración?",
    "¿Dónde está el presupuesto actualizado?",
    "How do I reproduce the bug you found?",
    "What is the second largest transaction in my account?",
    "How do I open this report?",
    "How do I run server/demo.ts?",
    "Can you check my train reservation?",
    "Can you build the presentation?",
    "¿Podés corregir el texto?",
    "Can you compare these offers?",
    "¿Podés verificar si la reserva sigue vigente?",
    "¿Cuántas pruebas tenemos?",
    "What is it doing? Then fix the failure.",
    "Pedile al agente que arme el borrador, pero no lo compartas.",
    "Pedile al agente que diseñe la campaña sin hablarle a la gente todavía.",
    "No, preguntale al agente.",
    "No pasa nada, preguntale al agente cómo va.",
    "No, mandale al agente el informe.",
    "Stop, ask the agent instead.",
    "Ask the agent to draft the reply but don't send it.",
    "Pedile al agente una propuesta sin preguntarle a Ana.",
    "Run the unit tests and report failures",
    "Fix the failing test in auth.ts",
    "Please draft a plan to replace the cache",
    "Create a branch, update docs, then run tests",
    "Check the deployment status and report back",
    "Explain the failure and propose a fix",
    "Why did the last attempt fail?",
    "Can you check if the tests passed?",
    "Run the tests, please.",
    "Approve the pull request with gh",
    "Reject null inputs in the parser",
    "Revisá los tres puntos, por favor, y preguntame si falta algo.",
    "この変更の理由を調べてください。",
    "أخبرني إذا كانت لديك أسئلة",
  ]) {
    for (const first of ["voice", "agent"]) {
      const x = await open(t);
      if (first === "voice") x.say(prompt);
      await x.ask(prompt);
      if (first === "agent") {
        assert.equal(x.host.runCalls.length, 0);
        x.say(prompt);
        await settle();
      }
      const { receipt } = await x.history();
      assert.deepEqual(
        receipt.operations.map((op) => op.status),
        ["accepted"],
        prompt,
      );
      assert.equal(x.host.runCalls.length, 1);
      assert.equal(x.host.runCalls[0].text.split("Requested task:\n").at(-1), prompt);
      await x.manager.stop(x.ref);
      assert.equal(x.host.runCalls.length, 1);
    }
  }
});
test("local evidence answers status, a work suffix reaches Paseo and missing evidence invites a lookup", async (t) => {
  const x = await open(t);
  x.say("What is it doing?");
  await x.ask("What is it doing?");
  assert.equal(x.host.runCalls.length, 1);
  await x.start();
  x.say("Show me the status.");
  await x.ask("Show me the status.");
  assert.equal(x.host.runCalls.length, 1);
  x.say("What is it doing? Then fix the failure.");
  await x.ask("What is it doing? Then fix the failure.");
  assert.equal(x.host.runCalls.length, 2);
});
test("a private-mode boundary invalidates outstanding speech and proposals, fresh work resumes", async (t) => {
  const x = await open(t);
  x.say("Run stale checks");
  await x.control({ mode: "brainstorm" });
  await x.control({ mode: "ordinary" });
  await x.ask("Run stale checks");
  x.say("run the type checker.");
  await x.ask("Run the type checker");
  await x.ask("Run the type checker");
  assert.equal(x.host.runCalls.length, 1);
  assert.match(x.host.runCalls[0].text, /run the type checker\./);
});
test("permission answers stay in Paseo, including in Spanish", async (t) => {
  const x = await open(t);
  await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
  for (const prompt of ["Yes, go ahead", "Sí", "Aprobado", "Continue the edit"]) {
    x.say(prompt);
    await x.ask(prompt);
  }
  await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
  x.say("Aprueba el permiso");
  await x.ask("Aprueba el permiso");
  await x.manager.stop(x.ref);
  assert.equal(x.host.runCalls.length + x.host.sentMessages.length, 0);
});

test("public results use the voice budget with secrets removed and the end preserved", async (t) => {
  for (const size of [2600, 16000]) {
    const reply =
      "Report. token=EXAMPLE_ONLY /projects/demo/local.txt " + "x".repeat(size) + " Final recommendation.";
    const x = await open(t, { runHandler: () => ({ status: "idle", reply }) });
    x.say("Run checks");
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
  await x.control({ updates: "detailed" });
  const baseline = reads;
  for (const text of ["I'll", " keep", " the", " existing", " peer", " muted."]) {
    x.timeline({ type: "assistant_message", text, messageId: "a" });
    t.mock.timers.tick(280);
    await settle();
  }
  assert.doesNotMatch(JSON.stringify(x.transport.sessionContexts), /existing peer muted/);
  x.say("Explain the proposed solution");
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
  x.say("Which files changed and why?");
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
  x.say("Run tests");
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

test("split proposals cannot execute half an utterance, in either event order", async (t) => {
  for (const first of [true, false]) {
    const x = await open(t);
    const speech = "Fix auth.ts and please run tests";
    if (first) x.say(speech);
    await x.ask("Fix auth.ts");
    await x.ask("Run tests");
    if (!first) {
      assert.equal(x.host.runCalls.length, 0);
      x.say(speech);
      await settle();
    }
    await x.ask("Run tests");
    assert.equal(x.host.runCalls.length, 1);
    assert.ok(x.host.runCalls[0].text.endsWith(speech));
    assert.deepEqual(x.replies(), []);
    assert.equal(x.state().receipt.drafts, 0);
    await x.manager.stop(x.ref);
  }
});
test("a delegation without speech expires, never borrows a later turn or starts work at close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const x = await open(t);
  await x.ask("Edit something");
  t.mock.timers.tick(6000);
  assert.match(x.replies().at(-1), /Nothing sent/);
  x.say("Edit something");
  await x.ask("Unheard");
  await x.manager.stop(x.ref);
  x.say("Unheard");
  assert.equal(x.host.runCalls.length, 0);
  assert.equal(x.host.sentMessages.length, 1);
  assert.doesNotMatch(x.host.sentMessages[0].text, /Unheard/);
});
test("an unmatched proposal leaves the real discussion eligible for the debrief", async (t) => {
  const x = await open(t);
  x.say("We prefer dark blue.");
  await x.ask("A model invention");
  x.say("Actually, green is better.");
  x.say("Run checks");
  await x.ask("Run checks");
  assert.equal(x.host.runCalls.length, 1);
  assert.match(x.host.runCalls[0].text, /green is better/);
  await x.manager.stop(x.ref);
  assert.equal(x.host.sentMessages.length, 1);
  assert.doesNotMatch(x.host.sentMessages[0].text, /invention/);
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
    x.say("Run checks");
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

test("a call boundary cannot leak the matching late speech into notes", async (t) => {
  for (const reason of ["permission", "switch", "connection", "brainstorm"]) {
    const x = await open(t);
    if (reason === "switch") await x.ask("Run the linter");
    if (reason === "permission") await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    if (reason === "connection") await x.control({ degraded: true });
    if (reason === "brainstorm" || reason === "switch") await x.control({ mode: "brainstorm" });
    if (reason !== "switch") await x.ask("Run the linter");
    if (reason === "permission") await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
    if (reason === "connection") await x.control({ degraded: false });
    if (reason === "brainstorm" || reason === "switch") await x.control({ mode: "ordinary" });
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
  x.say("Explain the proposed solution");
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /^Here is my plan: - Extract routing - Add tests/);
  x.timeline({ type: "assistant_message", text: "I will change the binding." });
  x.say("Explain the proposed solution");
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /^I will change the binding\./);
  x.timeline({ type: "assistant_message", text: "My approach is to retry once" });
  x.say("Explain the proposed solution");
  await x.ask("Explain the proposed solution");
  assert.match(x.replies().at(-1), /In progress. My approach is to retry once/);
});
test("an error from the completion waiter ends the observed turn without a separate hook", async (t) => {
  const x = await open(t, {
    runHandler: () => ({ status: "timeout" }),
    waitHandler: () => ({ status: "error" }),
  });
  x.say("Run checks");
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
test("one proposal can span multiple anonymous fragments", async (t) => {
  const x = await open(t);
  await x.start();
  for (const text of ["I'll", " keep", " the old code."]) x.timeline({ type: "assistant_message", text });
  assert.doesNotMatch(JSON.stringify(x.transport.sessionContexts), /old code/);
  x.say("Explain the proposed solution");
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
  x.say("Run tests");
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
  await x.manager.stop(x.ref);
  assert.equal(x.host.sentMessages.length, 0);
});

test("a hands-free check-in passes full answers to the worker and queues one chronological debrief", async (t) => {
  const x = await open(t, { runHandler: () => ({ status: "idle", reply: "Worker follow-up." }) });
  const expected = [],
    requests = [];
  for (let i = 1; i <= 15; i++) {
    const relayed = i >= 4 && i !== 13;
    const speech =
      i === 10
        ? "No cambies los archivos todavía."
        : i === 12
          ? "Por favor, pregunta qué estamos revisando."
          : "Answer number " + i;
    if (relayed) {
      await x.ask(i === 10 ? "cambies los archivos todavía" : i === 12 ? "revisando" : speech);
      assert.equal(x.host.runCalls.length, requests.length);
      requests.push(speech);
    }
    x.say(speech);
    await settle();
    const response =
      i === 6 ? "A long answer. " + "x".repeat(1850) + " End of answer." : "Response number " + i;
    x.cb.onTranscriptDone("assistant", response);
    expected.push("- User (voice): " + speech, "- Voice Assistant: " + response);
  }
  assert.equal(x.state().receipt.drafts, 0);
  assert.equal(requests.length, 11);
  assert.deepEqual(
    x.host.runCalls.map((m) => m.text.split("Requested task:\n").at(-1)),
    requests,
  );
  assert.deepEqual(x.replies(), Array(11).fill("Worker follow-up."));
  const [a, b] = await Promise.all([x.manager.stop(x.ref), x.manager.stop(x.ref)]);
  assert.equal(a.contextSynced && b.contextSynced, true);
  assert.equal(x.host.sentMessages.length, 1);
  const [notes] = x.host.sentMessages;
  assert.equal(notes.options.activeTurnBehavior, "queue");
  assert.match(notes.text, /^\[Voice Context Sync\]/);
  assert.match(notes.text, /Do not use tools, edit files or start work/);
  assert.deepEqual(notes.text.split("\n").slice(-expected.length), expected);
  assert.equal(a.receipt.operations.at(-1).included.length, 30);
  assert.equal(a.unsyncedTurns, 0);
  assert.equal((await x.history()).turns.filter((t) => t.delegated).length, 11);
});
test("an active turn alone is not evidence for a missing explanation", async (t) => {
  const x = await open(t);
  await x.start();
  x.say("Explain the proposed solution");
  await x.ask("Explain the proposed solution");
  assert.equal(x.host.runCalls.length, 1);
  assert.equal(x.replies().length, 0);
});
test("a word fragment inside an unrelated word cannot authorize work", async (t) => {
  const x = await open(t);
  await x.ask("test");
  x.say("The contest ended.");
  assert.equal(x.host.runCalls.length, 0);
  assert.match(x.replies()[0], /Nothing sent/);
});
test("switching modes while Paseo acknowledges a message retains the eventual answer", async (t) => {
  let release;
  const x = await open(t, {
    send: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    runHandler: () => ({ status: "idle", reply: "Checks passed." }),
  });
  x.say("Run checks");
  await x.ask("Run checks");
  await x.control({ mode: "brainstorm" });
  release();
  await settle();
  assert.deepEqual(x.replies(), ["Checks passed."]);
  assert.equal((await x.manager.stop(x.ref)).contextSynced, false);
});
test("mode changes keep the answer to an already accepted message", async (t) => {
  let finish;
  const x = await open(t, {
    runHandler: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  x.say("Run checks");
  await x.ask("Run checks");
  await x.control({ mode: "brainstorm" });
  x.say("Private idea");
  await x.control({ mode: "ordinary" });
  finish({ status: "idle", reply: "Tests passed." });
  await settle();
  assert.deepEqual(x.replies(), ["Tests passed."]);
  await x.manager.stop(x.ref);
  assert.doesNotMatch(x.host.sentMessages[0].text, /Private idea/);
});

test("an assistant preamble between the delegation and user transcript never consumes the request", async (t) => {
  for (const speechFirst of [true, false]) {
    const x = await open(t);
    const prompt = "Check the files, then summarize them.";
    if (speechFirst) x.say(prompt);
    else await x.ask(prompt);
    x.cb.onTranscriptDone("assistant", "I'll check.");
    if (speechFirst) await x.ask(prompt);
    else x.say(prompt);
    await settle();
    assert.equal(x.host.runCalls.length, 1, String(speechFirst));
    assert.ok(x.host.runCalls[0].text.endsWith(prompt));
    assert.deepEqual(x.replies(), []);
    const { turns } = await x.history();
    assert.ok(turns.find((v) => v.role === "user").delegated);
    assert.ok(!turns.find((v) => v.role === "assistant").delegated);
    await x.manager.stop(x.ref);
    assert.match(x.host.sentMessages[0].text, /I'll check\./);
  }
});
test("paraphrased blocked signals never claim the next unrelated Voice turn", async (t) => {
  for (const reason of ["permission", "brainstorm", "connection", "pending"]) {
    const x = await open(t);
    if (reason === "pending") await x.ask("A missing proposal");
    if (reason === "permission") await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    else if (reason === "connection") await x.control({ degraded: true });
    else await x.control({ mode: "brainstorm" });
    if (reason !== "pending") {
      x.say("Yes, go ahead");
      x.cb.onTranscriptDone("assistant", "I'll wait.");
      await x.ask(reason === "permission" ? "Approve this permission" : "Implement that change");
    }
    if (reason === "permission") await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
    else if (reason === "connection") await x.control({ degraded: false });
    else await x.control({ mode: "ordinary" });
    const prompt = "Run unit tests.";
    x.say(prompt);
    await x.ask(prompt);
    assert.equal(x.host.runCalls.length, 1, reason);
    assert.ok(x.host.runCalls[0].text.endsWith(prompt));
    const { contextSynced } = await x.manager.stop(x.ref);
    assert.equal(contextSynced, true, reason);
    assert.match(x.host.sentMessages[0].text, /Run unit tests/);
    assert.doesNotMatch(x.host.sentMessages[0].text, /go ahead|I'll wait|missing proposal/);
  }
});
test("empty final clears an interrupted caption and never reuses prior user speech", async (t) => {
  const x = await open(t);
  x.say("A prior turn");
  await x.control({ mode: "brainstorm" });
  x.cb.onTranscriptDelta("user", "A partial");
  x.cb.onTranscriptDone("user", " ");
  assert.equal(x.state().liveCaptionText, "");
  await x.control({ mode: "ordinary" });
  x.say("Ask about the status");
  await x.ask("Ask about the status");
  assert.equal(x.host.runCalls.length, 1);
  assert.equal((await x.history()).turns.length, 2);
});
test("speech punctuation and whole words in Chinese and Japanese can match a partial signal", async (t) => {
  for (const [text, signal] of [
    ["First, get two reports, then check in.", "First get two reports then check in"],
    ["この変更の理由を調べてください。", "理由を調べてください"],
    ["请问这次修改的原因是什么？", "修改的原因是什么"],
  ]) {
    const x = await open(t);
    await x.ask(signal);
    x.say(text);
    await settle();
    assert.equal(x.host.runCalls.length, 1);
    assert.ok(x.host.runCalls[0].text.endsWith(text));
  }
});
test("interruption acknowledges a dropped signal and keeps late speech private", async (t) => {
  for (const cause of ["connection", "mode", "approval"]) {
    const x = await open(t);
    await x.ask("Check the old task");
    if (cause === "connection") {
      await x.control({ degraded: true });
      assert.deepEqual(x.replies(), []);
      await x.control({ degraded: false });
    } else if (cause === "mode") {
      await x.control({ mode: "brainstorm" });
      await x.control({ mode: "ordinary" });
    } else {
      await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
      await x.manager.onAgentPermissionResolved(agentId, "p", "deny");
    }
    assert.match(x.replies().at(-1), /Nothing sent/);
    x.say("Check the old task, please.");
    x.say("New speech.");
    await x.manager.stop(x.ref);
    assert.doesNotMatch(x.host.sentMessages[0].text, /old task/);
  }
});

test("late permission speech and a rephrased blocked request cannot enter the debrief", async (t) => {
  for (const [prompt, speech] of [
    ["Approve this permission", "Yes, go ahead."],
    ["The user wants you to run the linter.", "Run the linter please"],
  ]) {
    const x = await open(t);
    await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    await x.ask(prompt);
    await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
    x.say(speech);
    x.say("Now check the documentation.");
    await x.ask("Now check the documentation.");
    await x.manager.stop(x.ref);
    assert.equal(x.host.runCalls.length, 1);
    assert.equal(x.host.sentMessages.length, 1);
    for (const m of [...x.host.runCalls, ...x.host.sentMessages]) assert.ok(!m.text.includes(speech));
  }
});

test("speech from a blocked interval cannot reuse a matching turn from before the boundary", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  for (const reason of ["permission", "brainstorm", "connection", "paraphrase", "approval"]) {
    const x = await open(t);
    const permission = reason === "permission" || reason === "approval";
    const connection = reason === "connection";
    const prior = "Run the linter";
    const prompt =
      reason === "paraphrase"
        ? "Use the old color scheme"
        : reason === "approval"
          ? "Approve the shell command"
          : prior;
    const speech =
      reason === "paraphrase"
        ? "Let's keep the navy palette."
        : reason === "approval"
          ? "Yes, approve it."
          : prior + " please";
    x.say(prior);
    x.cb.onTranscriptDone("assistant", "Understood.");
    if (permission) await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    else await x.control(connection ? { degraded: true } : { mode: "brainstorm" });
    await x.ask(prompt);
    if (permission) await x.manager.onAgentPermissionResolved(agentId, "p", "deny");
    else await x.control(connection ? { degraded: false } : { mode: "ordinary" });
    if (reason === "paraphrase" || reason === "approval") {
      x.cb.onTranscriptDone("user", "");
      t.mock.timers.tick(6000);
    }
    x.say(speech);
    x.say("Look up the weather widget.");
    await x.ask("Look up the weather widget.");
    const { turns } = await x.history();
    assert.equal(turns[2].private, true, reason);
    assert.equal(turns[3].delegated, true, reason);
    const end = await x.manager.stop(x.ref);
    assert.equal(end.contextSynced, true, reason);
    assert.equal(x.host.runCalls.length, 1, reason);
    assert.equal(x.host.sentMessages.length, 1, reason);
    for (const outbound of [...x.host.runCalls, ...x.host.sentMessages]) {
      assert.ok(!outbound.text.includes(speech), reason);
      assert.match(outbound.text, /Look up the weather widget/);
    }
  }
});
test("neither an unrelated nor an expired private turn accounts for a later request", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  for (const expired of [false, true]) {
    const x = await open(t);
    await x.control({ mode: "brainstorm" });
    x.say(expired ? "Use the red version" : "Check the layout.");
    if (expired) t.mock.timers.tick(6000);
    await x.ask("Use the red version");
    await x.control({ mode: "ordinary" });
    x.say("Keep that same colour for now.");
    x.say("Record this new note.");
    await x.ask("Record this new note.");
    const end = await x.manager.stop(x.ref);
    assert.equal(end.contextSynced, true);
    assert.equal(x.host.runCalls.length, 1);
    assert.equal(x.host.sentMessages.length, 1);
    for (const m of [...x.host.runCalls, ...x.host.sentMessages]) {
      assert.match(m.text, /Record this new note/);
      assert.doesNotMatch(m.text, /red version|layout|same colour/);
    }
  }
});
test("an unresolved private signal protects one ambiguous turn and the same words can be repeated hands-free", async (t) => {
  const x = await open(t);
  await x.control({ mode: "brainstorm" });
  await x.ask("No final for this signal");
  await x.control({ mode: "ordinary" });
  const speech = "Review the changes";
  x.say(speech);
  await x.ask(speech);
  assert.equal(x.host.runCalls.length, 0);
  assert.match(x.replies().at(-1), /Nothing sent.*Repeat/);
  await x.ask(speech);
  assert.equal(x.host.runCalls.length, 0);
  x.say(speech);
  await settle();
  assert.equal(x.host.runCalls.length, 1);
  const turns = (await x.history()).turns;
  assert.equal(turns[0].private, true);
  assert.equal(turns[1].delegated, true);
  await x.manager.stop(x.ref);
  assert.equal(x.host.sentMessages[0].text.split(speech).length, 2);
});
test("an explicit permission command is private even after the permission card has closed", async (t) => {
  const x = await open(t);
  for (const prompt of ["Yes, approve it.", "Sí, aprueba el permiso."]) {
    x.say(prompt);
    await x.ask(prompt);
  }
  await x.manager.stop(x.ref);
  assert.equal(x.host.runCalls.length + x.host.sentMessages.length, 0);
});

test("talking with Voice while the agent works does not create extra requests, in either wire order", async (t) => {
  for (const early of [false, true]) {
    const x = await open(t);
    const speak = async (text, proposal = text) => {
      if (early) await x.ask(proposal);
      x.say(text);
      if (!early) await x.ask(proposal);
      await settle();
    };
    await speak("Compará los horarios y avisame. Mientras tanto charlamos.");
    for (const text of [
      "No sé, a vos",
      "Personalmente, ¿qué se te ocurre que tengamos que probar acá?",
      "What do you personally think?",
      "Este... que espere una pausa natural si estamos en medio de una conversación",
    ])
      await speak(text);
    assert.equal(x.state().handoffsPaused, false);
    assert.equal(x.host.runCalls.length, 1);
    await speak("Pero sin preguntarle a la gente", "preguntarle a la gente");
    assert.equal(x.state().handoffsPaused, true);
    x.cb.onTranscriptDone("assistant", "Private answer.");
    await speak("Pensalo nomás, dale, preguntame");
    await speak("What would you pick for the private example?");
    assert.equal(x.host.runCalls.length, 1);
    await speak("Ahora sí, preguntale al agente por el itinerario.");
    assert.equal(x.state().handoffsPaused, false);
    assert.equal(x.host.runCalls.length, 2);
    assert.equal((await x.manager.stop(x.ref)).contextSynced, true);
    for (const m of [...x.host.runCalls, ...x.host.sentMessages]) {
      assert.doesNotMatch(m.text, /preguntarle|preguntame|private/i);
    }
    assert.match(x.host.sentMessages[0].text, /horarios[\s\S]*itinerario/);
    assert.match(x.host.runCalls[1].text, /itinerario/);
  }
});

test("sharing veto uses the full user turn and survives quoted instructions and an empty caption", async (t) => {
  for (const text of [
    "Don't ask the agent to research this.",
    "Don't delegate to another agent.",
    "Ask the agent to check it. Actually, don't ask the agent.",
    "Never share this with my agent.",
    "Without involving the agent, give me your opinion.",
    "No quiero que le preguntes al agente.",
    "No le preguntes al agente.",
    "Sin consultar al agente, pensalo vos.",
  ]) {
    const x = await open(t);
    await x.ask(text.split(" ").slice(-2).join(" "));
    x.say(text);
    assert.equal(x.state().handoffsPaused, true, text);
    x.cb.onTranscriptDone("assistant", "Resume handoffs");
    x.cb.onTranscriptDone("user", "");
    await x.ask("Now ask the agent about budget");
    x.say("More private discussion");
    assert.equal(x.state().handoffsPaused, true);
    assert.equal(x.host.runCalls.length, 0);
    assert.equal(x.manager.getStatus().activeSession.handoffsPaused, false);
    await x.control({ mode: "ordinary" });
    x.say("Ask the agent to draft an invitation without sending it.");
    await x.ask("Ask the agent to draft an invitation without sending it.");
    await x.manager.stop(x.ref);
    assert.equal(x.host.runCalls.length, 1);
    assert.equal(x.host.sentMessages.length, 1);
    for (const m of [...x.host.runCalls, ...x.host.sentMessages]) {
      assert.ok(!m.text.includes(text));
      assert.doesNotMatch(m.text, /private discussion|Resume handoffs/);
    }
  }
});

test("explicit resume by voice starts a new sharing interval without replaying prior speech", async (t) => {
  const x = await open(t);
  x.say("Don't ask the agent.");
  x.say("Review this private note");
  await x.ask("Review this private note");
  x.say("Resume handoffs");
  await x.ask("Resume handoffs");
  assert.equal(x.host.runCalls.length, 0);
  assert.equal(x.state().handoffsPaused, false);
  await x.ask("Find direct flights");
  x.say("Find direct flights");
  await settle();
  assert.equal(x.host.runCalls.length, 1);
  assert.doesNotMatch(x.host.runCalls[0].text, /private|Resume handoffs/);
});

test("agent results respect a hesitation, partial captions, barge-in and an uninterrupted natural pause", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const reply = "I found 12 options. Two are tentative. Which should I hold? Final word: faro";
  const x = await open(t, { runHandler: () => ({ status: "idle", reply }) });
  await x.control({ speaking: true });
  x.say("Ask the agent to compare the offers");
  await x.ask("Ask the agent to compare the offers");
  assert.equal(x.state().lastAgentReply, reply);
  assert.equal(x.manager.getStatus().activeSession.lastAgentReply, undefined);
  assert.equal(x.state().workState, "idle");
  t.mock.timers.tick(10000);
  assert.equal(x.replies().length, 0);
  x.cb.onTranscriptDelta("user", "Este");
  await x.control({ speaking: false });
  t.mock.timers.tick(3500);
  assert.equal(x.replies().length, 0);
  x.say("Este...");
  t.mock.timers.tick(100);
  x.cb.onTranscriptDone("assistant", "I'm listening.");
  t.mock.timers.tick(1600);
  assert.equal(x.replies().length, 0);
  await x.control({ speaking: true });
  t.mock.timers.tick(1700);
  x.say("I think I'll pick one.");
  await x.control({ speaking: false });
  t.mock.timers.tick(1000);
  assert.equal(x.replies().length, 0);
  t.mock.timers.tick(500);
  assert.deepEqual(x.replies(), [reply]);
  assert.match(
    x.transport.delegationContexts.filter((m) => m.channel === "commentary").at(-1).text,
    /Attribute.*agent.*ending/,
  );
  await x.control({ speaking: false });
  t.mock.timers.tick(9000);
  assert.deepEqual(x.replies(), [reply]);
  x.say("Read the agent’s last reply");
  await x.ask("Read the agent’s last reply");
  assert.equal(x.host.runCalls.length, 1);
  assert.deepEqual(x.replies(), [reply, reply]);
});

test("interrupt preserves a waiting answer while hang-up discards it without replaying work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const hangup of [true, false]) {
    const x = await open(t, {
      runHandler: () => ({ status: "idle", reply: "Your reservation is tentative." }),
    });
    await x.control({ speaking: true });
    x.say("Check my reservation");
    await x.ask("Check my reservation");
    if (hangup) await x.manager.stop(x.ref);
    else await x.control({ interrupt: true, speaking: false });
    t.mock.timers.tick(500);
    assert.deepEqual(x.replies(), []);
    t.mock.timers.tick(4500);
    assert.deepEqual(x.replies(), hangup ? [] : ["Your reservation is tentative."]);
    assert.equal(x.host.runCalls.length, 1);
    assert.equal((await x.history()).receipt.operations[0].execution, "completed");
  }
});

test("a shared host turn produces one attributed response for multiple accepted requests", async (t) => {
  const x = await open(t);
  for (const text of ["Compare the proposals", "Use the June dates"]) {
    x.say(text);
    await x.ask(text);
  }
  for (const entry of x.host.rows) if (entry.item.type === "user_message") entry.turnId = "shared";
  x.timeline({ type: "assistant_message", text: "The second offer runs through June." }, "shared");
  await x.finish("shared");
  await x.finish("shared");
  assert.deepEqual(x.replies(), ["The second offer runs through June."]);
  assert.equal(x.state().activeDelegations, 0);
  assert.deepEqual(
    (await x.history()).receipt.operations.map((op) => op.execution),
    ["completed", "completed"],
  );
});

test("completed work stays completed through a stale event and a Spanish progress question", async (t) => {
  const x = await open(t, { runHandler: () => ({ status: "idle", reply: "The outline is finished." }) });
  x.say("Write an outline");
  await x.ask("Write an outline");
  const turnId = x.state().activity.id;
  x.host.event({ type: "turn_started", turnId });
  await x.host.update({ status: "running", activeTurn: { turnId } });
  x.timeline({ type: "todo", items: [{ text: "Preparing a stale outline", status: "in_progress" }] }, turnId);
  x.say("¿Cómo va el agente?");
  await x.ask("¿Cómo va el agente?");
  assert.match(x.replies().at(-1), /completed/);
  assert.equal(x.state().workState, "idle");
  assert.equal(x.host.runCalls.length, 1);
  assert.doesNotMatch(x.state().activity.step, /stale/);
});

test("the initiative slider controls suggestions and groups progress without restricting work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  await x.start();
  await x.control({ speaking: false, updates: "on-demand" });
  const step = (text) => x.timeline({ type: "todo", items: [{ text, status: "in_progress" }] });
  step("Gathering sources");
  t.mock.timers.tick(5000);
  assert.deepEqual(x.spoken(), []);
  await x.control({ updates: "milestones" });
  step("Comparing dates");
  t.mock.timers.tick(1000);
  step("Comparing dates");
  t.mock.timers.tick(2000);
  step("Comparing time zones");
  t.mock.timers.tick(1000);
  assert.deepEqual(x.spoken(), ["Comparing dates"]);
  t.mock.timers.tick(14000);
  step("Summarizing responses");
  t.mock.timers.tick(2000);
  step("Comparing dates");
  t.mock.timers.tick(2000);
  assert.deepEqual(x.spoken(), ["Comparing dates", "Summarizing responses"]);
  await x.control({ updates: "detailed", concise: true });
  assert.match(x.transport.sessionContexts.at(-1).text, /Companion.*next step.*short sentence/);
  const request = "Ask the agent to compare the dates";
  x.say(request);
  await x.ask(request);
  assert.equal(x.host.runCalls.length, 1);
});

test("research, tools, assistants and nontechnical handoffs report only safe structured facts", async (t) => {
  for (const ending of ["The report is ready for review.", "El informe está listo para revisión."]) {
    const x = await open(t);
    await x.start();
    for (const [type, extra, expected] of [
      ["search", { toolName: "web_search", query: "PRIVATE" }, "Web search"],
      ["fetch", { url: "PRIVATE" }, "Fetch"],
      ["sub_agent", { log: "PRIVATE" }, "Agent consultation"],
      ["plain_text", { text: "PRIVATE", label: "PRIVATE" }, "Tool"],
      ["unknown", { input: "PRIVATE", output: "PRIVATE" }, "Tool"],
    ]) {
      x.timeline({
        type: "tool_call",
        callId: type,
        name: "PRIVATE",
        status: "completed",
        detail: { type, ...extra },
      });
      assert.equal(x.state().activity.step, expected + " completed");
    }
    x.timeline({ type: "assistant_message", text: ending });
    await x.finish();
    assert.equal(x.state().activity.ready, true);
    assert.doesNotMatch(JSON.stringify([x.state().activity, x.transport.sessionContexts]), /PRIVATE/);
  }
});

test("resuming in options protects an outstanding aside even if a reworded caption arrives late", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  x.say("Don't involve the agent.");
  await x.ask("Review the budget");
  await x.control({ mode: "ordinary" });
  t.mock.timers.tick(6000);
  x.say("The private number was twelve.");
  x.say("Ask the agent about the date");
  await x.ask("Ask the agent about the date");
  await x.manager.stop(x.ref);
  assert.equal(x.host.runCalls.length, 1);
  assert.equal(x.host.sentMessages.length, 1);
  for (const m of [...x.host.runCalls, ...x.host.sentMessages]) {
    assert.doesNotMatch(m.text, /private number|budget/);
    assert.match(m.text, /about the date/);
  }
});

test("an older upsert cannot silence an unrelated new agent turn", async (t) => {
  const x = await open(t, { runHandler: () => ({ status: "idle", reply: "Ready." }) });
  x.say("Prepare a brief");
  await x.ask("Prepare a brief");
  const turnId = x.state().activity.id;
  await x.start();
  await x.host.update({ status: "running", activeTurn: { turnId } });
  assert.equal(x.state().workState, "working");
  assert.equal(x.state().activity.id, "t");
});

test("a stale proposal from an aside never asks for repetition and a limited task can resume handoffs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const expired of [true, false]) {
    const x = await open(t);
    x.say("Stop asking the agent.");
    assert.equal(x.state().handoffsPaused, true);
    await x.ask("A paraphrased aside");
    if (expired) t.mock.timers.tick(6000);
    const request = "Now ask the agent to prepare the email, don't send it.";
    x.say(request);
    await x.ask(request);
    t.mock.timers.tick(6000);
    assert.deepEqual(x.spoken(), []);
    assert.deepEqual(x.replies(), []);
    assert.equal(x.state().handoffsPaused, false);
    assert.equal(x.host.runCalls.length, 1);
    assert.ok(x.host.runCalls[0].text.endsWith(request));
  }
});

test("readback uses the newest confirmed chat turn even during an aside and without a delegation", async (t) => {
  const x = await open(t, { runHandler: () => ({ status: "idle", reply: "The original answer." }) });
  x.say("Check the fare");
  await x.ask("Check the fare");
  const old = x.state().activity.id;
  await x.start();
  const reply = "The new fare is €45.\nOnly until Friday.";
  x.timeline({ type: "assistant_message", text: reply });
  await x.finish();
  await x.finish(old);
  assert.equal(x.state().lastAgentReply, reply);
  x.say("Don't ask the agent.");
  x.say("Read the agent’s last reply");
  const info = x.transport.sessionContexts.at(-1);
  assert.equal(info.channel, "commentary");
  assert.ok(info.text.includes(JSON.stringify(reply)));
  await x.ask("Read the agent’s last reply");
  assert.equal(x.replies().at(-1), reply);
  assert.equal(x.state().handoffsPaused, true);
  assert.equal(x.host.runCalls.length, 1);
});

test("a final answer fulfills its review watch before the first quiet media sample", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let complete;
  const x = await open(t, {
    runHandler: () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  });
  x.say("Prepare a report");
  await x.ask("Prepare a report");
  await x.control({ watch: true, workId: x.state().activity.id });
  assert.equal(x.state().activity.watching, true);
  const reply = "The report is ready for review.";
  complete({ status: "idle", reply });
  await settle();
  assert.deepEqual(x.replies(), [reply]);
  assert.equal(x.state().activity.watching, false);
  await x.control({ speaking: false });
  t.mock.timers.tick(6000);
  assert.deepEqual(x.spoken(), []);
});

test("an abandoned caption cannot indefinitely suppress an answer or become eligible for delivery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t, { runHandler: () => ({ status: "idle", reply: "The earlier train." }) });
  await x.control({ speaking: true });
  x.say("Compare trains");
  await x.ask("Compare trains");
  x.cb.onTranscriptDelta("assistant", "Unfinished aside");
  await x.control({ speaking: false });
  t.mock.timers.tick(7200);
  assert.deepEqual(x.replies(), []);
  await x.control({ speaking: true });
  t.mock.timers.tick(2000);
  assert.deepEqual(x.replies(), []);
  await x.control({ speaking: false });
  t.mock.timers.tick(2000);
  assert.deepEqual(x.replies(), ["The earlier train."]);
  const { receipt } = await x.manager.stop(x.ref);
  assert.equal(receipt.call.incomplete, true);
  assert.doesNotMatch(x.host.sentMessages[0].text, /Unfinished aside/);
});

test("a topic change during guided work stays with Voice even when the service proposes it", async (t) => {
  for (const early of [false, true]) {
    const x = await open(t);
    const propose = async (text) => {
      if (early) await x.ask(text);
      x.say(text);
      if (!early) await x.ask(text);
      await settle();
    };
    await propose(
      "Bueno, ¿estás listo para empezar la prueba interactiva conmigo? Por favor, guíame paso a paso",
    );
    await propose("Dale, guíame, no esperes");
    assert.equal(x.host.runCalls.length, 2);
    for (const text of [
      "Este, ¿qué auto me recomendás? Mitsubishi o Mercedes-Benz",
      "Este ,¿qué es lo que vos considerás que hay que tomar en cuenta a la hora de elegir un tren?",
      "What car do you recommend?",
      "What is the capital of Italy",
      "What is the second largest planet?",
      "How many days are in a week?",
      "How do I choose a seat?",
      "What is a layover?",
      "What's your opinion on night trains?",
      "Which car would you pick for a family?",
      "What should I consider when picking a route?",
      "¿Qué me sugerís para el viaje?",
      "¿Vos qué pensás del tren?",
      "What do you personally think we should try?",
      "¿Cómo se hace un presupuesto?",
      "How do I check train fares?",
      "What would you pick for the trip?",
      "What would you do in my situation?",
      "¿Qué tenemos que considerar al elegir un hotel?",
      "Can you recommend a book?",
      "¿Cómo se elige un buen hotel?",
    ]) {
      await propose(text);
      assert.equal(x.host.runCalls.length, 2, text);
      assert.match(x.transport.delegationContexts.at(-1).text, /Answer directly/, text);
    }
    assert.equal(x.state().handoffsPaused, false);
    await propose("Ask the agent which car it recommends.");
    await propose("¿Podés verificar los precios?");
    await propose("Bueno, ¿cuál es el segundo");
    await propose("What about the second option?");
    await propose("What did you find?");
    assert.equal(x.host.runCalls.length, 7);
    assert.deepEqual(x.replies(), []);
    await x.manager.stop(x.ref);
    assert.equal(x.host.sentMessages.length, 1);
    assert.match(x.host.sentMessages[0].text, /Mitsubishi[\s\S]*elegir un tren/);
  }
});

test("ambiguous references ask who should answer instead of guessing at work", async (t) => {
  for (const text of ["Can you handle that?", "¿Y el segundo?"]) {
    const x = await open(t);
    x.say(text);
    await x.ask(text);
    await x.ask(text);
    assert.equal(x.host.runCalls.length, 0);
    assert.equal(x.replies().length, 1);
    assert.match(x.replies()[0], /my answer.*your agent/);
    const clear = "Ask the agent for the second option.";
    x.say(clear);
    await x.ask(clear);
    assert.equal(x.host.runCalls.length, 1);
  }
});

test("an unmatched or missing proposal on spoken resume reports once and allows a hands-free retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const order of ["early", "late", "missing"]) {
    const x = await open(t);
    x.say("Don't ask the agent.");
    x.say("Private example.");
    const request = "Now ask the agent to research direct trains.";
    const paraphrase = "Can you find train tickets?";
    if (order === "early") await x.ask(paraphrase);
    x.say(request);
    if (order === "late") await x.ask(paraphrase);
    assert.equal(x.state().handoffsPaused, false);
    t.mock.timers.tick(4900);
    assert.deepEqual(x.spoken(), []);
    t.mock.timers.tick(5200);
    assert.match(x.state().lastError, /Nothing sent/);
    assert.match(x.spoken()[0], /Nothing sent.*repeat/);
    assert.equal(x.spoken().length, 1);
    assert.deepEqual(x.replies(), []);
    assert.equal(x.host.runCalls.length, 0);
    await x.ask(request);
    assert.equal(x.host.runCalls.length, 0);
    x.say(request);
    await settle();
    assert.equal(x.host.runCalls.length, 1);
    assert.equal(x.state().lastError, null);
    await x.manager.stop(x.ref);
    for (const m of [...x.host.runCalls, ...x.host.sentMessages])
      assert.doesNotMatch(m.text, /Private example|find train tickets/);
  }
});

test("a better proposal can settle a resume, and a pending warning waits through disconnect or expires at hang-up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const next of ["match", "disconnect", "hangup"]) {
    const x = await open(t);
    x.say("Sin preguntarle al agente.");
    const request = "Ahora sí, preguntale al agente por el itinerario.";
    x.say(request);
    await x.ask("Buscá trenes.");
    if (next === "match") await x.ask(request);
    if (next === "disconnect") await x.control({ degraded: true });
    if (next === "hangup") {
      const { receipt } = await x.manager.stop(x.ref);
      assert.equal(receipt.call.incomplete, true);
    }
    t.mock.timers.tick(6500);
    assert.deepEqual(x.spoken(), []);
    assert.deepEqual(x.replies(), []);
    assert.equal(x.host.runCalls.length, Number(next === "match"));
    if (next === "disconnect") {
      await x.control({ degraded: false });
      assert.equal(x.spoken().length, 1);
      assert.match(x.spoken()[0], /Nothing sent/);
    }
  }
});

test("finishing one speaker's turn never renews the other speaker's abandoned caption", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const age of [6500, 10000]) {
    const x = await open(t, { runHandler: () => ({ status: "idle", reply: "The earlier train." }) });
    await x.control({ speaking: false });
    x.cb.onTranscriptDelta("assistant", "Orphaned caption");
    t.mock.timers.tick(age);
    x.cb.onTranscriptDelta("user", "Compare");
    x.say("Compare trains");
    await x.ask("Compare trains");
    t.mock.timers.tick(1250);
    assert.deepEqual(x.replies(), []);
    if (age < 8000) {
      t.mock.timers.tick(250); // The first speaker's original deadline.
      assert.deepEqual(x.replies(), []);
      t.mock.timers.tick(450); // Check for quiet audio.
    } else t.mock.timers.tick(50);
    assert.deepEqual(x.replies(), ["The earlier train."]);
    const { receipt } = await x.manager.stop(x.ref);
    assert.equal(receipt.call.incomplete, true);
    assert.doesNotMatch(x.host.sentMessages[0].text, /Orphaned caption/);
  }
});

test("specific follow-ups reach both ongoing work and an idle chat with prior agent answers", async (t) => {
  for (const prior of [true, false]) {
    const x = await open(t, {
      initialRows: prior
        ? [
            { seq: 1, item: { type: "user_message", text: "Compare the trips." } },
            { seq: 2, item: { type: "assistant_message", text: "Two options. Direct and flexible." } },
          ]
        : [],
    });
    if (!prior) {
      x.say("Compare the trips");
      await x.ask("Compare the trips");
    }
    for (const text of [
      "What time does the direct train leave?",
      "Is seat reservation included?",
      "Which station does it depart from?",
      "How much is the flexible ticket?",
      "Which hotel has free cancellation?",
      "¿Cuál es el precio del boleto?",
      "¿Es reembolsable la tarifa?",
      "What did you find?",
      "What about the second option?",
      "¿Y el segundo?",
    ]) {
      const before = x.host.runCalls.length;
      await x.ask(text);
      x.say(text);
      await settle();
      assert.equal(x.host.runCalls.length, before + 1, text);
      assert.ok(x.host.runCalls.at(-1).text.endsWith(text));
    }
  }
});

test("a late proposal for a missed resume does not ask twice or block a new retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  const request = "Now ask the agent to research direct trains.";
  x.say("Don't ask the agent.");
  x.say(request);
  x.say("I'm here.");
  await x.ask(request);
  t.mock.timers.tick(6000);
  assert.equal(x.host.runCalls.length, 0);
  assert.equal(x.spoken().length, 1);
  assert.deepEqual(x.replies(), []);
  await x.ask(request);
  x.say(request);
  await settle();
  assert.equal(x.host.runCalls.length, 1);
});

test("a reply arriving mid-conversation reaches Voice once, only at the pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let finish;
  const x = await open(t, {
    runHandler: () => new Promise((resolve) => {
      finish = resolve;
    }),
  });
  const request = "Check the reservation and tell me the price.";
  const reply = "The confirmed price for the family plan is 42 euros.";
  const background = () =>
    JSON.stringify([
      ...x.transport.briefings,
      ...x.transport.sessionContexts,
      ...x.transport.delegationContexts.filter((m) => m.channel === "commentary"),
    ]);
  x.say(request);
  await x.ask(request);
  x.say("While we wait, recap the agenda.");
  await x.control({ speaking: true });
  x.cb.onTranscriptDelta("assistant", "Today's agenda");
  finish({ status: "idle", reply });
  await settle();
  t.mock.timers.tick(500);
  await settle();
  assert.equal(x.state().lastAgentReply, reply);
  assert.deepEqual(x.replies(), []);
  assert.doesNotMatch(background(), /42 euros|Check the reservation|Requested task/);

  x.cb.onTranscriptDone("assistant", "Today's agenda starts with lunch.");
  await x.control({ speaking: false });
  t.mock.timers.tick(1400);
  await x.finish(x.state().activity.id);
  t.mock.timers.tick(4000);
  await settle();
  assert.deepEqual(x.replies(), [reply]);
  assert.doesNotMatch(background(), /42 euros|Check the reservation|Requested task/);
  assert.equal(x.host.runCalls.length, 1);
  assert.equal(x.spoken().length, 0);
});

test("chat refresh separates live handoffs by identity even before the completion event", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  const request = "Compare the offers.";
  const reply = "My proposal is to take the annual option.";
  x.say(request);
  await x.ask(request);
  const turn = x.state().activity.id;
  const row = x.host.rows.find((r) => r.item.type === "user_message");
  row.item.clientMessageId = row.item.messageId;
  row.item.messageId = "host-id";
  await x.control({ speaking: true });
  x.timeline({ type: "assistant_message", text: reply }, turn);
  x.timeline({ type: "user_message", text: request, messageId: "typed" }, "other");
  x.timeline({ type: "assistant_message", text: "The typed answer." }, "other");
  await x.host.update({ status: "idle" });
  t.mock.timers.tick(300);
  await settle();
  const updates = () => x.transport.briefings.flatMap((b) => b.history.map((h) => h.text));
  assert.deepEqual(updates(), [request, "The typed answer."]);
  assert.doesNotMatch(JSON.stringify(x.transport.sessionContexts), /annual option/);
  await x.finish(turn);
  await x.control({ speaking: false });
  t.mock.timers.tick(1500);
  await settle();
  assert.deepEqual(x.replies(), [reply]);
  assert.deepEqual(updates(), [request, "The typed answer."]);

  // An unrelated agent turn with identical text is still a new update.
  x.timeline({ type: "assistant_message", text: reply }, "another");
  await x.finish("another");
  t.mock.timers.tick(300);
  await settle();
  assert.deepEqual(updates(), [request, "The typed answer.", reply]);
});

test("a fast projection and late text after cancellation stay out of chat updates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let accept;
  const x = await open(t, {
    send: () => new Promise((resolve) => {
      accept = resolve;
    }),
  });
  const request = "Draft an invitation.";
  x.say(request);
  await x.ask(request);
  const { text, options } = x.host.runCalls[0];
  const turn = "turn-" + options.messageId;
  x.timeline({ type: "user_message", text, clientMessageId: options.messageId }, turn);
  x.timeline({ type: "assistant_message", text: "Early invitation." }, turn);
  await x.host.update({ status: "idle" });
  t.mock.timers.tick(300);
  await settle();
  assert.equal(x.state().activeDelegations, 0);
  assert.deepEqual(x.transport.briefings, []);
  accept();
  await settle();
  assert.equal(x.state().activeDelegations, 1);
  await x.manager.onAgentTurnEnded(agentId, "canceled", turn);
  // Evict the request row, leaving only the known turn ID for the late text.
  for (let i = 0; i < 120; i++) x.timeline({ type: "reasoning", text: "..." }, turn);
  x.timeline({ type: "assistant_message", text: "Canceled invitation." }, turn);
  x.timeline({ type: "user_message", text: "Unrelated note." }, "typed");
  await x.host.update({ status: "idle" });
  t.mock.timers.tick(300);
  await settle();
  assert.deepEqual(x.transport.briefings.flatMap((b) => b.history.map((h) => h.text)), ["Unrelated note."]);
  assert.deepEqual(x.replies(), []);
});

for (const mode of ["normal", "watch", "readback", "watch and readback"]) {
  test("a quiet pause before acceptance never adds a second announcement · " + mode, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const ack = Promise.withResolvers();
    const x = await open(t, { send: () => ack.promise });
    await x.control({ speaking: false });
    const request = "Compare the offers.";
    const reply = "The annual option saves €40. Ready for review.";
    x.say(request);
    await x.ask(request);
    const { text, options } = x.host.runCalls[0];
    const turn = "turn-" + options.messageId;
    x.timeline({ type: "user_message", text, clientMessageId: options.messageId }, turn);
    if (mode.includes("watch")) await x.control({ watch: true, workId: turn });
    x.timeline({ type: "assistant_message", text: reply }, turn);
    await x.finish(turn);
    assert.equal(x.state().lastAgentReply, reply);
    const readback = mode.includes("readback");
    if (readback) {
      x.say("Read the agent’s last reply");
      assert.equal(x.transport.sessionContexts.filter((c) => c.text.includes(reply)).length, 1);
    }
    t.mock.timers.tick(5000);
    await settle();
    assert.deepEqual(x.spoken(), []);
    assert.deepEqual(x.replies(), []);
    ack.resolve();
    await settle();
    t.mock.timers.tick(5000);
    await settle();
    assert.deepEqual(x.replies(), readback ? [] : [reply]);
    assert.deepEqual(x.spoken(), []);
    assert.equal(x.state().activity.watching, false);
    assert.equal(x.state().receipt.operations[0].execution, "completed");
    assert.equal(x.host.runCalls.length, 1);
  });
}

test("a pending result does not silence unrelated typed work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const ack = Promise.withResolvers();
  const x = await open(t, { send: () => ack.promise });
  await x.control({ speaking: false });
  x.say("Compare the offers.");
  await x.ask("Compare the offers.");
  const { text, options } = x.host.runCalls[0];
  const turn = "turn-" + options.messageId;
  x.timeline({ type: "user_message", text, messageId: options.messageId }, turn);
  x.timeline({ type: "assistant_message", text: "The annual option saves €40." }, turn);
  await x.finish(turn);
  await x.start();
  await x.control({ watch: true, workId: "t" });
  x.timeline({ type: "assistant_message", text: "The itinerary is ready for review." });
  await x.finish();
  t.mock.timers.tick(5000);
  assert.deepEqual(x.spoken(), ["The work is ready for review."]);
  ack.resolve();
  await settle();
  t.mock.timers.tick(5000);
  assert.deepEqual(x.replies(), ["The annual option saves €40."]);
  assert.equal(x.state().lastAgentReply, "The itinerary is ready for review.");
});
