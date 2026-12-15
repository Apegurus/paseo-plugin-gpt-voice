import type { VoiceSessionSnapshot } from "../shared/contracts";
import { fact } from "./activity";
import type { VoiceTransportSession } from "./gpt-live";

export type SpokenReply = { text: string; reviewId?: string; agentTurn?: string };

// Source labels and delivery guidance travel separately. The speakable
// payload stays the exact redacted answer, including its last words.
export function deliverReply(transport: VoiceTransportSession, id: string, reply: SpokenReply) {
  if (reply.agentTurn) {
    transport.sendDelegationContext(id, "commentary", "The next answer comes from the agent, not from you.");
  }
  transport.sendDelegationContext(id, "speakable", reply.text);
}

// An answer or a permission alert waits for a pause, but never longer than this.
export const MAX_HOLD_MS = 7000;

// One clock per call. Media activity and unfinished captions both interrupt
// the pause. Repeated host snapshots must never push a quiet deadline out.
export class Speech {
  active?: boolean;
  // Playback is blocked. The ceiling on waiting does not run meanwhile.
  muted = false;
  private timer?: ReturnType<typeof setTimeout>;
  private held?: { since: number; timer: ReturnType<typeof setTimeout> };
  private captionTimers = new Map<"user" | "assistant", ReturnType<typeof setTimeout>>();
  private quietAfter = 0;
  private lastProgress?: number;
  private seen = new Set<string>();
  private notice?: { message: string; important: boolean };
  // A call-level reply has no delegation ID.
  readonly replies = new Map<string | null, SpokenReply>();

  // `settleMs` is how long it must stay quiet after an answer or alert
  // arrives before it is spoken.
  private readonly settleMs: number;
  constructor(settleMs = 0) {
    this.settleMs = settleMs;
  }

  private unschedule() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  signal(active: boolean | undefined) {
    if (active === this.active) return;
    if (this.active) this.quietAfter = Math.max(this.quietAfter, Date.now() + 1300);
    this.active = active;
    this.unschedule();
  }
  get captionPending() {
    return this.captionTimers.size > 0;
  }
  // Start one deadline for whatever is waiting to be said. Continuous speech
  // or a missing end-of-speech signal can delay it, never swallow it.
  hold(waiting: boolean, wake: () => void) {
    if (!waiting) {
      clearTimeout(this.held?.timer);
      this.held = undefined;
    } else if (!this.held) {
      // The last speech heard can be older than what is being said right now,
      // so the quiet period is counted again from this arrival.
      this.quietAfter = Math.max(this.quietAfter, Date.now() + this.settleMs);
      this.unschedule();
      this.held = { since: Date.now(), timer: setTimeout(wake, MAX_HOLD_MS) };
    }
  }
  // Without an audio signal nothing shows whether anyone is talking, so what
  // arrived simply waits out the quiet period once.
  private get settleLeft() {
    return this.held ? this.held.since + this.settleMs - Date.now() : 0;
  }
  get settled() {
    return this.settleLeft <= 0;
  }
  recheck(wake: () => void) {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      wake();
    }, this.settleLeft);
  }
  get waited() {
    return this.held ? Date.now() - this.held.since : 0;
  }
  get overdue() {
    return !!this.held && Date.now() - this.held.since >= MAX_HOLD_MS - 50;
  }
  caption(role: "user" | "assistant", wake: () => void, text?: string) {
    this.unschedule();
    clearTimeout(this.captionTimers.get(role));
    this.captionTimers.delete(role);
    // Expire only this speaker's hold. The incomplete transcript still
    // belongs to the journal and must retain its privacy restrictions.
    if (text === undefined) {
      this.captionTimers.set(
        role,
        setTimeout(() => {
          this.captionTimers.delete(role);
          if (!this.captionPending) wake();
        }, 8000),
      );
      return;
    }
    // Give a hesitation or unfinished clause more room than a sentence.
    const unfinished = /(?:[,，…]|\.\.\.|\b(?:um|uh|este|eh|pero|porque|and|but))\s*$/iu.test(text);
    // A late caption from the other speaker must not shorten that pause.
    this.quietAfter = Math.max(this.quietAfter, Date.now() + (unfinished ? 2400 : 1300));
  }
  clearProgress(newTurn = false) {
    this.notice = undefined;
    if (newTurn) this.seen.clear();
  }
  interrupt() {
    this.unschedule();
    this.clearProgress();
    // Interrupt stops current playback. An answer still waiting for its
    // first opportunity to speak belongs to a different response.
    this.quietAfter = Math.max(this.quietAfter, Date.now() + 1300);
  }
  close() {
    this.interrupt();
    this.hold(false, () => {});
    for (const timer of this.captionTimers.values()) clearTimeout(timer);
    this.captionTimers.clear();
    this.replies.clear();
  }
  progress(message: string, important: boolean, level: VoiceSessionSnapshot["updates"]) {
    if (this.active === undefined || level === "on-demand" || (!important && level === "important")) return;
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
  get queued() {
    return !!this.notice || this.replies.size > 0;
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
  schedule(emit: () => void) {
    if (this.timer !== undefined || this.active !== false) return;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        emit();
      },
      Math.max(450, this.quietAfter - Date.now()),
    );
  }
  emitted() {
    this.unschedule();
    this.quietAfter = Date.now() + 1800;
    this.clearProgress();
  }
}
