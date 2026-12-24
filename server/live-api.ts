import WebSocket from "ws";
import { randomUUID } from "node:crypto";
import { execCommand } from "@getpaseo/plugin/server";
import { resolveCliBinary, sanitizeErrorText, type VoiceCatalogResult } from "./auth";
import {
  estimateItemsTokens,
  estimateTextTokens,
  scrubVoiceText,
  type VoiceBriefingUpdate,
  type VoiceHistoryItem,
} from "./context";
import {
  boundSidebandContextText,
  serializeBoundedBriefing,
  type VoiceTransportAdapter,
  type VoiceTransportCallbacks,
} from "./gpt-live";
import { source, trace } from "./trace";

export interface LiveApiConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
}

export interface LiveApiTransportOptions {
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  delegationWaitMs?: number;
  delegationSettleMs?: number;
  transcriptIdleMs?: number;
  closeTimeoutMs?: number;
}

const DEFAULT_MODEL = "gpt-live-1.2";
const MAX_APPEND_TOKENS = 500;
// Transcript deltas mark no end of turn (see the OpenAI Live documentation),
// so a turn is closed after this much silence on the wire.
const DEFAULT_TRANSCRIPT_IDLE_MS = 600;
const DEFAULT_DELEGATION_WAIT_MS = 1500;
const DEFAULT_DELEGATION_SETTLE_MS = 120;
const DEFAULT_CLOSE_TIMEOUT_MS = 2000;

// Voice options from the OpenAI Live documentation.
// The default voice named there is `marin`.
export const LIVE_API_VOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "account-default", label: "Account default (marin)" },
  { value: "yomna", label: "Yomna" },
  { value: "nader", label: "Nader" },
  { value: "pearl", label: "Pearl" },
  { value: "quartz", label: "Quartz" },
  { value: "ripple", label: "Ripple" },
  { value: "halo", label: "Halo" },
  { value: "vesper", label: "Vesper" },
  { value: "aabha", label: "Aabha" },
  { value: "willow", label: "Willow" },
  { value: "stone", label: "Stone" },
  { value: "gleam", label: "Gleam" },
  { value: "meridian", label: "Meridian" },
  { value: "bossa", label: "Bossa" },
  { value: "tempo", label: "Tempo" },
  { value: "beacon", label: "Beacon" },
  { value: "delta", label: "Delta" },
  { value: "cinder", label: "Cinder" },
  { value: "calandria", label: "Calandria" },
  { value: "compas", label: "Compás" },
  { value: "hornero", label: "Hornero" },
  { value: "luciernaga", label: "Luciérnaga" },
  { value: "destello", label: "Destello" },
  { value: "senda", label: "Senda" },
  { value: "lino", label: "Lino" },
  { value: "nuri", label: "Nuri" },
  { value: "juni", label: "Juni" },
  { value: "flitz", label: "Flitz" },
  { value: "brise", label: "Brise" },
  { value: "sillage", label: "Sillage" },
  { value: "nira", label: "Nira" },
  { value: "harema", label: "Harema" },
  { value: "shida", label: "Shida" },
  { value: "noeul", label: "Noeul" },
  { value: "sandeul", label: "Sandeul" },
  { value: "bailin", label: "Bailin" },
  { value: "tanyang", label: "Tanyang" },
  { value: "yaz", label: "Yaz" },
  { value: "orkun", label: "Orkun" },
];

export function resolveLiveApiConfig(env: NodeJS.ProcessEnv = process.env): LiveApiConfig | null {
  const base = env.PASEO_VOICE_API_BASE_URL?.trim() ?? "";
  const key = env.PASEO_VOICE_API_KEY?.trim() ?? "";
  if (!base && !key) return null;
  const model = env.PASEO_VOICE_API_MODEL?.trim() || DEFAULT_MODEL;
  return { baseUrl: (base || "https://api.openai.com").replace(/\/+$/, ""), ...(key ? { apiKey: key } : {}), model };
}

export function isLiveApiConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveLiveApiConfig(env) !== null;
}

export function liveApiVoiceCatalog(): VoiceCatalogResult {
  return { source: "live-api", accountSelected: null, voices: LIVE_API_VOICES.map((v) => ({ ...v })) };
}

export async function checkLiveApiSetup(config: LiveApiConfig) {
  let paseo = false;
  try {
    await execCommand(resolveCliBinary("paseo", process.env.PASEO_VOICE_CLI_BIN), ["--version"], { timeout: 3000 });
    paseo = true;
  } catch {
    paseo = false;
  }
  void config;
  return { codex: false, paseo, login: "missing" as const, transport: "live-api" as const, apiConfigured: true };
}

// Split so each append stays within the documented 500-token limit.
export function chunkTextByTokens(text: string, maxTokens = MAX_APPEND_TOKENS): string[] {
  if (!text) return [];
  if (estimateTextTokens(text) <= maxTokens) return [text];
  const chunks: string[] = [];
  let current = "";
  const push = () => {
    if (current) chunks.push(current);
    current = "";
  };
  for (const word of text.split(/(?<=\s)/)) {
    if (estimateTextTokens(word) > maxTokens) {
      push();
      // A single long token: cut by characters until each piece fits.
      let rest = word;
      while (rest && estimateTextTokens(rest) > maxTokens) {
        let end = rest.length;
        while (end > 1 && estimateTextTokens(rest.slice(0, end)) > maxTokens) end = Math.floor(end / 2) + 1;
        // Refine upward while it still fits.
        while (end < rest.length && estimateTextTokens(rest.slice(0, end + 1)) <= maxTokens) end++;
        chunks.push(rest.slice(0, end));
        rest = rest.slice(end);
      }
      current = rest;
      continue;
    }
    if (current && estimateTextTokens(current + word) > maxTokens) push();
    current += word;
  }
  push();
  return chunks;
}

function apiBase(baseUrl: string): { httpBase: string; wsBase: string } {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/, "");
  const apiPath = path.endsWith("/v1") ? path : `${path}/v1`;
  const httpBase = `${url.origin}${apiPath}`;
  const wsProtocol = url.protocol === "https:" ? "wss:" : "ws:";
  return { httpBase, wsBase: `${wsProtocol}//${url.host}${apiPath}` };
}

interface Frag {
  text: string;
  startMs: number | null;
  endMs: number | null;
  at: number;
  seg: number;
}

interface PendingDelegation {
  id: string;
  offsetMs: number | null;
  cutoffFrag: number;
  cutoffMs: number | null;
  timer?: ReturnType<typeof setTimeout>;
  poll?: ReturnType<typeof setInterval>;
  emitted: boolean;
}

export function createLiveApiTransport(
  config: LiveApiConfig,
  transportOptions?: LiveApiTransportOptions,
): VoiceTransportAdapter {
  const fetchFn = transportOptions?.fetchImpl ?? fetch;
  const WsCtor = transportOptions?.WebSocketImpl ?? WebSocket;
  const delegationWaitMs = transportOptions?.delegationWaitMs ?? DEFAULT_DELEGATION_WAIT_MS;
  const delegationSettleMs = transportOptions?.delegationSettleMs ?? DEFAULT_DELEGATION_SETTLE_MS;
  const transcriptIdleMs = transportOptions?.transcriptIdleMs ?? DEFAULT_TRANSCRIPT_IDLE_MS;
  const closeTimeoutMs = transportOptions?.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;

  const redact = (text: string): string => {
    let out = sanitizeErrorText(text);
    if (config.apiKey) out = out.split(config.apiKey).join("[redacted]");
    return out;
  };
  const sanitize = (err: unknown): string => redact(err instanceof Error ? err.message : String(err));

  return {
    async open({ offerSdp, instructions, initialItems, voice, callbacks, signal }) {
      const { httpBase, wsBase } = apiBase(config.baseUrl);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

      const formattedInput = initialItems.map(({ role, text }: VoiceHistoryItem) => ({
        type: "message",
        role,
        content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
      }));
      const session: Record<string, unknown> = {
        model: config.model,
        instructions,
        delegation: { type: "client" },
        ...(voice && voice !== "account-default" ? { audio: { output: { voice } } } : {}),
        ...(formattedInput.length > 0 ? { input: formattedInput } : {}),
      };

      let response: Awaited<ReturnType<typeof fetch>>;
      try {
        response = await fetchFn(`${httpBase}/live/sessions`, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) as never,
          headers,
          body: JSON.stringify({ session, transport: { type: "webrtc", sdp: offerSdp } }),
        });
      } catch (err) {
        throw new Error(sanitize(err));
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 401) throw new Error("Voice API authentication failed (401). Check the API key on the daemon.");
        if (response.status === 403) throw new Error("Voice API access denied (403). Verify the project has GPT-Live access.");
        if (response.status === 429) throw new Error("Voice API rate limited (429). Try again shortly.");
        throw new Error(`Live session creation failed (HTTP ${response.status}).`);
      }
      let payload: { session?: { id?: unknown }; transport?: { sdp?: unknown } };
      try {
        payload = (await response.json()) as typeof payload;
      } catch {
        throw new Error("Live API returned an invalid session response.");
      }
      const sessionId = typeof payload.session?.id === "string" ? payload.session.id : "";
      const answerSdp = typeof payload.transport?.sdp === "string" ? payload.transport.sdp : "";
      if (!sessionId || !answerSdp.startsWith("v=0")) {
        throw new Error("Live API returned an invalid session response.");
      }

      const wsHeaders: Record<string, string> = {};
      if (config.apiKey) wsHeaders.Authorization = `Bearer ${config.apiKey}`;
      const socket = new WsCtor(`${wsBase}/live/sessions/${encodeURIComponent(sessionId)}/attach`, {
        headers: wsHeaders,
        handshakeTimeout: 10_000,
      });

      let closed = false;
      let closing = false;
      let connected = false;
      let ping: ReturnType<typeof setInterval> | undefined;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;

      const seenEventIds = new Set<string>();
      const seenDelegations = new Set<string>();
      const knownDelegations = new Set<string>();
      const userFrags: Frag[] = [];
      const completedTurns: Array<{ role: "user" | "assistant"; text: string; endMs: number | null }> = [];
      const buffers: Record<"user" | "assistant", { text: string; timer?: ReturnType<typeof setTimeout>; lastEndMs: number | null }> = {
        user: { text: "", lastEndMs: null },
        assistant: { text: "", lastEndMs: null },
      };
      let lastDelegationFrag = 0;
      let lastDelegationMs: number | null = null;
      let userSeg = 0;
      const pending = new Map<string, PendingDelegation>();

      const flushBuffer = (role: "user" | "assistant") => {
        const buf = buffers[role];
        if (buf.timer) clearTimeout(buf.timer);
        buf.timer = undefined;
        if (!buf.text) return;
        const text = buf.text.trim();
        buf.text = "";
        if (role === "user") userSeg++; // The voice segment ends here: what comes next is a new turn.
        if (text) completedTurns.push({ role, text, endMs: buf.lastEndMs });
        // An empty final still closes a partial caption, as in gpt-live.ts.
        callbacks.onTranscriptDone(role, text);
      };

      const scheduleFlush = (role: "user" | "assistant") => {
        const buf = buffers[role];
        if (buf.timer) clearTimeout(buf.timer);
        if (transcriptIdleMs <= 0) return;
        buf.timer = setTimeout(() => flushBuffer(role), transcriptIdleMs);
        if (typeof buf.timer === "object") (buf.timer as NodeJS.Timeout).unref?.();
      };

      // The prompt is only what was said in the voice segment for this delegation, since the last one.
      // Earlier context is not added here: the manager attaches it on its own, labelled, from its log.
      const buildPrompt = (entry: PendingDelegation): { prompt: string; upTo: number; lastAt: number; reaches: boolean } => {
        const from = Math.max(entry.cutoffFrag, lastDelegationFrag);
        const cutoff = entry.cutoffMs === null ? lastDelegationMs : lastDelegationMs === null ? entry.cutoffMs : Math.max(entry.cutoffMs, lastDelegationMs);
        const candidates: Array<{ f: Frag; i: number }> = [];
        for (let i = from; i < userFrags.length; i++) {
          const f = userFrags[i];
          if (cutoff !== null && f.endMs !== null && f.endMs <= cutoff) continue;
          if (entry.offsetMs !== null && f.startMs !== null && f.startMs > entry.offsetMs + 250) continue; // It belongs to the next turn: keep it for the next delegation.
          candidates.push({ f, i });
        }
        if (!candidates.length) return { prompt: "", upTo: from, lastAt: 0, reaches: false };
        // One time rule: the request is the segment of a fragment that starts before offset_ms and ends
        // at most 800 ms before it. The model asks a little after the user stops, and an earlier greeting is farther away.
        // With no such fragment, no text is emitted; the poll waits to the limit and then emits an empty prompt.
        let seg = candidates[candidates.length - 1].f.seg, reaches = true;
        if (entry.offsetMs !== null) {
          const hi = entry.offsetMs + 250;
          const anchor = [...candidates].reverse().find((c) => {
            const start = c.f.startMs ?? c.f.endMs, end = c.f.endMs ?? c.f.startMs;
            return start !== null && end !== null && start <= hi && end >= entry.offsetMs! - 800;
          });
          if (!anchor) return { prompt: "", upTo: from, lastAt: 0, reaches: false };
          seg = anchor.f.seg;
          reaches = (anchor.f.endMs ?? anchor.f.startMs!) >= entry.offsetMs; // If it does not reach, the end of the sentence may still come: wait to the limit.
        }
        const own = candidates.filter((c) => c.f.seg === seg);
        const prompt = own.map((c) => c.f.text.trim()).filter(Boolean).join(" ");
        return { prompt, upTo: candidates[candidates.length - 1].i + 1, lastAt: own[own.length - 1].f.at, reaches };
      };

      const emitDelegation = (entry: PendingDelegation) => {
        if (entry.emitted || closed) return;
        entry.emitted = true;
        if (entry.poll) clearInterval(entry.poll);
        if (entry.timer) clearTimeout(entry.timer);
        pending.delete(entry.id);
        const { prompt, upTo } = buildPrompt(entry);
        if (!prompt && lastDelegationFrag > entry.cutoffFrag) return; // Another delegation already took these words.
        lastDelegationFrag = Math.max(lastDelegationFrag, upTo);
        if (entry.offsetMs !== null) lastDelegationMs = entry.offsetMs;
        flushBuffer("user");
        callbacks.onDelegation({ delegationId: entry.id, prompt });
      };

      const handleDelegation = (msg: Record<string, unknown>) => {
        const delegation = msg.delegation as { id?: unknown; target?: unknown } | undefined;
        const id = typeof delegation?.id === "string" ? delegation.id : "";
        if (!id) return;
        if (typeof delegation?.target === "string" && delegation.target !== "client") return;
        if (seenDelegations.has(id)) return;
        seenDelegations.add(id);
        knownDelegations.add(id);
        const offsetMs = typeof msg.offset_ms === "number" && Number.isFinite(msg.offset_ms) ? msg.offset_ms : null;
        const entry: PendingDelegation = {
          id,
          offsetMs,
          cutoffFrag: lastDelegationFrag,
          cutoffMs: lastDelegationMs,
          emitted: false,
        };
        pending.set(id, entry);
        const startedAt = Date.now();
        const emptyWaitMs = Math.max(delegationWaitMs, 2500); // With no transcript yet, wait at least 2.5 s before delegating an empty prompt.
        entry.poll = setInterval(() => {
          if (entry.emitted || closed) return;
          const { lastAt, reaches } = buildPrompt(entry);
          if (!reaches) { if (Date.now() - startedAt >= emptyWaitMs) emitDelegation(entry); return; } // At the limit, emit what there is; when empty, the caller asks the user to repeat.
          // With the rule already met, only wait for the settle time after the last fragment.
          if (Date.now() - Math.max(lastAt, startedAt) >= delegationSettleMs) emitDelegation(entry);
        }, 25);
        if (typeof entry.poll === "object") (entry.poll as NodeJS.Timeout).unref?.();
      };

      const flushPendingDelegations = () => {
        for (const entry of [...pending.values()]) emitDelegation(entry);
      };

      const cleanupTimers = () => {
        clearInterval(ping);
        if (closeTimer) clearTimeout(closeTimer);
        for (const role of ["user", "assistant"] as const) {
          if (buffers[role].timer) clearTimeout(buffers[role].timer);
          buffers[role].timer = undefined;
        }
        for (const entry of pending.values()) {
          if (entry.poll) clearInterval(entry.poll);
          if (entry.timer) clearTimeout(entry.timer);
        }
      };

      const sendRaw = (payload: Record<string, unknown>) => {
        if (closed || socket.readyState !== WsCtor.OPEN) return;
        try {
          socket.send(JSON.stringify(payload), (err) => {
            if (err && connected && !closed) callbacks.onError(sanitize(err));
          });
        } catch (err) {
          if (connected && !closed) callbacks.onError(sanitize(err));
        }
      };

      let eventCounter = 0;
      const nextEventId = () => `evt_${++eventCounter}_${randomUUID()}`;

      const sendAppend = (
        type: "session.commentary.append" | "session.thinking.append",
        delegationId: string | null,
        text: string,
      ) => {
        const bounded = boundSidebandContextText(scrubVoiceText(text));
        if (!bounded) return;
        trace("to-voice", { from: source(bounded), channel: type === "session.commentary.append" ? "speakable" : "commentary", chars: bounded.length });
        for (const chunk of chunkTextByTokens(bounded)) {
          sendRaw({ type, event_id: nextEventId(), delegation_id: delegationId, content: chunk });
        }
      };

      const handleMessage = (raw: string) => {
        let msg: Record<string, unknown>;
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object") return;
          msg = parsed as Record<string, unknown>;
        } catch {
          return;
        }
        const eventId = typeof msg.event_id === "string" ? msg.event_id : "";
        if (eventId) {
          if (seenEventIds.has(eventId)) return;
          seenEventIds.add(eventId);
          if (seenEventIds.size > 1000) {
            const first = seenEventIds.values().next().value as string;
            seenEventIds.delete(first);
          }
        }
        const type = typeof msg.type === "string" ? msg.type : "";
        if (type === "session.input_transcript.delta" || type === "session.output_transcript.delta") {
          const role = type === "session.input_transcript.delta" ? "user" : "assistant";
          const delta = typeof msg.delta === "string" ? msg.delta : "";
          if (!delta) return;
          const startMs = typeof msg.start_ms === "number" && Number.isFinite(msg.start_ms) ? msg.start_ms : null;
          const endMs = typeof msg.end_ms === "number" && Number.isFinite(msg.end_ms) ? msg.end_ms : null;
          callbacks.onTranscriptDelta(role, delta);
          buffers[role].text += delta;
          if (endMs !== null) buffers[role].lastEndMs = endMs;
          if (role === "user") userFrags.push({ text: delta, startMs, endMs, at: Date.now(), seg: userSeg });
          scheduleFlush(role);
          return;
        }
        if (type === "session.delegation.created") {
          handleDelegation(msg);
          return;
        }
        if (type === "error") {
          const err = msg.error as { message?: unknown; code?: unknown } | undefined;
          const detail =
            typeof err?.message === "string" ? err.message : typeof err?.code === "string" ? `Voice protocol error (${err.code})` : "Voice protocol error.";
          callbacks.onError(redact(detail));
          return;
        }
        if (type === "session.closed") {
          flushPendingDelegations();
          flushBuffer("user");
          flushBuffer("assistant");
          if (!closing && !closed) {
            closed = true;
            cleanupTimers();
            const reason = typeof msg.reason === "string" ? msg.reason : "";
            try { socket.close(); } catch {}
            callbacks.onClosed(reason ? `Live session closed (${reason}).` : "Live session closed.");
          } else {
            cleanupTimers();
            try { socket.close(); } catch {}
          }
          return;
        }
        // session.started, session.thinking.appended, session.commentary.appended,
        // session.usage.updated and other events need no callback.
      };

      // Always keep an error listener attached, as in gpt-live.ts.
      socket.on("error", (err) => {
        if (connected && !closed && !closing) callbacks.onError(sanitize(err));
      });
      socket.on("message", (data) => {
        if (!closed) handleMessage(data.toString());
      });

      const close = () => {
        if (closed) return;
        closing = true;
        closed = true;
        // Emit any delegation whose text was still arriving, with what we have.
        // emitDelegation checks `closed`, so lift the flag briefly for it.
        closed = false;
        flushPendingDelegations();
        closed = true;
        for (const role of ["user", "assistant"] as const) {
          if (buffers[role].timer) clearTimeout(buffers[role].timer);
          buffers[role].timer = undefined;
        }
        for (const entry of pending.values()) {
          if (entry.poll) clearInterval(entry.poll);
          if (entry.timer) clearTimeout(entry.timer);
        }
        pending.clear();
        signal.removeEventListener("abort", close);
        try {
          if (socket.readyState === WsCtor.OPEN) socket.send(JSON.stringify({ type: "session.close" }), () => {});
        } catch {}
        closeTimer = setTimeout(() => {
          try {
            if (socket.readyState === WsCtor.CONNECTING) socket.terminate();
            else if (socket.readyState === WsCtor.OPEN || socket.readyState === WsCtor.CLOSING) socket.close();
          } catch {}
          clearInterval(ping);
        }, closeTimeoutMs);
        if (typeof closeTimer === "object") (closeTimer as NodeJS.Timeout).unref?.();
        // If the socket is already closed, no timer should linger.
        if (socket.readyState === WsCtor.CLOSED) {
          if (closeTimer) clearTimeout(closeTimer);
          clearInterval(ping);
        }
      };

      try {
        await new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            reject(new Error("Voice sideband connection canceled."));
            return;
          }
          const onOpen = () => { cleanup(); resolve(); };
          const onError = (err: Error) => { cleanup(); reject(new Error(`Voice sideband connection failed: ${sanitize(err)}`)); };
          const onClose = () => { cleanup(); reject(new Error("Voice sideband closed before connecting.")); };
          const onAbort = () => { cleanup(); reject(new Error("Voice sideband connection canceled.")); };
          const cleanup = () => {
            socket.off("open", onOpen);
            socket.off("error", onError);
            socket.off("close", onClose);
            signal.removeEventListener("abort", onAbort);
          };
          socket.once("open", onOpen);
          socket.once("error", onError);
          socket.once("close", onClose);
          signal.addEventListener("abort", onAbort, { once: true });
        });
      } catch (err) {
        // Avoid the graceful-close path here: nothing is connected yet.
        closed = true;
        try { socket.terminate(); } catch {}
        throw err;
      }

      connected = true;
      if (signal.aborted) {
        close();
        throw new Error("Voice sideband connection canceled.");
      }
      if (typeof socket.ping === "function") {
        let pingPending = false;
        socket.on("pong", () => { pingPending = false; });
        ping = setInterval(() => {
          if (closed) return;
          if (pingPending) { try { socket.terminate(); } catch {} return; }
          try { pingPending = true; socket.ping(); } catch { try { socket.terminate(); } catch {} }
        }, 10_000);
        if (typeof ping === "object") (ping as NodeJS.Timeout).unref?.();
      }
      signal.addEventListener("abort", close, { once: true });
      socket.once("close", () => {
        clearInterval(ping);
        if (closeTimer) clearTimeout(closeTimer);
        signal.removeEventListener("abort", close);
        if (!closed) {
          flushPendingDelegations();
          flushBuffer("user");
          flushBuffer("assistant");
          closed = true;
          cleanupTimers();
          callbacks.onClosed("Voice sideband disconnected.");
        }
      });

      return {
        callId: sessionId,
        answerSdp,
        seed: { count: initialItems.length, tokens: estimateItemsTokens(initialItems), trimmed: 0 },
        sendBriefing(update: VoiceBriefingUpdate) {
          const serialized = serializeBoundedBriefing(update);
          if (!serialized) return;
          // A briefing is quiet background, not speech.
          sendAppend("session.thinking.append", null, serialized);
        },
        sendDelegationContext(delegationId: string, channel: "commentary" | "speakable", text: string) {
          const validId = typeof delegationId === "string" && delegationId.length > 0 ? delegationId : null;
          if (validId) knownDelegations.add(validId);
          sendAppend(channel === "speakable" ? "session.commentary.append" : "session.thinking.append", validId, text);
        },
        sendSessionContext(channel: "commentary" | "speakable", text: string) {
          sendAppend(channel === "speakable" ? "session.commentary.append" : "session.thinking.append", null, text);
        },
        forgetUserSpeech() {
          // What was said so far (for example in Brainstorm) never goes into a request: move the cutoff forward and drop waiting delegations.
          lastDelegationFrag = userFrags.length;
          for (const f of userFrags) if (f.endMs !== null) lastDelegationMs = lastDelegationMs === null ? f.endMs : Math.max(lastDelegationMs, f.endMs);
          userSeg++;
          for (const entry of [...pending.values()]) {
            entry.emitted = true;
            if (entry.poll) clearInterval(entry.poll);
            if (entry.timer) clearTimeout(entry.timer);
            pending.delete(entry.id);
          }
        },
        close,
      };
    },
  };
}
