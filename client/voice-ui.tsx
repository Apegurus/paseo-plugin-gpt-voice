import {
  useRpc,
  useSettings,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  type PluginTimelineItemProps,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import {
  voiceCancelWorkRpc,
  voiceStartRpc,
  voiceStopRpc,
  type VoiceContextSyncData,
  type VoiceSessionSnapshot,
  type VoiceTranscriptEntry,
} from "../shared/contracts";
import { DEFAULT_GPT_VOICE_SETTINGS, gptVoiceSettings } from "../shared/settings";
import { useLocalVoiceState, voiceClientStore } from "./voice-store";

function ActionButton({
  label,
  onPress,
  backgroundColor,
  textColor,
  disabled,
}: {
  label: string;
  onPress: () => void;
  backgroundColor: string;
  textColor: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <Text style={{ color: textColor, fontSize: 13, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

function formatSessionHeader(active: VoiceSessionSnapshot): string {
  const title = active.agentTitle?.trim();
  const modelPart = active.model ? `${active.provider}/${active.model}` : active.provider;
  const modePart = active.modeLabel ? ` • ${active.modeLabel}` : "";
  return title ? `${title} (${modelPart}${modePart})` : `${modelPart}${modePart}`;
}

function VoiceTranscriptList({
  entries,
  theme,
  maxHeight,
}: {
  entries: readonly VoiceTranscriptEntry[];
  theme: PluginPopoverProps["theme"];
  maxHeight?: number;
}) {
  if (entries.length === 0) {
    return (
      <View style={{ paddingVertical: 12 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          Listening… speak naturally to start talking with this conversation.
        </Text>
      </View>
    );
  }
  return (
    <ScrollView style={{ flex: 1, ...(maxHeight ? { maxHeight } : {}) }}>
      {entries.map((item) => (
        <View
          key={item.id}
          style={{
            marginBottom: 8,
            paddingVertical: 6,
            paddingHorizontal: 10,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
            {item.role === "user" ? "You (voice)" : "Voice Assistant"}
          </Text>
          <Text style={{ color: theme.colors.foreground, fontSize: 12, marginTop: 2 }}>
            {item.text}
          </Text>
        </View>
      ))}
    </ScrollView>
  );
}

export function VoicePopover({
  theme,
  layout,
  workspaceId,
  agentId,
  close,
}: PluginComposerPillPopoverProps) {
  const state = useLocalVoiceState();
  const settings = useSettings(gptVoiceSettings);
  const startRpc = useRpc(voiceStartRpc);
  const stopRpc = useRpc(voiceStopRpc);
  const cancelWorkRpc = useRpc(voiceCancelWorkRpc);

  const autoOpenPref =
    settings.status === "ready"
      ? settings.values.autoOpenExplorer
      : DEFAULT_GPT_VOICE_SETTINGS.autoOpenExplorer;
  const active = state.remoteSession;
  const isBoundHere = active?.agentId === agentId || state.localAgentId === agentId;
  const isBoundElsewhere = Boolean(active && active.agentId !== agentId);
  const isConnectingHere = state.connectingAgentId === agentId;
  const isWorking = active?.workState === "working" || active?.workState === "awaiting_permission";
  const isDesktopWeb = Platform.OS === "web" && !layout.compact;
  const hasLocalAudio = Boolean(active && state.localSessionId === active.sessionId);

  const handleCancelWork = (sessionId: string) => {
    void cancelWorkRpc({ sessionId })
      .then((res) => {
        if (!res.canceled) {
          voiceClientStore.setRemoteError(res.message);
        }
      })
      .catch((err) => {
        voiceClientStore.setRemoteError(err instanceof Error ? err.message : String(err));
      });
  };

  return (
    <View style={{ flex: 1, minHeight: 0, padding: 14, backgroundColor: theme.colors.surface0 }}>
      <View style={{ marginBottom: 10 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "700" }}>
          GPT Voice
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 2 }}>
          {isBoundHere && active
            ? formatSessionHeader(active)
            : isBoundElsewhere && active
              ? `Active on: ${formatSessionHeader(active)}`
              : "Direct GPT-Live voice bound to this Paseo conversation"}
        </Text>
      </View>

      {!state.supported && (
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
            marginBottom: 10,
          }}
        >
          <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>
            {Platform.OS === "web"
              ? "Browser microphone or WebRTC support is unavailable in this browser session."
              : "Native iOS/Android microphone & WebRTC capture is not exposed to Paseo plugins yet. Use Paseo desktop or web UI for live voice."}
          </Text>
        </View>
      )}

      {state.error && (
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
            marginBottom: 10,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{state.error}</Text>
        </View>
      )}

      {isBoundHere && active && (
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
            marginBottom: 10,
          }}
        >
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            Status: {active.status} • Work: {active.workState}
            {active.pendingPermissionCount > 0
              ? ` (${active.pendingPermissionCount} approval pending)`
              : ""}
          </Text>
          {active.liveCaptionText ? (
            <Text style={{ color: theme.colors.foreground, fontSize: 12, marginTop: 6 }}>
              {active.liveCaptionRole === "user" ? "You: " : "Voice: "}
              {active.liveCaptionText}
            </Text>
          ) : null}
        </View>
      )}

      {isBoundHere && active ? (
        <VoiceTranscriptList
          entries={active.recentTranscript.slice(-8)}
          theme={theme}
          maxHeight={180}
        />
      ) : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
        {!isBoundHere && !isBoundElsewhere && (
          <ActionButton
            label={isConnectingHere ? "Connecting..." : "Start voice"}
            disabled={!state.supported || isConnectingHere}
            backgroundColor={theme.colors.accent}
            textColor={theme.colors.accentForeground}
            onPress={() => {
              const shouldAutoOpen = isDesktopWeb && autoOpenPref;
              void voiceClientStore
                .startForAgent(agentId, startRpc, stopRpc, {
                  autoOpenExplorer: shouldAutoOpen,
                  workspaceId,
                })
                .then((ok) => {
                  if (ok && shouldAutoOpen) close();
                });
            }}
          />
        )}

        {isBoundHere && (
          <>
            {isDesktopWeb && (
              <ActionButton
                label="Pin to sidebar"
                backgroundColor={theme.colors.surface2}
                textColor={theme.colors.foreground}
                onPress={() => {
                  voiceClientStore.openInExplorer(workspaceId, "reveal");
                  close();
                }}
              />
            )}
            <ActionButton
              label={state.muted ? "Unmute" : "Mute"}
              disabled={!hasLocalAudio}
              backgroundColor={theme.colors.surface2}
              textColor={theme.colors.foreground}
              onPress={() => voiceClientStore.toggleMute()}
            />
            <ActionButton
              label="Interrupt speech"
              disabled={!hasLocalAudio}
              backgroundColor={theme.colors.surface2}
              textColor={theme.colors.foreground}
              onPress={() => voiceClientStore.interruptSpeech()}
            />
            {isWorking && active ? (
              <ActionButton
                label="Cancel task"
                backgroundColor={theme.colors.surface2}
                textColor={theme.colors.statusDanger}
                onPress={() => handleCancelWork(active.sessionId)}
              />
            ) : null}
            <ActionButton
              label="Hang up"
              backgroundColor={theme.colors.statusDanger}
              textColor={theme.colors.accentForeground}
              onPress={() => {
                void voiceClientStore.stopActive(stopRpc, { cancelRunningWork: false }).then(close);
              }}
            />
          </>
        )}

        {isBoundElsewhere && active && (
          <>
            {isDesktopWeb && (
              <ActionButton
                label="Open sidebar"
                backgroundColor={theme.colors.surface2}
                textColor={theme.colors.foreground}
                onPress={() => {
                  voiceClientStore.openInExplorer(workspaceId, "reveal");
                  close();
                }}
              />
            )}
            <ActionButton
              label="End other call"
              backgroundColor={theme.colors.statusDanger}
              textColor={theme.colors.accentForeground}
              onPress={() => {
                void voiceClientStore.stopActive(stopRpc, { cancelRunningWork: false });
              }}
            />
          </>
        )}
      </View>
    </View>
  );
}

export function VoiceSidebarPanel({
  theme,
  layout,
  navigation,
  tab,
}: PluginWorkspacePanelProps) {
  const state = useLocalVoiceState();
  const stopRpc = useRpc(voiceStopRpc);
  const cancelWorkRpc = useRpc(voiceCancelWorkRpc);
  const active = state.remoteSession;
  const isConnecting = Boolean(state.connectingAgentId);
  const isLive = Boolean(active && (active.status === "live" || active.status === "connecting"));
  const isWorking = active?.workState === "working" || active?.workState === "awaiting_permission";
  const { setTitle } = tab;

  useEffect(() => {
    setTitle(
      isConnecting
        ? "Voice…"
        : isLive
          ? state.muted
            ? "Voice (Muted)"
            : "Voice Live"
          : "Voice",
    );
  }, [isConnecting, isLive, state.muted, setTitle]);

  return (
    <View
      style={{
        flex: 1,
        minHeight: 0,
        padding: layout.compact ? 12 : 16,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <View style={{ marginBottom: 12 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "700" }}>
          {isConnecting
            ? "Connecting Voice…"
            : isLive
              ? "Live Voice Session"
              : "GPT Voice"}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 2 }}>
          {active
            ? formatSessionHeader(active)
            : isConnecting
              ? "Opening WebRTC microphone & GPT-Live session…"
              : "Start voice from any conversation's Start voice pill or /voice command."}
        </Text>
      </View>

      {state.error && (
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            backgroundColor: theme.colors.surface1,
            marginBottom: 10,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{state.error}</Text>
        </View>
      )}

      {active && (
        <>
          <View
            style={{
              padding: 10,
              borderRadius: 8,
              backgroundColor: theme.colors.surface1,
              marginBottom: 10,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
              Status: {active.status} • Work: {active.workState}
              {active.pendingPermissionCount > 0
                ? ` (${active.pendingPermissionCount} approval pending)`
                : ""}
            </Text>
            {active.liveCaptionText ? (
              <Text style={{ color: theme.colors.foreground, fontSize: 13, marginTop: 6 }}>
                {active.liveCaptionRole === "user" ? "You: " : "Voice: "}
                {active.liveCaptionText}
              </Text>
            ) : null}
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
            {navigation?.openAgent && (
              <ActionButton
                label="Go to active session"
                backgroundColor={theme.colors.accent}
                textColor={theme.colors.accentForeground}
                onPress={() => {
                  navigation.openAgent({
                    agentId: active.agentId,
                    focusHost: Boolean(navigation.supportsFocusHost),
                  });
                }}
              />
            )}
            <ActionButton
              label={state.muted ? "Unmute" : "Mute"}
              disabled={!active || state.localSessionId !== active.sessionId}
              backgroundColor={theme.colors.surface2}
              textColor={theme.colors.foreground}
              onPress={() => voiceClientStore.toggleMute()}
            />
            <ActionButton
              label="Interrupt speech"
              disabled={!active || state.localSessionId !== active.sessionId}
              backgroundColor={theme.colors.surface2}
              textColor={theme.colors.foreground}
              onPress={() => voiceClientStore.interruptSpeech()}
            />
            {isWorking && (
              <ActionButton
                label="Cancel task"
                backgroundColor={theme.colors.surface2}
                textColor={theme.colors.statusDanger}
                onPress={() => {
                  void cancelWorkRpc({ sessionId: active.sessionId })
                    .then((res) => {
                      if (!res.canceled) {
                        voiceClientStore.setRemoteError(res.message);
                      }
                    })
                    .catch((err) => {
                      voiceClientStore.setRemoteError(
                        err instanceof Error ? err.message : String(err),
                      );
                    });
                }}
              />
            )}
            <ActionButton
              label="Hang up"
              backgroundColor={theme.colors.statusDanger}
              textColor={theme.colors.accentForeground}
              onPress={() => {
                void voiceClientStore.stopActive(stopRpc, { cancelRunningWork: false });
              }}
            />
            {state.pinnedToExplorer && (
              <ActionButton
                label="Unpin"
                backgroundColor={theme.colors.surface2}
                textColor={theme.colors.foregroundMuted}
                onPress={() => voiceClientStore.unpinExplorer()}
              />
            )}
          </View>

          <VoiceTranscriptList entries={active.recentTranscript} theme={theme} />
        </>
      )}
    </View>
  );
}

function VoiceFooterPopover({ theme, close }: PluginPopoverProps) {
  const state = useLocalVoiceState();
  const stopRpc = useRpc(voiceStopRpc);
  const cancelWorkRpc = useRpc(voiceCancelWorkRpc);
  const active = state.remoteSession;
  if (!active) return null;
  const isWorking = active.workState === "working" || active.workState === "awaiting_permission";

  return (
    <View style={{ padding: 14, backgroundColor: theme.colors.surface0 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
        Active Voice Call
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 2 }}>
        {formatSessionHeader(active)}
      </Text>
      {active.liveCaptionText ? (
        <Text style={{ color: theme.colors.foreground, fontSize: 12, marginTop: 8 }}>
          {active.liveCaptionRole === "user" ? "You: " : "Voice: "}
          {active.liveCaptionText}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
        {active.workspaceId && (
          <ActionButton
            label="Open Voice panel"
            backgroundColor={theme.colors.accent}
            textColor={theme.colors.accentForeground}
            onPress={() => {
              voiceClientStore.openInExplorer(active.workspaceId, "reveal");
              close();
            }}
          />
        )}
        <ActionButton
          label={state.muted ? "Unmute" : "Mute"}
          disabled={state.localSessionId !== active.sessionId}
          backgroundColor={theme.colors.surface2}
          textColor={theme.colors.foreground}
          onPress={() => voiceClientStore.toggleMute()}
        />
        {isWorking && (
          <ActionButton
            label="Cancel task"
            backgroundColor={theme.colors.surface2}
            textColor={theme.colors.statusDanger}
            onPress={() => {
              void cancelWorkRpc({ sessionId: active.sessionId })
                .then((res) => {
                  if (!res.canceled) {
                    voiceClientStore.setRemoteError(res.message);
                  }
                })
                .catch((err) => {
                  voiceClientStore.setRemoteError(
                    err instanceof Error ? err.message : String(err),
                  );
                });
            }}
          />
        )}
        <ActionButton
          label="Hang up"
          backgroundColor={theme.colors.statusDanger}
          textColor={theme.colors.accentForeground}
          onPress={() => {
            void voiceClientStore.stopActive(stopRpc, { cancelRunningWork: false }).then(close);
          }}
        />
      </View>
    </View>
  );
}

export function VoiceSidebarFooterItem({ openPopover }: PluginSidebarItemProps) {
  const state = useLocalVoiceState();
  const active = state.remoteSession;
  if (!active || (active.status !== "live" && active.status !== "connecting")) {
    return null;
  }
  const title = active.agentTitle?.trim();
  const label = state.muted
    ? "Voice Muted"
    : title
      ? `Voice Live • ${title.slice(0, 22)}`
      : "Voice Live";
  return (
    <SidebarRow
      icon={state.muted ? "MicOff" : "AudioLines"}
      label={label}
      active
      onPress={() => openPopover(VoiceFooterPopover)}
    />
  );
}

export function VoiceComposerPill({
  workspaceId,
  agentId,
  layout,
  openPopover,
}: PluginComposerPillItemProps) {
  const state = useLocalVoiceState();
  const settings = useSettings(gptVoiceSettings);
  const startRpc = useRpc(voiceStartRpc);
  const stopRpc = useRpc(voiceStopRpc);
  const autoOpenPref =
    settings.status === "ready"
      ? settings.values.autoOpenExplorer
      : DEFAULT_GPT_VOICE_SETTINGS.autoOpenExplorer;
  const active = state.remoteSession;
  const isBoundHere = active?.agentId === agentId || state.localAgentId === agentId;
  const isBoundElsewhere = Boolean(active && active.agentId !== agentId);
  const isConnectingHere = state.connectingAgentId === agentId;
  const isDesktopWeb = Platform.OS === "web" && !layout.compact;

  useEffect(() => {
    if (!isDesktopWeb || !autoOpenPref || !state.pinnedToExplorer) return;
    if (!active || (active.status !== "live" && active.status !== "connecting")) return;
    voiceClientStore.followWorkspaceIfPinned(workspaceId);
  }, [isDesktopWeb, autoOpenPref, state.pinnedToExplorer, active, workspaceId]);

  const directDesktopMode = isDesktopWeb && autoOpenPref && state.supported;

  const label = isConnectingHere
    ? "Voice…"
    : isBoundHere
      ? state.muted
        ? "Voice (Muted)"
        : active?.workState === "awaiting_permission"
          ? "Voice • Approval"
          : active?.workState === "working"
            ? "Voice • Working"
            : "Voice Live"
      : isBoundElsewhere
        ? "Voice (Other Chat)"
        : directDesktopMode
          ? "Start voice"
          : "Voice";

  return (
    <ComposerPill
      icon={isBoundHere ? (state.muted ? "MicOff" : "AudioLines") : "Mic"}
      label={label}
      onPress={() => {
        if (!directDesktopMode) {
          openPopover(VoicePopover);
          return;
        }
        if (isBoundHere || isBoundElsewhere || isConnectingHere) {
          voiceClientStore.openInExplorer(workspaceId, "reveal");
          return;
        }
        void voiceClientStore.startForAgent(agentId, startRpc, stopRpc, {
          autoOpenExplorer: true,
          workspaceId,
        });
      }}
    />
  );
}

export function VoiceTranscriptTimelineItem({
  theme,
  item,
}: PluginTimelineItemProps<VoiceTranscriptEntry>) {
  const isUser = item.data.role === "user";
  return (
    <View
      style={{
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
        marginVertical: 4,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
        {isUser ? "You (Voice)" : "Voice Assistant"}
      </Text>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, marginTop: 2 }}>
        {item.data.text}
      </Text>
    </View>
  );
}

export function VoiceContextSyncTimelineItem({
  theme,
  item,
}: PluginTimelineItemProps<VoiceContextSyncData>) {
  return (
    <View
      style={{
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        marginVertical: 3,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        Synced {item.data.syncedTurns} spoken turn{item.data.syncedTurns === 1 ? "" : "s"} to coding
        agent context
        {item.data.summaryPreview ? `: ${item.data.summaryPreview}` : ""}
      </Text>
    </View>
  );
}
