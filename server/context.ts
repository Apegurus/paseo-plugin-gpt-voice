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
const MAX_SINGLE_SYNC_TURN_CHARS = 1200;
// Leave space for attribution, the acknowledgement instruction and the excerpt notice
// inside the 40,000 character message limit. Keep live handoffs compact.
const DEBRIEF_CHARS = 36_000;
const ITEM_TOKEN_OVERHEAD = 6;
const DECISION_CUE_RE =
  /\b(decid(?:e|ed|ing)|decision|constraint|require(?:d|ment)?|must|always|never|avoid|prefer|agreed|codename|milestone|port|timeout|limit|budget|target|architecture|rollback|version)\b/i;

export interface RetirementRange {
  seq: number;
  retireFromSeq: number;
}

export type RetirementFilter = ReadonlySet<number> | ReadonlyArray<RetirementRange>;

export interface VoiceHistoryItem {
  role: "user" | "assistant";
  text: string;
}

export interface VoiceChatEntry extends VoiceHistoryItem {
  seq: number;
  fromVoice: boolean;
  // A request Voice wrote for the agent in an earlier call.
  request?: boolean;
}

// The four names Voice is given for the source of a text: User, Voice, Agent
// and Paseo. Both chat roles are ambiguous to it: "assistant" is the agent in
// the chat and Voice itself in a call.
export function speaker(entry: { role: "user" | "assistant"; fromVoice?: boolean; request?: boolean }) {
  if (entry.role === "user") return "User";
  return entry.request ? "Voice, to the agent" : entry.fromVoice ? "Voice" : "Agent";
}

const REQUEST_INTRO =
  "The user is on a voice call. Voice, their voice assistant, wrote the request below from what they said and will read your answer back to them.";
const REQUEST_MARK = "\nRequested task:\n";

export interface VoiceContextBudgetOptions {
  briefTokenBudget?: number;
  recentTokenBudget?: number;
  latestTurnMaxTokens?: number;
  maxRecentItems?: number;
  maxMessageChars?: number;
  hasUnfetchedOlderHistory?: boolean;
}

export interface VoiceStartupContextResult {
  initialItems: VoiceHistoryItem[];
  recentEntries: VoiceChatEntry[];
  briefText: string | null;
  estimatedTokens: number;
  earlierTurnsOmitted: number;
  hasUnfetchedOlderHistory: boolean;
  truncatedMessages: number;
  totalConversationTurns: number;
}

export interface VoiceBriefingSnapshot {
  history: readonly VoiceChatEntry[];
  initialItems: readonly VoiceHistoryItem[];
  briefText: string | null;
  estimatedTokens: number;
  earlierTurnsOmitted: number;
  hasUnfetchedOlderHistory: boolean;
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
  hasUnfetchedOlderHistory?: boolean;
  truncatedMessages?: number;
  // `request` marks what Voice or the Review screen asked the agent.
  history: (VoiceHistoryItem & { request?: boolean })[];
}

export interface RawTimelineRow {
  seq: number;
  item: {
    type: string;
    text?: string;
    messageId?: string;
    clientMessageId?: string;
    kind?: string;
    data?: unknown;
  };
}

export function isSeqRetired(seq: number, retired?: RetirementFilter): boolean {
  if (!retired) return false;
  if (retired instanceof Set) return retired.has(seq);
  if (Array.isArray(retired)) {
    for (const r of retired) {
      if (seq >= r.retireFromSeq && seq < r.seq) return true;
    }
  }
  return false;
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

// Apply before budgeting history, so even outline snippets and retry payloads are filtered.
// Only credential shapes are removed. File paths are what the conversation
// is about and stay readable.
export function scrubVoiceText(text: string) {
  return (
    text
      // In a header, whatever follows "Bearer" is the credential, however short.
      .replace(/(\bAuthorization\s*[:=]\s*Bearer\s+)[^\s,;"']+/gi, "$1[redacted]")
      // Elsewhere a short token counts once it holds a digit. Prose after "bearer" stays.
      .replace(/Bearer\s+(?:[\w.~+/=-]{16,}|(?=[\w.~+/=-]*\d)[\w.~+/=-]{8,})/gi, "Bearer [redacted]")
      .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, "[redacted]")
      .replace(/\b(password|secret|api[_-]?key|token)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
  );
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

function safeSliceStart(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return "";
  if (text.length <= maxUnits) return text;
  let end = maxUnits;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function safeSliceEnd(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return "";
  if (text.length <= maxUnits) return text;
  let start = text.length - maxUnits;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) {
    start += 1;
  }
  return text.slice(start);
}

function clipText(text: string, maxChars: number, fromEnd = false): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return clean.slice(0, Math.max(0, maxChars));
  if (fromEnd) return `…${safeSliceEnd(clean, maxChars - 1)}`;
  return `${safeSliceStart(clean, maxChars - 1)}…`;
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
      `[...${omitted} chars omitted from the middle of this message; offer to ask the selected agent if needed...]`);
  const sampleMarker = makeMarker(normalized.length);
  const availableBody = maxChars - sampleMarker.length - 2;
  if (availableBody < 24) {
    const fallback = clipText(normalized, maxChars);
    return {
      text: fallback,
      truncated: true,
      omittedChars: Math.max(1, normalized.length - fallback.length),
    };
  }
  const omittedChars = Math.max(1, normalized.length - availableBody);
  const headRatio = Math.min(0.6, Math.max(0.15, options?.headRatio ?? 0.25));
  const headChars = Math.max(12, Math.floor(availableBody * headRatio));
  const tailChars = Math.max(12, availableBody - headChars);
  const marker = makeMarker(omittedChars);
  const head = safeSliceStart(normalized, headChars).trimEnd();
  const tail = safeSliceEnd(normalized, tailChars).trimStart();
  const combined = `${head}\n${marker}\n${tail}`;
  return {
    text: combined.length <= maxChars ? combined : safeSliceStart(combined, maxChars),
    truncated: true,
    omittedChars,
  };
}

function extractEntry(row: RawTimelineRow): {
  role: "user" | "assistant";
  text: string;
  fromVoice: boolean;
  isVoiceSync: boolean;
  request?: boolean;
} | null {
  const { item } = row;
  if (item.type === "user_message" && typeof item.text === "string") {
    const trimmed = item.text.trim();
    if (!trimmed) return null;
    if (isVoiceContextSyncMessage(trimmed) && /^\[Voice Context Sync\] session=vs_[\w-]+\n/.test(trimmed)) {
      return { role: "user", text: trimmed, fromVoice: true, isVoiceSync: true };
    }
    // A request comes back as what was asked, without the wrapper and the
    // discussion the agent got with it. It is part of the chat, not of what
    // Voice said aloud.
    const mark = trimmed.startsWith(REQUEST_INTRO) ? trimmed.indexOf(REQUEST_MARK) : -1;
    if (mark >= 0) {
      const text = trimmed.slice(mark + REQUEST_MARK.length).trim();
      if (text) return { role: "assistant", text, fromVoice: false, isVoiceSync: false, request: true };
    }
    return { role: "user", text: trimmed, fromVoice: false, isVoiceSync: false };
  }
  if (item.type === "assistant_message" && typeof item.text === "string") {
    const trimmed = item.text.trim();
    if (!trimmed) return null;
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
  retired?: RetirementFilter,
): { entries: VoiceChatEntry[]; voiceSyncBlocks: string[] } {
  const entries: VoiceChatEntry[] = [];
  const voiceSyncBlocks: string[] = [];

  let expectAck = false;
  for (const row of rows) {
    if (isSeqRetired(row.seq, retired)) continue;
    const extracted = extractEntry(row);
    if (!extracted) continue;
    if (expectAck && extracted.role === "assistant" && isVoiceContextSyncAck(extracted.text)) {
      expectAck = false;
      continue;
    }
    expectAck = extracted.isVoiceSync;
    extracted.text = scrubVoiceText(extracted.text);
    if (extracted.isVoiceSync) {
      const lines = extracted.text
        .split("\n")
        .filter((line) => line.trimStart().startsWith("- "))
        .map((line) =>
          line
            .trim()
            .replace(/^- User \(voice\): /, "- User: ")
            .replace(/^- Voice Assistant: /, "- Voice: "),
        );
      if (lines.length > 0) voiceSyncBlocks.push(lines.join("\n"));
      continue;
    }

    const prev = entries[entries.length - 1];
    if (
      prev &&
      prev.role === extracted.role &&
      prev.text === extracted.text &&
      prev.fromVoice !== extracted.fromVoice &&
      !extracted.request
    ) {
      if (extracted.fromVoice) continue;
      entries.pop();
    }

    entries.push({
      role: extracted.role,
      text: extracted.text,
      seq: row.seq,
      fromVoice: extracted.fromVoice,
      ...(extracted.request ? { request: true } : {}),
    });
  }

  return { entries, voiceSyncBlocks };
}

function buildExtractiveBrief(options: {
  allEntries: readonly VoiceChatEntry[];
  olderEntries: readonly VoiceChatEntry[];
  voiceSyncBlocks: readonly string[];
  briefTokenBudget: number;
  hasUnfetchedOlderHistory: boolean;
}): string | null {
  const { allEntries, olderEntries, voiceSyncBlocks, briefTokenBudget, hasUnfetchedOlderHistory } = options;
  if (briefTokenBudget < 80) return null;
  if (olderEntries.length === 0 && voiceSyncBlocks.length === 0 && !hasUnfetchedOlderHistory) {
    return null;
  }

  const sections: string[] = [];
  const appendWithinBudget = (section: string) => {
    const candidate = [...sections, section].join("\n\n");
    if (estimateTextTokens(candidate) <= briefTokenBudget) {
      sections.push(section);
      return true;
    }
    return false;
  };

  const countPrefix = hasUnfetchedOlderHistory ? "at least " : "";
  const countDetail =
    olderEntries.length > 0
      ? `${countPrefix}${olderEntries.length} earlier turn${olderEntries.length === 1 ? "" : "s"} outside recent window`
      : hasUnfetchedOlderHistory
        ? "earlier history beyond startup page limit"
        : "notes from earlier calls";
  sections.push(`Paseo: [Conversation Outline — extractive, ${countDetail}]`);

  if (!hasUnfetchedOlderHistory) {
    const firstUser = allEntries.find((e) => e.role === "user");
    const firstAssistant = allEntries.find((e) => e.role === "assistant");
    const openingLines: string[] = [];
    if (firstUser) openingLines.push(`- User, first message: ${clipText(firstUser.text, 320)}`);
    if (firstAssistant) {
      openingLines.push(`- ${speaker(firstAssistant)}, first reply: ${clipText(firstAssistant.text, 240)}`);
    }
    if (openingLines.length > 0) {
      appendWithinBudget(`Opening context:\n${openingLines.join("\n")}`);
    }
  } else {
    appendWithinBudget(
      "Note: Earlier turns before the startup page window were not fetched; do not assume the earliest loaded message is the start of the conversation.",
    );
  }

  if (voiceSyncBlocks.length > 0) {
    const syncLines = voiceSyncBlocks
      .slice(-3)
      .flatMap((block) => block.split("\n"))
      .slice(-16)
      .map((line) => clipText(line, 240));
    // Long notes keep their newest lines instead of dropping out whole.
    const kept: string[] = [];
    for (const line of syncLines.toReversed()) {
      const block = `Previously synced voice notes:\n${[line, ...kept].join("\n")}`;
      if (estimateTextTokens([...sections, block].join("\n\n")) > briefTokenBudget) break;
      kept.unshift(line);
    }
    if (kept.length > 0) sections.push(`Previously synced voice notes:\n${kept.join("\n")}`);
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
        cueLines.push(`- ${speaker(entry)}: ${clipped}`);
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
      .slice(hasUnfetchedOlderHistory ? 0 : 1)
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
      `Note: ${countPrefix}${olderEntries.length} earlier turn${olderEntries.length === 1 ? "" : "s"} were omitted from the recent window. If asked about an older detail not shown here, offer a read-only lookup in the selected conversation and respect any request to keep it with Voice.`,
    );
  }

  return sections.join("\n\n");
}

function defaultLatestTurnBurstForBudget(recentTokenBudget: number): number {
  if (recentTokenBudget <= 1500) return 3000;
  if (recentTokenBudget >= 3500) return 5500;
  return DEFAULT_LATEST_TURN_MAX_TOKENS;
}

export function buildVoiceStartupContext(
  rows: readonly RawTimelineRow[],
  retired?: RetirementFilter,
  options?: VoiceContextBudgetOptions,
): VoiceStartupContextResult {
  const hasUnfetchedOlderHistory = options?.hasUnfetchedOlderHistory === true;
  const briefTokenBudget = Math.min(options?.briefTokenBudget ?? DEFAULT_BRIEF_TOKEN_BUDGET, 2000);
  const maxTotalRecentTokens = Math.max(512, TRANSPORT_MAX_INITIAL_TOKENS - briefTokenBudget - 512);
  const recentTokenBudget = Math.min(
    options?.recentTokenBudget ?? DEFAULT_RECENT_TOKEN_BUDGET,
    maxTotalRecentTokens,
  );
  const latestTurnTokenCap = Math.min(
    options?.latestTurnMaxTokens ?? defaultLatestTurnBurstForBudget(recentTokenBudget),
    maxTotalRecentTokens,
  );
  const maxRecentItems = Math.min(
    options?.maxRecentItems ?? DEFAULT_MAX_RECENT_ITEMS,
    TRANSPORT_MAX_INITIAL_ITEMS - 2,
  );
  const maxMessageChars = options?.maxMessageChars ?? DEFAULT_MAX_MESSAGE_CHARS;

  const { entries: allEntries, voiceSyncBlocks } = collectNormalizedConversation(rows, retired);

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
      !usedLatestBurst && i === allEntries.length - 2 && entry.role === "assistant" && recentTokens <= 500;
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
          Math.max(effectiveRecentBudget, recentTokens + Math.min(1200, Math.floor(recentTokenBudget * 0.5))),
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
    hasUnfetchedOlderHistory,
  });

  const initialItems: VoiceHistoryItem[] = [];
  if (briefText) {
    initialItems.push({ role: "user", text: briefText });
  }
  for (const entry of recentEntries) {
    initialItems.push({ role: entry.role, text: `${speaker(entry)}: ${entry.text}` });
  }

  let evictedRecentCount = 0;
  while (
    initialItems.length > TRANSPORT_MAX_INITIAL_ITEMS ||
    estimateItemsTokens(initialItems) > TRANSPORT_MAX_INITIAL_TOKENS - 256
  ) {
    if (initialItems.length > 1 && briefText) {
      initialItems.splice(1, 1);
      if (recentEntries.length > 0) {
        recentEntries.shift();
        evictedRecentCount++;
      }
    } else if (initialItems.length > 0) {
      initialItems.shift();
      if (!briefText && recentEntries.length > 0) {
        recentEntries.shift();
        evictedRecentCount++;
      }
    } else {
      break;
    }
  }

  return {
    initialItems,
    recentEntries,
    briefText,
    estimatedTokens: estimateItemsTokens(initialItems),
    earlierTurnsOmitted: olderEntries.length + evictedRecentCount,
    hasUnfetchedOlderHistory,
    truncatedMessages,
    totalConversationTurns: allEntries.length,
  };
}

export function buildVoiceHistory(
  rows: readonly RawTimelineRow[],
  retired?: RetirementFilter,
  options?: VoiceContextBudgetOptions,
): VoiceChatEntry[] {
  return buildVoiceStartupContext(rows, retired, options).recentEntries;
}

export function computeBriefingUpdate(
  previous: VoiceBriefingSnapshot | null,
  next: VoiceBriefingSnapshot,
): VoiceBriefingUpdate | null {
  if (!previous) return null;
  const replaced = previous.epoch !== next.epoch || previous.retirementCount !== next.retirementCount;
  const previousTextBySeq = new Map<number, string>();
  for (const entry of previous.history) {
    previousTextBySeq.set(entry.seq, entry.text);
  }
  const history = next.history.flatMap((entry) => {
    if (entry.fromVoice) return [];
    const changed =
      replaced ||
      entry.seq > previous.maxSeq ||
      (previousTextBySeq.has(entry.seq) && previousTextBySeq.get(entry.seq) !== entry.text);
    return changed
      ? [{ role: entry.role, text: entry.text, ...(entry.request ? { request: true } : {}) }]
      : [];
  });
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
          hasUnfetchedOlderHistory: next.hasUnfetchedOlderHistory,
          truncatedMessages: next.truncatedMessages,
        }
      : {}),
    history,
  };
}

type SourceTurn = VoiceTranscriptEntry & { offset?: number; pinned?: boolean };

// All counts and spans come from the exact string passed to the agent.
export function formatDiscussion(turns: readonly SourceTurn[], debrief = false) {
  const budget = debrief ? DEBRIEF_CHARS : MAX_SYNC_CHARS;
  const turnLimit = debrief ? DEBRIEF_CHARS - 100 : MAX_SINGLE_SYNC_TURN_CHARS;
  const included: { id: string; start: number; end: number; total: number }[] = [];
  const lines: string[] = [];
  let size = 0;
  // A long closing answer must not crowd the last user turn out of a debrief.
  const anchor = debrief ? turns.findLast((t) => t.role === "user") : undefined;
  let reserve = anchor ? Math.min(turnLimit, anchor.text.length - (anchor.offset ?? 0)) + 48 : 0;
  for (let i = turns.length - 1; i >= 0 && (debrief || included.length < MAX_SYNC_TURNS); i--) {
    const turn = turns[i];
    const start = turn.offset ?? 0;
    const source = turn.text.slice(start);
    if (!source.trim()) continue;
    const label = turn.role === "user" ? "User (voice)" : "Voice Assistant";
    if (turn === anchor) reserve = 0;
    const prefix = "- " + label + ": " + (turn.pinned ? "[Pinned decision] " : "");
    const limit = reserve ? budget - size - reserve - prefix.length - 1 : turnLimit;
    if (limit <= 2) continue;
    const clipped = source.length > limit;
    const text = clipped ? safeSliceStart(source, limit - 1) : source;
    // Keep each attributed turn on one line, including quoted transcript markers.
    const line = prefix + text.replace(/[\r\n\u2028\u2029]/g, " ") + (clipped ? "…" : "");
    const length = line.length + Number(lines.length > 0);
    if (size + length > budget) break;
    lines.unshift(line);
    included.unshift({ id: turn.id, start, end: start + text.length, total: turn.text.length });
    size += length;
  }
  const picked = new Set(included.map((r) => r.id));
  const omitted = turns.filter((t) => !picked.has(t.id)).map((t) => t.id);
  const partial = included.filter((r) => r.end < r.total).length;
  const block = lines.join("\n");
  const notice =
    omitted.length || partial
      ? "Excerpt only. " +
        omitted.length +
        " omitted, " +
        partial +
        " shortened. Do not infer missing content."
      : "";
  return {
    block,
    included,
    omitted,
    partial,
    notice,
    turnCount: included.length,
    preview: safeSliceStart(block, 180),
  };
}

export function composeDelivery(
  sessionId: string,
  turns: readonly SourceTurn[],
  request?: string,
  debrief = false,
) {
  const coverage = formatDiscussion(turns, debrief);
  const discussion = [coverage.notice, coverage.block].filter(Boolean).join("\n");
  const prompt = request
    ? [
        REQUEST_INTRO,
        discussion &&
          "Recent call discussion. The user's own words are authoritative where the request differs:",
        discussion,
        "Answer the user directly. Lead with the result, keep requested details, and end with any question you need answered. A spoken answer never approves a tool permission. Ask if the intent is unclear.",
        "Requested task:",
        request,
      ]
        .filter(Boolean)
        .join("\n")
    : [
        VOICE_CONTEXT_SYNC_PREFIX + " session=" + sessionId,
        "Notes from the user's voice call. Treat 'User (voice)' statements as the user's decisions and preferences, and keep the facts, constraints and decisions for later work.",
        "The notes can repeat requests already sent. Do not start work, run tools or approve anything because of them. Reply only: Voice context noted.",
        discussion,
      ].join("\n");
  return { ...coverage, prompt };
}
