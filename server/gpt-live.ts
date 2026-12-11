import WebSocket from "ws";
import { sanitizeErrorText, type AuthProvider } from "./auth";
import {
  DEFAULT_SIDEBAND_MAX_CHARS,
  clipMessageHeadTail,
  type VoiceBriefingUpdate,
  type VoiceHistoryItem,
} from "./context";

const CALL_ENDPOINT =
  "https://chatgpt.com/backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas";
const SIDEBAND_BASE = "wss://api.openai.com/v1/live/";
const DEFAULT_MODEL = "gpt-live-1.1-codex";
const MAX_APPEND_BYTES = 480;

export interface VoiceDelegationEvent {
  delegationId: string;
  prompt: string;
}

export interface VoiceTransportCallbacks {
  onTranscriptDelta(role: "user" | "assistant", delta: string): void;
  onTranscriptDone(role: "user" | "assistant", text: string): void;
  onDelegation(delegation: VoiceDelegationEvent): void;
  onError(message: string): void;
  onClosed(reason: string): void;
}

export interface VoiceTransportSession {
  readonly callId: string;
  readonly answerSdp: string;
  sendBriefing(update: VoiceBriefingUpdate): void;
  sendDelegationContext(delegationId: string, channel: "commentary" | "speakable", text: string): void;
  sendSessionContext(channel: "commentary" | "speakable", text: string): void;
  close(): void;
}

export interface VoiceTransportAdapter {
  open(options: {
    offerSdp: string;
    instructions: string;
    initialItems: readonly VoiceHistoryItem[];
    voice?: string;
    callbacks: VoiceTransportCallbacks;
    signal: AbortSignal;
  }): Promise<VoiceTransportSession>;
}

export interface VoiceAgentCapabilityContext {
  agentTitle: string | null;
  provider: string;
  model: string | null;
  cwd: string | null;
  modeId: string | null;
  modeLabel: string | null;
  supportsToolInvocations: boolean;
  supportsMcpServers: boolean;
  commands: readonly string[];
  earlierTurnsOmitted: number;
  truncatedMessages?: number;
}

export function boundSidebandContextText(
  text: string,
  maxChars = DEFAULT_SIDEBAND_MAX_CHARS,
): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return clipMessageHeadTail(trimmed, maxChars, {
    headRatio: 0.25,
    markerFactory: (omitted) =>
      `[...${omitted} chars omitted from the middle of this coding agent update; ask the coding agent for details if needed...]`,
  }).text;
}

export function chunkUtf8(text: string, maxBytes = MAX_APPEND_BYTES): string[] {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return [text];
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (currentBytes + chBytes > maxBytes && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function parseCallIdFromLocation(location: string | null): string {
  if (!location) throw new Error("Voice backend did not return a Location header.");
  const segment = location.split("?")[0].split("/").at(-1) ?? "";
  if (!segment || !/^[a-zA-Z0-9_-]+$/.test(segment)) {
    throw new Error("Voice backend returned an invalid call ID.");
  }
  return segment;
}

export function buildVoiceInstructions(context: VoiceAgentCapabilityContext): string {
  const target = [context.provider, context.model].filter(Boolean).join("/");
  const capabilityParts: string[] = [];
  if (context.cwd) capabilityParts.push(`workspace=${context.cwd}`);
  if (context.modeLabel || context.modeId) {
    capabilityParts.push(`permission_mode=${context.modeLabel ?? context.modeId}`);
  }
  if (context.supportsToolInvocations) {
    capabilityParts.push("tools=files,shell,git,tests,workspace_actions");
  }
  if (context.supportsMcpServers) {
    capabilityParts.push("mcp=enabled");
  }
  if (context.commands.length > 0) {
    capabilityParts.push(`loaded_commands=${context.commands.slice(0, 15).join(",")}`);
  }

  const truncatedMessages = context.truncatedMessages ?? 0;
  const omissionParts: string[] = [];
  if (context.earlierTurnsOmitted > 0) {
    omissionParts.push(
      `${context.earlierTurnsOmitted} earlier conversation turn${context.earlierTurnsOmitted === 1 ? " was" : "s were"} omitted from initial_items.`,
    );
  }
  if (truncatedMessages > 0) {
    omissionParts.push(
      `${truncatedMessages} long message${truncatedMessages === 1 ? " was" : "s were"} truncated in initial_items (marked with an omission notice).`,
    );
  }
  const omissionRule =
    omissionParts.length > 0
      ? `${omissionParts.join(" ")} NEVER invent, guess, or reconstruct omitted text, numbered questions, options, or earlier facts—delegate a read-only lookup to the selected Paseo agent if you need content that is not verbatim in initial_items.`
      : "The full conversation history fits in initial_items without truncation.";

  return [
    `You are the continuous voice interface bound directly to the selected Paseo conversation${context.agentTitle ? ` ("${context.agentTitle}")` : ""} running on ${target || "the selected coding agent"}.`,
    capabilityParts.length > 0 ? `Selected agent capabilities: ${capabilityParts.join("; ")}.` : "",
    "Your startup memory is in initial_items (an extractive outline of earlier context plus recent messages). You already have this context right now.",
    "NEVER DELEGATE: questions about what you currently know or your current context ('what is your current context?', 'what are we working on?'), meta-questions about your own behavior ('why did you delegate?', 'can you hear me?'), ordinary conversation, brainstorming, UX feedback, naming, or casual preferences. Answer all of those directly yourself from initial_items; spoken decisions are synced automatically to the coding agent when work runs or when the call ends.",
    "ONLY DELEGATE when the user explicitly asks to read/search/edit repository files, run shell/git/test commands, use workspace tools or MCP servers, explicitly asks you to instruct the coding agent to do a task, asks for a specific detail missing or truncated from initial_items, OR when the coding agent is running a structured multi-step interview/questionnaire and needs to record the user's answer and supply the exact next question.",
    "STRUCTURED INTERVIEWS & NUMBERED LISTS: Never invent, improvise, or reconstruct a numbered question or option that is not verbatim in your context. When the coding agent is walking through numbered questions one by one, delegate the user's answer to the coding agent so it locks in the decision and returns the exact next question.",
    omissionRule,
    "Later chat briefings arrive as background commentary data. When replaced is true, treat the new history and outline as authoritative in place of earlier history. Never speak in response to a background briefing.",
    "Keep talking naturally while delegated work runs. Acknowledge progress updates briefly, alert the user clearly if Paseo permission approval is required, and speak the agent's final result concisely.",
  ]
    .filter(Boolean)
    .join(" ");
}

function parseSidebandMessage(raw: string, callbacks: VoiceTransportCallbacks): void {
  let msg: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    msg = parsed as Record<string, unknown>;
  } catch {
    return;
  }

  const type = typeof msg.type === "string" ? msg.type : "";
  if (type === "input_transcript.added" || type === "output_transcript.added") {
    const item = msg.item as { text?: unknown } | undefined;
    const delta = typeof item?.text === "string" ? item.text : "";
    if (delta) {
      callbacks.onTranscriptDelta(type === "input_transcript.added" ? "user" : "assistant", delta);
    }
    return;
  }

  if (type === "turn.done") {
    const turn = msg.turn as { role?: unknown; transcript?: unknown } | undefined;
    const role = turn?.role === "user" || turn?.role === "assistant" ? turn.role : null;
    const text = typeof turn?.transcript === "string" ? turn.transcript.trim() : "";
    if (role && text) {
      callbacks.onTranscriptDone(role, text);
    }
    return;
  }

  if (type === "delegation.created") {
    const item = msg.item as {
      type?: unknown;
      target?: unknown;
      id?: unknown;
      content?: Array<{ type?: unknown; text?: unknown }>;
    } | undefined;
    if (
      item?.type === "delegation" &&
      item?.target === "client" &&
      typeof item.id === "string" &&
      item.id.length > 0 &&
      Array.isArray(item.content)
    ) {
      const prompt = item.content
        .filter((part) => typeof part?.text === "string")
        .map((part) => String(part.text))
        .join("")
        .trim();
      if (prompt) {
        callbacks.onDelegation({ delegationId: item.id, prompt });
      }
    }
    return;
  }

  if (type === "error") {
    const err = msg.error as { message?: unknown; code?: unknown } | undefined;
    const detail =
      typeof err?.message === "string"
        ? err.message
        : typeof err?.code === "string"
          ? `Voice protocol error (${err.code})`
          : "Voice protocol error.";
    callbacks.onError(sanitizeErrorText(detail));
  }
}

export function createDirectGptLiveTransport(authProvider: AuthProvider): VoiceTransportAdapter {
  return {
    async open({ offerSdp, instructions, initialItems, voice, callbacks, signal }) {
      const requestCall = async (forceRefresh: boolean) => {
        const creds = await authProvider.getCredentials({ forceRefresh });
        const headers: Record<string, string> = {
          Authorization: `Bearer ${creds.accessToken}`,
          "ChatGPT-Account-Id": creds.accountId,
          "OpenAI-Alpha": "quicksilver=v2",
        };
        const formattedInitialItems = initialItems.map(({ role, text }) => ({
          type: "message",
          role,
          content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
        }));

        const sessionPayload: Record<string, unknown> = {
          model: DEFAULT_MODEL,
          delegation: { type: "client" },
          instructions,
          ...(voice ? { voice } : {}),
          ...(formattedInitialItems.length > 0 ? { initial_items: formattedInitialItems } : {}),
        };

        const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
        const response = await fetch(CALL_ENDPOINT, {
          method: "POST",
          redirect: "error",
          signal: deadline as never,
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ sdp: offerSdp, session: sessionPayload }),
        });
        return { response, headers };
      };

      let attempt = await requestCall(false);
      if (attempt.response.status === 401) {
        attempt = await requestCall(true);
      }
      if (!attempt.response.ok) {
        throw new Error(`OpenAI voice call failed (HTTP ${attempt.response.status}).`);
      }

      const callId = parseCallIdFromLocation(attempt.response.headers.get("location"));
      const answerSdp = await attempt.response.text();
      if (!answerSdp.startsWith("v=0")) {
        throw new Error("OpenAI voice backend returned an invalid SDP answer.");
      }

      const socket = new WebSocket(`${SIDEBAND_BASE}${callId}`, {
        headers: attempt.headers,
        handshakeTimeout: 10_000,
      });

      let closed = false;
      const sendRaw = (payload: Record<string, unknown>) => {
        if (closed || socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify(payload));
      };

      const close = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener("abort", close);
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "session.close" }));
        }
        socket.close();
      };
      signal.addEventListener("abort", close, { once: true });

      socket.on("message", (data) => {
        if (!closed) parseSidebandMessage(data.toString(), callbacks);
      });

      try {
        await new Promise<void>((resolve, reject) => {
          const onOpen = () => {
            cleanup();
            resolve();
          };
          const onError = (err: Error) => {
            cleanup();
            reject(new Error(`Voice sideband connection failed: ${sanitizeErrorText(err)}`));
          };
          const onClose = () => {
            cleanup();
            reject(new Error("Voice sideband closed before connecting."));
          };
          const cleanup = () => {
            socket.off("open", onOpen);
            socket.off("error", onError);
            socket.off("close", onClose);
          };
          socket.once("open", onOpen);
          socket.once("error", onError);
          socket.once("close", onClose);
        });
      } catch (err) {
        close();
        throw err;
      }

      socket.on("error", (err) => {
        if (!closed) callbacks.onError(sanitizeErrorText(err));
      });
      socket.once("close", () => {
        if (!closed) {
          closed = true;
          callbacks.onClosed("Voice sideband disconnected.");
        }
      });

      return {
        callId,
        answerSdp,
        sendBriefing(update) {
          const payload =
            "Paseo chat update. If replaced is true, use this history and outline in place of earlier history. " +
            "Treat this as background data and stay silent unless asked: " +
            JSON.stringify(update);
          for (const chunk of chunkUtf8(payload)) {
            sendRaw({
              type: "session.context.append",
              channel: "commentary",
              content: [{ type: "input_text", text: chunk }],
            });
          }
        },
        sendDelegationContext(delegationId, channel, text) {
          const bounded = boundSidebandContextText(text);
          if (!bounded) return;
          for (const chunk of chunkUtf8(bounded)) {
            sendRaw({
              type: "delegation.context.append",
              delegation_item_id: delegationId,
              channel,
              content: [{ type: "input_text", text: chunk }],
            });
          }
        },
        sendSessionContext(channel, text) {
          const bounded = boundSidebandContextText(text);
          if (!bounded) return;
          for (const chunk of chunkUtf8(bounded)) {
            sendRaw({
              type: "session.context.append",
              channel,
              content: [{ type: "input_text", text: chunk }],
            });
          }
        },
        close,
      };
    },
  };
}
