import { appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Temporary diagnosis of when the plugin believes the user is talking. It
// records signal names and timings only, never words, and is removed once the
// cause of an answer being spoken over the user is confirmed.
export const SIGNALS_FILE = join(homedir(), ".paseo", "gpt-voice-signals.jsonl");
const MAX_LINES = 6000;

export type BrowserSignals = {
  events: Record<string, number>;
  mic: boolean;
  output: boolean;
  speechEvents: boolean;
};

export class Signals {
  browser?: BrowserSignals;
  private readonly call: string;
  private readonly sideband: Record<string, number> = {};
  private lines = 0;
  private changes = 0;
  private answeredAt?: number;
  private wordsAt?: number;
  private speakingAt?: number;

  constructor(call: string) {
    this.call = call;
  }
  private write(event: string, data: Record<string, unknown> = {}) {
    if (process.env.NODE_TEST_CONTEXT || this.lines++ >= MAX_LINES) return;
    const line = JSON.stringify({ at: new Date().toISOString(), call: this.call, event, ...data });
    void appendFile(SIGNALS_FILE, line + "\n", { mode: 0o600 }).catch(() => {});
  }
  // Every message type the service sends on the server connection.
  received(type: string) {
    if (!/^[\w.]{1,48}$/.test(type)) return;
    if (this.sideband[type] === undefined && Object.keys(this.sideband).length >= 40) return;
    this.sideband[type] = (this.sideband[type] ?? 0) + 1;
  }
  speaking(value: boolean | null) {
    if (value) this.speakingAt = Date.now();
    // A flickering level must not use up the room for answers and words.
    if (this.changes++ < 2000) this.write("speaking", { value });
  }
  // The service recognised words from the user.
  words(first: boolean) {
    const now = Date.now();
    if (first) this.write("user-words-start");
    if (this.answeredAt !== undefined) {
      this.write("user-words-after-answer", { afterMs: now - this.answeredAt });
      this.answeredAt = undefined;
    }
    this.wordsAt = now;
  }
  turn(role: "user" | "assistant", chars: number) {
    this.write("turn", { role, chars });
  }
  answer(path: "quiet" | "unknown" | "overdue", active: boolean | undefined, waitedMs: number) {
    const now = Date.now();
    this.answeredAt = now;
    this.write("answer", {
      path,
      active: active ?? null,
      waitedMs,
      sinceUserWordsMs: this.wordsAt === undefined ? null : now - this.wordsAt,
      sinceSpeakingMs: this.speakingAt === undefined ? null : now - this.speakingAt,
    });
  }
  close() {
    this.write("call-end", { sideband: this.sideband, browser: this.browser ?? null });
  }
}
