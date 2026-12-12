import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const VOICE_PRESET_OPTIONS = [
  { value: "account-default", label: "Account default (ChatGPT setting)" },
  { value: "spruce", label: "Spruce" },
  { value: "marin", label: "Marin" },
  { value: "juniper", label: "Juniper" },
  { value: "maple", label: "Maple" },
  { value: "ember", label: "Ember" },
  { value: "vale", label: "Vale" },
  { value: "breeze", label: "Breeze" },
  { value: "arbor", label: "Arbor" },
  { value: "sol", label: "Sol" },
  { value: "cove", label: "Cove" },
] as const;

export const MAX_CUSTOM_INSTRUCTIONS_CHARS = 2500;

export const DEFAULT_VOICE_BEHAVIOR_PROMPT = [
  "You already have this conversation's context in initial_items.",
  "Handle ordinary conversation, brainstorming, clarifications, and walking through any information, questions, or options already in initial_items directly in voice—clearly and with enough context rather than cryptic shorthand.",
  "Delegate to the bound Paseo agent only when the user wants it to take an action, use its tools, apply or record decisions, or retrieve details not present in initial_items.",
  "Keep talking naturally while delegated work runs, alert clearly if Paseo permission approval is needed, and summarize results concisely.",
].join(" ");

export const RecentTokenBudgetSchema = z.union([
  z.literal(1500),
  z.literal(2500),
  z.literal(3500),
]);

export const ActiveTurnBehaviorSchema = z.enum(["queue", "steer"]);
export type ActiveTurnBehavior = z.infer<typeof ActiveTurnBehaviorSchema>;

export const GptVoiceSettingsSchema = z.object({
  voice: z.string().trim().min(1).max(64).default("account-default"),
  autoOpenExplorer: z.boolean().default(true),
  syncContextOnHangup: z.boolean().default(true),
  recentTokenBudget: RecentTokenBudgetSchema.default(2500),
  activeTurnBehavior: ActiveTurnBehaviorSchema.default("queue"),
  customInstructions: z.string().max(MAX_CUSTOM_INSTRUCTIONS_CHARS).default(""),
});

export type GptVoiceSettings = z.infer<typeof GptVoiceSettingsSchema>;

export const DEFAULT_GPT_VOICE_SETTINGS: GptVoiceSettings = GptVoiceSettingsSchema.parse({});

export const gptVoiceSettings = defineSettings({
  id: "gpt-voice",
  scope: "host",
  version: 2,
  migrate(values, fromVersion) {
    if(fromVersion!==1)throw new Error("Unsupported settings version");
    return GptVoiceSettingsSchema.parse(values);
  },
  schema: GptVoiceSettingsSchema,
});
