import type { Delivery, Preview, ReviewInput } from "../shared/delivery";
import { composeDelivery } from "./context";
import { Journal, messageId } from "./journal";

type Mode = Delivery["mode"];
type Guard = () => Promise<boolean>;
const changed = "The call changed. Refresh and review the current selection.";
type Candidate = { delivery: Delivery; text: string };
export const HELD_REASON = "Review before sending.";
const pending = (d: Delivery) => ["unknown", "rejected", "held"].includes(d.status);
export function createCandidate(
  j: Journal,
  mode: Mode,
  request?: string,
  ids?: string[],
  automatic?: "debrief" | "debrief-with-brainstorm" | { userSeq: number },
): Candidate {
  const debrief = typeof automatic === "string";
  // A spoken preamble may have finalized after the user turn. Only include
  // context up to that user turn, and still require an exact eligible source.
  const end = typeof automatic === "object" ? automatic.userSeq : j.turns.size;
  const available = j
    .view(debrief, automatic === "debrief-with-brainstorm")
    .filter((t) => t.seq <= end && !t.held && t.offset < t.text.length);
  const selected = available.filter((t) => (ids ? ids.includes(t.id) : !t.manual));
  if (ids && new Set(ids).size !== selected.length) throw new Error(changed);
  const latest = selected.at(-1);
  // Only the adjacent, exact instruction can stand in for this single turn.
  const source =
    request && latest?.role === "user" && latest.seq === end && latest.offset === 0 && latest.text === request
      ? latest.id
      : undefined;
  const formatted = composeDelivery(
    j.call.sessionId,
    selected.filter((t) => t.id !== source),
    request,
    debrief,
  );
  return {
    text: formatted.prompt,
    delivery: {
      id: messageId(!request),
      at: new Date().toISOString(),
      purpose: request ? "request" : "sync",
      origin: debrief ? "debrief" : automatic ? "live" : undefined,
      status: "held",
      execution: "unknown",
      preview: formatted.preview,
      request,
      source,
      mode,
      included: formatted.included,
      omitted: formatted.omitted,
      partial: formatted.partial,
      reason: HELD_REASON,
      pendingText: formatted.prompt,
    },
  };
}

function accept(op: Delivery) {
  op.status = "accepted";
  op.reason = "Accepted by Paseo.";
  delete op.pendingText;
  delete op.request;
}

// Records how a send ended. The call card was written at hang-up, so notes
// that Paseo accepts later correct it. An edited retry is the user's own
// text, not the call's notes.
async function record(j: Journal, op: Delivery) {
  await j.save(op);
  if (op.status !== "accepted" || op.origin !== "debrief" || op.edited || !j.call.syncHeld) return;
  j.call.synced = op.included.length;
  j.call.syncHeld = false;
  await j.saveCall();
}

export async function reconcile(j: Journal, op: Delivery) {
  if (op.status !== "unknown") return;
  const q = await j.handle.queue?.list().catch(() => null);
  if (q?.items.some((i) => i.id === op.id)) {
    accept(op);
    op.execution = "queued";
  } else {
    let page = await j.handle.timeline.refetch({ direction: "tail", projection: "projected", limit: 150 });
    for (let i = 0; ; i++) {
      if (page.epoch !== j.epoch || page.gap || page.staleCursor || page.error) throw new Error(changed);
      if (
        page.entries.some(
          (row) =>
            !("rejected" in row && row.rejected) &&
            row.item.type === "user_message" &&
            (row.item.clientMessageId === op.id || row.item.messageId === op.id),
        )
      ) {
        accept(op);
        break;
      }
      if (!page.hasOlder || !page.startCursor || i >= 30) break;
      page = await j.handle.timeline.refetch({
        direction: "before",
        cursor: page.startCursor,
        projection: "projected",
        limit: 150,
      });
    }
  }
  await record(j, op);
}

// There is just one submission boundary. Guard again after every asynchronous preflight.
export async function dispatch(
  j: Journal,
  { delivery: op, text }: Candidate,
  allowed: Guard,
  after?: Promise<void>,
) {
  if (op.status !== "held" || j.sending.has(op.id)) return;
  j.sending.add(op.id);
  try {
    // Reserve queued speech immediately, even while a prior host acknowledgement is outstanding.
    if (after) await after;
    await submit(j, op, text, allowed);
  } finally {
    j.sending.delete(op.id);
  }
}
async function submit(j: Journal, op: Delivery, text: string, allowed: Guard) {
  if (text.length > 40000) {
    op.reason = "Request too long. Edit before sending.";
    await j.save(op);
    return;
  }
  try {
    await j.flush();
    const before = await j.handle.timeline.refetch({ direction: "tail", projection: "projected", limit: 5 });
    if (
      before.epoch !== j.epoch ||
      before.error ||
      before.gap ||
      before.agent?.archivedAt ||
      !(await allowed())
    )
      return;
    if (j.retired || j.failed || op.status !== "held") return;
    op.status = "submitting";
    op.reason = "Waiting for Paseo.";
    await j.save(op);
    await j.flush();
    if (!(await allowed()) || j.retired || j.failed) {
      op.status = "held";
      op.reason = "Stopped before submission.";
      await j.save(op);
      return;
    }
  } catch {
    op.status = "held";
    op.reason = "Preflight failed. Review before sending.";
    await j.save(op);
    return;
  }
  const send = () => j.handle.send(text, { messageId: op.id, activeTurnBehavior: op.mode });
  try {
    try {
      await send();
    } catch (e) {
      // Only a proven capability rejection can switch delivery mode.
      if (op.mode !== "steer" || !unsupported(e)) throw e;
      op.mode = "queue";
      await j.save(op);
      const ready = await j
        .flush()
        .then(allowed)
        .catch(() => false);
      if (!ready || j.failed || j.retired) {
        op.status = "held";
        op.reason = "Steer declined. Review to queue.";
        await j.save(op);
        return;
      }
      await send();
    }
    accept(op);
  } catch (e) {
    if (unsupported(e) || (e instanceof Error && e.message === "sendAgentMessage rejected")) {
      op.status = "rejected";
      op.reason = "Paseo rejected the request. Review to retry.";
    } else {
      op.status = "unknown";
      op.reason = "Delivery uncertain. Check Paseo before retrying.";
    }
  }
  await record(j, op);
  if (op.status === "unknown") await reconcile(j, op).catch(() => {});
}
function unsupported(err: unknown) {
  return (
    err instanceof Error &&
    /^(Update the Paseo host to steer a running turn(?: from an agent\. Leave the behavior out to queue the message, or use interrupt\.)?|Steering is not supported\.?$)/i.test(
      err.message,
    )
  );
}

type PendingPreview = {
  agentId: string;
  epoch: string;
  candidate: Candidate;
  callId: string;
  revision: number;
  expires: number;
};
export class Reviews {
  private previews = new Map<string, PendingPreview>();
  private busy = new Set<string>();
  async run(input: ReviewInput, load: () => Promise<Journal>, allowed: Guard) {
    if (this.busy.has(input.sessionId)) throw new Error("Review already in progress.");
    this.busy.add(input.sessionId);
    try {
      const j = await load();
      await j.flush();
      const a = input.action;
      if (a.type === "send" && j.deliveries.has(a.previewId)) return { receipt: j.receipt() };
      const sending = a.type === "send" ? this.previews.get(a.previewId) : undefined;
      const frozen = sending?.candidate.delivery;
      // Only a new, standalone, queued instruction has no changing source dependencies.
      const independent =
        frozen?.purpose === "request" &&
        frozen.mode === "queue" &&
        !frozen.source &&
        !frozen.retryOf &&
        !frozen.included.length &&
        !frozen.omitted.length;
      if (!independent && input.revision !== j.revision) throw new Error(changed);
      let preview: Preview | undefined;
      if (a.type === "mark") await j.mark(a.turnId, a.field, a.value);
      if (a.type === "reconcile") {
        const op = j.deliveries.get(a.deliveryId);
        if (!op) throw new Error(changed);
        await reconcile(j, op);
        if (op.status === "unknown") {
          op.checked = true;
          await j.save(op);
        }
      }
      if (a.type === "discard") {
        if (a.deliveryId) {
          const op = j.deliveries.get(a.deliveryId);
          if (!op || j.sending.has(op.id) || !pending(op)) throw new Error(changed);
          if (op.status === "unknown")
            throw new Error("Check Paseo. An uncertain request cannot be revoked.");
          op.status = "discarded";
          op.reason = "Discarded before submission.";
          if (op.purpose === "request") {
            // Only the instruction is discarded. Defer attached context for manual selection.
            op.omitted = [...new Set([...op.omitted, ...op.included.map((r) => r.id)])];
            op.included = [];
            op.partial = 0;
            op.preview = "";
            op.reason = "Instruction discarded. Attached discussion remains available for review.";
          }
          delete op.pendingText;
          delete op.request;
          await j.save(op);
        } else {
          const selected = j.view().filter((t) => a.ids.includes(t.id) && !t.held);
          if (selected.length !== a.ids.length) throw new Error(changed);
          const op = createCandidate(j, "queue", undefined, []).delivery;
          op.included = selected.map((t) => ({
            id: t.id,
            start: t.offset,
            end: t.text.length,
            total: t.text.length,
          }));
          op.status = "discarded";
          op.reason = "Excluded from delivery.";
          delete op.pendingText;
          await j.save(op);
        }
      }
      if (a.type === "preview") {
        const prev = a.retryOf ? j.deliveries.get(a.retryOf) : undefined;
        if (a.retryOf && (!prev || j.sending.has(prev.id) || !pending(prev) || !prev.pendingText))
          throw new Error(changed);
        if (!prev && !a.ids.length && !a.request?.trim()) throw new Error("Choose notes or write a request.");
        const candidate = prev
          ? {
              text: prev.pendingText!,
              delivery: {
                ...prev,
                id: messageId(prev.purpose === "sync"),
                checked: false,
                at: new Date().toISOString(),
                retryOf: prev.id,
                status: "held" as const,
              },
            }
          : createCandidate(
              j,
              a.request?.trim() ? (a.mode ?? "queue") : "queue",
              a.request?.trim() || undefined,
              a.ids,
            );
        const op = candidate.delivery;
        if (!prev && !op.request && !op.included.length) throw new Error("No eligible notes.");
        const now = Date.now();
        for (const [id, p] of this.previews)
          if (p.expires < now || p.callId === input.sessionId) this.previews.delete(id);
        if (this.previews.size >= 20) this.previews.delete(this.previews.keys().next().value!);
        this.previews.set(op.id, {
          candidate,
          agentId: j.handle.id,
          epoch: j.epoch,
          revision: j.revision,
          expires: now + 600000,
          callId: input.sessionId,
        });
        preview = {
          id: op.id,
          text: candidate.text,
          included: op.included.length,
          omitted: op.omitted.length,
          partial: op.partial,
          mode: op.mode,
          purpose: op.purpose,
          risk: prev?.status === "unknown",
        };
      }
      if (a.type === "send") {
        const p = this.previews.get(a.previewId);
        if (
          !p ||
          p.callId !== input.sessionId ||
          p.agentId !== j.handle.id ||
          p.epoch !== j.epoch ||
          p.expires < Date.now() ||
          (!independent && p.revision !== j.revision)
        )
          throw new Error(changed);
        const op = p.candidate.delivery;
        const prior = op.retryOf ? j.deliveries.get(op.retryOf) : undefined;
        if (prior?.status === "unknown") {
          if (!a.acceptRisk) throw new Error("This could repeat work. Confirm the risk first.");
          if (!prior.checked) throw new Error("Check Paseo first.");
          await reconcile(j, prior);
        }
        if (op.retryOf && (!prior || !pending(prior) || j.sending.has(prior.id))) throw new Error(changed);
        const checkedRevision = j.revision;
        if (!(await allowed())) throw new Error("Cannot send in this mode or call.");
        if ((!independent && j.revision !== checkedRevision) || (prior && j.sending.has(prior.id)))
          throw new Error(changed);
        this.previews.delete(op.id);
        if (prior?.status === "accepted") throw new Error(changed);
        if (prior) {
          prior.status = "discarded";
          prior.reason = "Replaced by reviewed attempt " + op.id;
          prior.included = [];
          delete prior.source;
          delete prior.pendingText;
          delete prior.request;
        }
        if (a.text !== p.candidate.text) {
          op.edited = true;
          op.preview = Array.from(a.text).slice(0, 160).join("");
          op.pendingText = a.text;
          op.request = op.purpose === "request" ? a.text : undefined;
        }
        // Persist the replacement first. On interrupted writes two held records are safer than none.
        await j.save(op);
        await j.flush();
        if (prior) await j.save(prior);
        await dispatch(j, { delivery: op, text: a.text }, allowed);
      }
      await j.flush();
      return { receipt: j.receipt(), preview };
    } finally {
      this.busy.delete(input.sessionId);
    }
  }
}
