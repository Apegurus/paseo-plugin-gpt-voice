import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import "./ts-loader.mjs";

const { VOICE_CONTEXT_SYNC_PREFIX, VOICE_TRANSCRIPT_KIND } = await import("../shared/contracts.ts");
const {
  DEFAULT_GPT_VOICE_SETTINGS,
  DEFAULT_VOICE_BEHAVIOR_PROMPT,
  GptVoiceSettingsSchema,
} = await import("../shared/settings.ts");
const {
  createCodexAuthProvider,
  listAvailableVoices,
  resolveCliBinary,
  resolveCodexAuthPath,
  runCodexAppServerCalls,
  sanitizeErrorText,
} = await import("../server/auth.ts");
const { createPaseoCliCanceler } = await import("../server/cancel.ts");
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
  formatSpokenDiscussionBlock,
  normalizePromptText,
} = await import("../server/context.ts");
const {
  boundSidebandContextText,
  buildVoiceInstructions,
  chunkUtf8,
  createDirectGptLiveTransport,
  serializeBoundedBriefing,
} = await import("../server/gpt-live.ts");
const { VoiceSessionManager } = await import("../server/session-manager.ts");
const { createPlaybackGate } = await import("../client/playback-gate.ts");
const { VoiceClientStore } = await import("../client/voice-store.ts");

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
  const waitCalls = [];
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
            if (options.onRefresh) await options.onRefresh(id);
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
                pendingPermissions: options.getPendingPermissions
                  ? options.getPendingPermissions()
                  : [],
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
            rows.push({ seq: nextSeq(), item: { type: "user_message", text } });
            status = "running";
            const outcome = options.runHandler
              ? await options.runHandler(text, runOpts, rows, nextSeq)
              : { status: "idle", reply: "Done." };
            if (outcome.reply) {
              rows.push({ seq: nextSeq(), item: { type: "assistant_message", text: outcome.reply } });
            }
            status = outcome.status === "error" ? "error" : outcome.status === "idle" ? "idle" : "running";
            return {
              status: outcome.status,
              error: outcome.error ?? null,
              lastMessage: outcome.lastMessage ?? null,
              final: null,
            };
          },
          async waitForFinish(timeoutMs) {
            waitCalls.push({ timeoutMs });
            const outcome = options.waitHandler
              ? await options.waitHandler(waitCalls.length, rows, nextSeq)
              : { status: "idle", reply: "Finished after wait." };
            if (outcome.reply) {
              rows.push({ seq: nextSeq(), item: { type: "assistant_message", text: outcome.reply } });
            }
            status = outcome.status === "error" ? "error" : outcome.status === "idle" ? "idle" : "running";
            return {
              status: outcome.status,
              error: outcome.error ?? null,
              lastMessage: outcome.lastMessage ?? null,
              final: null,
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
              if (options.onRefetch) await options.onRefetch(opts);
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
    waitCalls,
    appendedItems,
    metadataPatches,
    getReloadCalls: () => reloadCalls,
  };
}

function createFakeTransport(options = {}) {
  let callbacks = null;
  let initialItemsSeen = [];
  let instructionsSeen = "";
  let voiceSeen;
  const briefings = [];
  const delegationContexts = [];
  const sessionContexts = [];
  let closedCount = 0;
  let openCalls = 0;

  const adapter = {
    async open(opts) {
      openCalls++;
      if (options.onOpen) await options.onOpen(opts, openCalls);
      callbacks = opts.callbacks;
      initialItemsSeen = opts.initialItems;
      instructionsSeen = opts.instructions;
      voiceSeen = opts.voice;
      return {
        callId: `rtc_fake_${openCalls}`,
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
    getOpenCalls: () => openCalls,
  };
}

describe("paseo-plugin-gpt-voice contracts & invariants", () => {
  it("validates settings defaults and custom overrides including busy behavior and custom instructions", () => {
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.voice, "account-default");
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.autoOpenExplorer, true);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.syncContextOnHangup, true);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.recentTokenBudget, 2500);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.activeTurnBehavior, "queue");
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.customInstructions, "");

    const custom = GptVoiceSettingsSchema.parse({
      voice: "marin",
      autoOpenExplorer: false,
      syncContextOnHangup: false,
      recentTokenBudget: 3500,
      activeTurnBehavior: "steer",
      customInstructions: "Speak concisely and always read options aloud.",
    });
    assert.equal(custom.voice, "marin");
    assert.equal(custom.recentTokenBudget, 3500);
    assert.equal(custom.activeTurnBehavior, "steer");
    assert.equal(custom.customInstructions, "Speak concisely and always read options aloud.");

    // Backward-compatible with previously stored settings objects lacking the new fields.
    const legacy = GptVoiceSettingsSchema.parse({
      voice: "spruce",
      autoOpenExplorer: true,
      syncContextOnHangup: true,
      recentTokenBudget: 2500,
    });
    assert.equal(legacy.activeTurnBehavior, "queue");
    assert.equal(legacy.customInstructions, "");
  });

  it("resolves CLI binary, CODEX_HOME auth path, and sanitizes bearer tokens, API keys, and JWTs", () => {
    assert.equal(resolveCliBinary("codex", "/custom/bin/codex"), "/custom/bin/codex");
    assert.equal(resolveCliBinary("codex"), "codex");

    assert.equal(
      resolveCodexAuthPath({ CODEX_AUTH_FILE: "/tmp/custom-auth.json", CODEX_HOME: "/tmp/codex-home" }),
      "/tmp/custom-auth.json",
    );
    assert.equal(
      resolveCodexAuthPath({ CODEX_HOME: "/tmp/codex-home" }),
      join("/tmp/codex-home", "auth.json"),
    );

    const jwt = makeJwt(1900000000);
    const cleaned = sanitizeErrorText(`HTTP 401 Bearer ${jwt} key=sk-secret1234567890`);
    assert.ok(!cleaned.includes(jwt));
    assert.ok(!cleaned.includes("sk-secret1234567890"));
    assert.match(cleaned, /\[redacted\]/);
  });

  it("handles missing codex binary without crashing the process and falls back cleanly in listAvailableVoices", async () => {
    const missingBin = "/nonexistent/paseo-voice-missing-codex-bin";
    await assert.rejects(
      () =>
        runCodexAppServerCalls([{ method: "account/read", params: {} }], {
          codexBin: missingBin,
          timeoutMs: 2000,
        }),
      /Codex CLI could not be started|exited unexpectedly/i,
    );

    const catalog = await listAvailableVoices({ codexBin: missingBin });
    assert.equal(catalog.accountSelected, null);
    assert.ok(catalog.voices.length > 0);
    assert.equal(catalog.voices[0]?.value, "account-default");
  });

  it("invokes paseo CLI canceler with daemon home fallback and sanitizes errors", async () => {
    const calls = [];
    const canceler = createPaseoCliCanceler({
      paseoBin: "paseo",
      daemonHome: "/var/paseo",
      async execImpl(cmd, args) {
        calls.push({ cmd, args });
        return { stdout: "", stderr: "" };
      },
    });
    const ok = await canceler.cancel("agent_42");
    assert.equal(ok.canceled, true);
    assert.deepEqual(calls, [{ cmd: "paseo", args: ["--home", "/var/paseo", "stop", "agent_42"] }]);

    const failing = createPaseoCliCanceler({
      paseoBin: "paseo",
      async execImpl() {
        throw new Error("boom Bearer secret_token_12345");
      },
    });
    const errRes = await failing.cancel("agent_42");
    assert.equal(errRes.canceled, false);
    assert.ok(!errRes.message.includes("secret_token_12345"));
    assert.match(errRes.message, /Bearer \[redacted\]/);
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

  it("builds token-aware extractive outline + recent window, detects same-seq edits, and respects unfetched history flag", () => {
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
      {
        seq: 41,
        item: {
          type: "user_message",
          text: `${VOICE_CONTEXT_SYNC_PREFIX} session=vs_1\n- User (voice): Keep timeout at 45s`,
        },
      },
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

    // Unfetched older history must NOT mislabel oldest fetched message as Opening user prompt.
    const partial = buildVoiceStartupContext(
      [{ seq: 500, item: { type: "user_message", text: "Middle of a very long chat." } }],
      undefined,
      { hasUnfetchedOlderHistory: true },
    );
    assert.equal(partial.hasUnfetchedOlderHistory, true);
    assert.ok(partial.briefText);
    assert.ok(!partial.briefText.includes("Opening user prompt"));
    assert.match(partial.briefText, /page limit|not fetched/i);

    const compactHistory = buildVoiceHistory([
      { seq: 1, item: { type: "user_message", text: "Codeword is amber-fox." } },
      { seq: 2, item: { type: "assistant_message", text: "Noted amber-fox." } },
      { seq: 3, item: { type: "user_message", text: `${VOICE_CONTEXT_SYNC_PREFIX} session=vs_1\n- User: old` } },
      { seq: 4, item: { type: "assistant_message", text: "Voice context noted." } },
    ]);
    assert.equal(compactHistory.length, 2);

    // Same-sequence content edit is detected without epoch change.
    const sameSeqUpdate = computeBriefingUpdate(
      {
        history: [{ role: "assistant", text: "Partial answer", seq: 10, fromVoice: false }],
        initialItems: [{ role: "assistant", text: "Partial answer" }],
        briefText: null,
        estimatedTokens: 10,
        earlierTurnsOmitted: 0,
        hasUnfetchedOlderHistory: false,
        truncatedMessages: 0,
        workState: "idle",
        epoch: "ep_1",
        maxSeq: 10,
        retirementCount: 0,
      },
      {
        history: [{ role: "assistant", text: "Final complete answer", seq: 10, fromVoice: false }],
        initialItems: [{ role: "assistant", text: "Final complete answer" }],
        briefText: null,
        estimatedTokens: 12,
        earlierTurnsOmitted: 0,
        hasUnfetchedOlderHistory: false,
        truncatedMessages: 0,
        workState: "idle",
        epoch: "ep_1",
        maxSeq: 10,
        retirementCount: 0,
      },
    );
    assert.ok(sameSeqUpdate);
    assert.equal(sameSeqUpdate.replaced, false);
    assert.deepEqual(sameSeqUpdate.history, [{ role: "assistant", text: "Final complete answer" }]);

    // Rewind triggers replaced: true.
    const rewindUpdate = computeBriefingUpdate(
      {
        history: startup.recentEntries,
        initialItems: startup.initialItems,
        briefText: startup.briefText,
        estimatedTokens: startup.estimatedTokens,
        earlierTurnsOmitted: startup.earlierTurnsOmitted,
        hasUnfetchedOlderHistory: false,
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
        hasUnfetchedOlderHistory: false,
        truncatedMessages: 0,
        workState: "idle",
        epoch: "ep_2",
        maxSeq: 2,
        retirementCount: 1,
      },
    );
    assert.ok(rewindUpdate);
    assert.equal(rewindUpdate.replaced, true);
    assert.deepEqual(rewindUpdate.history, [{ role: "user", text: "Rewound branch fact." }]);
  });

  it("includes capabilities, in-context decision rules, custom prompt override, and unfetched-history truthfulness", () => {
    const defaultInstructions = buildVoiceInstructions({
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
      hasUnfetchedOlderHistory: true,
      truncatedMessages: 2,
    });
    assert.match(defaultInstructions, /permission_mode=Default Permissions/);
    assert.match(defaultInstructions, /tools=enabled/);
    assert.match(defaultInstructions, /mcp=enabled/);
    assert.match(defaultInstructions, /loaded_commands=verify,plan/);
    assert.match(defaultInstructions, /At least 14 earlier conversation turns were omitted/);
    assert.match(defaultInstructions, /2 long messages were truncated in initial_items/);
    assert.match(defaultInstructions, /bound Paseo agent/);
    assert.ok(!defaultInstructions.includes("coding agent"));
    assert.ok(DEFAULT_VOICE_BEHAVIOR_PROMPT.includes("bound Paseo agent"));

    const customInstructions = buildVoiceInstructions({
      agentTitle: "Custom Chat",
      provider: "antigravity",
      model: "gemini-4-neon",
      cwd: "/projects/demo",
      modeId: "auto",
      modeLabel: "Auto",
      supportsToolInvocations: true,
      supportsMcpServers: false,
      commands: [],
      earlierTurnsOmitted: 0,
      hasUnfetchedOlderHistory: true,
      customInstructions: "Always respond in Spanish with bullet-style clarity.",
    });
    assert.match(customInstructions, /Always respond in Spanish with bullet-style clarity\./);
    assert.ok(!customInstructions.includes("fits in initial_items without truncation"));
    assert.match(customInstructions, /Never speak in response to a background briefing/);
  });

  it("fits 15k latest reports verbatim in Balanced mode, scales tighter in Compact mode, and clips safely", () => {
    const openingSummary = "EXECUTIVE SUMMARY: Top finding is workspace sprawl across 12 duplicates.\n";
    const middle15k = "Detailed environment audit paragraph with findings and metrics.\n".repeat(200);
    const questionsSection = [
      "## Alignment Interview Questions",
      "1. Schedule targets: patch broken targets today (A) or defer (B)?",
      "2. OrangutAI disabled tools: enable read_agent_conversation + Playbooks (A) or wait (B)?",
      "7. Hygiene sweep: dry-run cleanup list today (A) or defer (B)?",
    ].join("\n\n");

    const rows15k = [
      { seq: 1, item: { type: "user_message", text: "Review everything and prepare a 7-question alignment interview." } },
      { seq: 2, item: { type: "assistant_message", text: `${openingSummary}${middle15k}\n${questionsSection}` } },
      { seq: 3, item: { type: "user_message", text: "Ready for voice." } },
    ];
    const balanced = buildVoiceStartupContext(rows15k, undefined, { recentTokenBudget: 2500 });
    assert.equal(balanced.truncatedMessages, 0);
    assert.ok(balanced.estimatedTokens <= TRANSPORT_MAX_INITIAL_TOKENS - 256);

    const compact = buildVoiceStartupContext(rows15k, undefined, { recentTokenBudget: 1500 });
    assert.ok(compact.estimatedTokens < balanced.estimatedTokens);

    // Tight maxChars and emoji surrogate safety.
    const emojiText = "🚀".repeat(120);
    const tinyClip = clipMessageHeadTail(emojiText, 120);
    assert.equal(tinyClip.truncated, true);
    assert.ok(tinyClip.text.length <= 120);
    assert.ok(!/[\uD800-\uDBFF]$/.test(tinyClip.text));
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
    assert.match(bounded, /chars omitted from the middle of this agent update/);
    assert.match(bounded, /FINAL QUESTION: Approve running the production migration window now\?/);

    // serializeBoundedBriefing always emits valid JSON under DEFAULT_SIDEBAND_MAX_CHARS.
    const serialized = serializeBoundedBriefing({
      workState: "idle",
      replaced: true,
      briefText: "Outline ".repeat(600),
      history: Array.from({ length: 20 }, (_, i) => ({
        role: i % 2 === 0 ? "user" : "assistant",
        text: `Entry ${i}: ${"content ".repeat(200)}`,
      })),
    });
    assert.ok(serialized.length <= DEFAULT_SIDEBAND_MAX_CHARS);
    const jsonPart = serialized.slice(serialized.indexOf("{"));
    const parsedBriefing = JSON.parse(jsonPart);
    assert.equal(parsedBriefing.replaced, true);
    assert.ok(parsedBriefing.history.length >= 1);
  });

  it("preserves the NEWEST spoken decisions in chronological order when formatSpokenDiscussionBlock exceeds MAX_SYNC_CHARS", () => {
    const turns = [];
    for (let i = 1; i <= 15; i++) {
      turns.push({
        id: `t_${i}`,
        sessionId: "vs_1",
        role: "user",
        text: `Decision ${i}: ${"detail ".repeat(85)}MARKER_${i}`,
        observedAt: `2026-12-11T00:00:${String(i).padStart(2, "0")}Z`,
      });
    }
    const block = formatSpokenDiscussionBlock(turns);
    assert.ok(block.length <= 4500);
    assert.match(block, /MARKER_15/);
    assert.match(block, /MARKER_14/);
    assert.ok(!block.includes("MARKER_1\n"));
    assert.ok(block.indexOf("MARKER_14") < block.indexOf("MARKER_15"));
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

  it("handles HTTP 401 refresh retry, HTTP 400 seed-trim retry, and safe WebSocket CONNECTING/send error boundaries", async () => {
    let fetchAttempt = 0;
    let bodyCanceled = 0;
    let refreshCount = 0;

    class FakeWs extends EventEmitter {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;
      readyState = FakeWs.CONNECTING;
      sent = [];
      constructor(url, opts) {
        super();
        this.url = url;
        this.opts = opts;
        queueMicrotask(() => {
          this.readyState = FakeWs.OPEN;
          this.emit("open");
        });
      }
      send(data, cb) {
        this.sent.push(data);
        if (cb) cb(null);
      }
      close() {
        this.readyState = FakeWs.CLOSED;
        this.emit("close");
      }
      terminate() {
        this.readyState = FakeWs.CLOSED;
        this.emit("close");
      }
    }

    const transport = createDirectGptLiveTransport(
      {
        async getCredentials(opts) {
          if (opts?.forceRefresh) refreshCount++;
          return { accessToken: "tok_test", accountId: "acct_1", expiresAtMs: null };
        },
      },
      {
        WebSocketImpl: FakeWs,
        async fetchImpl(_url, init) {
          fetchAttempt++;
          const body = {
            async cancel() {
              bodyCanceled++;
            },
          };
          if (fetchAttempt === 1) {
            return { ok: false, status: 401, headers: new Headers(), body, async text() { return ""; } };
          }
          if (fetchAttempt === 2) {
            return { ok: false, status: 400, headers: new Headers(), body, async text() { return ""; } };
          }
          const parsed = JSON.parse(String(init.body));
          assert.equal(parsed.session.initial_items.length, 1);
          assert.match(parsed.session.instructions, /trimmed to fit transport limits/);
          assert.ok(
            !parsed.session.instructions.includes("fits in initial_items without truncation"),
          );
          return {
            ok: true,
            status: 201,
            headers: new Headers({ location: "/v1/live/rtc_ok_99" }),
            body,
            async text() {
              return "v=0\r\nok";
            },
          };
        },
      },
    );

    const abort = new AbortController();
    const session = await transport.open({
      offerSdp: "v=0\r\noffer",
      instructions: "The full conversation history fits in initial_items without truncation.",
      initialItems: [
        { role: "user", text: "item 1" },
        { role: "assistant", text: "item 2" },
      ],
      callbacks: {
        onTranscriptDelta() {},
        onTranscriptDone() {},
        onDelegation() {},
        onError() {},
        onClosed() {},
      },
      signal: abort.signal,
    });
    assert.equal(refreshCount, 1);
    assert.equal(bodyCanceled, 2);
    assert.equal(session.callId, "rtc_ok_99");
    session.close();

    // Verify CONNECTING abort/error does NOT emit unhandled error event.
    class FailingConnectingWs extends EventEmitter {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;
      readyState = FailingConnectingWs.CONNECTING;
      terminate() {
        this.readyState = FailingConnectingWs.CLOSED;
        this.emit("error", new Error("WebSocket was closed before the connection was established"));
        this.emit("close");
      }
      close() {
        this.terminate();
      }
    }
    const abort2 = new AbortController();
    const transport2 = createDirectGptLiveTransport(
      { async getCredentials() { return { accessToken: "tok", accountId: "acct", expiresAtMs: null }; } },
      {
        WebSocketImpl: FailingConnectingWs,
        async fetchImpl() {
          return {
            ok: true,
            status: 201,
            headers: new Headers({ location: "/v1/live/rtc_fail_1" }),
            async text() {
              return "v=0\r\nok";
            },
          };
        },
      },
    );
    setTimeout(() => abort2.abort(), 10);
    await assert.rejects(
      () =>
        transport2.open({
          offerSdp: "v=0\r\noffer",
          instructions: "test",
          initialItems: [],
          callbacks: {
            onTranscriptDelta() {},
            onTranscriptDone() {},
            onDelegation() {},
            onError() {},
            onClosed() {},
          },
          signal: abort2.signal,
        }),
      /canceled/i,
    );
  });

  it("prevents concurrent start TOCTOU races, late transport resurrection, and raw secret error rethrows", async () => {
    let releaseRefresh;
    const refreshGate = new Promise((r) => {
      releaseRefresh = r;
    });
    const fakePaseo = createFakePaseo({
      agentId: "agent_race",
      async onRefresh() {
        await refreshGate;
      },
    });
    const fakeTransport = createFakeTransport();
    const manager = new VoiceSessionManager(fakeTransport.adapter);

    const p1 = manager.start(fakePaseo.api, { agentId: "agent_race", offerSdp: "v=0\r\na" });
    const p2 = manager.start(fakePaseo.api, { agentId: "agent_race", offerSdp: "v=0\r\nb" });
    await assert.rejects(p2, /already connecting/i);
    releaseRefresh();
    const started = await p1;
    assert.equal(started.agentId, "agent_race");
    assert.equal(fakeTransport.getOpenCalls(), 1);
    await manager.stop({ sessionId: started.sessionId });

    // Late transport.open() after stop() must NOT resurrect a live session.
    let releaseOpen;
    const openGate = new Promise((r) => {
      releaseOpen = r;
    });
    const slowTransport = createFakeTransport({
      async onOpen() {
        await openGate;
      },
    });
    const fastPaseo = createFakePaseo({ agentId: "agent_resurrect" });
    const manager2 = new VoiceSessionManager(slowTransport.adapter);
    const pendingStart = manager2.start(fastPaseo.api, {
      agentId: "agent_resurrect",
      offerSdp: "v=0\r\noffer",
    });
    await new Promise((r) => setTimeout(r, 15));
    const connectingId = manager2.getStatus().activeSession?.sessionId;
    assert.ok(connectingId);
    await manager2.stop({ sessionId: connectingId });
    releaseOpen();
    await assert.rejects(pendingStart, /stopped while connecting/i);
    assert.equal(manager2.getStatus().activeSession, null);
    assert.equal(slowTransport.getClosedCount(), 1);

    // Raw errors with Bearer tokens are sanitized before rethrowing across RPC.
    const errTransport = createFakeTransport({
      async onOpen() {
        throw new Error("Headers invalid: Bearer super_secret_token_999");
      },
    });
    const manager3 = new VoiceSessionManager(errTransport.adapter);
    await assert.rejects(
      () => manager3.start(fastPaseo.api, { agentId: "agent_resurrect", offerSdp: "v=0\r\noffer" }),
      (err) => {
        assert.ok(!err.message.includes("super_secret_token_999"));
        assert.match(err.message, /Bearer \[redacted\]/);
        return true;
      },
    );
  });

  it("deduplicates concurrent stop() + sideband close, honors syncContextOnHangup=false, and isolates agentId snapshots", async () => {
    let settingsDelay = true;
    let syncPref = true;
    const fakePaseo = createFakePaseo({ agentId: "agent_sync_race" });
    const fakeTransport = createFakeTransport();
    const manager = new VoiceSessionManager(fakeTransport.adapter, {
      async readSettings() {
        if (settingsDelay) await new Promise((r) => setTimeout(r, 20));
        return { ...DEFAULT_GPT_VOICE_SETTINGS, syncContextOnHangup: syncPref };
      },
    });

    const otherAgentEvents = [];
    const globalEvents = [];
    manager.subscribe("agent_other", async (ev) => otherAgentEvents.push(ev));
    manager.subscribe(undefined, async (ev) => globalEvents.push(ev));

    const started = await manager.start(fakePaseo.api, {
      agentId: "agent_sync_race",
      offerSdp: "v=0\r\noffer",
    });
    assert.ok(otherAgentEvents.every((ev) => ev.type !== "snapshot" || ev.activeSession === null));
    assert.ok(globalEvents.some((ev) => ev.type === "snapshot" && ev.activeSession?.agentId === "agent_sync_race"));

    await fakeTransport.getCallbacks().onTranscriptDone("user", "Remember codeword sapphire.");

    // Trigger stop() and sideband onClosed simultaneously -> must send at most ONE sync turn.
    const [stopRes] = await Promise.all([
      manager.stop({ sessionId: started.sessionId }),
      Promise.resolve(fakeTransport.getCallbacks().onClosed("sideband dropped")),
    ]);
    assert.equal(stopRes.contextSynced, true);
    assert.equal(fakePaseo.sentMessages.length, 1);

    // Now test syncContextOnHangup: false (when client omits syncContext).
    syncPref = false;
    settingsDelay = false;
    const started2 = await manager.start(fakePaseo.api, {
      agentId: "agent_sync_race",
      offerSdp: "v=0\r\noffer",
    });
    await fakeTransport.getCallbacks().onTranscriptDone("user", "Private brainstorming only.");
    const stopRes2 = await manager.stop({ sessionId: started2.sessionId });
    assert.equal(stopRes2.contextSynced, false);
    assert.equal(fakePaseo.sentMessages.length, 1);
  });

  it("waits for permission approval and timeout continuations, cancels cleanly without bogus completion, and blocks post-hangup runs", async () => {
    // 1. Permission -> reactive wait (zero busy-loop!) -> waitForFinish after approval -> speaks final answer.
    let pendingPerms = [{ id: "req_1" }];
    const permPaseo = createFakePaseo({
      agentId: "agent_perm",
      getPendingPermissions: () => pendingPerms,
      async runHandler() {
        return { status: "permission" };
      },
      async waitHandler() {
        return { status: "idle", lastMessage: "Approved and deployed cleanly." };
      },
    });
    const permTransport = createFakeTransport();
    const permManager = new VoiceSessionManager(permTransport.adapter);
    const permStarted = await permManager.start(permPaseo.api, {
      agentId: "agent_perm",
      offerSdp: "v=0\r\noffer",
    });
    await permManager.onAgentPermissionRequested("agent_perm", "req_1", "shell");
    permTransport.getCallbacks().onDelegation({ delegationId: "del_perm", prompt: "Deploy build" });
    await new Promise((r) => setTimeout(r, 40));

    // Must NOT busy-poll waitForFinish while permission is still pending!
    assert.equal(permPaseo.waitCalls.length, 0);

    // Resolve permission -> wakes waiter immediately and finishes in exactly 1 waitForFinish call.
    pendingPerms = [];
    await permManager.onAgentPermissionResolved("agent_perm", "req_1", "allow");
    await new Promise((r) => setTimeout(r, 30));

    const permNotices = permTransport.delegationContexts.filter(
      (c) => c.channel === "speakable" && /permission/i.test(c.text),
    );
    assert.equal(permNotices.length, 0); // already announced via onAgentPermissionRequested
    assert.ok(
      permTransport.delegationContexts.some(
        (c) => c.channel === "speakable" && c.text.includes("Approved and deployed cleanly."),
      ),
    );
    assert.equal(permPaseo.waitCalls.length, 1);
    await permManager.stop({ sessionId: permStarted.sessionId });

    // 2. Timeout does NOT falsely announce completion with intermediate text.
    const timeoutPaseo = createFakePaseo({
      agentId: "agent_timeout",
      async runHandler() {
        return { status: "timeout", reply: "Intermediate progress only." };
      },
      async waitHandler(callNum) {
        if (callNum === 1) return { status: "timeout" };
        return { status: "idle", lastMessage: "Real final answer after long run." };
      },
    });
    const timeoutTransport = createFakeTransport();
    const timeoutManager = new VoiceSessionManager(timeoutTransport.adapter, {
      delegationTimeoutMs: 50,
    });
    const timeoutStarted = await timeoutManager.start(timeoutPaseo.api, {
      agentId: "agent_timeout",
      offerSdp: "v=0\r\noffer",
    });
    timeoutTransport.getCallbacks().onDelegation({ delegationId: "del_long", prompt: "Run full suite" });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(timeoutPaseo.waitCalls.length, 2);
    assert.ok(
      !timeoutTransport.delegationContexts.some((c) => c.text.includes("Intermediate progress only.")),
    );
    assert.ok(
      timeoutTransport.delegationContexts.some(
        (c) => c.channel === "speakable" && c.text.includes("Real final answer after long run."),
      ),
    );
    await timeoutManager.stop({ sessionId: timeoutStarted.sessionId });

    // 3. cancelWork suppresses completion speech EVEN when handle.run resolves BEFORE canceler returns,
    // and clears queued delegations.
    let releaseRun;
    const runGate = new Promise((r) => {
      releaseRun = r;
    });
    const cancelPaseo = createFakePaseo({
      agentId: "agent_cancel",
      async runHandler() {
        await runGate;
        return { status: "idle", lastMessage: "Should never be spoken after cancel." };
      },
    });
    const cancelTransport = createFakeTransport();
    const cancelManager = new VoiceSessionManager(cancelTransport.adapter, {
      canceler: {
        async cancel() {
          // Simulate real Paseo ordering: interrupted turn finishes BEFORE `paseo stop` exits.
          releaseRun();
          await new Promise((r) => setTimeout(r, 25));
          return { canceled: true, message: "Stopped." };
        },
      },
    });
    const cancelStarted = await cancelManager.start(cancelPaseo.api, {
      agentId: "agent_cancel",
      offerSdp: "v=0\r\noffer",
    });
    cancelTransport.getCallbacks().onDelegation({ delegationId: "del_c1", prompt: "Task 1" });
    cancelTransport.getCallbacks().onDelegation({ delegationId: "del_c2", prompt: "Task 2" });
    await new Promise((r) => setTimeout(r, 20));
    await cancelManager.cancelWork(cancelStarted.sessionId);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(cancelPaseo.runCalls.length, 1); // Task 2 never launched
    assert.ok(
      !cancelTransport.delegationContexts.some((c) =>
        c.text.includes("Should never be spoken after cancel."),
      ),
    );
    await cancelManager.stop({ sessionId: cancelStarted.sessionId });

    // 3b. Hanging up while a delegation is in flight does NOT re-send already-embedded turns in sync.
    let releaseInFlight;
    const inFlightGate = new Promise((r) => {
      releaseInFlight = r;
    });
    const midHangupPaseo = createFakePaseo({
      agentId: "agent_mid_hangup",
      async runHandler() {
        await inFlightGate;
        return { status: "idle", lastMessage: "Done later." };
      },
    });
    const midHangupTransport = createFakeTransport();
    const midHangupManager = new VoiceSessionManager(midHangupTransport.adapter);
    const midStarted = await midHangupManager.start(midHangupPaseo.api, {
      agentId: "agent_mid_hangup",
      offerSdp: "v=0\r\noffer",
    });
    await midHangupTransport.getCallbacks().onTranscriptDone("user", "Use port 9090.");
    midHangupTransport.getCallbacks().onDelegation({ delegationId: "del_mid", prompt: "Update server port" });
    await new Promise((r) => setTimeout(r, 20));
    const midStopped = await midHangupManager.stop({ sessionId: midStarted.sessionId });
    assert.equal(midStopped.contextSynced, false);
    assert.equal(midHangupPaseo.sentMessages.length, 0);
    releaseInFlight();

    // 4. Hang-up during preflight refetch prevents post-hang-up handle.run() submission.
    let refetchCount = 0;
    let releasePreflight;
    const preflightGate = new Promise((r) => {
      releasePreflight = r;
    });
    const hangupPaseo = createFakePaseo({
      agentId: "agent_hangup",
      async onRefetch(opts) {
        refetchCount++;
        if (opts?.limit === 5) await preflightGate;
      },
    });
    const hangupTransport = createFakeTransport();
    const hangupManager = new VoiceSessionManager(hangupTransport.adapter);
    const hangupStarted = await hangupManager.start(hangupPaseo.api, {
      agentId: "agent_hangup",
      offerSdp: "v=0\r\noffer",
    });
    hangupTransport.getCallbacks().onDelegation({ delegationId: "del_late", prompt: "Late work" });
    await new Promise((r) => setTimeout(r, 15));
    await hangupManager.stop({ sessionId: hangupStarted.sessionId });
    releasePreflight();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(refetchCount >= 2);
    assert.equal(hangupPaseo.runCalls.length, 0);
  });

  it("supports activeTurnBehavior=steer setting and preserves unsynced turns across >200 transcript entries", async () => {
    let releaseFirst;
    const firstGate = new Promise((r) => {
      releaseFirst = r;
    });
    const fakePaseo = createFakePaseo({
      agentId: "agent_steer",
      async runHandler() {
        await firstGate;
        return { status: "idle", lastMessage: "Steered result." };
      },
    });
    const fakeTransport = createFakeTransport();
    const manager = new VoiceSessionManager(fakeTransport.adapter, {
      async readSettings() {
        return { ...DEFAULT_GPT_VOICE_SETTINGS, activeTurnBehavior: "steer" };
      },
    });
    const started = await manager.start(fakePaseo.api, {
      agentId: "agent_steer",
      offerSdp: "v=0\r\noffer",
    });

    fakeTransport.getCallbacks().onDelegation({ delegationId: "del_s1", prompt: "Start refactor" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fakePaseo.runCalls[0]?.options?.activeTurnBehavior, "steer");

    // Second delegation while first is active steers immediately via handle.send.
    fakeTransport.getCallbacks().onDelegation({ delegationId: "del_s2", prompt: "Also update tests" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fakePaseo.sentMessages.length, 1);
    assert.equal(fakePaseo.sentMessages[0]?.options?.activeTurnBehavior, "steer");

    // Push >205 voice turns while delegation is active so transcript splices past 200.
    for (let i = 1; i <= 205; i++) {
      await fakeTransport.getCallbacks().onTranscriptDone("user", `Long call note ${i}`);
    }
    releaseFirst();
    await new Promise((r) => setTimeout(r, 25));

    // Final turn spoken AFTER first delegation finished MUST still sync on hang-up.
    await fakeTransport.getCallbacks().onTranscriptDone("user", "Final decision: ship v2.");
    const stopped = await manager.stop({ sessionId: started.sessionId });
    assert.equal(stopped.contextSynced, true);
    const syncMsg = fakePaseo.sentMessages.at(-1)?.text ?? "";
    assert.match(syncMsg, /Final decision: ship v2\./);
  });

  it("keeps audio muted across trailing deltas of an interrupted response and unmutes on the next turn boundary", () => {
    const states = [];
    const gate = createPlaybackGate((enabled) => states.push(enabled));
    assert.equal(gate.isOutputEnabled(), true);

    // Assistant starts streaming response r1.
    gate.receiveEvent({ type: "output_audio.delta", response_id: "r1" });
    assert.equal(gate.isOutputEnabled(), true);

    // User clicks Interrupt speech -> trailing r1 chunks must NOT unmute, even across speech_stopped!
    gate.interrupt();
    assert.equal(gate.isOutputEnabled(), false);
    gate.receiveEvent({ type: "input_audio_buffer.speech_stopped" });
    gate.receiveEvent({ type: "output_audio.delta", response_id: "r1" });
    gate.receiveEvent({ type: "output_transcript.added", response_id: "r1" });
    assert.equal(gate.isOutputEnabled(), false);

    // Turn/response boundary clears suppression -> next reply r2 plays cleanly.
    gate.receiveEvent({ type: "response.cancelled", response_id: "r1" });
    gate.receiveEvent({ type: "output_audio.delta", response_id: "r2" });
    assert.equal(gate.isOutputEnabled(), true);

    // Spoken barge-in also suppresses trailing r2 deltas until speech stops / new response.
    gate.receiveEvent({ type: "input_audio_buffer.speech_started" });
    assert.equal(gate.isOutputEnabled(), false);
    gate.receiveEvent({ type: "output_audio.delta", response_id: "r2" });
    assert.equal(gate.isOutputEnabled(), false);
    gate.receiveEvent({ type: "output_audio.delta", response_id: "r3" });
    assert.equal(gate.isOutputEnabled(), true);

    assert.deepEqual(states, [false, true, false, true]);
  });

  it("hardens VoiceClientStore against canceled-start race, same-agent leak, stale session events, and syncContext override", async () => {
    let peerSeq = 0;
    const closedPeers = [];
    const stopInputs = [];
    let releaseStartA;
    const startAGate = new Promise((r) => {
      releaseStartA = r;
    });

    const store = new VoiceClientStore({
      isSupported: () => true,
      async createPeer() {
        const id = ++peerSeq;
        return {
          offerSdp: `v=0\r\npeer_${id}`,
          async acceptAnswer() {},
          setMuted() {},
          isMuted: () => false,
          interruptSpeech() {},
          close() {
            closedPeers.push(id);
          },
        };
      },
    });

    const rpcStop = async (input) => {
      stopInputs.push(input);
      return { stopped: true };
    };

    // Start A hangs in rpcStart, user stops, then starts B -> A's late response must NOT kill B!
    const startA = store.startForAgent(
      "agent_1",
      async () => {
        await startAGate;
        return { sessionId: "vs_A", agentId: "agent_1", workspaceId: "wks_1", answerSdp: "v=0\r\nA" };
      },
      rpcStop,
    );
    await new Promise((r) => setTimeout(r, 10));
    await store.stopActive(rpcStop);

    const okB = await store.startForAgent(
      "agent_1",
      async () => ({ sessionId: "vs_B", agentId: "agent_1", workspaceId: "wks_1", answerSdp: "v=0\r\nB" }),
      rpcStop,
    );
    assert.equal(okB, true);
    assert.equal(store.getSnapshot().localSessionId, "vs_B");

    // Re-starting on same agent while already live must return false without leaking a peer.
    const dup = await store.startForAgent(
      "agent_1",
      async () => ({ sessionId: "vs_dup", agentId: "agent_1", workspaceId: "wks_1", answerSdp: "v=0" }),
      rpcStop,
    );
    assert.equal(dup, false);
    assert.equal(peerSeq, 2);

    // Release stale start A -> must stop vs_A (syncContext: false) and keep vs_B intact!
    releaseStartA();
    assert.equal(await startA, false);
    assert.equal(store.getSnapshot().localSessionId, "vs_B");
    assert.ok(!closedPeers.includes(2));

    // Stale closed/error events for vs_A must NOT affect vs_B.
    store.handleRemoteClosed("vs_A");
    store.handleRemoteError("vs_A", "old error");
    assert.equal(store.getSnapshot().localSessionId, "vs_B");
    assert.equal(store.getSnapshot().error, null);

    // Ordinary stopActive MUST omit syncContext so host syncContextOnHangup setting is honored!
    await store.stopActive(rpcStop);
    const lastStop = stopInputs.at(-1);
    assert.equal(lastStop.sessionId, "vs_B");
    assert.equal("syncContext" in lastStop, false);

    // dispose resets state cleanly.
    store.setRemoteError("temporary");
    store.dispose();
    assert.equal(store.getSnapshot().error, null);
    assert.equal(store.getSnapshot().localSessionId, null);
  });

  it("formats delegated and end-of-call sync prompts cleanly while preserving both speakers and deduplicating delegated text", () => {
    const turns = [
      { id: "1", sessionId: "vs_1", role: "user", text: "Use blue theme", observedAt: "2026-12-11T00:00:00Z" },
      { id: "2", sessionId: "vs_1", role: "assistant", text: "Got it, blue theme.", observedAt: "2026-12-11T00:00:01Z" },
      { id: "3", sessionId: "vs_1", role: "user", text: "Update CSS", observedAt: "2026-12-11T00:00:02Z" },
    ];
    const delegated = buildDelegatedPrompt("Update CSS", turns);
    assert.match(delegated, /Use blue theme/);
    assert.match(delegated, /Got it, blue theme\./);
    assert.ok(!delegated.includes("- User (voice): Update CSS"));

    const delegatedSet = new Set([normalizePromptText("Update CSS")]);
    const sync = buildVoiceContextSyncPrompt("vs_1", turns, delegatedSet);
    assert.ok(sync);
    assert.match(sync.prompt, /\[Voice Context Sync\]/);
    assert.match(sync.prompt, /authoritative decisions/);
    assert.match(sync.prompt, /Use blue theme/);
    assert.match(sync.prompt, /Got it, blue theme\./);
    assert.ok(!sync.prompt.includes("Update CSS"));
  });
});
