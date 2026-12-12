import { Setup, DevicePanel } from "./audio";
import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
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
  { label: "Compact (~1,500 recent tokens)", value: "1500" },
  { label: "Balanced (~2,500 recent tokens, default)", value: "2500" },
  { label: "Extended (~3,500 recent tokens)", value: "3500" },
] as const;

const BUSY_BEHAVIOR_OPTIONS: ReadonlyArray<{ label: string; value: ActiveTurnBehavior }> = [
  { label: "Queue behind active turn (default)", value: "queue" },
  { label: "Steer active turn immediately", value: "steer" },
];

export function GptVoiceSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(gptVoiceSettings);
  const listVoices = useRpc(voiceListVoicesRpc);
  const toast = useToast();
  const [draft, setDraft] = useState<GptVoiceSettings>(DEFAULT_GPT_VOICE_SETTINGS);
  const [draftRevision, setDraftRevision] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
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

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <View
        style={{
          flex: 1,
          backgroundColor: theme.colors.surface0,
          padding: layout.compact ? 16 : 24,
          gap: 12,
        }}
      >
        <Text style={{ color: theme.colors.statusDanger, fontSize: 14 }}>
          Could not load GPT Voice settings: {settings.error}
        </Text>
        <SettingsCard>
          <SettingsAction
            label="Reset settings"
            hint="Restore default GPT Voice settings."
            actionLabel="Reset"
            disabled={settings.saving}
            onPress={() => {
              void settings.reset().then((ok) => {
                if (ok) toast.show("Settings reset", { variant: "success" });
              });
            }}
          />
        </SettingsCard>
      </View>
    );
  }

  const activeRevision = draftRevision ?? settings.revision;
  const hasRevisionConflict = dirty && syncedRevision !== null && draftRevision !== syncedRevision;
  const voiceOptions =
    voicesQuery.data?.voices && voicesQuery.data.voices.length > 0
      ? voicesQuery.data.voices
      : VOICE_PRESET_OPTIONS.map((v) => ({ value: v.value, label: v.label }));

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

  const customLen = draft.customInstructions.length;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
    >
      <SettingsSection title="Setup">
        <SettingsCard>
          <Setup theme={theme} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Audio on this device">
        <SettingsCard>
          <DevicePanel theme={theme} />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Voice service">
        <SettingsCard>
          <SettingsSelect
            label="Voice"
            hint={
              voicesQuery.data?.source === "account"
                ? "Account catalog"
                : voicesQuery.data?.source === "cached"
                  ? "Cached account catalog"
                  : "Preset fallback. Account choices unavailable."
            }
            value={draft.voice}
            options={voiceOptions}
            onValueChange={(value) => update("voice", value)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Workspace & Context">
        <SettingsCard>
          <SettingsSwitch
            label="Auto-open and follow in right Explorer sidebar"
            hint="On desktop, open the Voice panel in the Explorer sidebar when a call starts and follow as you switch workspaces."
            value={draft.autoOpenExplorer}
            onValueChange={(value) => update("autoOpenExplorer", value)}
          />
          <SettingsSwitch
            label="Sync discussion notes on hang-up"
            hint="Send a bounded excerpt on deliberate hang-up. Review omissions in the call receipt. Brainstorm notes require review."
            value={draft.syncContextOnHangup}
            onValueChange={(value) => update("syncContextOnHangup", value)}
          />
          <SettingsSelect
            label="When the agent is busy"
            hint="How delegated voice requests behave if the bound agent is already mid-turn. Queue waits until the active turn finishes; Steer sends immediately (providers without native steering may interrupt or queue)."
            value={draft.activeTurnBehavior}
            options={BUSY_BEHAVIOR_OPTIONS}
            onValueChange={(value) => {
              if (value === "queue" || value === "steer") {
                update("activeTurnBehavior", value);
              }
            }}
          />
          <SettingsSelect
            label="Startup recent-history budget"
            hint="Estimated token budget for recent conversation turns seeded into GPT-Live alongside the extractive outline."
            value={String(draft.recentTokenBudget)}
            options={TOKEN_BUDGET_OPTIONS.map((o) => ({ label: o.label, value: o.value }))}
            onValueChange={(value) => {
              const num = Number(value);
              if (num === 1500 || num === 2500 || num === 3500) {
                update("recentTokenBudget", num);
              }
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Voice Instructions">
        <SettingsCard>
          <View style={{ padding: 14, gap: 10 }}>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
                Voice behavior prompt (optional)
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                {customLen} / {MAX_CUSTOM_INSTRUCTIONS_CHARS}
              </Text>
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              Leave empty to track the built-in default instructions. Customize tone, pacing, language, or
              delegation preferences here—runtime agent binding, truncation safety, and silent
              background-briefing rules are always appended automatically.
            </Text>
            <TextInput
              multiline
              numberOfLines={6}
              maxLength={MAX_CUSTOM_INSTRUCTIONS_CHARS}
              value={draft.customInstructions}
              onChangeText={(text) => update("customInstructions", text)}
              placeholder={DEFAULT_VOICE_BEHAVIOR_PROMPT}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={{
                minHeight: 132,
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                color: theme.colors.foreground,
                fontSize: 12,
                lineHeight: 18,
                textAlignVertical: "top",
              }}
            />
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Pressable
                onPress={() => update("customInstructions", DEFAULT_VOICE_BEHAVIOR_PROMPT)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  Load built-in default into editor
                </Text>
              </Pressable>
              {draft.customInstructions.trim().length > 0 && (
                <Pressable
                  onPress={() => update("customInstructions", "")}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                    Clear (use built-in default)
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Save">
        <SettingsCard>
          {hasRevisionConflict && (
            <SettingsAction
              label="Host settings changed externally"
              hint="Reload the latest saved revision before saving your edits."
              actionLabel="Reload latest"
              disabled={settings.saving}
              onPress={handleReloadLatest}
            />
          )}
          <SettingsAction
            label="Save changes"
            hint={dirty ? "Unsaved changes apply to your next voice call." : "All changes saved."}
            actionLabel={settings.saving ? "Saving…" : "Save"}
            disabled={!dirty || settings.saving}
            onPress={() => void handleSave()}
          />
          <SettingsAction
            label="Reset to defaults"
            hint="Restore default GPT Voice preferences."
            actionLabel="Reset"
            disabled={settings.saving}
            onPress={() => {
              void settings.reset().then((ok) => {
                if (ok) {
                  setDirty(false);
                  toast.show("Settings reset", { variant: "success" });
                }
              });
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
