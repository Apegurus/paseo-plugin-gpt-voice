import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import "./ts-loader.mjs";

const { VOICE_CONTEXT_SYNC_PREFIX, VOICE_TRANSCRIPT_KIND } = await import("../shared/contracts.ts");
const { DEFAULT_GPT_VOICE_SETTINGS, GptVoiceSettingsSchema } = await import("../shared/settings.ts");
const { createCodexAuthProvider, resolveCliBinary, sanitizeErrorText } = await import(
  "../server/auth.ts"
);
const {
  DEFAULT_SIDEBAND_MAX_CHARS,
  TRANSPORT_MAX_INITIAL_ITEMS,
  TRANSPORT_MAX_INITIAL_TOKENS,
  buildDelegatedPrompt,
  buildVoiceContextSyncPrompt,
  buildVoiceHistory,
  buildVoiceStartupContext,
  clipMessageHeadTail,
  computeBriefingUpdate,
  normalizePromptText,
} = await import("../server/context.ts");
const { boundSidebandContextText, buildVoiceInstructions, chunkUtf8 } = await import(
  "../server/gpt-live.ts"
);
const { VoiceSessionManager } = await import("../server/session-manager.ts");
const { createPlaybackGate } = await import("../client/playback-gate.ts");

function makeJwt(expSeconds) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString("base64url");
  return `${header}.${payload}.signature`;
}

function createFakePaseo(options = {}) {
  const agentId = options.agentId ?? "agent_test_1";
  const rows = [...(options.initialRows ?? [])];
  let epoch = "ep_1";
  let retirements = [];
  let status = "idle";
  const sentMessages = [];
  const runCalls = [];
  const appendedItems = [];
  const metadataPatches = [];
  let reloadCalls = 0;

  const nextSeq = () => (rows.length === 0 ? 1 : rows[rows.length - 1].seq + 1);

  const api = {
    agents: {
      ref(id) {
        return {
          id,
          async refresh() {
            if (id !== agentId) return null;
            return {
              agent: {
                id: agentId,
                workspaceId: "wks_test_1",
                cwd: "/projects/demo",
                provider: options.provider ?? "codex",
                model: options.model ?? "gpt-5.4",
                title: "Existing Test Chat",
                status,
                currentModeId: "auto",
                availableModes: [{ id: "auto", label: "Default Permissions" }],
                capabilities: {
                  supportsToolInvocations: true,
                  supportsMcpServers: true,
                },
                pendingPermissions: [],
                runtimeInfo: {
                  provider: options.provider ?? "codex",
                  model: options.model ?? "gpt-5.4",
                  sessionId: options.providerSessionId ?? "thr_existing_123",
                },
                persistence: { sessionId: options.providerSessionId ?? "thr_existing_123" },
              },
              project: null,
            };
          },
          async commands() {
            return {
              commands: [{ name: "verify" }, { name: "plan" }],
              error: null,
            };
          },
          async reload() {
            reloadCalls++;
            status = "idle";
            return null;
          },
          async send(text, sendOpts) {
            sentMessages.push({ text, options: sendOpts });
            rows.push({ seq: nextSeq(), item: { type: "user_message", text } });
          },
          async run(text, runOpts) {
            runCalls.push({ text, options: runOpts });
            status = "running";
            const outcome = options.runHandler
              ? await options.runHandler(text, runOpts)
              : { status: "idle", reply: "Done." };
            if (outcome.reply) {
              rows.push({ seq: nextSeq(), item: { type: "assistant_message", text: outcome.reply } });
            }
            status = outcome.status === "error" ? "error" : "idle";
            return {
              status: outcome.status,
              error: outcome.error,
            };
          },
          async setMetadata(patch) {
            metadataPatches.push(patch);
          },
          subscribe() {
            return () => {};
          },
          timeline: {
            async refetch(opts) {
              const pageLimit = opts?.limit ?? 120;
              let slice = rows;
              if (opts?.direction === "before" && typeof opts.cursor === "string") {
                const beforeSeq = Number(opts.cursor);
                slice = rows.filter((r) => r.seq < beforeSeq);
              }
              const pageRows = slice.slice(-pageLimit);
              const firstSeq = pageRows[0]?.seq ?? 0;
              const hasOlder = rows.some((r) => r.seq < firstSeq);
              const maxSeq = rows.length === 0 ? 0 : rows[rows.length - 1].seq;
              return {
                epoch,
                entries: pageRows.map((r) => ({ seqStart: r.seq, seqEnd: r.seq, item: r.item })),
                retirements,
                hasOlder,
                startCursor: hasOlder ? String(firstSeq) : null,
                window: { minSeq: rows[0]?.seq ?? 0, maxSeq, nextSeq: maxSeq + 1 },
                agent: { status, pendingPermissions: [] },
              };
            },
            async append(item) {
              appendedItems.push(item);
              const seq = nextSeq();
              rows.push({ seq, item });
              return { seq, epoch };
            },
            subscribe() {
              return () => {};
            },
          },
        };
      },
    },
  };

  return {
    api,
    rows,
    sentMessages,
    runCalls,
    appendedItems,
    metadataPatches,
    getReloadCalls: () => reloadCalls,
  };
}

function createFakeTransport() {
  let callbacks = null;
  let initialItemsSeen = [];
  let instructionsSeen = "";
  let voiceSeen;
  const briefings = [];
  const delegationContexts = [];
  const sessionContexts = [];
  let closedCount = 0;

  const adapter = {
    async open(opts) {
      callbacks = opts.callbacks;
      initialItemsSeen = opts.initialItems;
      instructionsSeen = opts.instructions;
      voiceSeen = opts.voice;
      return {
        callId: "rtc_fake_001",
        answerSdp: "v=0\r\nfake-answer",
        sendBriefing(update) {
          briefings.push(update);
        },
        sendDelegationContext(id, channel, text) {
          delegationContexts.push({ id, channel, text });
        },
        sendSessionContext(channel, text) {
          sessionContexts.push({ channel, text });
        },
        close() {
          closedCount++;
        },
      };
    },
  };

  return {
    adapter,
    getCallbacks: () => callbacks,
    getInitialItems: () => initialItemsSeen,
    getInstructions: () => instructionsSeen,
    getVoice: () => voiceSeen,
    briefings,
    delegationContexts,
    sessionContexts,
    getClosedCount: () => closedCount,
  };
}

describe("paseo-plugin-gpt-voice contracts & invariants", () => {
  it("validates settings defaults and custom overrides", () => {
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.voice, "account-default");
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.autoOpenExplorer, true);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.syncContextOnHangup, true);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.recentTokenBudget, 2500);
    const custom = GptVoiceSettingsSchema.parse({
      voice: "marin",
      autoOpenExplorer: false,
      syncContextOnHangup: false,
      recentTokenBudget: 3500,
    });
    assert.equal(custom.voice, "marin");
    assert.equal(custom.recentTokenBudget, 3500);
  });

  it("resolves CLI binary overrides and sanitizes bearer tokens, API keys, and JWTs", () => {
    assert.equal(resolveCliBinary("codex", "/custom/bin/codex"), "/custom/bin/codex");
    const jwt = makeJwt(1900000000);
    const cleaned = sanitizeErrorText(`HTTP 401 Bearer ${jwt} key=sk-secret1234567890`);
    assert.ok(!cleaned.includes(jwt));
    assert.ok(!cleaned.includes("sk-secret1234567890"));
    assert.match(cleaned, /\[redacted\]/);
  });

  it("refreshes expiring Codex auth via managed refresh callback without exposing tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "voice-auth-test-"));
    const authPath = join(dir, "auth.json");
    const nowMs = 1_800_000_000_000;
    let refreshed = 0;
    try {
      writeFileSync(
        authPath,
        JSON.stringify({
          tokens: {
            access_token: makeJwt(Math.floor(nowMs / 1000) + 60),
            account_id: "acct_test",
          },
        }),
      );
      const provider = createCodexAuthProvider({
        authPath,
        now: () => nowMs,
        async refresh() {
          refreshed++;
          writeFileSync(
            authPath,
            JSON.stringify({
              tokens: {
                access_token: makeJwt(Math.floor(nowMs / 1000) + 3600),
                account_id: "acct_test",
              },
            }),
          );
        },
      });
      const creds = await provider.getCredentials();
      assert.equal(refreshed, 1);
      assert.equal(creds.accountId, "acct_test");
      assert.ok((creds.expiresAtMs ?? 0) > nowMs + 3000_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds token-aware extractive outline + recent window within transport limits and updates on rewind", () => {
    const rows = [
      { seq: 1, item: { type: "user_message", text: "Objective: build a resilient billing pipeline." } },
      { seq: 2, item: { type: "assistant_message", text: "Plan: separate ingestion, ledger, and retry workers." } },
      { seq: 3, item: { type: "user_message", text: "Decision: primary ledger currency must remain USD." } },
    ];
    for (let i = 4; i <= 40; i++) {
      rows.push({
        seq: i,
        item: {
          type: i % 2 === 0 ? "assistant_message" : "user_message",
          text: `Turn ${i} filler discussion `.repeat(25),
        },
      });
    }
    rows.push(
      { seq: 41, item: { type: "user_message", text: `${VOICE_CONTEXT_SYNC_PREFIX} session=vs_1\n- User (voice): Keep timeout at 45s` } },
      { seq: 42, item: { type: "assistant_message", text: "Voice context noted." } },
      {
        seq: 43,
        item: {
          type: "plugin",
          kind: VOICE_TRANSCRIPT_KIND,
          data: { role: "user", text: "Remember threshold 42." },
        },
      },
    );

    const startup = buildVoiceStartupContext(rows, undefined, {
      briefTokenBudget: 900,
      recentTokenBudget: 1200,
      maxRecentItems: 10,
    });
    assert.ok(startup.estimatedTokens <= TRANSPORT_MAX_INITIAL_TOKENS);
    assert.ok(startup.initialItems.length <= TRANSPORT_MAX_INITIAL_ITEMS);
    assert.ok(startup.earlierTurnsOmitted > 0);
    assert.ok(startup.briefText);
    assert.match(startup.briefText, /resilient billing pipeline/);
    assert.match(startup.briefText, /Keep timeout at 45s/);
    assert.match(startup.briefText, /primary ledger currency must remain USD/);
    assert.equal(startup.recentEntries.at(-1)?.text, "Remember threshold 42.");

    const compactHistory = buildVoiceHistory([
      { seq: 1, item: { type: "user_message", text: "Codeword is amber-fox." } },
      { seq: 2, item: { type: "assistant_message", text: "Noted amber-fox." } },
      { seq: 3, item: { type: "user_message", text: `${VOICE_CONTEXT_SYNC_PREFIX} session=vs_1\n- User: old` } },
      { seq: 4, item: { type: "assistant_message", text: "Voice context noted." } },
    ]);
    assert.equal(compactHistory.length, 2);

    const update = computeBriefingUpdate(
      {
        history: startup.recentEntries,
        initialItems: startup.initialItems,
        briefText: startup.briefText,
        estimatedTokens: startup.estimatedTokens,
        earlierTurnsOmitted: startup.earlierTurnsOmitted,
        truncatedMessages: startup.truncatedMessages,
        workState: "idle",
        epoch: "ep_1",
        maxSeq: 43,
        retirementCount: 0,
      },
      {
        history: [{ role: "user", text: "Rewound branch fact.", seq: 2, fromVoice: false }],
        initialItems: [{ role: "user", text: "Rewound branch fact." }],
        briefText: null,
        estimatedTokens: 20,
        earlierTurnsOmitted: 0,
        truncatedMessages: 0,
        workState: "idle",
        epoch: "ep_2",
        maxSeq: 2,
        retirementCount: 1,
      },
    );
    assert.ok(update);
    assert.equal(update.replaced, true);
    assert.deepEqual(update.history, [{ role: "user", text: "Rewound branch fact." }]);
  });

  it("includes agent tools, permission mode, loaded commands, and omission recall rules in instructions", () => {
    const instructions = buildVoiceInstructions({
      agentTitle: "Payments Refactor",
      provider: "codex",
      model: "gpt-6.2-sol",
      cwd: "/projects/payments",
      modeId: "auto",
      modeLabel: "Default Permissions",
      supportsToolInvocations: true,
      supportsMcpServers: true,
      commands: ["verify", "plan"],
      earlierTurnsOmitted: 14,
      truncatedMessages: 2,
    });
    assert.match(instructions, /permission_mode=Default Permissions/);
    assert.match(instructions, /tools=files,shell,git,tests,workspace_actions/);
    assert.match(instructions, /mcp=enabled/);
    assert.match(instructions, /loaded_commands=verify,plan/);
    assert.match(instructions, /14 earlier conversation turns were omitted/);
    assert.match(instructions, /2 long messages were truncated in initial_items/);
    assert.match(instructions, /STRUCTURED INTERVIEWS/);
    assert.match(instructions, /NEVER DELEGATE/);
  });

  it("fits 15k latest reports verbatim via latest-turn burst and uses head+tail truncation when over cap", () => {
    const openingSummary = "EXECUTIVE SUMMARY: Top finding is workspace sprawl across 12 duplicates.\n";
    const middle15k = "Detailed environment audit paragraph with findings and metrics.\n".repeat(200);
    const questionsSection = [
      "## Alignment Interview Questions",
      "1. Schedule targets: patch broken targets today (A) or defer (B)?",
      "2. OrangutAI disabled tools: enable read_agent_conversation + Playbooks (A) or wait (B)?",
      "7. Hygiene sweep: dry-run cleanup list today (A) or defer (B)?",
    ].join("\n\n");

    // Case 1: ~14k-char latest assistant report followed by a short user nudge fits 100% verbatim
    const rows15k = [
      { seq: 1, item: { type: "user_message", text: "Review everything and prepare a 7-question alignment interview." } },
      { seq: 2, item: { type: "assistant_message", text: `${openingSummary}${middle15k}\n${questionsSection}` } },
      { seq: 3, item: { type: "user_message", text: "Ready for voice." } },
    ];
    const startup15k = buildVoiceStartupContext(rows15k, undefined, { recentTokenBudget: 2500 });
    assert.equal(startup15k.earlierTurnsOmitted, 0);
    assert.equal(startup15k.truncatedMessages, 0);
    assert.ok(startup15k.estimatedTokens <= TRANSPORT_MAX_INITIAL_TOKENS - 256);
    const assistant15k = startup15k.recentEntries.find((e) => e.role === "assistant")?.text ?? "";
    assert.match(assistant15k, /EXECUTIVE SUMMARY: Top finding/);
    assert.match(assistant15k, /2\. OrangutAI disabled tools/);
    assert.match(assistant15k, /7\. Hygiene sweep/);

    // Case 2: 24k-char latest report exceeds the 5,000-token burst cap -> Head + Tail + truthful truncation
    const hugeMiddle = "Extended log trace and repository diff evidence line.\n".repeat(420);
    const rows24k = [
      { seq: 1, item: { type: "user_message", text: "Produce the full audit report." } },
      { seq: 2, item: { type: "assistant_message", text: `${openingSummary}${hugeMiddle}\n${questionsSection}` } },
    ];
    const startup24k = buildVoiceStartupContext(rows24k, undefined, { recentTokenBudget: 2500 });
    assert.equal(startup24k.truncatedMessages, 1);
    assert.ok(startup24k.estimatedTokens <= TRANSPORT_MAX_INITIAL_TOKENS - 256);
    const assistant24k = startup24k.recentEntries.at(-1)?.text ?? "";
    assert.match(assistant24k, /EXECUTIVE SUMMARY: Top finding/);
    assert.match(assistant24k, /chars omitted from the middle of this message/);
    assert.match(assistant24k, /2\. OrangutAI disabled tools/);
    assert.match(assistant24k, /7\. Hygiene sweep/);

    const instructions = buildVoiceInstructions({
      agentTitle: "Alignment Interview",
      provider: "antigravity",
      model: "gemini-4-neon",
      cwd: "/projects/demo",
      modeId: "full-access",
      modeLabel: "Full access",
      supportsToolInvocations: true,
      supportsMcpServers: true,
      commands: [],
      earlierTurnsOmitted: startup24k.earlierTurnsOmitted,
      truncatedMessages: startup24k.truncatedMessages,
    });
    assert.match(instructions, /1 long message was truncated in initial_items/);
    assert.ok(!instructions.includes("fits in initial_items without truncation"));
    assert.match(instructions, /NEVER invent, guess, or reconstruct omitted text/);

    // Case 3: Long latest user message (6k pasted spec) also fits verbatim via latest-turn burst
    const longUserSpec = `SPEC HEADER: billing-v2\n${"Constraint detail line for worker retries.\n".repeat(140)}SPEC FOOTER: sign-off required.`;
    const startupLongUser = buildVoiceStartupContext(
      [{ seq: 1, item: { type: "user_message", text: longUserSpec } }],
      undefined,
      { recentTokenBudget: 2500 },
    );
    assert.equal(startupLongUser.truncatedMessages, 0);
    assert.match(startupLongUser.recentEntries[0]?.text ?? "", /SPEC HEADER: billing-v2/);
    assert.match(startupLongUser.recentEntries[0]?.text ?? "", /SPEC FOOTER: sign-off required\./);
  });

  it("never silently truncates sideband context replies and preserves head + tail with an omission notice", () => {
    const shortReply = "All 12 tests passed.";
    assert.equal(boundSidebandContextText(shortReply), shortReply);

    const head = "TOP SUMMARY: Migration dry-run succeeded across 4 shards.\n";
    const middle = "Per-table verification row output with checksums.\n".repeat(320);
    const tail = "\nFINAL QUESTION: Approve running the production migration window now?";
    const longReply = `${head}${middle}${tail}`;
    assert.ok(longReply.length > DEFAULT_SIDEBAND_MAX_CHARS);

    const bounded = boundSidebandContextText(longReply);
    assert.ok(bounded.length <= DEFAULT_SIDEBAND_MAX_CHARS);
    assert.match(bounded, /TOP SUMMARY: Migration dry-run succeeded/);
    assert.match(bounded, /chars omitted from the middle of this coding agent update/);
    assert.match(bounded, /FINAL QUESTION: Approve running the production migration window now\?/);

    const directClip = clipMessageHeadTail(longReply, 1000);
    assert.equal(directClip.truncated, true);
    assert.ok(directClip.omittedChars > 0);
    assert.ok(directClip.text.length <= 1000);
  });

  it("chunks UTF-8 delegation payloads safely under 480 bytes", () => {
    const text = "hello 🚀 ".repeat(120);
    const chunks = chunkUtf8(text, 480);
    assert.ok(chunks.length > 1);
    for (const chunk of chunks) {
      assert.ok(Buffer.byteLength(chunk, "utf8") <= 480);
    }
    assert.equal(chunks.join(""), text);
  });

  it("applies host settings, uses dedicated canceler without reload, deduplicates delegated turns, and isolates sessions", async () => {
    const fakePaseo = createFakePaseo({
      agentId: "agent_existing_99",
      provider: "codex",
      model: "gpt-5.4",
      providerSessionId: "thr_original_777",
      initialRows: [
        { seq: 1, item: { type: "user_message", text: "Prior fact: deployment color is indigo." } },
        { seq: 2, item: { type: "assistant_message", text: "Saved indigo." } },
      ],
      async runHandler(prompt) {
        return {
          status: "idle",
          reply: `Executed with: ${prompt.includes("retry limit 7") ? "retry-7" : "none"}`,
        };
      },
    });
    const fakeTransport = createFakeTransport();
    const canceledAgents = [];
    const manager = new VoiceSessionManager(fakeTransport.adapter, {
      canceler: {
        async cancel(agentId) {
          canceledAgents.push(agentId);
          return { canceled: true, message: "Stopped cleanly." };
        },
      },
      async readSettings() {
        return {
          voice: "marin",
          autoOpenExplorer: true,
          syncContextOnHangup: true,
          recentTokenBudget: 2500,
        };
      },
    });
    const events = [];
    manager.subscribe(undefined, async (ev) => {
      events.push(ev);
    });

    const started = await manager.start(fakePaseo.api, {
      agentId: "agent_existing_99",
      offerSdp: "v=0\r\nfake-offer",
    });

    assert.equal(started.agentId, "agent_existing_99");
    assert.equal(fakeTransport.getVoice(), "marin");
    assert.match(fakeTransport.getInstructions(), /loaded_commands=verify,plan/);

    await assert.rejects(
      () => manager.start(fakePaseo.api, { agentId: "agent_other_2", offerSdp: "v=0\r\nother" }),
      /another conversation/,
    );

    await fakeTransport.getCallbacks().onTranscriptDone("user", "Let us set retry limit 7 for this service.");
    assert.equal(fakePaseo.runCalls.length, 0);
    assert.equal(fakePaseo.appendedItems.length, 1);

    fakeTransport.getCallbacks().onDelegation({ delegationId: "del_1", prompt: "Verify config with our new limit." });
    fakeTransport.getCallbacks().onDelegation({ delegationId: "del_1", prompt: "Verify config with our new limit." });
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(fakePaseo.runCalls.length, 1);
    assert.match(fakePaseo.runCalls[0].text, /retry limit 7/);
    assert.ok(fakeTransport.delegationContexts.some((c) => c.channel === "speakable" && c.text.includes("retry-7")));

    await fakeTransport.getCallbacks().onTranscriptDone("user", "Verify config with our new limit.");

    const cancelRes = await manager.cancelWork(started.sessionId);
    assert.equal(cancelRes.canceled, true);
    assert.deepEqual(canceledAgents, ["agent_existing_99"]);
    assert.equal(fakePaseo.getReloadCalls(), 0);
    assert.equal(manager.getStatus("agent_existing_99").agentSession?.status, "live");

    await manager.onAgentPermissionRequested("agent_existing_99", "perm_1", "shell");
    assert.ok(fakeTransport.sessionContexts.some((c) => c.channel === "speakable" && c.text.includes("permission")));
    await manager.onAgentPermissionResolved("agent_existing_99", "perm_1", "allow");

    await fakeTransport.getCallbacks().onTranscriptDone("user", "Final voice decision: release tag is v2-cobalt.");

    const stopped = await manager.stop({ sessionId: started.sessionId });
    assert.equal(stopped.stopped, true);
    assert.equal(stopped.contextSynced, true);
    assert.equal(fakePaseo.getReloadCalls(), 0);
    assert.equal(fakePaseo.sentMessages.length, 1);
    assert.match(fakePaseo.sentMessages[0].text, /v2-cobalt/);
    assert.ok(!fakePaseo.sentMessages[0].text.includes("Verify config with our new limit."));
    assert.equal(fakeTransport.getClosedCount(), 1);
    assert.ok(events.some((e) => e.type === "closed"));
  });

  it("gates remote audio playback on spoken barge-in and re-enables on new assistant audio", () => {
    const states = [];
    const gate = createPlaybackGate((enabled) => states.push(enabled));
    assert.equal(gate.isOutputEnabled(), true);
    gate.receiveEvent({ type: "input_transcript.added" });
    assert.equal(gate.isOutputEnabled(), false);
    gate.receiveEvent({ type: "output_audio.delta" });
    assert.equal(gate.isOutputEnabled(), true);
    gate.interrupt();
    assert.equal(gate.isOutputEnabled(), false);
    assert.deepEqual(states, [false, true, false]);
  });

  it("formats delegated and end-of-call sync prompts cleanly while deduplicating delegated text", () => {
    const turns = [
      { id: "1", sessionId: "vs_1", role: "user", text: "Use blue theme", observedAt: "2026-12-11T00:00:00Z" },
      { id: "2", sessionId: "vs_1", role: "user", text: "Update CSS", observedAt: "2026-12-11T00:00:01Z" },
    ];
    const delegated = buildDelegatedPrompt("Update CSS", turns);
    assert.match(delegated, /Use blue theme/);
    assert.ok(!delegated.includes("- User (voice): Update CSS"));

    const delegatedSet = new Set([normalizePromptText("Update CSS")]);
    const sync = buildVoiceContextSyncPrompt("vs_1", turns, delegatedSet);
    assert.ok(sync);
    assert.match(sync.prompt, /\[Voice Context Sync\]/);
    assert.match(sync.prompt, /Use blue theme/);
    assert.ok(!sync.prompt.includes("Update CSS"));
  });
});
