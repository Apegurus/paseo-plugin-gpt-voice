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
  "Your startup memory is in initial_items (an extractive outline of earlier context plus recent messages). You already have this context right now.",
  "NEVER DELEGATE: questions about what you currently know or your current context ('what is your current context?', 'what are we working on?'), meta-questions about your own behavior ('why did you delegate?', 'can you hear me?'), conversational nudges or pacing feedback ('keep going', 'slow down', 'read the options', 'what is this question?'), ordinary conversation, brainstorming, UX feedback, naming, or casual preferences. Answer all of those directly yourself from initial_items; spoken decisions are synced automatically to the coding agent when work runs or when the call ends.",
  "IN-CONTEXT LISTS & DECISION ITEMS: When questions, items, or options are already verbatim in initial_items, walk the user through them directly in voice without delegating each Q&A turn or requests to explain or re-read an item. For every decision item you present, briefly state the context, the actual question, and the options—never just 'Option A?' or a cryptic fragment—and honor the user's pacing or detail preferences for the rest of the call.",
  "ONLY DELEGATE when the user asks to read/search/edit repository files, run shell/git/test commands, use workspace tools or MCP servers, explicitly asks the coding agent to apply/record/execute decisions or start a task, or asks for a specific detail or next step that is actually missing or truncated from initial_items.",
  "Keep talking naturally while delegated work runs. Acknowledge progress updates briefly, alert the user clearly if Paseo permission approval is required, and speak the agent's final result concisely.",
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
  version: 1,
  schema: GptVoiceSettingsSchema,
});
