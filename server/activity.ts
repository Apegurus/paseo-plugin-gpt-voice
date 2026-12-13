import type { Question } from "./routing";
import type { ActivityState, Approval } from "../shared/activity";
import type { Handle } from "./journal";
import { scrubVoiceText } from "./context";

type Page = Awaited<ReturnType<Handle["timeline"]["refetch"]>>;
type Item = Page["entries"][number]["item"];
type Request = NonNullable<Handle["pendingPermissions"]>[number];
function publicText(text: string) {
  return scrubVoiceText(
    text
      .replace(/```[\s\S]*?(?:```|$)/g, "[code]")
      .replace(/\s+/g, " ")
      .trim(),
  );
}
export function fact(text: string, max = 180) {
  return Array.from(publicText(text)).slice(0, max).join("");
}
function fileName(path: string, root?: string | null) {
  let name = path.replaceAll("\\", "/");
  const base = root?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (base && !/^[a-z]:$/i.test(base) && name.startsWith(base + "/")) name = name.slice(base.length + 1);
  if (name.startsWith("/") || /(^|\/)\.\.?(\/|$)|^\w:/.test(name)) return "a file";
  return /^[\p{L}\d._/\- ]{1,100}$/u.test(name) &&
    !/(?:secret|token|key(?!board)|password|credential|\.env|\.pem|id_rsa|id_ed25519)/i.test(name)
    ? fact(name, 100)
    : "a file";
}
export function approval(
  request: Pick<Request, "id" | "name"> & Partial<Pick<Request, "kind" | "detail" | "title">>,
): Approval {
  const type = request.detail?.type ?? request.kind;
  const effect =
    type === "shell"
      ? "Run a command"
      : type === "edit" || type === "write"
        ? "Change a file"
        : type === "read"
          ? "Read a file"
          : type === "plan"
            ? "Review a plan"
            : type === "mode"
              ? "Change permission mode"
              : type === "question"
                ? "Answer a question"
                : "Review the action";
  const name = request.title || request.name || "Paseo request";
  return {
    id: request.id,
    title: /^[\p{L}\d _.-]{1,60}$/u.test(name) ? fact(name, 60) : "Paseo request",
    effect,
  };
}
const empty = (): ActivityState => ({
  step: "No step confirmed yet",
  changes: [],
  done: [],
  gap: false,
  blocked: false,
  watching: false,
  ready: false,
});
export class Activity {
  private readonly root?: string | null;
  constructor(root?: string | null) {
    this.root = root;
  }
  state = empty();
  private stream?: { id?: string | null; text: string };
  private retryKey?: string;
  private handoff = false;
  private fired = false;
  private unattributed = false;
  gap(unattributed = false) {
    this.unattributed ||= unattributed;
    this.state.gap = true;
    this.state.ready = false;
  }
  restored(complete: boolean) {
    this.state.gap = this.unattributed || !complete;
    if (this.state.gap) this.state.ready = false;
  }
  private failures = new Set<string>();
  private seen = new Set<string>();
  start(id: string, started?: string | null) {
    if (id === this.state.id) return false;
    this.state = { ...empty(), queue: this.state.queue, id, started: started || undefined };
    this.stream = undefined;
    this.handoff = false;
    this.unattributed = false;
    this.fired = false;
    this.failures.clear();
    this.seen.clear();
    this.retryKey = undefined;
    return true;
  }
  watch(on: boolean) {
    const s = this.state;
    s.watching = !!(on && s.id && !s.outcome && !this.fired);
  }
  private record(text: string, done = false) {
    const s = this.state;
    s.step = text;
    s.lastAt = new Date().toISOString();
    if (done && !s.done.includes(text)) s.done = [...s.done.slice(-5), text];
    return text;
  }
  observe(item: Item, turnId?: string | null, source?: number): string | undefined {
    const s = this.state;
    if (!["tool_call", "assistant_message", "todo", "error"].includes(item.type)) return;
    if (!turnId || !s.id) {
      this.gap(true);
      return;
    }
    if (s.id !== turnId || s.outcome) return;
    if (source !== undefined) s.source = source;
    if (source !== undefined || item.type !== "assistant_message") this.stream = undefined;
    if (item.type === "assistant_message") {
      let text = item.text;
      if (source === undefined) {
        // Live rows are deltas. Only show a coherent, bounded snippet.
        const prev = this.stream;
        if (prev && prev.id === item.messageId && !text.startsWith(prev.text)) text = prev.text + text;
        this.stream = { id: item.messageId, text: text.slice(0, 2048) };
        if (text.length > 2048 || !/[.!?]\s*$/.test(text)) return;
      }
      const reply = fact(text, 300);
      if (!reply || reply === s.reply) return;
      s.reply = reply;
      if (/\b(?:propos\w*|plan|approach|solution|i(?:'ll| will))\b/i.test(reply)) s.proposal = reply;
      return;
    }
    if (item.type === "todo") {
      for (const task of item.items.filter((t) => t.completed || t.status === "completed"))
        this.record(fact(task.text, 100), true);
      const active = item.items.find((t) => t.status === "in_progress");
      if (active) return this.record(fact(active.activeForm || active.text, 120));
      return s.done.at(-1);
    }
    if (item.type === "error") {
      s.error = fact(item.message.split("\n")[0]);
      s.blocked = true;
      this.failures.add("agent");
      return this.record("Agent reported an error");
    }
    if (item.type !== "tool_call") return;
    const d = item.detail;
    if (!d || !["edit", "write", "read", "search", "shell", "plan", "fetch", "sub_agent"].includes(d.type))
      return;
    const key = item.callId + ":" + item.status;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const completed = item.status === "completed";
    const testing =
      d.type === "shell" && /(?:^|\s)(?:test|pytest|vitest|jest|typecheck)(?:\s|$)/.test(d.command);
    const file =
      d.type === "read" || d.type === "edit" || d.type === "write" ? fileName(d.filePath, this.root) : "";
    const kind =
      d.type === "shell"
        ? testing
          ? "Tests"
          : "Command"
        : d.type === "read"
          ? "Read"
          : d.type === "write" || d.type === "edit"
            ? "Edit"
            : d.type === "plan"
              ? "Plan"
              : "Investigation";
    // Only an identical shell command or the same structured file action evidences a retry.
    const identity =
      d.type === "shell" ? "shell:" + d.command : "filePath" in d ? d.type + ":" + d.filePath : item.callId;
    const label = kind + (file ? " · " + file : "");
    if (
      item.status === "failed" ||
      (d.type === "shell" && typeof d.exitCode === "number" && d.exitCode !== 0)
    ) {
      this.failures.add(identity);
      this.retryKey = identity;
      s.retry = undefined;
      const error =
        typeof item.error === "string"
          ? fact(item.error.split("\n")[0], 140)
          : d.type === "shell" && typeof d.exitCode === "number"
            ? "Exit code " + d.exitCode
            : "No public error detail";
      s.error = label + " failed. " + error;
      s.blocked = true;
      return this.record(label + " failed");
    }
    if (item.status === "canceled") return this.record(label + " canceled");
    if (item.status === "running" && this.retryKey === identity) {
      s.retry = label + " retried. No reason confirmed.";
      return this.record(s.retry);
    }
    if (completed) {
      this.failures.delete(identity);
      s.blocked = !!this.failures.size;
      if ((d.type === "write" || d.type === "edit") && !s.changes.includes(file))
        s.changes = [...s.changes.slice(-19), file];
    }
    return this.record(label + (completed ? " completed" : " in progress"), completed);
  }
  end(id: string, outcome: string, finalReply?: string) {
    const s = this.state;
    if (s.id !== id || s.outcome) return false;
    this.stream = undefined;
    // Only the final projected reply can confirm a handoff, never the
    // clipped display label, an interim message or a code example.
    this.handoff =
      !!finalReply &&
      /(?:^|[.!]\s+)(?:(?:(?:the |this )?(?:change|patch|work|build|candidate|implementation|pr)|it|this) is |it['’]s )?ready for (?:your )?review[.!]?$/i.test(
        publicText(finalReply),
      );
    s.outcome = outcome === "completed" ? "completed" : outcome === "canceled" ? "canceled" : "failed";
    if (s.outcome !== "completed") s.watching = false;
    if (s.outcome === "failed") s.blocked = true;
    this.record("Turn " + s.outcome);
    return true;
  }
  readiness(permissions: number) {
    const s = this.state;
    s.ready = !!(s.outcome === "completed" && this.handoff && !s.gap && !s.blocked && !permissions);
    return s.watching && s.ready && !this.fired;
  }
  announced() {
    this.state.watching = false;
    this.fired = true;
  }
  answer(kind: Question, permissions: number, running: boolean) {
    const s = this.state;
    const fallback = "Open the bound conversation or review an explicit lookup.";
    const step =
      s.step +
      (s.lastAt ? ". Last observed " + s.lastAt : "") +
      (s.started && running
        ? ". Elapsed " + Math.max(0, Math.floor((Date.now() - Date.parse(s.started)) / 1000)) + " seconds"
        : "") +
      (s.gap ? ". Evidence incomplete." : "");
    if (kind === "watch")
      return s.watching
        ? "Watching this turn until the call ends."
        : s.ready
          ? "Ready for review."
          : "No confirmed active turn to watch.";
    if (kind === "files")
      return (
        (s.changes.length
          ? "Confirmed changes include " + s.changes.join(", ")
          : "No file changes confirmed.") +
        " Reason unverified. " +
        (s.reply ? "The agent reported " + s.reply : fallback)
      );
    if (kind === "error")
      return (s.error ?? "No confirmed error. " + fallback) + " " + (s.retry ?? "No retry confirmed.");
    if (kind === "proposal")
      return (
        (s.proposal ?? "No public proposal available. " + fallback) +
        (running ? " Work is still active." : " No pause confirmed.")
      );
    if (kind === "recap")
      return (
        "Confirmed steps include " +
        (s.done.join(", ") || "none yet") +
        ". " +
        step +
        ". " +
        permissions +
        " pending approvals. " +
        (s.blocked ? s.error || "Blocked." : "No confirmed blocker.")
      );
    return step + ". " + (s.ready ? "Ready for review." : s.id ? "" : fallback);
  }
}
