import { Button, column, Entry, Field, Fold, Heading, Label, Row, Section } from "./controls";
import { Setup, DevicePanel } from "./audio";
import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import { ScrollView, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { voiceListVoicesRpc } from "../shared/contracts";
import {
  DEFAULT_GPT_VOICE_SETTINGS,
  DEFAULT_VOICE_BEHAVIOR_PROMPT,
  MAX_CUSTOM_INSTRUCTIONS_CHARS,
  VOICE_PRESET_OPTIONS,
  gptVoiceSettings,
  type ActiveTurnBehavior,
  type GptVoiceSettings,
} from "../shared/settings";

const TOKEN_BUDGET_OPTIONS = [
  { label: "Compact · 1,500", value: "1500" },
  { label: "Balanced · 2,500", value: "2500" },
  { label: "Extended · 3,500", value: "3500" },
] as const;

// The same four levels a call offers under Agent activity.
const SPOKEN_UPDATE_OPTIONS: ReadonlyArray<{ label: string; value: GptVoiceSettings["spokenUpdates"] }> = [
  { label: "Relay · Requested answers only", value: "on-demand" },
  { label: "Important · Failures, approvals, completed work", value: "important" },
  { label: "Milestones · Meaningful progress and decisions", value: "milestones" },
  { label: "Companion · Steps and a next suggestion", value: "detailed" },
];

const BUSY_BEHAVIOR_OPTIONS: ReadonlyArray<{ label: string; value: ActiveTurnBehavior }> = [
  { label: "Queue", value: "queue" },
  { label: "Steer", value: "steer" },
];

export function GptVoiceSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(gptVoiceSettings);
  const listVoices = useRpc(voiceListVoicesRpc);
  const toast = useToast();
  const [draft, setDraft] = useState<GptVoiceSettings>(DEFAULT_GPT_VOICE_SETTINGS);
  const [draftRevision, setDraftRevision] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [showBuiltIn, setShowBuiltIn] = useState(false);
  const lastToastedError = useRef<string | null>(null);

  const voicesQuery = useQuery({
    queryKey: ["gpt-voice", "voices"],
    queryFn: () => listVoices({}),
    staleTime: 0,
  });

  const syncedRevision = settings.status === "ready" ? settings.revision : null;
  const readyValues = settings.status === "ready" ? settings.values : null;

  useEffect(() => {
    if (syncedRevision !== null && readyValues !== null) {
      if (draftRevision === null || (!dirty && draftRevision !== syncedRevision)) {
        setDraft(readyValues);
        setDraftRevision(syncedRevision);
        setDirty(false);
      }
    }
  }, [syncedRevision, readyValues, draftRevision, dirty]);

  useEffect(() => {
    if (settings.saveError && settings.saveError !== lastToastedError.current) {
      lastToastedError.current = settings.saveError;
      toast.error(settings.saveError);
    } else if (!settings.saveError) {
      lastToastedError.current = null;
    }
  }, [settings.saveError, toast]);

  if (settings.status === "loading" || (settings.status === "ready" && draftRevision === null)) {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.colors.surface0,
          padding: 24,
        }}
      >
        <ActivityIndicator color={theme.colors.accent} />
      </View>
    );
  }

  const reset = resetting ? (
    <View style={{ gap: 8 }}>
      <Label theme={theme} warn>
        Replace saved preferences and unsaved edits with the defaults? Device choices stay the same.
      </Label>
      <Row>
        <Button
          theme={theme}
          label="Keep settings"
          disabled={settings.saving}
          onPress={() => setResetting(false)}
        />
        <Button
          theme={theme}
          danger
          label="Reset settings"
          disabled={settings.saving}
          onPress={() => {
            void settings.reset().then((ok) => {
              if (!ok) return;
              setDirty(false);
              setDraftRevision(null);
              setResetting(false);
              toast.show("Settings reset", { variant: "success" });
            });
          }}
        />
      </Row>
    </View>
  ) : (
    <Entry
      theme={theme}
      label="Reset to defaults"
      icon="RotateCcw"
      disabled={settings.saving}
      onPress={() => setResetting(true)}
    />
  );
  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
        contentContainerStyle={{ ...column, padding: 18, gap: 14 }}
      >
        <Heading theme={theme}>Settings unavailable</Heading>
        <Label theme={theme} warn>
          {settings.error}
        </Label>
        {reset}
      </ScrollView>
    );
  }

  const activeRevision = draftRevision ?? settings.revision;
  const hasRevisionConflict = dirty && syncedRevision !== null && draftRevision !== syncedRevision;
  const voiceOptions =
    voicesQuery.data?.voices && voicesQuery.data.voices.length > 0
      ? voicesQuery.data.voices
      : VOICE_PRESET_OPTIONS.map((v) => ({ value: v.value, label: v.label }));

  const replacing = draft.customInstructionsMode === "replace";
  const update = <K extends keyof GptVoiceSettings>(key: K, value: GptVoiceSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  };

  const handleSave = async () => {
    const ok = await settings.save(draft, activeRevision);
    if (ok) {
      setDirty(false);
      toast.show("GPT Voice settings saved", { variant: "success" });
    }
  };

  const handleReloadLatest = () => {
    if (readyValues && syncedRevision !== null) {
      setDraft(readyValues);
      setDraftRevision(syncedRevision);
      setDirty(false);
      toast.show("Loaded latest host settings", { variant: "info" });
    }
  };

  const c = theme.colors;
  const padding = layout.compact ? 16 : 22;
  const voice = voiceOptions.find((o) => o.value === draft.voice)?.label ?? draft.voice;
  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}>
      <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ ...column, padding, gap: 20 }}>
        <Heading theme={theme}>GPT Voice</Heading>
        <Setup theme={theme} />
        <Section theme={theme}>
          <Fold
            theme={theme}
            label="Audio on this device"
            icon="Headphones"
            detail="Microphone, speaker and audio tests"
          >
            <Label theme={theme} muted small>
              Changes here save immediately on this device.
            </Label>
            <DevicePanel theme={theme} />
          </Fold>
        </Section>
        <Section theme={theme} title="Conversation defaults">
          <View>
            <Fold
              theme={theme}
              label="Voice"
              icon="AudioLines"
              value={draft.voice === "account-default" ? "Account default" : voice}
            >
              <SettingsSelect
                label="Speaking voice"
                disabled={settings.saving}
                hint={
                  voicesQuery.data?.source === "live-api"
                    ? "From the GPT-Live API."
                    : voicesQuery.data?.source === "account"
                      ? "From your account."
                      : voicesQuery.data?.source === "cached"
                        ? "Saved account voices."
                        : "Using presets until account voices are available."
                }
                value={draft.voice}
                options={voiceOptions}
                onValueChange={(value) => update("voice", value)}
              />
              <SettingsSelect
                label="Pause before an answer"
                disabled={settings.saving}
                hint="How long Voice waits after your last recognised word, after an agent answer or alert arrives, and two seconds more after it stops talking itself, before saying it. Choose longer if you pause to think mid-sentence."
                value={String(draft.answerDelay ?? 2)}
                options={[2, 3, 4].map((n) => ({ label: n + " seconds", value: String(n) }))}
                onValueChange={(value) => {
                  const seconds = Number(value);
                  if (seconds === 2 || seconds === 3 || seconds === 4) update("answerDelay", seconds);
                }}
              />
              <SettingsSelect
                label="Spoken updates"
                disabled={settings.saving}
                hint="How much Voice volunteers while your agent works. New calls start here. Change it for one call under Agent activity."
                value={draft.spokenUpdates ?? "milestones"}
                options={SPOKEN_UPDATE_OPTIONS.map((o) => ({ ...o }))}
                onValueChange={(value) => {
                  const level = SPOKEN_UPDATE_OPTIONS.find((o) => o.value === value);
                  if (level) update("spokenUpdates", level.value);
                }}
              />
            </Fold>
            <Fold
              theme={theme}
              label="Agent and sidebar"
              icon="Activity"
              value={draft.activeTurnBehavior === "queue" ? "Queue" : "Steer"}
            >
              <SettingsSelect
                label="When the agent is busy"
                disabled={settings.saving}
                hint="Queue waits for the current turn. Steer sends immediately and can interrupt work on some providers."
                value={draft.activeTurnBehavior}
                options={BUSY_BEHAVIOR_OPTIONS}
                onValueChange={(value) => {
                  if (value === "queue" || value === "steer") update("activeTurnBehavior", value);
                }}
              />
              <SettingsSwitch
                label="Follow in Explorer"
                disabled={settings.saving}
                hint="Open voice in the desktop sidebar and follow workspace changes."
                value={draft.autoOpenExplorer}
                onValueChange={(value) => update("autoOpenExplorer", value)}
              />
            </Fold>
            <Fold
              theme={theme}
              label="Sharing and history"
              icon="Shield"
              value={draft.syncContextOnHangup ? "Auto sync" : "Manual"}
            >
              <SettingsSwitch
                label="Sync discussion notes on hang-up"
                disabled={settings.saving}
                hint="When a call ends or drops, queue notes of what was said, including live requests."
                value={draft.syncContextOnHangup}
                onValueChange={(value) => update("syncContextOnHangup", value)}
              />
              <SettingsSwitch
                label="Include Brainstorm in the notes"
                disabled={settings.saving || !draft.syncContextOnHangup}
                hint="Brainstorm never sends requests during a call. With this on, what you said there is part of the notes. With it off, the plugin sends none of it. Voice still remembers it until the call ends and may repeat it in a later request."
                value={draft.syncContextOnHangup && draft.syncBrainstormNotes !== false}
                onValueChange={(value) => update("syncBrainstormNotes", value)}
              />
              <SettingsSelect
                label="Recent history"
                disabled={settings.saving}
                hint="Estimated tokens shared with voice at the start of a call, alongside the outline."
                value={String(draft.recentTokenBudget)}
                options={TOKEN_BUDGET_OPTIONS.map((o) => ({ ...o }))}
                onValueChange={(value) => {
                  const num = Number(value);
                  if (num === 1500 || num === 2500 || num === 3500) update("recentTokenBudget", num);
                }}
              />
              <Label theme={theme} muted small>
                Manual sync still saves the transcript in the chat. Direct requests can include discussion
                context.
              </Label>
            </Fold>
            <Fold
              theme={theme}
              label="Voice instructions"
              icon="TextQuote"
              detail="Voice and Brainstorm"
              value={
                !draft.customInstructions.trim() ? "Built-in" : replacing ? "Custom" : "Built-in and yours"
              }
            >
              <Label theme={theme}>
                Saved instructions apply to new calls in all conversations on this host. Your agent’s
                instructions and permissions stay the same.
              </Label>
              <Label theme={theme} muted small>
                The built-in prompt says when Voice hands off to your agent, how it words a request and how it
                relays the answer.{" "}
                {replacing
                  ? "Your text is used instead of it."
                  : "Your text is added after it and wins where the two differ."}{" "}
                Permission, Brainstorm and attribution rules always apply.
              </Label>
              <Field
                theme={theme}
                multiline
                numberOfLines={6}
                maxLength={MAX_CUSTOM_INSTRUCTIONS_CHARS}
                accessibilityLabel="Voice instructions"
                editable={!settings.saving}
                value={draft.customInstructions}
                onChangeText={(text) => update("customInstructions", text)}
                placeholder={replacing ? "How should Voice behave?" : "What should Voice do differently?"}
              />
              <Row spread>
                {draft.customInstructions ? (
                  <Button
                    theme={theme}
                    disabled={settings.saving}
                    quiet
                    label="Use built-in default"
                    onPress={() => {
                      update("customInstructions", "");
                      update("customInstructionsMode", "add");
                    }}
                  />
                ) : (
                  <Button
                    theme={theme}
                    disabled={settings.saving}
                    quiet
                    label="Edit built-in prompt"
                    onPress={() => {
                      update("customInstructions", DEFAULT_VOICE_BEHAVIOR_PROMPT);
                      update("customInstructionsMode", "replace");
                    }}
                  />
                )}
                <Label theme={theme} muted small>
                  {draft.customInstructions.length} / {MAX_CUSTOM_INSTRUCTIONS_CHARS}
                </Label>
              </Row>
              <SettingsSwitch
                label="Replace the built-in prompt"
                disabled={settings.saving}
                hint="Off: your text is added to the built-in prompt. On: only your text says how Voice behaves."
                value={replacing}
                onValueChange={(value) => update("customInstructionsMode", value ? "replace" : "add")}
              />
              <Button
                theme={theme}
                quiet
                label={showBuiltIn ? "Hide built-in prompt" : "Show built-in prompt"}
                onPress={() => setShowBuiltIn(!showBuiltIn)}
              />
              {showBuiltIn && (
                <Label theme={theme} muted small>
                  {DEFAULT_VOICE_BEHAVIOR_PROMPT}
                </Label>
              )}
            </Fold>
          </View>
        </Section>
        <Section theme={theme}>{reset}</Section>
      </ScrollView>
      {dirty && (
        <View style={{ borderTopWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
          <View style={{ ...column, paddingVertical: 12, paddingHorizontal: padding, gap: 8 }}>
            {hasRevisionConflict ? (
              <>
                <Label theme={theme} warn>
                  Settings changed elsewhere. Reloading replaces your unsaved edits.
                </Label>
                <Button
                  theme={theme}
                  label="Reload latest"
                  disabled={settings.saving}
                  onPress={handleReloadLatest}
                />
              </>
            ) : (
              <Row spread>
                <Label theme={theme} muted small>
                  For your next call
                </Label>
                <Button
                  theme={theme}
                  primary
                  label={settings.saving ? "Saving…" : "Save changes"}
                  disabled={settings.saving}
                  onPress={() => void handleSave()}
                />
              </Row>
            )}
          </View>
        </View>
      )}
    </View>
  );
}
