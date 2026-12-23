import { test } from "node:test";
import assert from "node:assert/strict";
import "./ts-loader.mjs";
import { createFakePaseo, createFakeTransport } from "./host.mjs";

const { VoiceSessionManager } = await import("../server/session-manager.ts");
const { scrubVoiceText } = await import("../server/context.ts");
const { serializeBoundedBriefing } = await import("../server/gpt-live.ts");
const { DEFAULT_GPT_VOICE_SETTINGS } = await import("../shared/settings.ts");
// Tests that are not about timing run without the pause before an answer.
const instant = { ...DEFAULT_GPT_VOICE_SETTINGS, answerDelay: 0 };
// Timing tests run with the saved pause, 2 seconds by default.
const paused = { readSettings: async () => DEFAULT_GPT_VOICE_SETTINGS };
// The option that adds Brainstorm to the end-of-call notes, switched off.
const brainstormPrivate = {
  readSettings: async () => ({ ...instant, syncBrainstormNotes: false }),
};
const agentId = "agent_test_1";
const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
};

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
  return {
    manager,
    host,
    transport,
    cb,
    ref,
    say: (text) => cb.onTranscriptDone("user", text),
    // The service reports a word it recognised while the user is still talking.
    words: (text) => cb.onTranscriptDelta("user", text),
    voice: (text) => cb.onTranscriptDone("assistant", text),
    ask: async (prompt) => {
      cb.onDelegation({ delegationId: "d" + ++n, prompt });
      await settle();
    },
    timeline: (item, turnId = "t") => host.event({ type: "timeline", turnId, item }),
    control: (input) => manager.control({ ...ref, ...input }),
    // Leave Brainstorm and let the window for a trailing transcript pass.
    voiceMode: async () => {
      await manager.control({ ...ref, mode: "ordinary" });
      t.mock.timers.tick(1600);
    },
    state: () => manager.getStatus(agentId, owner).activeSession,
    history: () => manager.history(host.api, ref),
    sent: () => host.runCalls.map((c) => c.text),
    task: (i = -1) => host.runCalls.at(i).text.split("Requested task:\n").at(-1),
    notes: () => host.sentMessages.map((m) => m.text).filter((m) => m.startsWith("[Voice Context Sync]")),
    spoken: () => transport.sessionContexts.filter((c) => c.channel === "speakable").map((c) => c.text),
    replies: () => transport.delegationContexts.filter((c) => c.channel === "speakable").map((c) => c.text),
  };
}

test("the agent gets the request Voice wrote, with the user's own words as context, in either wire order", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  for (const [words, request] of [
    ["Dale, hacelo nomás", "Implementá el caché con un TTL de cinco minutos, como lo conversamos."],
    ["Yes, do that", "Migrate the billing module to the new API and keep the old endpoints working."],
    ["Book the 9:30 one for 2 people", "Book the nine thirty train for two people."],
    ["Um, so, could you, like, check the logs?", "Check the logs."],
  ]) {
    for (const first of ["speech", "request"]) {
      const x = await open(t);
      x.say("I think the cache needs a five minute TTL.");
      x.voice("That sounds reasonable.");
      t.mock.timers.tick(3000);
      if (first === "speech") x.say(words);
      await x.ask(request);
      if (first === "request") {
        assert.equal(x.host.runCalls.length, 0);
        x.say(words);
        await settle();
      }
      assert.equal(x.host.runCalls.length, 1, words);
      assert.equal(x.task(), request);
      assert.match(x.sent()[0], /User \(voice\): I think the cache needs a five minute TTL\./);
      assert.ok(x.sent()[0].includes("- User (voice): " + words));
      assert.match(x.transport.delegationContexts.at(-1).text, /The agent has this request/);
      assert.deepEqual(x.replies(), []);
    }
  }
});

test("no wording keeps a request from the agent or stops later ones", async (t) => {
  const x = await open(t);
  const requests = [
    "Don't use the old API, ask the agent to migrate it.",
    "Don't tell them yet, but ask the agent to draft the email.",
    "Ask the agent to fix the crash without using the worker thread.",
    "Which approach would you pick? Implement that one.",
    "No lo compartas todavía, pero pedile al agente que arme el borrador.",
    "What is it doing?",
    "Read the agent's last reply and then fix what it found.",
    "Open /projects/demo/config.ts and set token: 42 and password: hunter2.",
  ];
  for (const text of requests) {
    x.say(text);
    await x.ask(text);
  }
  assert.deepEqual(
    x.host.runCalls.map((c) => c.text.split("Requested task:\n").at(-1)),
    requests,
  );
  assert.deepEqual(x.replies(), []);
  const { turns } = await x.history();
  assert.ok(turns.every((turn) => !turn.private));
});

test("a request without a transcript still goes out after a short wait", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const x = await open(t);
  await x.ask("Check the deployment status.");
  assert.equal(x.host.runCalls.length, 0);
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(x.task(), "Check the deployment status.");
  // With the user's turn already final, nothing waits.
  x.say("And the logs.");
  await x.ask("Check the logs too.");
  assert.equal(x.host.runCalls.length, 2);
});

test("credentials are redacted for the voice service; paths and ordinary words stay readable", () => {
  for (const text of [
    "Open /projects/demo/server/auth.ts and C:\\Users\\sam\\notes.txt",
    "Bearer tokens are short lived",
    "Bearer authentication is required",
  ])
    assert.equal(scrubVoiceText(text), text);
  assert.equal(scrubVoiceText("Authorization: Bearer ab12cd34"), "Authorization: Bearer [redacted]");
  // A header value is a credential even when it is short and has no digit.
  assert.equal(
    scrubVoiceText("Authorization: Bearer " + "abcdef".repeat(2)),
    "Authorization: Bearer [redacted]",
  );
  const secret = scrubVoiceText(
    "Bearer abcdefghijklmnopqrstuvwxyz012345 sk-live_1234567890abcdef api_key=4f9a8b7c6d5e4f3a ghp_0123456789abcdefghij",
  );
  assert.doesNotMatch(secret, /abcdefghijklmnop|1234567890abcdef|4f9a8b7c|0123456789abcdefghij/);
});

test("an agent answer is spoken with its ordinary words intact", async (t) => {
  const reply = "The risk-assessment and task-management notes are done. Send a bearer token in the header.";
  const x = await open(t, { runHandler: () => ({ status: "idle", reply }) });
  x.say("Finish the notes.");
  await x.ask("Finish the notes.");
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
  assert.equal(x.state().lastAgentReply, reply);
});

test("with Brainstorm notes off, Brainstorm is the one privacy switch", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const x = await open(t, {}, brainstormPrivate);
  x.say("Use the blue theme.");
  await x.control({ mode: "brainstorm" });
  x.say("Honestly I am not sure about the budget.");
  await x.ask("Tell the agent the budget is uncertain.");
  assert.equal(x.host.runCalls.length, 0);
  assert.match(x.replies().at(-1), /Nothing sent\. Brainstorm/);
  await x.voiceMode();
  x.say("Go ahead with the theme.");
  await x.ask("Apply the blue theme.");
  assert.equal(x.host.runCalls.length, 1);
  assert.match(x.sent()[0], /Use the blue theme\./);
  assert.doesNotMatch(x.sent()[0], /budget/);
  const { turns } = await x.history();
  assert.deepEqual(
    turns.map((turn) => turn.private),
    [false, true, false],
  );
  // Ending the call in Brainstorm still hands over what was said in Voice mode.
  await x.control({ mode: "brainstorm" });
  x.say("Maybe orange instead, but keep that between us.");
  await x.manager.stop(x.ref);
  assert.equal(x.notes().length, 1);
  assert.match(x.notes()[0], /Use the blue theme\./);
  assert.doesNotMatch(x.notes()[0], /budget|orange/);
});

test("a pending permission blocks only a spoken approval", async (t) => {
  const x = await open(t);
  await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
  for (const prompt of ["Yes, go ahead", "Sí", "Approve it", "Aprueba el permiso"]) {
    x.say(prompt);
    await x.ask(prompt);
    assert.match(x.replies().at(-1), /Permission decisions happen only in the Paseo permission card/);
  }
  assert.equal(x.host.runCalls.length, 0);
  x.say("Also update the changelog when you are done.");
  await x.ask("Update the changelog after the current step.");
  assert.equal(x.host.runCalls.length, 1);
  const { turns } = await x.history();
  assert.ok(turns.every((turn) => !turn.private));
});

test("every call that was live hands over its notes, including one that dropped", async (t) => {
  for (const end of ["hangup", "dropped", "lease", "archived", "invalidated", "disposed"]) {
    const x = await open(t, {}, { leaseMs: 40 });
    x.say("We decided to ship on Friday and skip the beta.");
    x.voice("Understood, Friday without a beta.");
    await settle();
    if (end === "hangup") await x.manager.stop(x.ref);
    if (end === "dropped") x.cb.onClosed();
    if (end === "lease") await new Promise((resolve) => setTimeout(resolve, 80));
    if (end === "archived") x.manager.archive(agentId);
    if (end === "invalidated") x.manager.invalidate();
    if (end === "disposed") x.manager.dispose();
    await settle(20);
    if (["archived", "invalidated", "disposed"].includes(end)) {
      // An archived conversation or an unready host receives nothing. The call record keeps the notes.
      assert.equal(x.notes().length, 0, end);
      assert.equal((await x.history()).receipt.call.syncHeld, true);
      continue;
    }
    assert.equal(x.notes().length, 1, end);
    assert.match(x.notes()[0], /Treat 'User \(voice\)' statements as the user's decisions and preferences/);
    assert.match(x.notes()[0], /- User \(voice\): We decided to ship on Friday and skip the beta\./);
    assert.match(x.notes()[0], /Do not start work.*Reply only: Voice context noted\./);
    assert.equal(x.host.runCalls.length, 0);
  }
});

test("an answer waits for as long as the user's words keep arriving", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reply = "The fare is 42 euros. Should I book it?";
  const x = await open(t, { runHandler: () => ({ status: "idle", reply }) }, paused);
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  // A long thought with a word every second and a half. No ceiling cuts in.
  for (let i = 0; i < 20; i++) {
    x.words(" and another thing");
    t.mock.timers.tick(1500);
  }
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(400);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
  // The answer names its source itself. No separate cue travels with it.
  assert.ok(x.transport.delegationContexts.every((c) => !/next answer comes from the agent/.test(c.text)));
  t.mock.timers.tick(20000);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
});

test("a refusal waits for the pause and for playback like an answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t, {}, paused);
  await x.control({ mode: "brainstorm", playback: false });
  x.say("Change the plan.");
  await x.ask("Change the plan.");
  t.mock.timers.tick(20000);
  assert.deepEqual(x.replies(), []);
  await x.control({ playback: true });
  x.words(" and another thing");
  t.mock.timers.tick(1900);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.equal(x.replies().length, 1);
  assert.match(x.replies()[0], /^Paseo: Nothing sent\. Brainstorm/);
});

test("an alert that arrives while an answer waits still gets its own full pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reply = "The fare is 42 euros.";
  const x = await open(t, { runHandler: () => ({ status: "idle", reply }) }, paused);
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  // The hand-off holds the floor for four seconds: two for the user's words
  // to be recognised, then the pause.
  t.mock.timers.tick(3500);
  await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
  // The answer's four seconds are up. The alert has waited half a second.
  t.mock.timers.tick(600);
  assert.deepEqual(x.spoken(), []);
  t.mock.timers.tick(1500);
  assert.deepEqual(x.spoken(), [
    "Paseo: The agent is waiting for a permission. Only the user can decide it, on the Paseo permission card.",
  ]);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(2000);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
});

test("a permission alert waits for the same pause as an answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const talking of [false, true]) {
    const x = await open(t, {}, paused);
    await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
    if (talking)
      for (let i = 0; i < 10; i++) {
        x.words(" still talking");
        t.mock.timers.tick(1500);
      }
    else t.mock.timers.tick(1900);
    assert.deepEqual(x.spoken(), []);
    t.mock.timers.tick(600);
    assert.deepEqual(x.spoken(), [
      "Paseo: The agent is waiting for a permission. Only the user can decide it, on the Paseo permission card.",
    ]);
    t.mock.timers.tick(20000);
    assert.equal(x.spoken().length, 1);
  }
});

test("no work status is given to Voice, in a silence or when the user speaks", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  x.say("Compare the two fares.");
  await x.ask("Compare the two fares.");
  await x.host.update({ status: "running", activeTurn: { turnId: "t" } });
  x.host.event({ type: "turn_started", turnId: "t" });
  // In test calls a status in a silence set Voice talking about the work, and
  // one that came as the user spoke kept their answer from the agent.
  for (let i = 0; i < 40; i++) {
    for (const status of ["running", "completed"])
      x.timeline({
        type: "tool_call",
        callId: "c" + i,
        name: "shell",
        status,
        detail: { type: "shell", command: "step " + i },
      });
    t.mock.timers.tick(1000);
  }
  x.words("How");
  x.say("How is it going?");
  x.timeline({ type: "assistant_message", text: "Both fares compared." });
  await x.manager.onAgentTurnEnded(agentId, "completed", "t");
  x.say("Thanks.");
  const notes = x.transport.sessionContexts.filter((c) => c.channel === "commentary").map((c) => c.text);
  assert.deepEqual(notes, []);
  // The panel still shows the work.
  assert.equal(x.state().activity.outcome, "completed");
});

test("a provider without turn identities still gets its answer spoken, once", async (t) => {
  const reply = "The fare is 42 euros.";
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  assert.equal(x.state().activeDelegations, 1);
  // A notification for a turn that ended before this request started settles nothing.
  await x.manager.onAgentTurnEnded(agentId, "failed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 1);
  x.timeline({ type: "assistant_message", text: "Looking it up." }, undefined);
  x.timeline({ type: "assistant_message", text: reply }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
  assert.equal(x.state().activeDelegations, 0);
  assert.equal(x.state().lastAgentReply, reply);
  assert.equal((await x.history()).receipt.operations[0].execution, "completed");
});

test("stopping work while a request is on its way is said aloud and keeps the request for Review", async (t) => {
  const gate = Promise.withResolvers();
  let hold = false;
  const x = await open(
    t,
    { onRefetch: () => (hold ? gate.promise : undefined) },
    { canceler: { cancel: async () => ({ canceled: true, message: "Stopped." }) } },
  );
  await x.host.update({ status: "running", activeTurn: { turnId: "t" } });
  x.host.event({ type: "turn_started", turnId: "t" });
  x.say("Also check the logs.");
  hold = true;
  await x.ask("Check the logs.");
  hold = false;
  const canceled = await x.manager.cancelWork(x.ref.sessionId, undefined, undefined);
  assert.equal(canceled.canceled, true);
  gate.resolve();
  await settle(20);
  assert.equal(x.host.runCalls.length, 0);
  assert.match(x.replies().at(-1), /Not sent to the agent\. The work was stopped.*saved in Review/);
  const [op] = (await x.history()).receipt.operations;
  assert.equal(op.status, "held");
  // A request spoken after the stop is new work.
  x.say("Now check the logs.");
  await x.ask("Check the logs.");
  assert.equal(x.host.runCalls.length, 1);
});

test("a host that never answers cannot hold the voice slot", async (t) => {
  const never = new Promise(() => {});
  let hang = true;
  const host = createFakePaseo({ onRefresh: () => (hang ? never : undefined) });
  const transport = createFakeTransport();
  const manager = new VoiceSessionManager(transport.adapter, { startTimeoutMs: 30 });
  t.after(() => manager.dispose());
  await assert.rejects(
    manager.start(host.api, { agentId, offerSdp: "v=0 synthetic" }),
    /Voice took too long to start/,
  );
  hang = false;
  const started = await manager.start(host.api, { agentId, offerSdp: "v=0 synthetic" });
  assert.ok(started.sessionId);
});

test("a close that cannot reach the host still frees the voice slot", async (t) => {
  const x = await open(t, { send: () => new Promise(() => {}) }, { closeTimeoutMs: 30 });
  x.say("We decided to ship on Friday.");
  const result = await x.manager.stop(x.ref);
  assert.equal(result.contextSynced, false);
  assert.equal(x.manager.getStatus().activeSession, null);
  const again = await x.manager.start(x.host.api, { agentId, offerSdp: "v=0 synthetic" });
  assert.ok(again.sessionId);
});

test("Voice is told who the agent is and decides the handoff itself", async (t) => {
  const x = await open(t);
  const instructions = x.transport.getInstructions();
  assert.match(instructions, /"Existing Test Chat"\) running on codex\/gpt-5\.4/);
  assert.match(instructions, /Hand off to the agent whenever the user wants it to act/);
  assert.match(instructions, /complete request the agent can act on without hearing the call/);
  assert.doesNotMatch(instructions, /verbatim|\/projects\/demo|loaded_commands/);
});

test("a sentence open across a mode change stays private", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const x = await open(t, {}, brainstormPrivate);
  x.cb.onTranscriptDelta("user", "So about the");
  await x.control({ mode: "brainstorm" });
  await x.control({ mode: "ordinary" });
  x.say("So about the budget, I am not sure we can afford it.");
  await x.ask("Tell the agent the budget is uncertain.");
  assert.equal(x.host.runCalls.length, 0);
  assert.match(x.replies().at(-1), /said in Brainstorm/);
  t.mock.timers.tick(1600);
  x.say("Run the tests.");
  await x.ask("Run the tests.");
  assert.equal(x.host.runCalls.length, 1);
  assert.doesNotMatch(x.sent()[0], /budget/);
  await x.manager.stop(x.ref);
  assert.doesNotMatch(x.notes().join("\n"), /budget/);
});

test("an interrupted stop still hands over the notes, an explicit no-sync stop does not", async (t) => {
  for (const [input, notes, interrupted] of [
    [{}, 1, false],
    [{ interrupted: true }, 1, true],
    [{ syncContext: false }, 0, true],
  ]) {
    const x = await open(t);
    x.say("We decided to ship on Friday.");
    const result = await x.manager.stop({ ...x.ref, ...input });
    assert.equal(x.notes().length, notes, JSON.stringify(input));
    assert.equal(result.receipt.call.interrupted, interrupted);
  }
});

test("without turn identities, one request's failure never settles a later request", async (t) => {
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  x.say("And the hotel.");
  await x.ask("Check the hotel prices.");
  assert.equal(x.state().activeDelegations, 2);
  // Two notifications race for the same failed turn. Only the earliest request is settled, with
  // the agent's own explanation.
  const [first, second] = x.host.rows.filter((r) => r.item.type === "user_message");
  x.host.rows.splice(x.host.rows.indexOf(second), 0, {
    seq: first.seq + 0.5,
    item: { type: "assistant_message", text: "The fare service is down." },
  });
  await x.manager.onAgentTurnEnded(agentId, "failed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 1);
  assert.deepEqual(x.replies(), ["Agent: The fare service is down."]);
  await x.manager.onAgentTurnEnded(agentId, "failed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 1);
  x.timeline({ type: "assistant_message", text: "Hotels start at 90 euros." }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.deepEqual(x.replies(), ["Agent: The fare service is down.", "Agent: Hotels start at 90 euros."]);
  assert.equal(x.state().activeDelegations, 0);
});

test("an uncertain delivery is never reported as unsent", async (t) => {
  const x = await open(t, {
    send() {
      throw Error("transport lost");
    },
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  await settle(20);
  assert.match(x.replies().at(-1), /Delivery unconfirmed\. The agent may or may not have this request/);
  assert.doesNotMatch(x.replies().join("\n"), /Not sent/);
});

test("Brainstorm speech still in flight cannot ride on earlier Voice-mode words", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const x = await open(t);
  x.say("Use the blue theme.");
  await x.control({ mode: "brainstorm" });
  x.cb.onTranscriptDelta("user", "I am not sure about");
  await x.control({ mode: "ordinary" });
  // The Brainstorm sentence has no final transcript yet.
  await x.ask("Tell the agent the budget is uncertain.");
  t.mock.timers.tick(1500);
  await settle();
  assert.equal(x.host.runCalls.length, 0);
  assert.match(x.replies().at(-1), /said in Brainstorm/);
  // An empty final for that sentence changes nothing.
  x.say(" ");
  await x.ask("Tell the agent the budget is uncertain.");
  assert.equal(x.host.runCalls.length, 0);
});

test("after Brainstorm, a new sentence in Voice mode is sent even when the request arrives first", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const x = await open(t);
  await x.control({ mode: "brainstorm" });
  x.say("Maybe we cancel the launch.");
  await x.voiceMode();
  x.cb.onTranscriptDelta("user", "Ask the agent to run");
  await x.ask("Run the tests.");
  assert.equal(x.host.runCalls.length, 0);
  x.say("Ask the agent to run the tests.");
  await settle();
  assert.equal(x.task(), "Run the tests.");
  assert.doesNotMatch(x.sent()[0], /cancel the launch/);
});

test("without turn identities, the spoken answer is not repeated in background updates and a silent turn still settles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  x.timeline({ type: "assistant_message", text: "Looking it up." }, undefined);
  x.timeline({ type: "assistant_message", text: "The fare is 42 euros." }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  await x.host.update({ status: "idle" });
  t.mock.timers.tick(400);
  await settle();
  const background = x.transport.briefings.flatMap((b) => b.history.map((h) => h.text));
  assert.deepEqual(background, ["Looking it up."]);
  t.mock.timers.tick(7000);
  assert.deepEqual(x.replies(), ["Agent: The fare is 42 euros."]);
  // A turn that ends without a message still releases its request.
  x.say("Now book it.");
  await x.ask("Book the fare.");
  x.timeline(
    { type: "tool_call", callId: "b", name: "shell", status: "completed", detail: { type: "shell" } },
    undefined,
  );
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 0);
  t.mock.timers.tick(7100);
  assert.equal(x.replies().at(-1), "Paseo: The agent finished without a public answer.");
});

test("a Brainstorm transcript that first appears after the switch back stays private", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  x.say("Use the blue theme.");
  await x.control({ mode: "brainstorm" });
  // Spoken in Brainstorm. Nothing of it is transcribed until after the switch.
  await x.control({ mode: "ordinary" });
  t.mock.timers.tick(600);
  x.say("I am not sure we can afford the launch.");
  await x.ask("Tell the agent the launch budget is uncertain.");
  assert.equal(x.host.runCalls.length, 0);
  assert.match(x.replies().at(-1), /said in Brainstorm/);
  // Speech that begins well after the switch is ordinary Voice speech.
  t.mock.timers.tick(3000);
  x.say("Apply the blue theme.");
  await x.ask("Apply the blue theme.");
  assert.equal(x.host.runCalls.length, 1);
  assert.doesNotMatch(x.sent()[0], /afford/);
  const { turns } = await x.history();
  assert.deepEqual(
    turns.map((turn) => turn.private),
    [false, true, false],
  );
});

test("words from a while ago are not taken for the ones behind a new request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  x.say("Let me think about the cache.");
  t.mock.timers.tick(6000);
  await x.ask("Clear the cache.");
  assert.equal(x.host.runCalls.length, 0);
  x.say("Okay, clear it.");
  await settle();
  assert.equal(x.host.runCalls.length, 1);
  assert.ok(x.sent()[0].includes("- User (voice): Okay, clear it."));
  // Voice announcing the handoff first does not delay it.
  x.say("And warm it up again.");
  x.voice("I'll ask the agent.");
  await x.ask("Warm the cache up again.");
  assert.equal(x.host.runCalls.length, 2);
});

test("a request Voice handed over just before the call ends still reaches the agent, ahead of the notes", async (t) => {
  for (const stop of [{}, { interrupted: true }, { syncContext: false }]) {
    t.mock.timers.enable({ apis: ["Date"] });
    const x = await open(t);
    x.say("We agreed on the blue theme.");
    t.mock.timers.tick(6000);
    await x.ask("Apply the blue theme.");
    assert.equal(x.host.runCalls.length, 0);
    await x.manager.stop({ ...x.ref, ...stop });
    await settle();
    t.mock.timers.reset();
    if (stop.syncContext === false) {
      // A call that is discarded sends nothing.
      assert.equal(x.host.runCalls.length + x.notes().length, 0);
      continue;
    }
    assert.equal(x.task(), "Apply the blue theme.");
    assert.equal(x.notes().length, 1);
    const sent = x.host.rows.filter((r) => r.item.type === "user_message").map((r) => r.item.text);
    assert.match(sent[0], /Requested task:/);
    assert.match(sent[1], /^\[Voice Context Sync\]/);
  }
});

test("one spoken approval sends nothing, however the next request is worded or timed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  await x.manager.onAgentPermissionRequested(agentId, "p", "shell");
  x.say("Yes, go ahead");
  await x.ask("Approve it");
  await x.ask("Continue the edit");
  // The card is answered while the second request waits.
  await x.manager.onAgentPermissionResolved(agentId, "p", "allow");
  t.mock.timers.tick(1600);
  await settle();
  assert.equal(x.host.runCalls.length, 0);
  assert.equal(x.replies().filter((r) => /permission card/.test(r)).length, 2);
  // New words are a new request.
  x.say("Now run the tests.");
  await x.ask("Run the tests.");
  assert.equal(x.host.runCalls.length, 1);
});

test("an answer is kept while the browser blocks playback", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reply = "The fare is 42 euros.";
  const x = await open(t, { runHandler: () => ({ status: "idle", reply }) }, paused);
  await x.control({ playback: false });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  t.mock.timers.tick(20000);
  assert.deepEqual(x.replies(), []);
  // Playback is back. The pause is counted from here.
  await x.control({ playback: true });
  t.mock.timers.tick(1900);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
});

test("without turn identities, two requests the agent took in one turn are answered once", async (t) => {
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
  });
  x.say("Tidy the notes.");
  await x.ask("Tidy the notes file.");
  x.say("And check the fare.");
  await x.ask("Check the fare to Lisbon.");
  assert.equal(x.state().activeDelegations, 2);
  x.timeline({ type: "assistant_message", text: "The fare is 42 euros." }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 0);
  assert.deepEqual(x.replies(), ["Agent: The fare is 42 euros."]);
  assert.ok(
    x.transport.delegationContexts.some(
      (c) => c.text === "Paseo: No separate result for this request. Stay silent.",
    ),
  );
  // Whether the first request ended with the second or before it is not known.
  assert.deepEqual(
    (await x.history()).receipt.operations.map((o) => o.execution),
    ["unknown", "completed"],
  );
});

test("without turn identities, a request still on its way does not take an earlier failure", async (t) => {
  let hold = false;
  const preflight = Promise.withResolvers();
  const lookup = Promise.withResolvers();
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
    onRefetch(options) {
      if (hold && options.limit === 5) return preflight.promise;
      if (hold && options.limit === 120) {
        hold = false;
        return lookup.promise;
      }
    },
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  hold = true;
  x.say("And the hotel.");
  await x.ask("Check the hotel prices.");
  assert.equal(x.sent().length, 1);
  // The first request fails without a word while the second has not reached Paseo.
  await x.manager.onAgentTurnEnded(agentId, "failed", null);
  await settle();
  preflight.resolve();
  await settle(12);
  assert.equal(x.sent().length, 2);
  x.timeline({ type: "assistant_message", text: "Looking for hotels." }, undefined);
  lookup.resolve();
  await settle();
  assert.equal(x.state().activeDelegations, 2);
  x.timeline({ type: "assistant_message", text: "Hotels start at 90 euros." }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.deepEqual(x.replies(), ["Agent: Hotels start at 90 euros."]);
  // The earlier failure is not recorded as the later success.
  assert.deepEqual(
    (await x.history()).receipt.operations.map((o) => o.execution),
    ["unknown", "completed"],
  );
  assert.equal(x.state().activeDelegations, 0);
});

test("a close that timed out sends nothing afterwards", async (t) => {
  let release;
  let hang = false;
  const gate = new Promise((resolve) => (release = resolve));
  const x = await open(t, { onRefetch: () => (hang ? gate : undefined) }, { closeTimeoutMs: 30 });
  x.say("We decided to ship on Friday.");
  hang = true;
  const result = await x.manager.stop(x.ref);
  assert.equal(result.contextSynced, false);
  hang = false;
  release();
  await settle(20);
  assert.equal(x.notes().length, 0);
});

test("a request that arrives right after Brainstorm is treated as Brainstorm speech", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  x.say("Use the blue theme.");
  await x.control({ mode: "brainstorm" });
  await x.control({ mode: "ordinary" });
  // The words behind it were spoken in Brainstorm and are not transcribed yet.
  await x.ask("Tell the agent the launch budget is uncertain.");
  assert.match(x.replies().at(-1), /said in Brainstorm/);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(x.host.runCalls.length, 0);
});

test("Brainstorm sends no request, and its discussion joins the notes unless that option is off", async (t) => {
  for (const option of ["on", "off", "turned off during the call"]) {
    t.mock.timers.enable({ apis: ["Date"] });
    let settings = { ...DEFAULT_GPT_VOICE_SETTINGS, syncBrainstormNotes: option !== "off" };
    const x = await open(t, {}, { readSettings: async () => settings });
    assert.equal(x.state().brainstormNotes, option !== "off");
    x.say("Use the blue theme.");
    await x.control({ mode: "brainstorm" });
    x.say("Honestly I am not sure about the budget.");
    await x.ask("Tell the agent the budget is uncertain.");
    assert.equal(x.host.runCalls.length, 0);
    // Whatever the option says, a live request never carries Brainstorm talk.
    await x.voiceMode();
    x.say("Go ahead with the theme.");
    await x.ask("Apply the blue theme.");
    assert.doesNotMatch(x.sent()[0], /budget/);
    await x.control({ mode: "brainstorm" });
    x.say("Maybe orange instead.");
    if (option.startsWith("turned off")) settings = { ...settings, syncBrainstormNotes: false };
    const end = await x.manager.stop(x.ref);
    t.mock.timers.reset();
    assert.equal(x.notes().length, 1, option);
    assert.match(x.notes()[0], /Use the blue theme\./);
    if (option === "on") {
      assert.match(x.notes()[0], /not sure about the budget\.[^]*Maybe orange instead\./);
      assert.equal(end.unsyncedTurns, 0);
    } else {
      assert.doesNotMatch(x.notes()[0], /budget|orange/, option);
      assert.equal(end.unsyncedTurns, 2);
    }
  }
});

test("a call held only in Brainstorm still hands over its notes by default", async (t) => {
  const x = await open(t);
  await x.control({ mode: "brainstorm" });
  x.say("Let us plan the launch for March.");
  x.voice("March gives you eight weeks.");
  const end = await x.manager.stop(x.ref);
  assert.equal(end.contextSynced, true);
  // The call card in the chat says the notes went, since the notes themselves are hidden.
  assert.equal(end.receipt.call.synced, 2);
  assert.equal(x.host.rows.findLast((r) => r.item.kind === "voice-call")?.item.data.synced, 2);
  assert.match(x.notes()[0], /launch for March/);
  assert.equal(x.host.runCalls.length, 0);
});

test("a call starts at the saved spoken-update level and uses the saved prompt mode", async (t) => {
  const settings = {
    ...DEFAULT_GPT_VOICE_SETTINGS,
    spokenUpdates: "on-demand",
    customInstructions: "Send every question to the agent.",
    customInstructionsMode: "replace",
  };
  const x = await open(t, {}, { readSettings: async () => settings });
  assert.equal(x.state().updates, "on-demand");
  const instructions = x.transport.getInstructions();
  assert.match(instructions, /How to behave: Send every question to the agent\. Spoken updates: Relay\./);
  assert.doesNotMatch(instructions, /Hand off to the agent whenever/);
});

test("an answer waits for quiet counted from its own arrival and from the user's last word", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reply = "The fare is 42 euros.";
  let finish;
  const x = await open(t, { runHandler: () => new Promise((resolve) => (finish = resolve)) }, paused);
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  // Nothing was heard for a long time. The user may have just begun a
  // sentence whose first word has not been reported yet.
  t.mock.timers.tick(10000);
  finish({ status: "idle", reply });
  await settle();
  t.mock.timers.tick(1500);
  assert.deepEqual(x.replies(), []);
  // They had: the first words of the sentence land.
  x.words("and the morning brief,");
  t.mock.timers.tick(1900);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
});

test("the pause before an answer follows the setting", async (t) => {
  for (const answerDelay of [2, 4]) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const reply = "Done.";
    let finish;
    const x = await open(
      t,
      { runHandler: () => new Promise((resolve) => (finish = resolve)) },
      { readSettings: async () => ({ ...DEFAULT_GPT_VOICE_SETTINGS, answerDelay }) },
    );
    x.say("Run it.");
    await x.ask("Run the job.");
    t.mock.timers.tick(10000);
    finish({ status: "idle", reply });
    await settle();
    t.mock.timers.tick(answerDelay * 1000 - 100);
    assert.deepEqual(x.replies(), [], String(answerDelay));
    t.mock.timers.tick(200);
    await settle();
    assert.deepEqual(x.replies(), ["Agent: " + reply], String(answerDelay));
    t.mock.timers.reset();
  }
});

test("an answer that arrives while Voice is talking waits until Voice stops, then for the pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reply = "The 9:30 train has two seats left.";
  let finish;
  const x = await open(t, { runHandler: () => new Promise((resolve) => (finish = resolve)) }, paused);
  x.say("Check the morning trains to Porto.");
  await x.ask("Check seats on the morning trains to Porto.");
  t.mock.timers.tick(10000);
  // Voice is relaying something else when the answer arrives.
  const said = ["The hotel ", "has a room ", "with a view. ", "Should I book it?"];
  for (const [i, words] of said.entries()) {
    x.cb.onTranscriptDelta("assistant", words);
    if (i === 1) {
      finish({ status: "idle", reply });
      await settle();
    }
    t.mock.timers.tick(1500);
    assert.deepEqual(x.replies(), [], words);
  }
  x.voice(said.join(""));
  // The user may already be answering. Their first word reaches the plugin
  // about two seconds late, so the pause starts two seconds after Voice stops.
  t.mock.timers.tick(3900);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
});

test("after Voice asks a question, a waiting answer gives way to the user's reply", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reply = "Both trains take bikes.";
  let finish;
  const x = await open(t, { runHandler: () => new Promise((resolve) => (finish = resolve)) }, paused);
  x.say("Check the morning trains to Porto.");
  await x.ask("Check seats on the morning trains to Porto.");
  t.mock.timers.tick(10000);
  finish({ status: "idle", reply });
  await settle();
  x.voice("Do you want the window seat or the aisle?");
  // The user answers a second after Voice stops. Their first word is
  // recognised two seconds after that.
  t.mock.timers.tick(3000);
  assert.deepEqual(x.replies(), []);
  x.words("The window, please");
  t.mock.timers.tick(1900);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
});

test("a new request holds a waiting answer back until Voice has acknowledged it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const reply = "The museum opens at ten on Saturday.";
  let finish;
  let runs = 0;
  const x = await open(
    t,
    { runHandler: () => (runs++ ? new Promise(() => {}) : new Promise((resolve) => (finish = resolve))) },
    paused,
  );
  x.say("When does the museum open?");
  await x.ask("Check the museum's opening hours on Saturday.");
  t.mock.timers.tick(10000);
  // The answer arrives while the user is making a new request.
  x.words("Yes, the earlier one.");
  finish({ status: "idle", reply });
  await settle();
  t.mock.timers.tick(800);
  x.say("Yes, the earlier one. Also check the return train.");
  await x.ask("Book the earlier train and check the return times.");
  // Two seconds after the user's last word, Voice is starting its acknowledgement.
  t.mock.timers.tick(1300);
  assert.deepEqual(x.replies(), []);
  x.cb.onTranscriptDelta("assistant", "The earlier one, ");
  t.mock.timers.tick(1500);
  x.voice("The earlier one, and I'll ask about the return.");
  t.mock.timers.tick(3900);
  assert.deepEqual(x.replies(), []);
  t.mock.timers.tick(200);
  assert.deepEqual(x.replies(), ["Agent: " + reply]);
});

test("a request on its way across a round trip through Brainstorm is held", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  x.say("Something old.");
  t.mock.timers.tick(5000);
  // No new words yet, so the request waits for them.
  await x.ask("Send the plan.");
  await x.control({ mode: "brainstorm" });
  await x.control({ mode: "ordinary" });
  t.mock.timers.tick(1600);
  await settle(20);
  assert.equal(x.sent().length, 0);
  assert.deepEqual(x.replies(), [
    "Paseo: Not sent to the agent. Brainstorm was switched on. The request is saved in Review.",
  ]);
});

test("Brainstorm notes switched off during hang-up stay out of the notes", async (t) => {
  let closing = false;
  let reads = 0;
  const x = await open(
    t,
    {},
    { readSettings: async () => (closing ? { ...instant, syncBrainstormNotes: ++reads === 1 } : instant) },
  );
  x.say("We decided to ship on Friday.");
  await x.control({ mode: "brainstorm" });
  x.say("The budget is 50.");
  closing = true;
  await x.manager.stop(x.ref);
  assert.doesNotMatch(x.notes().join("\n"), /budget is 50/);
});

test("without turn identities, a result never settles a request made after it arrived", async (t) => {
  let gate;
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
    onRefetch() {
      const waitFor = gate;
      gate = undefined;
      return waitFor;
    },
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  x.timeline({ type: "assistant_message", text: "The fare service is down." }, undefined);
  let release;
  gate = new Promise((resolve) => (release = resolve));
  // The failure is still being looked up when the next request goes out and starts.
  const ended = x.manager.onAgentTurnEnded(agentId, "failed", null);
  await settle();
  x.say("And the hotel.");
  await x.ask("Check the hotel prices.");
  x.timeline({ type: "assistant_message", text: "Looking for hotels." }, undefined);
  release();
  await ended;
  await settle();
  assert.deepEqual(
    (await x.history()).receipt.operations.map((o) => o.execution),
    ["failed", "unknown"],
  );
  assert.deepEqual(x.replies(), ["Agent: The fare service is down."]);
  x.timeline({ type: "assistant_message", text: "Hotels start at 90 euros." }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.deepEqual(x.replies(), ["Agent: The fare service is down.", "Agent: Hotels start at 90 euros."]);
});

test("without turn identities, the end of an earlier typed turn settles no waiting request", async (t) => {
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
  });
  x.timeline({ type: "user_message", text: "Typed task" }, undefined);
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  x.say("And the hotel.");
  await x.ask("Check the hotel prices.");
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 2);
  assert.deepEqual(x.replies(), []);
  // Each request then takes the notice of its own turn, in order.
  const [, first, second] = x.host.rows.filter((r) => r.item.type === "user_message");
  x.host.rows.splice(x.host.rows.indexOf(second), 0, {
    seq: first.seq + 0.5,
    item: { type: "assistant_message", text: "The fare is 42 euros." },
  });
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 1);
  assert.deepEqual(x.replies(), ["Agent: The fare is 42 euros."]);
});

test("notes confirmed by Check Paseo clear the call card's not-sent warning", async (t) => {
  const x = await open(t, {
    send() {
      throw Error("transport lost");
    },
  });
  x.say("Confirm a single receipt");
  const result = await x.manager.stop(x.ref);
  const op = result.receipt.operations[0];
  assert.equal(result.receipt.call.syncHeld, true);
  x.host.setQueue([{ id: op.id }]);
  const { receipt } = await x.manager.review(x.host.api, {
    ...x.ref,
    revision: result.receipt.revision,
    action: { type: "reconcile", deliveryId: op.id },
  });
  assert.equal(receipt.operations[0].status, "accepted");
  assert.equal(receipt.call.syncHeld, false);
  assert.equal(receipt.call.synced, 1);
});

test("notes that go through on a retry, or turn up during one, clear the not-sent warning", async (t) => {
  for (const path of ["retry", "found during retry", "edited retry"]) {
    let fail = path === "found during retry" ? Error("transport lost") : Error("sendAgentMessage rejected");
    const x = await open(t, {
      send() {
        if (fail) throw fail;
      },
    });
    x.say("We decided to use Postgres.");
    let { receipt } = await x.manager.stop(x.ref);
    const op = receipt.operations[0];
    assert.equal(receipt.call.syncHeld, true, path);
    const review = async (action) => {
      const result = await x.manager.review(x.host.api, { ...x.ref, revision: receipt.revision, action });
      receipt = result.receipt;
      return result;
    };
    if (path === "found during retry") await review({ type: "reconcile", deliveryId: op.id });
    const { preview } = await review({ type: "preview", ids: [], retryOf: op.id });
    fail = undefined;
    if (path === "found during retry") {
      // Paseo had the original all along. The retry stops, and the card is corrected.
      x.host.setQueue([{ id: op.id }]);
      await assert.rejects(
        review({ type: "send", previewId: preview.id, text: preview.text, acceptRisk: true }),
        /call changed/i,
      );
      receipt = (await x.history()).receipt;
    } else {
      const text = path === "edited retry" ? "Something else entirely." : preview.text;
      await review({ type: "send", previewId: preview.id, text });
      assert.equal(receipt.operations.at(-1).status, "accepted", path);
    }
    // Text the user wrote in place of the notes does not count as the notes.
    assert.equal(receipt.call.syncHeld, path === "edited retry", path);
    assert.equal(receipt.call.synced, path === "edited retry" ? undefined : 1, path);
    await x.manager.dispose();
  }
});

test("a reworded request still marks the user's words as sent", async (t) => {
  const x = await open(t);
  x.say("Please check the fare");
  await x.ask("Check the fare.");
  await settle(10);
  assert.equal(x.state().recentTranscript.at(-1).delegated, true);
});

test("a request carries nothing said after the user's words, and the words once", async (t) => {
  const x = await open(t);
  x.say("Compare fares");
  x.voice("I will check now");
  await x.ask("Compare fares");
  assert.doesNotMatch(x.sent()[0], /I will check now/);
  assert.equal(x.sent()[0].split("Compare fares").length - 1, 1);
});

test("a dropped call always ends with a closed event, after any closing snapshot", async (t) => {
  const x = await open(t);
  const events = [];
  x.manager.subscribe(undefined, async (e) => {
    events.push(e.type === "snapshot" ? (e.activeSession?.status ?? "none") : e.type);
  });
  x.say("Some earlier words");
  await x.ask("Earlier request");
  await settle(20);
  // A request that was still waiting for its words goes out with the call.
  x.cb.onDelegation({ delegationId: "late", prompt: "Check the fare" });
  await x.manager.stop({ ...x.ref, interrupted: true });
  await settle(20);
  assert.equal(events.at(-1), "closed");
});

test("a finished sentence clears an earlier service error", async (t) => {
  const x = await open(t);
  x.cb.onError("boom");
  assert.equal(x.state().lastError, "Voice service unavailable.");
  x.say("Hello");
  assert.equal(x.state().lastError, null);
});

test("without turn identities, a lone request whose tool was cut short still takes the notice", async (t) => {
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  const tool = { type: "tool_call", status: "running", name: "shell", callId: "c1", error: null };
  x.timeline({ ...tool, detail: { type: "shell", command: "ls" } }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "failed", null);
  await settle();
  assert.equal(x.state().activeDelegations, 0);
  assert.deepEqual(x.replies(), ["Paseo: The agent reported an error."]);
});

test("long notes from one call still reach the next call's history", async (t) => {
  const x = await open(t);
  for (let i = 1; i <= 20; i++) x.say(`Decision ${i}: ` + "we keep the long explanation going ".repeat(9));
  await x.manager.stop(x.ref);
  assert.equal(x.notes().length, 1);
  // Close and reopen. The new call starts from the chat, notes included.
  await x.manager.start(x.host.api, { agentId, offerSdp: "v=0 synthetic" });
  const outline = x.transport.getInitialItems()[0].text;
  assert.match(outline, /Previously synced voice notes/);
  assert.match(outline, /Decision 20:/);
  // The newest lines that fit are kept, not all sixteen and not none.
  const kept = outline.match(/Decision \d+:/g).length;
  assert.ok(kept >= 8 && kept < 16, String(kept));
});

test("every text the plugin sends during a call names its source", async (t) => {
  let finish;
  const x = await open(t, { runHandler: () => new Promise((resolve) => (finish = resolve)) });
  const said = () => [...x.transport.sessionContexts, ...x.transport.delegationContexts].map((c) => c.text);
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  assert.ok(said().includes("Paseo: The agent has this request. No result yet."));
  finish({ status: "idle", reply: "The fare is 84 euros." });
  await settle();
  assert.deepEqual(x.replies(), ["Agent: The fare is 84 euros."]);
  await x.control({ updates: "detailed", concise: true });
  await x.control({ mode: "brainstorm" });
  await x.control({ mode: "ordinary" });
  const notes = said();
  assert.ok(notes.some((n) => n.startsWith("Paseo: Spoken updates are now Companion.")));
  assert.ok(notes.some((n) => n.startsWith("Paseo: Brainstorm is on. Do not hand off")));
  assert.ok(notes.some((n) => n.startsWith("Paseo: Brainstorm is off.")));
  // Nothing goes out without one of the four names, and the old separate cue is gone.
  for (const n of notes) assert.match(n, /^(Paseo: |Agent: |Agent step: )/, n);
});

test("a call that starts in Brainstorm is told so, and a Voice call is told nothing about modes", async (t) => {
  const x = await open(t);
  assert.doesNotMatch(x.transport.getInstructions(), /Brainstorm/);
  const host = createFakePaseo({});
  const transport = createFakeTransport();
  const manager = new VoiceSessionManager(transport.adapter, brainstormPrivate);
  t.after(() => manager.dispose());
  await manager.start(host.api, { agentId, offerSdp: "v=0 synthetic", mode: "brainstorm" });
  assert.match(
    transport.getInstructions(),
    /Paseo: Brainstorm is on\. Do not hand off until the user switches back\. What is said now is not sent to the agent\.$/,
  );
});

test("a permission or review notice that replaces a waiting item gets its own pause", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t, {}, paused);
  await x.host.update({ pendingPermissions: [{ id: "one", name: "Read" }] });
  t.mock.timers.tick(1950);
  await x.host.update({ pendingPermissions: [{ id: "two", name: "Edit" }] });
  t.mock.timers.tick(50);
  assert.deepEqual(x.spoken(), []);
  t.mock.timers.tick(1950);
  assert.equal(x.spoken().length, 1);
  await x.host.update({ pendingPermissions: [] });
  // A step is waiting to be mentioned when the turn ends ready for review.
  x.host.event({ type: "turn_started", turnId: "t1" });
  await x.control({ workId: "t1", watch: true });
  const plan = { type: "tool_call", callId: "c1", name: "plan", status: "completed", error: null };
  x.timeline({ ...plan, detail: { type: "plan" } }, "t1");
  t.mock.timers.tick(1800);
  x.timeline({ type: "assistant_message", text: "The report is ready for review." }, "t1");
  await x.manager.onAgentTurnEnded(agentId, "completed", "t1");
  await settle();
  t.mock.timers.tick(300);
  assert.equal(x.spoken().length, 1);
  t.mock.timers.tick(1700);
  assert.deepEqual(x.spoken().slice(1), ["Paseo: The work is ready for review."]);
});

test("a request sent from Review during a call reaches Voice in the chat update, as a request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const x = await open(t);
  const { receipt } = await x.history();
  const review = (action) => x.manager.review(x.host.api, { ...x.ref, revision: receipt.revision, action });
  const { preview } = await review({
    type: "preview",
    ids: [],
    request: "Switch to port 8080.",
    mode: "queue",
  });
  await review({ type: "send", previewId: preview.id, text: preview.text });
  x.timeline({ type: "assistant_message", text: "Switched to port 8080." }, "t9");
  await x.manager.onAgentTurnEnded(agentId, "completed", "t9");
  t.mock.timers.tick(500);
  await settle(10);
  const update = {
    workState: "idle",
    replaced: false,
    history: x.transport.briefings.flatMap((b) => b.history),
  };
  assert.match(
    serializeBoundedBriefing(update),
    /\{"from":"Voice, to the agent","text":"Switch to port 8080\."\},\{"from":"Agent","text":"Switched to port 8080\."\}/,
  );
});

test("the same words handed over twice with nothing new said are one request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const told = (x, id) => x.transport.delegationContexts.filter((c) => c.id === id).map((c) => c.text);
  const again = async (x) => {
    await x.ask("Check the fare to Lisbon");
    t.mock.timers.tick(1500);
    await settle(10);
  };
  for (const answered of [false, true]) {
    // As recorded in a real call: once while the agent was still working,
    // once just after it had answered.
    const x = await open(t, answered ? { runHandler: () => ({ status: "idle", reply: "42 euros." }) } : {});
    x.say("Check the fare to Lisbon");
    await x.ask("Check the fare to Lisbon");
    await settle(10);
    await again(x);
    assert.equal(x.sent().length, 1);
    assert.deepEqual(told(x, "d2"), ["Paseo: The agent already has this request. Stay silent."]);
    // Said again by the user, the same words are a new request.
    x.say("Check the fare to Lisbon");
    await x.ask("Check the fare to Lisbon");
    assert.equal(x.sent().length, 2);
    // Other words with nothing new said are still a request of their own.
    await x.ask("And the fare to Porto");
    t.mock.timers.tick(1500);
    await settle(10);
    assert.equal(x.sent().length, 3);
    // The first of them again is the same request again.
    await x.ask("Check the fare to Lisbon");
    t.mock.timers.tick(1500);
    await settle(10);
    assert.equal(x.sent().length, 3);
    // So are the same words while the user's next sentence is still being recognised.
    x.words("Yes");
    await x.ask("And the fare to Porto");
    t.mock.timers.tick(1500);
    await settle(10);
    assert.equal(x.sent().length, 4);
  }
});

test("a repeated request waits for the first to be delivered, and goes out only if the first did not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  for (const outcome of ["delivered", "rejected", "unconfirmed"]) {
    let release;
    let first = true;
    const x = await open(t, {
      send: (text) =>
        first && text.includes("Requested task:")
          ? new Promise((resolve, reject) => {
              first = false;
              release = () =>
                outcome === "delivered"
                  ? resolve()
                  : reject(new Error(outcome === "rejected" ? "sendAgentMessage rejected" : "socket closed"));
            })
          : undefined,
    });
    const told = (id = "d2") =>
      x.transport.delegationContexts
        .filter((c) => c.id === id && c.channel === "commentary")
        .map((c) => c.text);
    x.say("Check the fare to Lisbon");
    await x.ask("Check the fare to Lisbon");
    await x.ask("Check the fare to Lisbon");
    if (outcome === "rejected") await x.ask("Check the fare to Lisbon");
    t.mock.timers.tick(1500);
    await settle(10);
    // Nothing is said about the repeat while the first is on its way.
    assert.deepEqual(told(), []);
    // What the user says meanwhile does not turn the repeat into a request.
    if (outcome === "delivered") x.words("And another thing");
    if (outcome === "unconfirmed") x.say("Something else entirely.");
    release();
    await settle(20);
    if (outcome === "rejected") {
      // One repeat takes the place of the copy that did not go out. The other follows it.
      assert.equal(x.host.runCalls.length, 2);
      assert.deepEqual(told("d3"), ["Paseo: The agent already has this request. Stay silent."]);
      continue;
    }
    assert.equal(x.host.runCalls.length, 1);
    assert.deepEqual(told(), [
      outcome === "delivered"
        ? "Paseo: The agent already has this request. Stay silent."
        : "Paseo: This request was already handed over and its delivery is unconfirmed. Do not hand it over again. Stay silent.",
    ]);
  }
});

test("without turn identities, an answer is not lost while its request's record is being written", async (t) => {
  let hold = false;
  const written = Promise.withResolvers();
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
    // Paseo has the second request. The plugin's own record of that is slow.
    onAppend(item) {
      const record = JSON.parse(Buffer.from(item.data?.chunk ?? "", "base64").toString() || "{}");
      if (hold && record.delivery?.status === "accepted") return written.promise;
    },
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  hold = true;
  x.say("And the hotel.");
  await x.ask("Check the hotel prices.");
  await settle(12);
  assert.equal(x.sent().length, 2);
  assert.equal(x.state().activeDelegations, 1);
  x.timeline({ type: "assistant_message", text: "Hotels start at 90 euros." }, undefined);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.deepEqual(x.replies(), []);
  written.resolve();
  await settle(12);
  assert.deepEqual(x.replies(), ["Agent: Hotels start at 90 euros."]);
  assert.equal(x.state().activeDelegations, 0);
});

test("without turn identities, a request still on its way does not hold back an earlier answer", async (t) => {
  let hold = false;
  const written = Promise.withResolvers();
  const x = await open(t, {
    anonymous: true,
    runHandler: () => new Promise(() => {}),
    waitHandler: () => new Promise(() => {}),
    onAppend(item) {
      const record = JSON.parse(Buffer.from(item.data?.chunk ?? "", "base64").toString() || "{}");
      if (hold && record.delivery?.status === "accepted") return written.promise;
    },
    // The third request never gets Paseo's acknowledgement.
    send: (text) => (text.includes("car rental") ? new Promise(() => {}) : undefined),
  });
  x.say("Check the fare.");
  await x.ask("Check the fare to Lisbon.");
  x.timeline({ type: "assistant_message", text: "The fare is 42 euros." }, undefined);
  hold = true;
  x.say("And the hotel.");
  await x.ask("Check the hotel prices.");
  await settle(12);
  x.say("And a car.");
  await x.ask("Check the car rental.");
  await settle(12);
  assert.equal(x.sent().length, 2);
  await x.manager.onAgentTurnEnded(agentId, "completed", null);
  await settle();
  assert.deepEqual(x.replies(), []);
  written.resolve();
  await settle(12);
  assert.equal(x.sent().length, 3);
  assert.deepEqual(x.replies(), ["Agent: The fare is 42 euros."]);
});
