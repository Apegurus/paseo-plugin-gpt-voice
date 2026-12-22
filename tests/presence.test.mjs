import { test } from "node:test";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
import { createFakePaseo, createFakeTransport } from "./host.mjs";

const { VoiceSessionManager } = await import("../server/session-manager.ts");
const { DEFAULT_GPT_VOICE_SETTINGS } = await import("../shared/settings.ts");
// Tests that are not about timing run without the pause before an answer.
const instant = { ...DEFAULT_GPT_VOICE_SETTINGS, answerDelay: 0 };
// Timing tests run with the saved pause, 2 seconds by default.
const paused = { readSettings: async () => DEFAULT_GPT_VOICE_SETTINGS };
const agentId = "agent_test_1";
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function open(t, options = {}, managerOptions = {}) {
  const host = createFakePaseo({ runHandler: () => new Promise(() => {}), ...options });
  const transport = createFakeTransport();
  const manager = new VoiceSessionManager(transport.adapter, {
    readSettings: async () => instant,
    ...managerOptions,
  });
  t.after(() => manager.dispose());
  const { sessionId, owner } = await manager.start(host.api, { agentId, offerSdp: "v=0 synthetic" });
  const ref = { sessionId, owner, agentId };
  const cb = transport.getCallbacks();
  let n = 0;
  const say = (text) => cb.onTranscriptDone("user", text);
  // The service reports a word it recognised while the user is still talking.
  const words = (text) => cb.onTranscriptDelta("user", text);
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
    words,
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
test("ready notices use the complete handoff, wait for the pause, and fire once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const ending of [
    "Ready for review.",
    "Not ready for review.",
    "Ready for review?",
    "It might be ready for review.",
    "```\nReady for review.\n```",
  ]) {
    const x = await open(t, {}, paused);
    await x.start();
    await x.control({ watch: true, workId: "t" });
    const prefix = "A".repeat(297) + ". ";
    x.timeline({ type: "assistant_message", text: prefix + "Checking." });
    x.timeline({
      type: "assistant_message",
      text: prefix + "Checking. " + "Completed the tests. ".repeat(20) + ending,
    });
    await x.finish();
    t.mock.timers.tick(1900);
    assert.equal(x.spoken().length, 0);
    const ready = ending === "Ready for review.";
    assert.equal(x.state().activity.ready, ready, ending);
    t.mock.timers.tick(200);
    await x.finish();
    t.mock.timers.tick(5000);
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
  assert.deepEqual(x.replies(), ["Agent: All 31 checks passed."]);
  assert.equal(x.host.runCalls.length, 1);
});
test("a short reconnect preserves outstanding approval alerts but never reads a resolved one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const resolved of [true, false]) {
    const x = await open(t);
    await x.control({ degraded: true });
    await x.manager.onAgentPermissionRequested(agentId, "a", "edit");
    if (resolved) await x.manager.onAgentPermissionResolved(agentId, "a", "deny");
    t.mock.timers.tick(800);
    assert.equal(x.spoken().length, 0);
    await x.control({ degraded: false });
    t.mock.timers.tick(600);
    assert.equal(x.spoken().length, resolved ? 0 : 1);
    if (!resolved) assert.match(x.spoken()[0], /^Paseo: The agent is waiting for a permission/);
    await x.manager.stop(x.ref);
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
    assert.deepEqual(x.replies(), resume ? ["Agent: Final line."] : []);
    assert.equal(x.host.runCalls.length, 1);
  }
});
test("a permission or canceled watch suppresses a pending review announcement", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const cancel of [true, false]) {
    const x = await open(t, {}, paused);
    await x.start();
    await x.control({ watch: true, workId: "t", updates: "on-demand" });
    x.timeline({ type: "assistant_message", text: "Ready for review." });
    await x.finish();
    if (cancel) await x.control({ watch: false, workId: "t" });
    else await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    t.mock.timers.tick(5000);
    assert.deepEqual(x.spoken(), []);
    if (!cancel) {
      await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
      t.mock.timers.tick(2100);
      assert.equal(x.spoken().length, 1);
    }
    await x.manager.stop(x.ref);
  }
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

test("an active turn alone is not evidence for a missing explanation", async (t) => {
  const x = await open(t);
  await x.start();
  x.say("Explain the proposed solution");
  await x.ask("Explain the proposed solution");
  assert.equal(x.host.runCalls.length, 1);
  assert.equal(x.replies().length, 0);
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
  assert.deepEqual(x.replies(), ["Agent: Checks passed."]);
  assert.equal((await x.manager.stop(x.ref)).contextSynced, false);
});
test("mode changes keep the answer to an already accepted message", async (t) => {
  let finish;
  const x = await open(
    t,
    {
      runHandler: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
    { readSettings: async () => ({ ...instant, syncBrainstormNotes: false }) },
  );
  x.say("Run checks");
  await x.ask("Run checks");
  await x.control({ mode: "brainstorm" });
  x.say("Private idea");
  await x.control({ mode: "ordinary" });
  finish({ status: "idle", reply: "Tests passed." });
  await settle();
  assert.deepEqual(x.replies(), ["Agent: Tests passed."]);
  await x.manager.stop(x.ref);
  assert.doesNotMatch(x.host.sentMessages[0].text, /Private idea/);
});

test("empty final clears an interrupted caption and never reuses prior user speech", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const x = await open(t);
  x.say("A prior turn");
  await x.control({ mode: "brainstorm" });
  x.cb.onTranscriptDelta("user", "A partial");
  x.cb.onTranscriptDone("user", " ");
  assert.equal(x.state().liveCaptionText, "");
  await x.control({ mode: "ordinary" });
  t.mock.timers.tick(1600);
  x.say("Ask about the status");
  await x.ask("Ask about the status");
  assert.equal(x.host.runCalls.length, 1);
  assert.equal((await x.history()).turns.length, 2);
});
test("interrupt preserves a waiting answer while hang-up discards it without replaying work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const hangup of [true, false]) {
    const x = await open(
      t,
      { runHandler: () => ({ status: "idle", reply: "Your reservation is tentative." }) },
      paused,
    );
    x.say("Check my reservation");
    await x.ask("Check my reservation");
    // The hand-off holds the floor for Voice's acknowledgement: two seconds
    // for the user's words to be recognised, then the pause.
    t.mock.timers.tick(3500);
    if (hangup) await x.manager.stop(x.ref);
    else await x.control({ interrupt: true });
    // Interrupt takes the floor like a spoken word. The pause starts again.
    t.mock.timers.tick(1900);
    assert.deepEqual(x.replies(), []);
    t.mock.timers.tick(200);
    assert.deepEqual(x.replies(), hangup ? [] : ["Agent: Your reservation is tentative."]);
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
  assert.deepEqual(x.replies(), ["Agent: The second offer runs through June."]);
  assert.equal(x.state().activeDelegations, 0);
  assert.deepEqual(
    (await x.history()).receipt.operations.map((op) => op.execution),
    ["completed", "completed"],
  );
});

test("the initiative slider controls suggestions and groups progress without restricting work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  await x.start();
  await x.control({ updates: "on-demand" });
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
  assert.deepEqual(x.spoken(), ["Agent step: Comparing dates"]);
  t.mock.timers.tick(14000);
  step("Summarizing responses");
  t.mock.timers.tick(2000);
  step("Comparing dates");
  t.mock.timers.tick(2000);
  assert.deepEqual(x.spoken(), ["Agent step: Comparing dates", "Agent step: Summarizing responses"]);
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
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
  assert.equal(x.state().activity.watching, false);
  t.mock.timers.tick(6000);
  assert.deepEqual(x.spoken(), []);
});

test("Voice's own unfinished caption holds an answer only for a pause after its last word, and never reaches the notes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t, { runHandler: () => ({ status: "idle", reply: "The earlier train." }) }, paused);
  x.cb.onTranscriptDelta("assistant", "Orphaned caption");
  t.mock.timers.tick(6500);
  x.words("Compare");
  x.say("Compare trains");
  await x.ask("Compare trains");
  // Voice keeps captioning and the turn never ends. Its last word counts as
  // heard two seconds late, and the pause follows.
  t.mock.timers.tick(1000);
  x.cb.onTranscriptDelta("assistant", " still going");
  t.mock.timers.tick(3900);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.replies(), ["Agent: The earlier train."]);
  const { receipt } = await x.manager.stop(x.ref);
  assert.equal(receipt.call.incomplete, true);
  assert.doesNotMatch(x.host.sentMessages[0].text, /Orphaned caption/);
});

test("an alert that joins a waiting progress notice gets its own full pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t, {}, paused);
  await x.start();
  x.timeline({ type: "todo", items: [{ text: "Comparing dates", status: "in_progress" }] });
  t.mock.timers.tick(1900);
  assert.deepEqual(x.spoken(), []);
  await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
  t.mock.timers.tick(1900);
  assert.deepEqual(x.spoken(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.spoken(), [
    "Paseo: The agent is waiting for a permission. Only the user can decide it, on the Paseo permission card.",
  ]);
  t.mock.timers.tick(20000);
  assert.equal(x.spoken().length, 1);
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

test("a reply arriving mid-conversation reaches Voice once, only at the pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let finish;
  const x = await open(
    t,
    {
      runHandler: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    },
    paused,
  );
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
  x.cb.onTranscriptDelta("assistant", "Today's agenda");
  finish({ status: "idle", reply });
  await settle();
  t.mock.timers.tick(500);
  await settle();
  assert.equal(x.state().lastAgentReply, reply);
  assert.deepEqual(x.replies(), []);
  assert.doesNotMatch(background(), /42 euros|Check the reservation|Requested task/);

  x.cb.onTranscriptDone("assistant", "Today's agenda starts with lunch.");
  // The user answers Voice. The reply keeps waiting on their words.
  x.words("Thanks, and");
  t.mock.timers.tick(1400);
  await x.finish(x.state().activity.id);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(4000);
  await settle();
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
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
  t.mock.timers.tick(1500);
  await settle();
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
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
    send: () =>
      new Promise((resolve) => {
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
  assert.deepEqual(
    x.transport.briefings.flatMap((b) => b.history.map((h) => h.text)),
    ["Unrelated note."],
  );
  assert.deepEqual(x.replies(), []);
});

for (const mode of ["normal", "watch"]) {
  test("a quiet pause before acceptance never adds a second announcement · " + mode, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const ack = Promise.withResolvers();
    const x = await open(t, { send: () => ack.promise });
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
    t.mock.timers.tick(5000);
    await settle();
    assert.deepEqual(x.spoken(), []);
    assert.deepEqual(x.replies(), []);
    ack.resolve();
    await settle();
    t.mock.timers.tick(5000);
    await settle();
    assert.deepEqual(x.replies(), ["Agent: " + reply]);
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
  assert.deepEqual(x.spoken(), ["Paseo: The work is ready for review."]);
  ack.resolve();
  await settle();
  t.mock.timers.tick(5000);
  assert.deepEqual(x.replies(), ["Agent: The annual option saves €40."]);
  assert.equal(x.state().lastAgentReply, "The itinerary is ready for review.");
});
