import {
  VOICE_CONTEXT_SYNC_PREFIX,
  VOICE_TRANSCRIPT_KIND,
  type VoiceTranscriptEntry,
  type VoiceWorkState,
} from "../shared/contracts";

export const TRANSPORT_MAX_INITIAL_TOKENS = 8192;
export const TRANSPORT_MAX_INITIAL_ITEMS = 128;

export const DEFAULT_BRIEF_TOKEN_BUDGET = 1000;
export const DEFAULT_RECENT_TOKEN_BUDGET = 2500;
export const DEFAULT_LATEST_TURN_MAX_TOKENS = 5000;
export const DEFAULT_MAX_RECENT_ITEMS = 32;
export const DEFAULT_MAX_MESSAGE_CHARS = 1600;
export const DEFAULT_SIDEBAND_MAX_CHARS = 12_000;

const MAX_SYNC_TURNS = 24;
const MAX_SYNC_CHARS = 4500;
const ITEM_TOKEN_OVERHEAD = 6;
const DECISION_CUE_RE =
  /\b(decid(?:e|ed|ing)|decision|constraint|require(?:d|ment)?|must|always|never|avoid|prefer|agreed|codename|milestone|port|timeout|limit|budget|target|architecture|rollback|version)\b/i;

export interface VoiceHistoryItem {
  role: "user" | "assistant";
  text: string;
}

export interface VoiceChatEntry extends VoiceHistoryItem {
  seq: number;
  fromVoice: boolean;
}

export interface VoiceContextBudgetOptions {
  briefTokenBudget?: number;
  recentTokenBudget?: number;
  maxRecentItems?: number;
  maxMessageChars?: number;
}

export interface VoiceStartupContextResult {
  initialItems: VoiceHistoryItem[];
  recentEntries: VoiceChatEntry[];
  briefText: string | null;
  estimatedTokens: number;
  earlierTurnsOmitted: number;
  truncatedMessages: number;
  totalConversationTurns: number;
}

export interface VoiceBriefingSnapshot {
  history: readonly VoiceChatEntry[];
  initialItems: readonly VoiceHistoryItem[];
  briefText: string | null;
  estimatedTokens: number;
  earlierTurnsOmitted: number;
  truncatedMessages: number;
  workState: VoiceWorkState;
  epoch: string;
  maxSeq: number;
  retirementCount: number;
}

export interface VoiceBriefingUpdate {
  workState: VoiceWorkState;
  replaced: boolean;
  briefText?: string | null;
  earlierTurnsOmitted?: number;
  truncatedMessages?: number;
  history: VoiceHistoryItem[];
}

export interface RawTimelineRow {
  seq: number;
  item: {
    type: string;
    text?: string;
    kind?: string;
    data?: unknown;
  };
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(Buffer.byteLength(text, "utf8") / 3.5);
}

export function estimateItemTokens(item: VoiceHistoryItem): number {
  return estimateTextTokens(item.text) + ITEM_TOKEN_OVERHEAD;
}

export function estimateItemsTokens(items: readonly VoiceHistoryItem[]): number {
  let total = 0;
  for (const item of items) total += estimateItemTokens(item);
  return total;
}

export function normalizePromptText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function isVoiceContextSyncMessage(text: string): boolean {
  return text.trimStart().startsWith(VOICE_CONTEXT_SYNC_PREFIX);
}

export function isVoiceContextSyncAck(text: string): boolean {
  return /^voice context noted\.?$/i.test(text.trim());
}

function clipText(text: string, maxChars: number, fromEnd = false): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  if (fromEnd) return `…${clean.slice(-(maxChars - 1))}`;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function clipMessageHeadTail(
  text: string,
  maxChars: number,
  options?: {
    headRatio?: number;
    markerFactory?: (omittedChars: number) => string;
  },
): { text: string; truncated: boolean; omittedChars: number } {
  const normalized = text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (normalized.length <= maxChars) {
    return { text: normalized, truncated: false, omittedChars: 0 };
  }
  const makeMarker =
    options?.markerFactory ??
    ((omitted: number) =>
      `[...${omitted} chars omitted from the middle of this message; delegate to the selected agent if you need them...]`);
  const sampleMarker = makeMarker(normalized.length);
  const bodyBudget = Math.max(80, maxChars - sampleMarker.length - 2);
  const omittedChars = Math.max(1, normalized.length - bodyBudget);
  const headRatio = Math.min(0.6, Math.max(0.15, options?.headRatio ?? 0.25));
  const headChars = Math.max(40, Math.floor(bodyBudget * headRatio));
  const tailChars = Math.max(40, bodyBudget - headChars);
  const marker = makeMarker(omittedChars);
  const head = normalized.slice(0, headChars).trimEnd();
  const tail = normalized.slice(-tailChars).trimStart();
  return {
    text: `${head}\n${marker}\n${tail}`,
    truncated: true,
    omittedChars,
  };
}

function extractEntry(
  row: RawTimelineRow,
): { role: "user" | "assistant"; text: string; fromVoice: boolean; isVoiceSync: boolean } | null {
  const { item } = row;
  if (item.type === "user_message" && typeof item.text === "string") {
    const trimmed = item.text.trim();
    if (!trimmed) return null;
    if (isVoiceContextSyncMessage(trimmed)) {
      return { role: "user", text: trimmed, fromVoice: true, isVoiceSync: true };
    }
    return { role: "user", text: trimmed, fromVoice: false, isVoiceSync: false };
  }
  if (item.type === "assistant_message" && typeof item.text === "string") {
    const trimmed = item.text.trim();
    if (!trimmed || isVoiceContextSyncAck(trimmed)) return null;
    return { role: "assistant", text: trimmed, fromVoice: false, isVoiceSync: false };
  }
  if (
    item.type === "plugin" &&
    item.kind === VOICE_TRANSCRIPT_KIND &&
    item.data &&
    typeof item.data === "object"
  ) {
    const data = item.data as { role?: unknown; text?: unknown };
    if ((data.role === "user" || data.role === "assistant") && typeof data.text === "string") {
      const trimmed = data.text.trim();
      if (!trimmed) return null;
      return { role: data.role, text: trimmed, fromVoice: true, isVoiceSync: false };
    }
  }
  return null;
}

function collectNormalizedConversation(
  rows: readonly RawTimelineRow[],
  retiredSeqs?: ReadonlySet<number>,
): { entries: VoiceChatEntry[]; voiceSyncBlocks: string[] } {
  const entries: VoiceChatEntry[] = [];
  const voiceSyncBlocks: string[] = [];

  for (const row of rows) {
    if (retiredSeqs?.has(row.seq)) continue;
    const extracted = extractEntry(row);
    if (!extracted) continue;
    if (extracted.isVoiceSync) {
      const lines = extracted.text
        .split("\n")
        .filter((line) => line.trimStart().startsWith("- "))
        .map((line) => line.trim());
      if (lines.length > 0) voiceSyncBlocks.push(lines.join("\n"));
      continue;
    }

    const prev = entries[entries.length - 1];
    if (
      prev &&
      prev.role === extracted.role &&
      prev.text === extracted.text &&
      prev.fromVoice !== extracted.fromVoice
    ) {
      if (extracted.fromVoice) continue;
      entries.pop();
    }

    entries.push({
      role: extracted.role,
      text: extracted.text,
      seq: row.seq,
      fromVoice: extracted.fromVoice,
    });
  }

  return { entries, voiceSyncBlocks };
}

function buildExtractiveBrief(options: {
  allEntries: readonly VoiceChatEntry[];
  olderEntries: readonly VoiceChatEntry[];
  voiceSyncBlocks: readonly string[];
  briefTokenBudget: number;
}): string | null {
  const { allEntries, olderEntries, voiceSyncBlocks, briefTokenBudget } = options;
  if (briefTokenBudget < 80) return null;
  if (olderEntries.length === 0 && voiceSyncBlocks.length === 0) return null;

  const sections: string[] = [];
  const appendWithinBudget = (section: string) => {
    const candidate = [...sections, section].join("\n\n");
    if (estimateTextTokens(candidate) <= briefTokenBudget) {
      sections.push(section);
      return true;
    }
    return false;
  };

  sections.push(
    `[Conversation Outline — extractive, ${olderEntries.length} earlier turn${olderEntries.length === 1 ? "" : "s"} outside recent window]`,
  );

  const firstUser = allEntries.find((e) => e.role === "user");
  const firstAssistant = allEntries.find((e) => e.role === "assistant");
  const openingLines: string[] = [];
  if (firstUser) openingLines.push(`- Opening user prompt: ${clipText(firstUser.text, 320)}`);
  if (firstAssistant) openingLines.push(`- Opening assistant response: ${clipText(firstAssistant.text, 240)}`);
  if (openingLines.length > 0) {
    appendWithinBudget(`Opening context:\n${openingLines.join("\n")}`);
  }

  if (voiceSyncBlocks.length > 0) {
    const syncLines = voiceSyncBlocks
      .slice(-3)
      .flatMap((block) => block.split("\n"))
      .slice(-8)
      .map((line) => clipText(line, 180));
    if (syncLines.length > 0) {
      appendWithinBudget(`Previously synced voice notes:\n${syncLines.join("\n")}`);
    }
  }

  if (olderEntries.length > 0) {
    const cueLines: string[] = [];
    const seen = new Set<string>();
    for (const entry of olderEntries) {
      const candidateLines = entry.text
        .split(/\n+/)
        .map((l) => l.trim())
        .filter((l) => l.length >= 12 && DECISION_CUE_RE.test(l));
      for (const line of candidateLines) {
        const clipped = clipText(line, 180);
        const key = normalizePromptText(clipped);
        if (seen.has(key)) continue;
        seen.add(key);
        cueLines.push(`- [${entry.role}] ${clipped}`);
        if (cueLines.length >= 10) break;
      }
      if (cueLines.length >= 10) break;
    }
    if (cueLines.length > 0) {
      const accepted: string[] = [];
      for (const line of cueLines) {
        const testBlock = `Older decision/constraint excerpts:\n${[...accepted, line].join("\n")}`;
        if (estimateTextTokens([...sections, testBlock].join("\n\n")) <= briefTokenBudget - 45) {
          accepted.push(line);
        } else {
          break;
        }
      }
      if (accepted.length > 0) {
        sections.push(`Older decision/constraint excerpts:\n${accepted.join("\n")}`);
      }
    }

    const olderUserAsks = olderEntries
      .filter((e) => e.role === "user")
      .slice(1)
      .slice(-8)
      .map((e, idx) => `- Earlier ask ${idx + 1}: ${clipText(e.text, 120)}`);
    if (olderUserAsks.length > 0) {
      const acceptedAsks: string[] = [];
      for (const line of olderUserAsks) {
        const testBlock = `Older user topics:\n${[...acceptedAsks, line].join("\n")}`;
        if (estimateTextTokens([...sections, testBlock].join("\n\n")) <= briefTokenBudget - 35) {
          acceptedAsks.push(line);
        } else {
          break;
        }
      }
      if (acceptedAsks.length > 0) {
        sections.push(`Older user topics:\n${acceptedAsks.join("\n")}`);
      }
    }

    appendWithinBudget(
      `Note: ${olderEntries.length} earlier turn${olderEntries.length === 1 ? "" : "s"} were omitted from the recent window. If asked about an older detail not shown here, delegate a read-only recall lookup to the selected Paseo agent instead of guessing.`,
    );
  }

  return sections.join("\n\n");
}

export function buildVoiceStartupContext(
  rows: readonly RawTimelineRow[],
  retiredSeqs?: ReadonlySet<number>,
  options?: VoiceContextBudgetOptions,
): VoiceStartupContextResult {
  const briefTokenBudget = Math.min(
    options?.briefTokenBudget ?? DEFAULT_BRIEF_TOKEN_BUDGET,
    2000,
  );
  const maxTotalRecentTokens = Math.max(
    512,
    TRANSPORT_MAX_INITIAL_TOKENS - briefTokenBudget - 512,
  );
  const recentTokenBudget = Math.min(
    options?.recentTokenBudget ?? DEFAULT_RECENT_TOKEN_BUDGET,
    maxTotalRecentTokens,
  );
  const latestTurnTokenCap = Math.min(DEFAULT_LATEST_TURN_MAX_TOKENS, maxTotalRecentTokens);
  const maxRecentItems = Math.min(
    options?.maxRecentItems ?? DEFAULT_MAX_RECENT_ITEMS,
    TRANSPORT_MAX_INITIAL_ITEMS - 2,
  );
  const maxMessageChars = options?.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS;

  const { entries: allEntries, voiceSyncBlocks } = collectNormalizedConversation(rows, retiredSeqs);

  const recentEntries: VoiceChatEntry[] = [];
  let recentTokens = 0;
  let effectiveRecentBudget = recentTokenBudget;
  let firstRecentIndex = allEntries.length;
  let truncatedMessages = 0;
  let usedLatestBurst = false;

  const fitWithinTokens = (
    text: string,
    maxTokens: number,
    maxCharsCeiling: number,
  ): { text: string; truncated: boolean; tokens: number } => {
    let charBudget = Math.max(
      180,
      Math.min(maxCharsCeiling, Math.floor((maxTokens - ITEM_TOKEN_OVERHEAD) * 3.3)),
    );
    let clipped = clipMessageHeadTail(text, charBudget);
    let tokens = estimateItemTokens({ role: "assistant", text: clipped.text });
    while (tokens > maxTokens && charBudget > 180) {
      charBudget = Math.max(180, Math.floor(charBudget * 0.85));
      clipped = clipMessageHeadTail(text, charBudget);
      tokens = estimateItemTokens({ role: "assistant", text: clipped.text });
    }
    return { text: clipped.text, truncated: clipped.truncated, tokens };
  };

  for (let i = allEntries.length - 1; i >= 0 && recentEntries.length < maxRecentItems; i--) {
    const entry = allEntries[i];
    const isNewestTurn = i === allEntries.length - 1;
    const isImmediatePriorAssistant =
      !usedLatestBurst &&
      i === allEntries.length - 2 &&
      entry.role === "assistant" &&
      recentTokens <= 500;
    const eligibleForBurst = isNewestTurn || isImmediatePriorAssistant;

    if (eligibleForBurst) {
      const burstTokenCap = Math.max(256, latestTurnTokenCap - recentTokens);
      const burstCharsCeiling = Math.max(
        maxMessageChars,
        Math.floor((burstTokenCap - ITEM_TOKEN_OVERHEAD) * 3.5),
      );
      const fitted = fitWithinTokens(entry.text, burstTokenCap, burstCharsCeiling);
      if (fitted.tokens > recentTokenBudget * 0.5 || entry.role === "assistant") {
        usedLatestBurst = true;
      }
      if (fitted.truncated) truncatedMessages++;
      recentEntries.unshift({ ...entry, text: fitted.text });
      recentTokens += fitted.tokens;
      firstRecentIndex = i;
      if (recentTokens > recentTokenBudget) {
        effectiveRecentBudget = Math.min(
          maxTotalRecentTokens,
          Math.max(
            effectiveRecentBudget,
            recentTokens + Math.min(1200, Math.floor(recentTokenBudget * 0.5)),
          ),
        );
      }
      continue;
    }

    const clipped = clipMessageHeadTail(entry.text, maxMessageChars);
    const itemTokens = estimateItemTokens({ role: entry.role, text: clipped.text });

    if (recentEntries.length > 0 && recentTokens + itemTokens > effectiveRecentBudget) {
      break;
    }
    if (clipped.truncated) truncatedMessages++;
    recentEntries.unshift({ ...entry, text: clipped.text });
    recentTokens += itemTokens;
    firstRecentIndex = i;
  }

  const olderEntries = allEntries.slice(0, firstRecentIndex);
  const briefText = buildExtractiveBrief({
    allEntries,
    olderEntries,
    voiceSyncBlocks,
    briefTokenBudget,
  });

  const initialItems: VoiceHistoryItem[] = [];
  if (briefText) {
    initialItems.push({ role: "user", text: briefText });
  }
  for (const entry of recentEntries) {
    initialItems.push({ role: entry.role, text: entry.text });
  }

  while (
    initialItems.length > TRANSPORT_MAX_INITIAL_ITEMS ||
    estimateItemsTokens(initialItems) > TRANSPORT_MAX_INITIAL_TOKENS - 256
  ) {
    if (initialItems.length > 1 && briefText) {
      initialItems.splice(1, 1);
    } else if (initialItems.length > 0) {
      initialItems.shift();
    } else {
      break;
    }
  }

  return {
    initialItems,
    recentEntries,
    briefText,
    estimatedTokens: estimateItemsTokens(initialItems),
    earlierTurnsOmitted: olderEntries.length,
    truncatedMessages,
    totalConversationTurns: allEntries.length,
  };
}

export function buildVoiceHistory(
  rows: readonly RawTimelineRow[],
  retiredSeqs?: ReadonlySet<number>,
  options?: VoiceContextBudgetOptions,
): VoiceChatEntry[] {
  return buildVoiceStartupContext(rows, retiredSeqs, options).recentEntries;
}

export function computeBriefingUpdate(
  previous: VoiceBriefingSnapshot | null,
  next: VoiceBriefingSnapshot,
): VoiceBriefingUpdate | null {
  if (!previous) return null;
  const replaced =
    previous.epoch !== next.epoch || previous.retirementCount !== next.retirementCount;
  const history = next.history.flatMap((entry) =>
    !entry.fromVoice && (replaced || entry.seq > previous.maxSeq)
      ? [{ role: entry.role, text: entry.text }]
      : [],
  );
  if (!replaced && history.length === 0 && previous.workState === next.workState) {
    return null;
  }
  return {
    workState: next.workState,
    replaced,
    ...(replaced
      ? {
          briefText: next.briefText,
          earlierTurnsOmitted: next.earlierTurnsOmitted,
          truncatedMessages: next.truncatedMessages,
        }
      : {}),
    history,
  };
}

export function filterUnsyncedVoiceTurns(
  turns: readonly VoiceTranscriptEntry[],
  delegatedPrompts?: ReadonlySet<string>,
): VoiceTranscriptEntry[] {
  if (!delegatedPrompts || delegatedPrompts.size === 0) return [...turns];
  return turns.filter((turn) => {
    if (turn.role !== "user") return true;
    const norm = normalizePromptText(turn.text);
    return !delegatedPrompts.has(norm);
  });
}

export function formatSpokenDiscussionBlock(turns: readonly VoiceTranscriptEntry[]): string {
  const bounded = turns.slice(-MAX_SYNC_TURNS);
  const lines: string[] = [];
  let total = 0;
  for (const turn of bounded) {
    const speaker = turn.role === "user" ? "User (voice)" : "Voice Assistant";
    const line = `- ${speaker}: ${turn.text.replace(/\s+/g, " ").trim()}`;
    if (total + line.length > MAX_SYNC_CHARS) break;
    lines.push(line);
    total += line.length + 1;
  }
  return lines.join("\n");
}

export function buildDelegatedPrompt(
  prompt: string,
  unsyncedTurns: readonly VoiceTranscriptEntry[],
): string {
  const trimmed = prompt.trim();
  const normPrompt = normalizePromptText(trimmed);
  const priorTurns = unsyncedTurns.filter(
    (turn) => !(turn.role === "user" && normalizePromptText(turn.text) === normPrompt),
  );
  if (priorTurns.length === 0) return trimmed;
  const block = formatSpokenDiscussionBlock(priorTurns);
  if (!block) return trimmed;
  return [
    "Context from the live voice discussion leading into this request:",
    block,
    "",
    "Requested task:",
    trimmed,
  ].join("\n");
}

export function buildVoiceContextSyncPrompt(
  sessionId: string,
  unsyncedTurns: readonly VoiceTranscriptEntry[],
  delegatedPrompts?: ReadonlySet<string>,
): { prompt: string; preview: string; turnCount: number } | null {
  const filtered = filterUnsyncedVoiceTurns(unsyncedTurns, delegatedPrompts);
  if (filtered.length === 0) return null;
  const hasUserTurn = filtered.some((t) => t.role === "user");
  if (!hasUserTurn && delegatedPrompts && delegatedPrompts.size > 0) return null;
  const block = formatSpokenDiscussionBlock(filtered);
  if (!block) return null;
  const preview = filtered
    .filter((t) => t.role === "user")
    .map((t) => t.text.trim())
    .join(" / ")
    .slice(0, 180);

  const prompt = [
    `${VOICE_CONTEXT_SYNC_PREFIX} session=${sessionId}`,
    "The user discussed the following in voice mode attached to this conversation.",
    "Record all facts, preferences, constraints, and decisions below into your conversation memory for future typed or voice turns.",
    "Do not run tools, edit files, or start new work from this sync message. Reply only: Voice context noted.",
    "",
    block,
  ].join("\n");

  return {
    prompt,
    preview: preview || block.slice(0, 180),
    turnCount: filtered.length,
  };
}

export function extractLatestAssistantReply(
  rows: readonly RawTimelineRow[],
  afterSeq: number,
): string {
  const replies: string[] = [];
  for (const row of rows) {
    if (row.seq <= afterSeq) continue;
    if (row.item.type === "assistant_message" && typeof row.item.text === "string") {
      const trimmed = row.item.text.trim();
      if (trimmed && !isVoiceContextSyncAck(trimmed)) {
        replies.push(trimmed);
      }
    }
  }
  return replies.join("\n\n").trim();
}
