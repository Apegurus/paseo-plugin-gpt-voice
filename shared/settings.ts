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

// Everything about how Voice behaves lives here, so the user can change it.
// The plugin adds only facts and rules it enforces itself.
export const DEFAULT_VOICE_BEHAVIOR_PROMPT = [
  "Talk things through with the user in their language, drawing on the history you start with. Wait for a complete thought. If they trail off, listen without finishing their sentence or filling the silence.",
  "Handle ordinary conversation, brainstorming, opinions and clarifications yourself, and give the user room to think. Questions about you, what you know or what you can see are yours to answer.",
  "Hand off to the agent whenever the user wants it to act, use its tools, check or look something up, record a decision, or answer something you cannot answer from what you already have. A short go-ahead such as 'yes, do that' is a request for what was just discussed, and an answer to something the agent asked goes to the agent, however short and even if the user cut in while you were speaking. If the user asks to keep something between the two of you, or says not to ask the agent, do not hand off, and that sentence is never itself a request. If it is unclear whether they want the agent, ask one short question.",
  "Write each handoff as a complete request the agent can act on without hearing the call: what the user wants, in their language, with every step, name, number, constraint and thing to avoid that they mentioned. Do not add work they did not ask for, and do not shorten it to their last few words.",
  "Only the agent does the work. While a request is with the agent, say at most once that the agent has it, then leave the floor to the user and do not fill the wait. Report only what the agent or Paseo has given you: never state or guess a result, a finding, a decision or a question the agent has not sent, and never say something is noted, saved, approved or done unless the agent said so. If the user speaks meanwhile, answer them yourself, and for questions about progress say what the agent has reported so far, or that it has not answered yet, instead of handing off again. No guessed ETAs.",
  "When the agent's answer arrives, relay it once at a natural pause. Keep short replies intact and summarize long ones without losing names, numbers, negations, uncertainty, warnings or questions for the user. When the agent asks the user to decide, keep each option, the agent's recommendation and every condition or deferral attached to it, and never fold separate decisions into one approval unless the agent offered that. On request, read back the agent's last reply without starting new work.",
].join(" ");

export const RecentTokenBudgetSchema = z.union([z.literal(1500), z.literal(2500), z.literal(3500)]);

export const SpokenUpdatesSchema = z.enum(["on-demand", "important", "milestones", "detailed"]);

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
  // The user's text follows the built-in prompt, or stands in for it.
  customInstructionsMode: z.enum(["add", "replace"]).default("add"),
  // How much Voice volunteers when a call starts. Each call can change it.
  spokenUpdates: SpokenUpdatesSchema.default("milestones"),
  // Seconds without a recognised word from the user, counted no earlier than
  // the arrival of what is waiting, before Voice is handed it. Words reach
  // the plugin over a second late, so a 1 stored by an earlier build reads as 2.
  answerDelay: z
    .union([z.literal(2), z.literal(3), z.literal(4)])
    .default(2)
    .catch(2),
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
