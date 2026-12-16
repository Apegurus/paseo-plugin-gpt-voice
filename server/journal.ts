import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  CALL_KIND,
  RECORD_KIND,
  partSchema,
  callSchema,
  turnSchema,
  deliverySchema,
  type Turn,
  type CallInfo,
  type Delivery,
  type History,
  type Receipt,
} from "../shared/delivery";
import { isSeqRetired } from "./context";

export type Host = PluginHandlerContext["paseo"];
export type Handle = ReturnType<Host["agents"]["ref"]>;
const dataSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("turn"), turn: turnSchema }),
  z.object({ type: z.literal("delivery"), delivery: deliverySchema }),
  z.object({ type: z.literal("mark"), turnId: z.string(), pinned: z.boolean(), bookmarked: z.boolean() }),
]);
type Part = z.infer<typeof partSchema>;
const stale = "Call history is incomplete or changed. Reopen this conversation before sending.";

// Keep writes ordered even if the host acknowledges timeline appends out of order.
// A partially replaced record must never look like a safely retryable draft.
export class Journal {
  readonly turns = new Map<string, Turn>();
  readonly deliveries = new Map<string, Delivery>();
  revision = 0;
  failed = false;
  retired = false;
  readonly sending = new Set<string>();
  private sizes = new Map<string, number>();
  private tail = Promise.resolve();
  readonly handle: Handle;
  readonly call: CallInfo;
  readonly epoch: string;
  constructor(handle: Handle, call: CallInfo, epoch: string) {
    this.handle = handle;
    this.call = call;
    this.epoch = epoch;
  }
  static create(handle: Handle, sessionId: string, epoch: string) {
    return new Journal(
      handle,
      callSchema.parse({ agentId: handle.id, sessionId, started: new Date().toISOString() }),
      epoch,
    );
  }
  async flush() {
    await this.tail;
    if (this.failed) throw new Error("Recovery unavailable. Copy unsent text before leaving.");
    if (this.retired) throw new Error(stale);
  }
  private write(f: () => Promise<void>) {
    this.tail = this.tail
      .then(async () => {
        // A record with a lost row must not grow into one that loads as complete.
        if (!this.retired && !this.failed) await f();
      })
      .catch(() => {
        this.failed = true;
      });
    return this.tail;
  }
  saveCall() {
    const data = { ...this.call, revision: this.revision };
    return this.write(async () => {
      const result = await this.handle.timeline.append({
        type: "plugin",
        kind: CALL_KIND,
        version: 1,
        id: data.sessionId,
        data,
      });
      if (result.epoch !== this.epoch) this.retired = true;
      this.call.firstSeq ??= result.seq;
    });
  }
  private persist(key: string, record: z.infer<typeof dataSchema>) {
    const rev = ++this.revision;
    const sessionId = this.call.sessionId;
    // Base64 avoids JSON escaping and UTF-16 splits. Each row is well below 64 KiB.
    const chunks = Buffer.from(JSON.stringify(record))
      .toString("base64")
      .match(/.{1,48000}/g)!;
    return this.write(async () => {
      const count = Math.max(chunks.length, this.sizes.get(key) ?? 0);
      for (let index = 0; index < count; index++) {
        if (this.retired) return;
        // Tombstone superseded parts when an accepted operation loses its recovery text.
        const data = {
          key,
          sessionId,
          rev,
          index,
          count: index < chunks.length ? chunks.length : 0,
          chunk: chunks[index] ?? "",
          ...(key === "t1" && index === 0 && this.call.firstSeq
            ? { anchor: { seq: this.call.firstSeq, epoch: this.epoch } }
            : {}),
        };
        const result = await this.handle.timeline.append({
          type: "plugin",
          kind: RECORD_KIND,
          version: 1,
          id: sessionId + ":" + key + ":" + index,
          data,
        });
        if (result.epoch !== this.epoch) this.retired = true;
      }
      this.sizes.set(key, chunks.length);
    });
  }
  append(turn: Turn) {
    this.turns.set(turn.id, turn);
    return this.persist("t" + turn.seq, { type: "turn", turn });
  }
  save(op: Delivery) {
    this.deliveries.set(op.id, op);
    return this.persist(op.id, { type: "delivery", delivery: op });
  }
  mark(id: string, field: "pinned" | "bookmarked", value: boolean) {
    const turn = this.turns.get(id);
    if (!turn) throw new Error(stale);
    turn[field] = value;
    return this.persist("m" + turn.seq, {
      type: "mark",
      turnId: id,
      pinned: turn.pinned,
      bookmarked: turn.bookmarked,
    });
  }
  // Brainstorm turns are picked by hand, unless the notes include them.
  view(debrief = false, brainstorm = false) {
    const turns = new Map(
      [...this.turns].map(([id, t]) => [
        id,
        { ...t, offset: 0, manual: t.private && !(debrief && brainstorm), held: false, delegated: false },
      ]),
    );
    for (const op of this.deliveries.values()) {
      // A confirmed live handoff only consumes the compact live context budget.
      // Rebuild the debrief from the original eligible speech, even if an earlier
      // request shortened it. Never bypass discard, manual edits or failed sends.
      if (debrief && op.origin === "live" && op.status === "accepted" && !op.edited && !op.retryOf) continue;
      for (const id of op.omitted) {
        const t = turns.get(id);
        if (t) t.manual = true;
      }
      for (const span of op.included) {
        const t = turns.get(span.id);
        if (!t) continue;
        if (op.status === "accepted" || op.status === "discarded") {
          if (!op.edited || op.status === "discarded") t.offset = Math.max(t.offset, span.end);
          if (op.edited || span.end < span.total) t.manual = true;
        } else t.held = true;
      }
      // A reworded request has no exact source. Its label goes on the words behind it.
      if (op.origin === "live" && op.status === "accepted" && !op.edited && !op.source) {
        const asked = op.included.map((span) => turns.get(span.id)).findLast((t) => t?.role === "user");
        if (asked) asked.delegated = true;
      }
      const source = op.source && turns.get(op.source);
      if (source) {
        if (op.status === "accepted" || op.status === "discarded") {
          if (op.edited && op.status === "accepted") source.manual = true;
          else {
            source.delegated = op.status === "accepted";
            source.offset = source.text.length;
          }
        } else source.held = true;
      }
    }
    return [...turns.values()].sort((a, b) => a.seq - b.seq);
  }
  receipt(compact = false): Receipt {
    const turns = this.view();
    const operations = [...this.deliveries.values()].map((op) =>
      !this.call.ended && this.sending.has(op.id) && op.status === "held"
        ? { ...op, status: "submitting" as const, reason: "Preparing to send." }
        : op,
    );
    return {
      call: { ...this.call },
      revision: this.revision,
      total: this.turns.size,
      unavailable: this.failed || this.retired,
      hasUserSpeech: turns.some((t) => t.role === "user"),
      pending: turns.filter((t) => t.offset < t.text.length).length,
      drafts: operations.filter((o) => o.status === "held" || o.status === "rejected").length,
      uncertain: operations.filter(
        (o) => (o.status === "submitting" && !!this.call.ended) || o.status === "unknown",
      ).length,
      operations: compact
        ? operations.slice(-1).map(({ pendingText, request, ...summary }) => summary)
        : operations.map((o) => ({ ...o })),
    };
  }
  history(before?: number): History {
    const list = this.view().filter((t) => !before || t.seq < before);
    return { receipt: this.receipt(), turns: list.slice(-100), more: list.length > 100 };
  }
  // Projected plugin updates keep the sequence of their first occurrence.
  // Check only that row when mounting a fallback, never load the transcript.
  static async hasCall(handle: Handle, sessionId: string, anchor: NonNullable<Part["anchor"]>) {
    const page = await handle.timeline.refetch({
      direction: "before",
      cursor: { epoch: anchor.epoch, seq: anchor.seq + 1 },
      projection: "projected",
      limit: 1,
    });
    if (page.error || page.gap || page.staleCursor || page.epoch !== anchor.epoch) throw Error(stale);
    return page.entries.some(
      ({ item }) =>
        item.type === "plugin" &&
        item.pluginId === "gpt-voice" &&
        item.kind === CALL_KIND &&
        item.version === 1 &&
        item.id === sessionId,
    );
  }
  static async load(handle: Handle, sessionId: string) {
    let info: CallInfo | undefined;
    const parts = new Map<string, Part[]>();
    let page = await handle.timeline.refetch({ direction: "tail", projection: "projected", limit: 200 });
    const epoch = page.epoch;
    const retirements = [...(page.retirements ?? [])];
    let rev = 0;
    for (let i = 0; ; i++) {
      if (page.epoch !== epoch || page.gap || page.staleCursor || page.error) throw new Error(stale);
      for (const row of page.entries) {
        if (isSeqRetired(row.seqEnd, retirements)) continue;
        const item = row.item;
        if (item.type !== "plugin" || item.pluginId !== "gpt-voice" || item.version !== 1) continue;
        if (item.kind === CALL_KIND && item.id === sessionId) {
          info = callSchema.parse(item.data);
          info.firstSeq ??= row.seqStart;
        }
        if (item.kind !== RECORD_KIND || !item.id.startsWith(sessionId + ":")) continue;
        const part = partSchema.parse(item.data);
        if (part.sessionId !== sessionId || item.id !== sessionId + ":" + part.key + ":" + part.index)
          throw new Error(stale);
        if (!part.count) continue;
        rev = Math.max(rev, part.rev);
        const list = parts.get(part.key) ?? [];
        list.push(part);
        parts.set(part.key, list);
      }
      if (!page.hasOlder || (info?.firstSeq && page.entries.some((e) => e.seqStart <= info!.firstSeq!)))
        break;
      if (!page.startCursor || i >= 499) throw new Error(stale);
      page = await handle.timeline.refetch({
        direction: "before",
        cursor: page.startCursor,
        projection: "projected",
        limit: 200,
      });
      retirements.push(...(page.retirements ?? []));
    }
    if (!info && !parts.size) throw new Error(stale);
    if (info && (info.agentId !== handle.id || info.sessionId !== sessionId)) throw new Error(stale);
    const journal = info ? new Journal(handle, info, epoch) : Journal.create(handle, sessionId, epoch);
    if (!info || rev < (info.revision ?? 0)) journal.failed = true;
    journal.revision = rev;
    const records = [...parts.values()]
      .map((list) => {
        const head = list.reduce((a, b) => (a.rev > b.rev ? a : b));
        const current = list.filter((p) => p.rev === head.rev).sort((a, b) => a.index - b.index);
        if (
          current.length !== head.count ||
          current.some((p, i) => p.index !== i || p.count !== head.count)
        ) {
          journal.failed = true;
          return null;
        }
        journal.sizes.set(head.key, head.count);
        const data = dataSchema.parse(
          JSON.parse(Buffer.from(current.map((p) => p.chunk).join(""), "base64").toString()),
        );
        if (data.type === "delivery" && data.delivery.id !== head.key) throw new Error(stale);
        if (
          data.type === "turn" &&
          (head.key !== "t" + data.turn.seq || data.turn.id !== sessionId + ":" + data.turn.seq)
        )
          throw new Error(stale);
        return { data, rev: head.rev };
      })
      .filter((record) => record !== null)
      .sort((a, b) => a.rev - b.rev);
    for (const { data } of records) {
      if (data.type === "turn") {
        if (data.turn.sessionId !== sessionId) throw new Error(stale);
        journal.turns.set(data.turn.id, data.turn);
      }
      if (data.type === "delivery") {
        const op = data.delivery;
        if (op.status === "submitting") op.status = "unknown";
        journal.deliveries.set(op.id, op);
      }
    }
    for (const { data } of records) {
      if (data.type === "mark") {
        const t = journal.turns.get(data.turnId);
        if (t) {
          t.pinned = data.pinned;
          t.bookmarked = data.bookmarked;
        }
      }
    }
    // A replacement may have landed just before a crash. Never expose the previous draft twice.
    for (const d of journal.deliveries.values()) {
      const prior = d.retryOf ? journal.deliveries.get(d.retryOf) : undefined;
      if (prior && prior.status !== "accepted" && prior.status !== "discarded") {
        prior.status = "discarded";
        prior.reason = "Replaced by reviewed attempt " + d.id;
        prior.included = [];
        delete prior.source;
        delete prior.pendingText;
        delete prior.request;
      }
      for (const r of d.included) if (journal.turns.get(r.id)?.text.length !== r.total) journal.failed = true;
      if (d.source && !journal.turns.has(d.source)) journal.failed = true;
    }
    if (!journal.call.ended) journal.call.interrupted = true;
    return journal;
  }
}

export function messageId(sync = false) {
  return (sync ? "voice-sync-" : "voice-") + randomUUID();
}
