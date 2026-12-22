import type { VoiceSessionSnapshot } from "../shared/contracts";
import { fact } from "./activity";
import type { VoiceTransportSession } from "./gpt-live";

export type SpokenReply = { text: string; reviewId?: string; agentTurn?: string };

// The text already names its source: "Agent:" for the agent's words, "Paseo:"
// for a notice from the plugin.
export function deliverReply(transport: VoiceTransportSession, id: string, reply: SpokenReply) {
  transport.sendDelegationContext(id, "speakable", reply.text);
}

// The service reports the user's words about this long after they are said.
const HEARD_LATE_MS = 2000;

// One rule for everything Voice is asked to say: it waits for a pause in which
// nobody has spoken. The quiet is counted from the latest of three moments:
// the user's last recognised word, Voice's last word and the arrival of what
// is waiting. The user's words reach the plugin about two seconds late, and
// Voice's own words arrive as it says them, so Voice's count as if heard that
// much later too. Once Voice stops, the user then has the same pause to start
// talking as they have between their own words.
export class Speech {
  // The browser cannot play audio. Nothing is handed over meanwhile.
  muted = false;
  private timer?: ReturnType<typeof setTimeout>;
  private heardAt = 0;
  private voicedAt = -Infinity;
  private since?: number;
  private urgent: readonly string[] = [];
  private lastProgress?: number;
  private seen = new Set<string>();
  private notice?: { message: string; important: boolean };
  // Answers and notices waiting to be said, by hand-off.
  readonly replies = new Map<string, SpokenReply>();

  private readonly quietMs: number;
  private readonly lateMs: number;
  constructor(quietMs = 0) {
    this.quietMs = quietMs;
    // Without a pause there is no time to keep free for the user.
    this.lateMs = quietMs ? HEARD_LATE_MS : 0;
  }

  // The user said a word, or took the floor with Interrupt.
  heard() {
    this.heardAt = Date.now();
  }
  // Voice said a word, ended its turn or handed a request over. A hand-off
  // starts Voice's turn: its acknowledgement follows.
  voiced() {
    this.voicedAt = Date.now();
  }
  // Milliseconds since the user last took the floor, with a word or with Interrupt.
  get quiet() {
    return this.heardAt ? Date.now() - this.heardAt : undefined;
  }
  // Milliseconds since Voice last held the floor.
  get voiceQuiet() {
    return this.voicedAt > -Infinity ? Date.now() - this.voicedAt : undefined;
  }
  // Calls `say` once it has been quiet long enough. `urgent` names the
  // answers, alerts and review notices waiting. Each new one starts the count
  // again, so none is said sooner than a full pause after it arrived. A spoken
  // update that replaces one still waiting takes its place and keeps its count.
  wait(waiting: boolean, urgent: readonly string[], say: () => void) {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.muted || !waiting) {
      this.since = undefined;
      this.urgent = [];
      return;
    }
    if (this.since === undefined || urgent.some((id) => !this.urgent.includes(id))) this.since = Date.now();
    this.urgent = urgent;
    const left = Math.max(this.since, this.heardAt, this.voicedAt + this.lateMs) + this.quietMs - Date.now();
    if (left > 0) {
      this.timer = setTimeout(() => this.wait(true, urgent, say), left);
      return;
    }
    this.since = undefined;
    this.urgent = [];
    say();
  }
  clearProgress(newTurn = false) {
    this.notice = undefined;
    if (newTurn) this.seen.clear();
  }
  interrupt() {
    this.clearProgress();
    this.heard();
  }
  close() {
    this.wait(false, [], () => {});
    this.clearProgress();
    this.replies.clear();
  }
  progress(message: string, important: boolean, level: VoiceSessionSnapshot["updates"]) {
    if (level === "on-demand" || (!important && level === "important")) return;
    if (!important && level !== "detailed") {
      // Raw command starts, reads and repeated invocations are not milestones.
      if (
        /^(?:Read ·|Command |Tool |Investigation |Search |Web search |Fetch |Edit ·|Tests in progress)/.test(
          message,
        )
      )
        return;
    }
    if (this.seen.has(message) || (this.notice?.important && !important)) return;
    this.notice = { message, important };
  }
  get noticed() {
    return !!this.notice;
  }
  takeProgress(level: VoiceSessionSnapshot["updates"], concise: boolean) {
    const notice = this.notice;
    this.notice = undefined;
    if (!notice || this.seen.has(notice.message)) return;
    const now = Date.now();
    const interval = level === "detailed" ? 6000 : 15000;
    if (!notice.important && this.lastProgress !== undefined && now - this.lastProgress < interval) return;
    this.seen.add(notice.message);
    this.lastProgress = now;
    return fact(notice.message, concise ? 75 : 165);
  }
}
