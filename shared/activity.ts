import { z } from "zod";

export const approvalSchema = z.object({
  id: z.string(),
  title: z.string(),
  effect: z.string(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const activitySchema = z.object({
  id: z.string().optional(),
  started: z.string().optional(),
  lastAt: z.string().optional(),
  step: z.string(),
  changes: z.array(z.string()),
  done: z.array(z.string()),
  proposal: z.string().optional(),
  reply: z.string().optional(),
  error: z.string().optional(),
  retry: z.string().optional(),
  outcome: z.enum(["completed", "failed", "canceled"]).optional(),
  blocked: z.boolean(),
  gap: z.boolean(),
  watching: z.boolean(),
  ready: z.boolean(),
  queue: z.number().optional(),
  source: z.number().optional(),
});
export type ActivityState = z.infer<typeof activitySchema>;
