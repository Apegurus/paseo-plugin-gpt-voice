import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

export const CALL_KIND = "voice-call";
export const RECORD_KIND = "voice-record";
const anchorSchema = z.object({ seq: z.number().int().positive(), epoch: z.string().min(1) });
export const partSchema = z.object({
  anchor: anchorSchema.optional(),
  sessionId: z.string(),
  key: z.string(),
  rev: z.number().int().positive(),
  index: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  chunk: z.string(),
});
export const callSchema = z.object({
  sessionId: z.string(),
  agentId: z.string(),
  started: z.string(),
  ended: z.string().optional(),
  syncHeld: z.boolean().optional(),
  // Turns in the end-of-call notes that Paseo accepted.
  synced: z.number().int().optional(),
  firstSeq: z.number().optional(),
  revision: z.number().optional(),
  interrupted: z.boolean().default(false),
  incomplete: z.boolean().default(false),
  work: z.enum(["active", "idle", "unknown"]).default("unknown"),
});
export type CallInfo = z.infer<typeof callSchema>;
export const turnSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  observedAt: z.string(),
  text: z.string(),
  role: z.enum(["user", "assistant"]),
  seq: z.number().int().positive(),
  private: z.boolean(),
  pinned: z.boolean().default(false),
  bookmarked: z.boolean().default(false),
});
export type Turn = z.infer<typeof turnSchema>;
const rangeSchema = z.object({
  id: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export const deliverySchema = z.object({
  id: z.string(),
  at: z.string(),
  purpose: z.enum(["request", "sync"]),
  origin: z.enum(["live", "debrief"]).optional(),
  status: z.enum(["held", "submitting", "accepted", "unknown", "rejected", "discarded"]),
  execution: z.enum(["unknown", "queued", "running", "completed", "failed", "canceled"]).default("unknown"),
  preview: z.string(),
  request: z.string().optional(),
  source: z.string().optional(),
  included: z.array(rangeSchema),
  omitted: z.array(z.string()),
  partial: z.number().int(),
  checked: z.boolean().optional(),
  turnId: z.string().optional(),
  reason: z.string(),
  retryOf: z.string().optional(),
  mode: z.enum(["queue", "steer"]),
  // The text is retained only for an unresolved attempt.
  pendingText: z.string().optional(),
  edited: z.boolean().optional(),
});
export type Delivery = z.infer<typeof deliverySchema>;
export const receiptSchema = z.object({
  call: callSchema,
  revision: z.number().int(),
  total: z.number().int(),
  pending: z.number().int(),
  hasUserSpeech: z.boolean().optional(),
  drafts: z.number().int(),
  uncertain: z.number().int(),
  unavailable: z.boolean(),
  operations: z.array(deliverySchema),
});
export type Receipt = z.infer<typeof receiptSchema>;
export const historySchema = z.object({
  receipt: receiptSchema,
  turns: z.array(
    turnSchema.extend({ offset: z.number(), held: z.boolean(), manual: z.boolean(), delegated: z.boolean() }),
  ),
  more: z.boolean(),
});
export type History = z.infer<typeof historySchema>;
export const callRef = z.object({
  sessionId: z.string().min(1),
  agentId: z.string().min(1),
  owner: z.string().optional(),
});
export type CallRef = z.infer<typeof callRef>;
export const anchorRpc = defineRpc({
  name: "voice.has-call",
  input: callRef.pick({ sessionId: true, agentId: true }).extend({ anchor: anchorSchema }),
  output: z.boolean(),
});
export const historyRpc = defineRpc({
  name: "voice.history",
  input: callRef.extend({ before: z.number().optional() }),
  output: historySchema,
});
const action = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("mark"),
    turnId: z.string(),
    field: z.enum(["pinned", "bookmarked"]),
    value: z.boolean(),
  }),
  z.object({
    type: z.literal("preview"),
    ids: z.array(z.string()),
    request: z.string().max(32000).optional(),
    retryOf: z.string().optional(),
    mode: z.enum(["queue", "steer"]).optional(),
  }),
  z.object({
    type: z.literal("send"),
    previewId: z.string(),
    text: z.string().trim().min(1).max(40000),
    acceptRisk: z.boolean().optional(),
  }),
  z.object({ type: z.literal("discard"), ids: z.array(z.string()), deliveryId: z.string().optional() }),
  z.object({ type: z.literal("reconcile"), deliveryId: z.string() }),
]);
export const reviewSchema = callRef.extend({ revision: z.number().int(), action });
export type ReviewInput = z.infer<typeof reviewSchema>;
export const previewSchema = z.object({
  id: z.string(),
  text: z.string(),
  included: z.number(),
  partial: z.number(),
  omitted: z.number(),
  risk: z.boolean(),
  mode: z.enum(["queue", "steer"]),
  purpose: z.enum(["sync", "request"]),
});
export type Preview = z.infer<typeof previewSchema>;
export const reviewRpc = defineRpc({
  name: "voice.review",
  input: reviewSchema,
  output: z.object({ receipt: receiptSchema, preview: previewSchema.optional() }),
});
