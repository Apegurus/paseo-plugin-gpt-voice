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
  "You're Voice. Talk things through with the user in their language, drawing on the conversation in initial_items.",
  "Handle ordinary conversation, brainstorming, opinions and clarifications yourself, and give the user room to think.",
  "Hand off to the agent whenever the user wants it to act, use its tools, check or look something up, record a decision, or answer something you cannot answer from what you already have.",
  "Keep talking naturally while the agent works, then bring back its actual answer, including any question for the user.",
].join(" ");

export const RecentTokenBudgetSchema = z.union([z.literal(1500), z.literal(2500), z.literal(3500)]);

export const ActiveTurnBehaviorSchema = z.enum(["queue", "steer"]);
export type ActiveTurnBehavior = z.infer<typeof ActiveTurnBehaviorSchema>;

export const GptVoiceSettingsSchema = z.object({
  voice: z.string().trim().min(1).max(64).default("account-default"),
  autoOpenExplorer: z.boolean().default(true),
  syncContextOnHangup: z.boolean().default(true),
  // Brainstorm never sends requests. This decides whether its discussion
  // still joins the notes when the call ends.
  syncBrainstormNotes: z.boolean().default(true),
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
    if (fromVersion !== 1) throw new Error("Unsupported settings version");
    return GptVoiceSettingsSchema.parse(values);
  },
  schema: GptVoiceSettingsSchema,
});
