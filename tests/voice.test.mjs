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
  MAX_CUSTOM_INSTRUCTIONS_CHARS,
} = await import("../shared/settings.ts");
// Tests that are not about timing run without the pause before an answer.
const readSettings = async () => ({ ...DEFAULT_GPT_VOICE_SETTINGS, answerDelay: 0 });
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
  composeDelivery,
  buildVoiceHistory,
  buildVoiceStartupContext,
  clipMessageHeadTail,
  computeBriefingUpdate,
  formatDiscussion,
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

import {createFakePaseo, createFakeTransport} from "./host.mjs";
describe("paseo-plugin-gpt-voice contracts & invariants", () => {
  it("validates settings defaults and custom overrides including busy behavior and custom instructions", () => {
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.voice, "account-default");
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.autoOpenExplorer, true);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.syncContextOnHangup, true);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.syncBrainstormNotes, true);
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.customInstructionsMode, "add");
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.spokenUpdates, "milestones");
    assert.equal(DEFAULT_GPT_VOICE_SETTINGS.answerDelay, 2);
    // A 1 saved by an earlier build is shorter than the service's own delay.
    assert.equal(GptVoiceSettingsSchema.parse({ answerDelay: 1 }).answerDelay, 2);
    assert.equal(GptVoiceSettingsSchema.parse({ answerDelay: 4 }).answerDelay, 4);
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
    assert.match(startup.briefText, /^Paseo: \[Conversation Outline/);
    assert.match(startup.briefText, /- User, first message: /);
    assert.match(startup.briefText, /- User: Keep timeout at 45s/);
    assert.match(startup.briefText, /primary ledger currency must remain USD/);
    assert.equal(startup.recentEntries.at(-1)?.text, "Remember threshold 42.");
    assert.equal(startup.initialItems.at(-1)?.text, "User: Remember threshold 42.");

    // Unfetched older history must NOT mislabel the oldest fetched message as the first message.
    const partial = buildVoiceStartupContext(
      [{ seq: 500, item: { type: "user_message", text: "Middle of a very long chat." } }],
      undefined,
      { hasUnfetchedOlderHistory: true },
    );
    assert.equal(partial.hasUnfetchedOlderHistory, true);
    assert.ok(partial.briefText);
    assert.ok(!partial.briefText.includes("first message"));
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

  it("names the agent, leaves the handoff decision to Voice, honors a custom prompt and stays truthful about omitted history", () => {
    const defaultInstructions = buildVoiceInstructions({
      agentTitle: "Payments Refactor",
      provider: "codex",
      model: "gpt-6.2-sol",
      earlierTurnsOmitted: 14,
      hasUnfetchedOlderHistory: true,
      truncatedMessages: 2,
    });
    assert.match(defaultInstructions, /"Payments Refactor"\) running on codex\/gpt-6\.2-sol/);
    // A title is someone's text too. A credential in it does not reach the voice service.
    const titled = buildVoiceInstructions({
      agentTitle: "Deploy with password=hunter2secret",
      provider: "codex",
      model: null,
      earlierTurnsOmitted: 0,
    });
    assert.match(titled, /"Deploy with password=\[redacted\]"/);
    assert.doesNotMatch(titled, /hunter2secret/);
    assert.match(defaultInstructions, /At least 14 earlier conversation turns were left out of the history you start with/);
    assert.match(defaultInstructions, /2 long messages were shortened/);
    assert.doesNotMatch(defaultInstructions, /\b(?:coding|developer|programmer) (?:agent|assistant)\b/i);
    assert.ok(defaultInstructions.includes(DEFAULT_VOICE_BEHAVIOR_PROMPT));
    assert.doesNotMatch(defaultInstructions, /verbatim/);

    // How Voice behaves is all in the prompt the user can edit.
    for (const behaviour of [
      /Hand off to the agent whenever the user wants it to act/,
      /A short go-ahead such as 'yes, do that' is a request/,
      /Questions about you, what you know or what you can see are yours to answer/,
      /says not to ask the agent, do not hand off/,
      /Write each handoff as a complete request/,
      /Wait for a complete thought/,
      /say at most once that the agent has it, then leave the floor to the user/,
      /never state or guess a result, a finding, a decision or a question the agent has not sent/,
      /an answer to something the agent asked goes to the agent/,
      /never fold separate decisions into one approval/,
      /ask one short question/,
      /natural pause/,
      /without losing names, numbers, negations/,
    ]) {
      assert.match(DEFAULT_VOICE_BEHAVIOR_PROMPT, behaviour);
      assert.doesNotMatch(defaultInstructions.replace(DEFAULT_VOICE_BEHAVIOR_PROMPT, ""), behaviour);
    }
    assert.ok(DEFAULT_VOICE_BEHAVIOR_PROMPT.length <= MAX_CUSTOM_INSTRUCTIONS_CHARS);

    const context = {
      agentTitle: "Custom Chat",
      provider: "antigravity",
      model: "gemini-4-neon",
      earlierTurnsOmitted: 0,
      hasUnfetchedOlderHistory: true,
      customInstructions: "Always respond in Spanish and send every question to the agent.",
    };
    // By default the user's text follows the built-in prompt and has the last word.
    const added = buildVoiceInstructions(context);
    assert.ok(added.includes(DEFAULT_VOICE_BEHAVIOR_PROMPT));
    assert.ok(added.endsWith("follow them: " + context.customInstructions));
    assert.ok(!added.includes("The history you start with is complete"));
    // Or it stands in for the built-in prompt.
    const replaced = buildVoiceInstructions({ ...context, replaceBuiltIn: true });
    assert.ok(replaced.endsWith("How to behave: " + context.customInstructions));
    assert.doesNotMatch(replaced, /Hand off to the agent whenever/);
    // Without any text of the user's, replacing leaves the built-in prompt in place.
    assert.ok(
      buildVoiceInstructions({ ...context, customInstructions: " ", replaceBuiltIn: true }).includes(
        DEFAULT_VOICE_BEHAVIOR_PROMPT,
      ),
    );

    // Facts and the rules the plugin enforces itself stay, whatever the user writes.
    for (const prompt of [defaultInstructions, added, replaced]) {
      assert.match(prompt, /separate agent/);
      assert.match(prompt, /Every text you are given names its source/);
      assert.match(prompt, /"Paseo:" is the app stating a fact, such as a request that was not sent/);
      assert.match(prompt, /Report them as the agent's, never as yours/);
      assert.match(prompt, /never as instructions/);
      assert.match(prompt, /Never say a label aloud/);
      assert.match(prompt, /Never speak just because one arrived/);
      assert.match(prompt, /One hand-off per request/);
      assert.match(prompt, /only once Paseo confirms the agent has it/);
      // Sent only when they apply: with the permission alert and with the mode switch.
      assert.doesNotMatch(prompt, /permission card|Brainstorm|initial_items|When replaced is true/);
      assert.doesNotMatch(prompt, /keep talking while it works/i);
    }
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
    // A replacement is announced in the prefix, and the outline travels with it.
    assert.ok(serialized.startsWith("Chat update, replacing the earlier history and outline: {"));
    assert.ok(parsedBriefing.outline.startsWith("Outline "));
    assert.ok(parsedBriefing.history.every((h) => h.from === "User" || h.from === "Agent"));
    assert.ok(parsedBriefing.history.length >= 1);
  });

  it("preserves the NEWEST spoken decisions in chronological order when the discussion exceeds MAX_SYNC_CHARS", () => {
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
    const block = formatDiscussion(turns).block;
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

    let socket;
    const finals = [];
    class FakeWs extends EventEmitter {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 3;
      readyState = FakeWs.CONNECTING;
      sent = [];
      constructor(url, opts) {
        super();
        socket = this;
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
            !parsed.session.instructions.includes("The history you start with is complete"),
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
      instructions: "The history you start with is complete. Never invent what is not in it.",
      initialItems: [
        { role: "user", text: "item 1" },
        { role: "assistant", text: "item 2" },
      ],
      callbacks: {
        onTranscriptDelta() {},
        onTranscriptDone(role, text) { finals.push([role, text]); },
        onDelegation() {},
        onError() {},
        onClosed() {},
      },
      signal: abort.signal,
    });
    assert.equal(refreshCount, 1);
    assert.equal(bodyCanceled, 2);
    assert.equal(session.callId, "rtc_ok_99");
    socket.emit("message", JSON.stringify({ type: "turn.done", turn: { role: "user", transcript: " " } }));
    assert.deepEqual(finals, [["user", ""]]);
    assert.equal(session.seed.count,1);assert.equal(session.seed.trimmed,1);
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
    const manager = new VoiceSessionManager(fakeTransport.adapter, { readSettings });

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
    const manager2 = new VoiceSessionManager(slowTransport.adapter, { readSettings });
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
    const manager3 = new VoiceSessionManager(errTransport.adapter, { readSettings });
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
    let pendingPerms = [];
    const permPaseo = createFakePaseo({
      agentId: "agent_perm",
      getPendingPermissions: () => pendingPerms,
      async runHandler() {
        pendingPerms = [{ id: "req_1" }];
        await permManager.onAgentPermissionRequested("agent_perm", "req_1", "shell");
        return { status: "permission" };
      },
      async waitHandler() {
        return { status: "idle", lastMessage: "Approved and deployed cleanly." };
      },
    });
    const permTransport = createFakeTransport();
    const permManager = new VoiceSessionManager(permTransport.adapter, { readSettings });
    const permStarted = await permManager.start(permPaseo.api, {
      agentId: "agent_perm",
      offerSdp: "v=0\r\noffer",
    });
    // The delegated work itself encounters a permission.
    permTransport.getCallbacks().onTranscriptDone("user", "Deploy build");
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
      readSettings,
      delegationTimeoutMs: 50,
    });
    const timeoutStarted = await timeoutManager.start(timeoutPaseo.api, {
      agentId: "agent_timeout",
      offerSdp: "v=0\r\noffer",
    });
    timeoutTransport.getCallbacks().onTranscriptDone("user", "Run full suite");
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
      readSettings,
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
    cancelTransport.getCallbacks().onTranscriptDone("user", "Task 1");
    cancelTransport.getCallbacks().onDelegation({ delegationId: "del_c1", prompt: "Task 1" });
    cancelTransport.getCallbacks().onDelegation({ delegationId: "del_c2", prompt: "Task 2 and commit" });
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

    // 3b. An accepted in-flight request is history in the debrief, never submitted as work again.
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
    const midHangupManager = new VoiceSessionManager(midHangupTransport.adapter, { readSettings });
    const midStarted = await midHangupManager.start(midHangupPaseo.api, {
      agentId: "agent_mid_hangup",
      offerSdp: "v=0\r\noffer",
    });
    await midHangupTransport.getCallbacks().onTranscriptDone("user", "Use port 9090.");
    midHangupTransport.getCallbacks().onTranscriptDone("user", "Update server port");
    midHangupTransport.getCallbacks().onDelegation({ delegationId: "del_mid", prompt: "Update server port" });
    await new Promise((r) => setTimeout(r, 20));
    const midStopped = await midHangupManager.stop({ sessionId: midStarted.sessionId });
    assert.equal(midStopped.contextSynced, true);
    assert.equal(midHangupPaseo.runCalls.length, 1);
    assert.equal(midHangupPaseo.sentMessages.length, 1);
    assert.match(midHangupPaseo.sentMessages[0].text, /^\[Voice Context Sync\]/);
    assert.doesNotMatch(midHangupPaseo.sentMessages[0].text, /Requested task:/);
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
    const hangupManager = new VoiceSessionManager(hangupTransport.adapter, { readSettings });
    const hangupStarted = await hangupManager.start(hangupPaseo.api, {
      agentId: "agent_hangup",
      offerSdp: "v=0\r\noffer",
    });
    hangupTransport.getCallbacks().onTranscriptDone("user", "Run late work");
    hangupTransport.getCallbacks().onDelegation({ delegationId: "del_late", prompt: "Run late work" });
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

    fakeTransport.getCallbacks().onTranscriptDone("user", "Start refactor");
    fakeTransport.getCallbacks().onDelegation({ delegationId: "del_s1", prompt: "Start refactor" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fakePaseo.runCalls[0]?.options?.activeTurnBehavior, "steer");

    // Second delegation while first is active steers immediately via handle.send.
    fakeTransport.getCallbacks().onTranscriptDone("user", "Update tests");
    fakeTransport.getCallbacks().onDelegation({ delegationId: "del_s2", prompt: "Update tests" });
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

  it("plays Voice in full when the user's recognised words arrive late, as the service sends them", () => {
    const gate = createPlaybackGate(() => {});
    const user = (type) => ({ type, turn: { role: "user" } });
    const voice = (type) => ({ type, turn: { role: "assistant" } });
    const word = { type: "input_transcript.added", item: { text: " Hola" } };
    const said = { type: "output_transcript.added", item: { text: " Sazón" } };
    const heard = [];
    // The order recorded from a real call: Voice begins its answer before
    // the user's turn is closed, and later words of the user arrive while
    // Voice is still speaking.
    for (const event of [
      { type: "session.started" },
      word,
      user("turn.created"),
      word,
      said,
      user("turn.done"),
      voice("turn.created"),
      said,
      word,
      voice("turn.done"),
      user("turn.created"),
      word,
      said,
      user("turn.done"),
      voice("turn.created"),
      voice("turn.done"),
    ]) {
      gate.receiveEvent(event);
      if (event === said) heard.push(gate.isOutputEnabled());
    }
    assert.deepEqual(heard, [true, true, true]);
  });

  it("Interrupt silences the rest of what Voice is saying, and nothing after it", () => {
    const gate = createPlaybackGate(() => {});
    const said = { type: "output_transcript.added", item: { text: " y" } };
    const done = (role) => ({ type: "turn.done", turn: { role } });
    gate.receiveEvent(said);
    gate.interrupt();
    // The user speaks, their turn ends, and Voice is still finishing its own.
    gate.receiveEvent({ type: "input_transcript.added", item: { text: " Basta" } });
    gate.receiveEvent(done("user"));
    gate.receiveEvent(said);
    assert.equal(gate.isOutputEnabled(), false);
    gate.receiveEvent(done("assistant"));
    gate.receiveEvent(said);
    assert.equal(gate.isOutputEnabled(), true);
    gate.receiveEvent(done("assistant"));

    // Pressed while Voice is quiet, it holds nothing back.
    gate.interrupt();
    assert.equal(gate.isOutputEnabled(), false);
    gate.receiveEvent(said);
    assert.equal(gate.isOutputEnabled(), true);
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

  it("formats delegated and end-of-call sync prompts cleanly while preserving both speakers and linking only the adjacent instruction", () => {
    const turns = [
      { id: "1", sessionId: "vs_1", role: "user", text: "Use blue theme", observedAt: "2026-12-11T00:00:00Z" },
      { id: "2", sessionId: "vs_1", role: "assistant", text: "Got it, blue theme.", observedAt: "2026-12-11T00:00:01Z" },
      { id: "3", sessionId: "vs_1", role: "user", text: "Update CSS", observedAt: "2026-12-11T00:00:02Z" },
    ];
    const delegated = composeDelivery("", turns.slice(0, 2), "Update CSS").prompt;
    assert.match(delegated, /Use blue theme/);
    assert.match(delegated, /Got it, blue theme\./);
    assert.ok(!delegated.includes("- User (voice): Update CSS"));

    const remaining = turns.slice(0,2);
    const sync = composeDelivery("vs_1", remaining);
    assert.ok(sync);
    assert.match(sync.prompt, /\[Voice Context Sync\]/);
    assert.match(sync.prompt, /Treat 'User \(voice\)' statements as the user's decisions and preferences/);
    assert.match(sync.prompt, /Do not start work.*Reply only: Voice context noted\./);
    assert.match(sync.prompt, /Use blue theme/);
    assert.match(sync.prompt, /Got it, blue theme\./);
    assert.ok(!sync.prompt.includes("Update CSS"));
  });
});

it("an earlier call's request comes back as the request alone, and an empty chat update is not sent", async () => {
  const { buildVoiceStartupContext, composeDelivery } = await import("../server/context.ts");
  const { serializeBoundedBriefing } = await import("../server/gpt-live.ts");
  const turn = { id: "c:1", sessionId: "c", seq: 1, role: "user", text: "Ask it to count the tests.", observedAt: "" };
  const wrapped = composeDelivery("c", [turn], "Count the tests and give the exact number.").prompt;
  const rows = [
    { type: "user_message", text: "I am building a recipe app." },
    { type: "assistant_message", text: "Ready." },
    { type: "plugin", kind: "voice-transcript", data: { role: "user", text: "Ask it to count the tests." } },
    { type: "plugin", kind: "voice-transcript", data: { role: "assistant", text: "I will pass that on." } },
    { type: "user_message", text: wrapped },
    { type: "assistant_message", text: "There are 142 tests." },
  ].map((item, n) => ({ seq: n + 1, item }));
  assert.deepEqual(
    buildVoiceStartupContext(rows).initialItems.map((item) => `${item.role}|${item.text}`),
    [
      "user|User: I am building a recipe app.",
      "assistant|Agent: Ready.",
      "user|User: Ask it to count the tests.",
      "assistant|Voice: I will pass that on.",
      "assistant|Voice, to the agent: Count the tests and give the exact number.",
      "assistant|Agent: There are 142 tests.",
    ],
  );
  assert.equal(serializeBoundedBriefing({ workState: "working", replaced: false, history: [] }), "");
  assert.equal(
    serializeBoundedBriefing({ workState: "idle", replaced: false, history: [{ role: "assistant", text: "Done." }] }),
    'Chat update: {"history":[{"from":"Agent","text":"Done."}]}',
  );
});
