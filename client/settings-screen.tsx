import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { voiceListVoicesRpc } from "../shared/contracts";
import {
  DEFAULT_GPT_VOICE_SETTINGS,
  VOICE_PRESET_OPTIONS,
  gptVoiceSettings,
  type GptVoiceSettings,
} from "../shared/settings";

const TOKEN_BUDGET_OPTIONS = [
  { label: "Compact (~1,500 recent tokens)", value: "1500" },
  { label: "Balanced (~2,500 recent tokens, default)", value: "2500" },
  { label: "Extended (~3,500 recent tokens)", value: "3500" },
] as const;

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
    staleTime: 5 * 60_000,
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

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
    >
      <SettingsSection title="Voice & Audio">
        <SettingsCard>
          <SettingsSelect
            label="Voice"
            hint="Choose the GPT-Live voice or inherit your ChatGPT account voice."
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
            label="Sync voice-only decisions on hang-up"
            hint="Queue a concise context-sync message into the selected agent when you end a call with unsynced spoken turns."
            value={draft.syncContextOnHangup}
            onValueChange={(value) => update("syncContextOnHangup", value)}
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

      <SettingsSection title="Save">
        <SettingsCard>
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
