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

export const RecentTokenBudgetSchema = z.union([
  z.literal(1500),
  z.literal(2500),
  z.literal(3500),
]);

export const GptVoiceSettingsSchema = z.object({
  voice: z.string().trim().min(1).max(64).default("account-default"),
  autoOpenExplorer: z.boolean().default(true),
  syncContextOnHangup: z.boolean().default(true),
  recentTokenBudget: RecentTokenBudgetSchema.default(2500),
});

export type GptVoiceSettings = z.infer<typeof GptVoiceSettingsSchema>;

export const DEFAULT_GPT_VOICE_SETTINGS: GptVoiceSettings = GptVoiceSettingsSchema.parse({});

export const gptVoiceSettings = defineSettings({
  id: "gpt-voice",
  scope: "host",
  version: 1,
  schema: GptVoiceSettingsSchema,
});
