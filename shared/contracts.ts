import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { receiptSchema, callRef } from "./delivery";
import { activitySchema, approvalSchema } from "./activity";
import { z } from "zod";

export const VOICE_CONTEXT_SYNC_PREFIX = "[Voice Context Sync]";
export const VOICE_TRANSCRIPT_KIND = "voice-transcript";
export const VOICE_CONTEXT_SYNC_KIND = "voice-context-sync";

export const voiceWorkStateSchema = z.enum(["idle", "working", "awaiting_permission", "failed"]);
export type VoiceWorkState = z.infer<typeof voiceWorkStateSchema>;

export const voiceSessionStatusSchema = z.enum(["connecting", "live", "closing", "closed", "error"]);
export type VoiceSessionStatus = z.infer<typeof voiceSessionStatusSchema>;

export const voiceTranscriptEntrySchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  role: z.enum(["user", "assistant"]),
  text: z.string(),
  observedAt: z.string(),
  delegated: z.boolean().optional(),
});
export type VoiceTranscriptEntry = z.infer<typeof voiceTranscriptEntrySchema>;

export const voiceContextSyncDataSchema = z.object({
  sessionId: z.string(),
  syncedTurns: z.number().int().nonnegative(),
  summaryPreview: z.string(),
  syncedAt: z.string(),
});
export type VoiceContextSyncData = z.infer<typeof voiceContextSyncDataSchema>;

export const voiceSessionSnapshotSchema = z.object({
  sessionId: z.string(),
  agentId: z.string(),
  agentTitle: z.string().nullable(),
  workspaceId: z.string().nullable(),
  provider: z.string(),
  model: z.string().nullable(),
  modeLabel: z.string().nullable(),
  providerSessionId: z.string().nullable(),
  callId: z.string().nullable(),
  status: voiceSessionStatusSchema,
  workState: voiceWorkStateSchema,
  pendingPermissionCount: z.number().int().nonnegative(),
  activeDelegations: z.number().int().nonnegative(),
  liveCaptionRole: z.enum(["user", "assistant"]).nullable(),
  liveCaptionText: z.string(),
  lastError: z.string().nullable(),
  recentTranscript: z.array(voiceTranscriptEntrySchema),
  activity: activitySchema.optional(),
  approvals: z.array(approvalSchema).optional(),
  lastAgentReply: z.string().optional(),
  updates: z.enum(["on-demand", "important", "milestones", "detailed"]).optional(),
  receipt: receiptSchema.optional(),
  revision: z.number().default(0),
  mode: z.enum(["ordinary", "brainstorm"]).default("ordinary"),
  concise: z.boolean().default(false),
  brainstormNotes: z.boolean().default(false),
});
export type VoiceSessionSnapshot = z.infer<typeof voiceSessionSnapshotSchema>;

export const voiceStartRpc = defineRpc({
  name: "voice.start",
  input: z.object({
    agentId: z.string().min(1),
    offerSdp: z.string().min(1),
    protocol: z.literal(3),
    mode: z.enum(["ordinary", "brainstorm"]).optional(),
    concise: z.boolean().optional(),
    voice: z.string().min(1).optional(),
  }),
  output: z.object({
    sessionId: z.string(),
    agentId: z.string(),
    workspaceId: z.string().nullable(),
    provider: z.string(),
    model: z.string().nullable(),
    providerSessionId: z.string().nullable(),
    callId: z.string(),
    answerSdp: z.string(),
    owner: z.string(),
    seededItems: z.number().int().nonnegative(),
    estimatedSeedTokens: z.number().int().nonnegative(),
    earlierTurnsOmitted: z.number().int().nonnegative(),
  }),
});

export const voiceStopRpc = defineRpc({
  name: "voice.stop",
  input: callRef.extend({
    owner: z.string().min(1),
    // The call never became usable. Nothing is handed over.
    syncContext: z.literal(false).optional(),
    // A live call was cut short. Its notes are still handed over.
    interrupted: z.literal(true).optional(),
  }),
  output: z.object({
    stopped: z.boolean(),
    receipt: receiptSchema.optional(),
    contextSynced: z.boolean(),
    unsyncedTurns: z.number().int().nonnegative(),
    runningWorkLeftActive: z.boolean(),
  }),
});

export const voiceCancelWorkRpc = defineRpc({
  name: "voice.cancel-work",
  input: callRef.extend({ owner: z.string().min(1), workId: z.string().optional() }),
  output: z.object({
    canceled: z.boolean(),
    message: z.string(),
  }),
});

export const voiceStatusRpc = defineRpc({
  name: "voice.status",
  input: z.object({
    owner: z.string().optional(),
    agentId: z.string().min(1).optional(),
  }),
  output: z.object({
    activeSession: voiceSessionSnapshotSchema.nullable(),
    agentSession: voiceSessionSnapshotSchema.nullable(),
  }),
});

export const voiceListVoicesRpc = defineRpc({
  name: "voice.list-voices",
  input: z.object({}),
  output: z.object({
    source: z.enum(["account", "presets", "cached"]),
    accountSelected: z.string().nullable(),
    voices: z.array(z.object({ value: z.string(), label: z.string() })),
  }),
});

export const voiceEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("snapshot"),
    activeSession: voiceSessionSnapshotSchema.nullable(),
  }),
  z.object({
    type: z.literal("transcript_delta"),
    sessionId: z.string(),
    agentId: z.string(),
    role: z.enum(["user", "assistant"]),
    delta: z.string(),
    fullText: z.string(),
  }),
  z.object({
    type: z.literal("transcript_done"),
    sessionId: z.string(),
    agentId: z.string(),
    entry: voiceTranscriptEntrySchema,
  }),
  z.object({
    type: z.literal("work_lifecycle"),
    sessionId: z.string(),
    agentId: z.string(),
    workState: voiceWorkStateSchema,
    detail: z.string(),
  }),
  z.object({
    type: z.literal("error"),
    sessionId: z.string(),
    agentId: z.string(),
    message: z.string(),
  }),
  z.object({
    type: z.literal("closed"),
    sessionId: z.string(),
    agentId: z.string(),
    reason: z.string(),
  }),
]);
export type VoiceEvent = z.infer<typeof voiceEventSchema>;

export const voiceEventsSubscription = defineSubscription({
  name: "voice.events",
  input: z.object({
    owner: z.string().optional(),
    agentId: z.string().min(1).optional(),
  }),
  event: voiceEventSchema,
});

export const voiceControlRpc = defineRpc({
  name: "voice.control",
  input: callRef.extend({
    owner: z.string().min(1),
    mode: z.enum(["ordinary", "brainstorm"]).optional(),
    concise: z.boolean().optional(),
    interrupt: z.boolean().optional(),
    workId: z.string().optional(),
    renew: z.boolean().optional(),
    watch: z.boolean().optional(),
    speaking: z.boolean().nullable().optional(),
    playback: z.boolean().optional(),
    // Temporary diagnosis: which signals the browser has, names and counts only.
    signals: z
      .object({
        events: z.record(z.string().max(48), z.number()),
        mic: z.boolean(),
        output: z.boolean(),
        speechEvents: z.boolean(),
      })
      .optional(),
    degraded: z.boolean().optional(),
    updates: z.enum(["on-demand", "important", "milestones", "detailed"]).optional(),
    permissionId: z.string().optional(),
  }),
  output: voiceSessionSnapshotSchema,
});
export const setupRpc = defineRpc({
  name: "voice.check-setup",
  input: z.object({}),
  output: z.object({
    codex: z.boolean(),
    paseo: z.boolean(),
    login: z.enum(["missing", "expired", "present"]),
  }),
});
