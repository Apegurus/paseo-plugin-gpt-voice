import { AgentActivity, CallControls } from "./activity";
import { readDevices } from "./web";
import { LiveAudio, Setup } from "./audio";
import {
  useRpc,
  useSettings,
  useAgent,
  useAgents,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  type PluginPopoverProps,
  type PluginSidebarItemProps,
  type PluginTimelineItemProps,
  type PluginWorkspacePanelProps,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, SidebarRow, Shortcut } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, useRef } from "react";
import { Text, View, type ScrollView as ScrollRef } from "react-native";
import {
  voiceStartRpc,
  voiceStopRpc,
  voiceControlRpc,
  type VoiceContextSyncData,
  type VoiceTranscriptEntry,
} from "../shared/contracts";
import { gptVoiceSettings } from "../shared/settings";
import { useLocalVoiceState, voiceClientStore as store } from "./voice-store";
import { Button, Label, Row, type Theme } from "./controls";
import { CallReview, Summary } from "./review";

type Place = {
  work?: boolean;
  theme: Theme;
  workspaceId?: string;
  agentId?: string;
  compact?: boolean;
  openScreen: PluginPopoverProps["openScreen"];
  navigation?: PluginScreenProps["navigation"];
};
function VoiceSurface({ work, theme, workspaceId, agentId, compact, openScreen, navigation }: Place) {
  const state = useLocalVoiceState();
  const settings = useSettings(gptVoiceSettings);
  const start = useRpc(voiceStartRpc),
    stop = useRpc(voiceStopRpc),
    control = useRpc(voiceControlRpc);
  const [tab, setTab] = useState(work ? "Agent activity" : "Transcript");
  const [large, setLarge] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [quiet, setQuiet] = useState(() => readDevices().quiet);
  const [steer, setSteer] = useState(false);
  const [setup, setSetup] = useState(false);
  const scroll = useRef<ScrollRef>(null);
  const positions = useRef<Record<string, number>>({});
  const live = useRef(true);
  const [jump, setJump] = useState(false);
  const toLive = () => {
    live.current = true;
    setJump(false);
    scroll.current?.scrollToEnd({ animated: false });
  };
  const [preparing, setPreparing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [mode, setMode] = useState<"ordinary" | "brainstorm" | "draft">(
    state.replacement?.mode ?? "ordinary",
  );
  const active = state.remoteSession;
  const ref = store.credentials();
  const own = !!active && ref?.sessionId === active.sessionId;
  const target = useAgent(agentId ?? "");
  const other = !!agentId && !!active && agentId !== active.agentId;
  const previous = state.receipt;
  const receipt =
    active?.receipt ??
    (!active && (!agentId || previous?.call.agentId === agentId || switching) ? previous : null);
  const follow = !!active && tab === "Transcript" && !showHistory && !quiet;
  const targetTitle = target?.title ?? agentId;
  const currentTitle = active?.agentTitle ?? active?.agentId;
  const begin = () => {
    if (!agentId || settings.status !== "ready") return;
    setSwitching(false);
    setPreparing(false);
    void store
      .startForAgent(agentId, start, stop, {
        workspaceId,
        mode,
        concise: quiet,
        autoOpenExplorer: !compact && settings.values.autoOpenExplorer,
      })
      .then((ok) => {
        if (ok && mode === "ordinary") store.rememberDisclosure(agentId, settings.revision);
      });
  };
  const go = (id: string) =>
    navigation
      ? navigation.openAgent({ agentId: id })
      : openScreen({ screenId: "voice-home", params: { go: id } });
  const change = (input: { mode?: "ordinary" | "draft" | "brainstorm"; concise?: boolean }) => {
    if (ref)
      void control({ ...ref, ...input })
        .then((s) => {
          if (store.credentials() === ref) store.setRemoteSession(s);
        })
        .catch(() => store.setRemoteError("Could not change mode. Use the window that started this call."));
  };
  const modes = (value: typeof mode, live: boolean) => (
    <Row>
      {(["ordinary", "brainstorm", "draft"] as const).map((m) => (
        <Button
          key={m}
          theme={theme}
          selected={value === m}
          label={m === "ordinary" ? "Voice" : m === "brainstorm" ? "Brainstorm" : "Draft"}
          onPress={() => (live ? change({ mode: m }) : setMode(m))}
        />
      ))}
    </Row>
  );
  useEffect(() => {
    setTab(work ? "Agent activity" : "Transcript");
    setShowHistory(false);
    setSteer(false);
    positions.current = {};
    live.current = true;
    setJump(false);
    if (active) setSwitching(false);
    if (work) setQuiet(false);
  }, [active?.sessionId, work]);
  useEffect(() => {
    if (state.replacement?.agentId === agentId && state.replacement) setMode(state.replacement.mode);
  }, [state.replacement, agentId]);
  function openTab(t: string) {
    setTab(t);
    setShowHistory(false);
    setSteer(false);
    setJump(false);
    const y = positions.current[t];
    live.current = y === undefined;
    setTimeout(() => scroll.current?.scrollTo({ y: y ?? 0, animated: false }), 0);
  }
  return (
    <View style={{ flex: 1, minHeight: 0, gap: 10, padding: 12, backgroundColor: theme.colors.surface0 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.colors.accent, fontSize: 12, letterSpacing: 1.6, fontWeight: "700" }}>
          {active ? (own ? "GPT VOICE   ·   THIS WINDOW" : "GPT VOICE   ·   OBSERVER") : "GPT VOICE"}
        </Text>
        {active && (
          <Text numberOfLines={2} style={{ color: theme.colors.foreground, fontSize: 20, fontWeight: "700" }}>
            {own ? currentTitle : "Voice in another window"}
          </Text>
        )}
        {own && active && (
          <Label theme={theme} muted>
            {[active.provider, active.model, active.modeLabel].filter(Boolean).join(" · ")}
          </Label>
        )}
      </View>

      {active && (
        <Row>
          <Button theme={theme} label="Open bound chat" onPress={() => go(active.agentId)} />
          {workspaceId && state.pinnedToExplorer && (
            <Button theme={theme} label="Unpin" onPress={() => store.unpinExplorer(workspaceId)} />
          )}
        </Row>
      )}
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 12, paddingBottom: 16 }}
        scrollEventThrottle={100}
        onScroll={(e) => {
          const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
          const near = contentSize.height - contentOffset.y - layoutMeasurement.height < 40;
          positions.current[tab] = contentOffset.y;
          if (follow) {
            live.current = near;
            setJump(!near);
          }
        }}
        onContentSizeChange={() => {
          if (follow && live.current) scroll.current?.scrollToEnd({ animated: false });
        }}
      >
        {state.error && (
          <>
            <Label theme={theme} warn>
              {state.error}
            </Label>
            <Button theme={theme} label="Troubleshoot setup" onPress={() => setSetup(!setup)} />
            {setup && (
              <>
                <Setup theme={theme} />
                <Button theme={theme} label="Open GPT Voice settings" onPress={() => store.openSettings()} />
              </>
            )}
          </>
        )}
        {active?.lastError && (
          <Label theme={theme} warn>
            {active.lastError}
          </Label>
        )}
        {switching && !active && receipt && (
          <View style={{ gap: 8 }}>
            <Label theme={theme} bold>
              Previous call · {receipt.call.agentId}
            </Label>
            <Summary theme={theme} r={receipt} />
            <Button
              theme={theme}
              primary
              label="Keep drafts there and continue"
              onPress={() => {
                setSwitching(false);
                setPreparing(false);
                setShowHistory(false);
              }}
            />
          </View>
        )}
        {!active && !state.connectingAgentId && !switching && (
          <>
            {!state.supported ? (
              <Label theme={theme}>Open Paseo desktop or secure web with microphone access.</Label>
            ) : !agentId ? (
              <Label theme={theme}>Choose a conversation and open its Voice control to begin.</Label>
            ) : (
              <>
                <Label theme={theme} bold>
                  {targetTitle}
                </Label>
                <Label theme={theme} muted>
                  Audio, recent chat, an outline and live updates go to the voice service. Anyone with access
                  to this conversation can read its transcript, receipts and recovery drafts. Change sync in
                  GPT Voice settings.{" "}
                  {settings.status === "ready" && settings.values.syncContextOnHangup
                    ? "Eligible notes sync on ordinary hang-up. Ending in Brainstorm or with draft capture active holds all unsent notes for review."
                    : "Automatic sync is off."}{" "}
                  Brainstorm notes require review.
                </Label>
                {modes(mode, false)}
                {mode !== "ordinary" && (
                  <Label theme={theme} warn>
                    Agent messages stay on hold. Review before sharing.
                  </Label>
                )}
                <Button
                  theme={theme}
                  primary
                  label={state.replacement?.agentId === agentId ? "Start replacement call" : "Start voice"}
                  disabled={settings.status !== "ready"}
                  onPress={begin}
                />
                {settings.status !== "ready" && (
                  <Button
                    theme={theme}
                    label="Check GPT Voice settings"
                    onPress={() => store.openSettings()}
                  />
                )}
              </>
            )}
          </>
        )}
        {!!state.connectingAgentId && <Label theme={theme}>Connecting…</Label>}
        {own && active && (
          <>
            {receipt && (
              <LiveAudio theme={theme} started={receipt.call.started} muted={state.muted}>
                <Button
                  theme={theme}
                  label={
                    active.mode === "brainstorm"
                      ? "Brainstorm"
                      : active.mode === "draft"
                        ? "Draft mode"
                        : "Call options"
                  }
                  selected={advanced}
                  onPress={() => setAdvanced(!advanced)}
                />
                <Button
                  theme={theme}
                  label={quiet ? "Expand" : "Compact"}
                  selected={quiet}
                  onPress={() => setQuiet(!quiet)}
                />
                {active.concise && (
                  <Label theme={theme} muted>
                    Concise
                  </Label>
                )}
              </LiveAudio>
            )}
            {other && (
              <View style={{ gap: 8 }}>
                <Label theme={theme}>
                  Switch from {currentTitle} to {targetTitle}? Unsent drafts stay in the original chat.
                </Label>
                {preparing ? (
                  <Row>
                    <Button
                      theme={theme}
                      label="End call and review"
                      onPress={() => {
                        setSwitching(true);
                        void store.stopActive(stop);
                      }}
                    />
                    <Button theme={theme} label="Keep current call" onPress={() => setPreparing(false)} />
                  </Row>
                ) : (
                  <Button theme={theme} label="Switch voice here" onPress={() => setPreparing(true)} />
                )}
              </View>
            )}
            {advanced && (
              <>
                {modes(active.mode, true)}
                <Row>
                  <Button
                    theme={theme}
                    label="Concise updates"
                    selected={active.concise}
                    onPress={() => change({ concise: !active.concise })}
                  />
                  <Button
                    theme={theme}
                    label="Large captions"
                    selected={large}
                    onPress={() => setLarge(!large)}
                  />
                </Row>
                <Label theme={theme} muted>
                  All movement is instant. Adjust type size and contrast in Paseo or your browser.
                </Label>
                <Row>
                  {[
                    ["toggle-voice", "Voice"],
                    ["mute-voice", "Mute"],
                    ["interrupt-voice", "Interrupt"],
                    ["show-work", "Work"],
                  ].map(([id, label]) => (
                    <Row key={id}>
                      <Label theme={theme} muted>
                        {label}
                      </Label>
                      <Shortcut action={id} />
                    </Row>
                  ))}
                </Row>
              </>
            )}
            {active.holding && active.mode === "ordinary" && (
              <>
                <Label theme={theme} warn>
                  Draft capture is holding new instructions and notes for review.
                </Label>
                <Button
                  theme={theme}
                  label="Resume ordinary voice"
                  onPress={() => change({ mode: "ordinary" })}
                />
              </>
            )}
            {active.mode !== "ordinary" && (
              <Label theme={theme} warn>
                {active.mode === "brainstorm"
                  ? "No delegation or automatic sync. Switch to Voice before sharing."
                  : "Capture a draft for review. No automatic handoff."}
              </Label>
            )}
            <AgentActivity
              theme={theme}
              session={active}
              detail={!quiet && tab === "Agent activity"}
              go={go}
              steer={() => {
                setSteer(true);
                setQuiet(false);
                setShowHistory(true);
                setTab("Transcript");
                setTimeout(toLive, 100);
              }}
            />
            {!quiet && (
              <>
                <Row>
                  {["Transcript", "Agent activity", "Decisions"].map((t) => (
                    <Button theme={theme} key={t} selected={tab === t} label={t} onPress={() => openTab(t)} />
                  ))}
                </Row>
                {tab === "Agent activity" && receipt && <Summary theme={theme} r={receipt} />}
              </>
            )}
            {quiet && receipt && <Summary theme={theme} r={receipt} />}
          </>
        )}
        {receipt && (!active || !quiet) && (
          <>
            {!active && !switching && !showHistory && <Summary theme={theme} r={receipt} />}
            {tab !== "Decisions" && (
              <Button
                theme={theme}
                label={showHistory ? "Hide call details" : "Review transcript and sync"}
                onPress={() => {
                  setSteer(false);
                  setShowHistory(!showHistory);
                }}
              />
            )}
            {(showHistory || tab === "Decisions") && (
              <CallReview
                key={receipt.call.sessionId}
                steerInitially={steer}
                call={receipt.call}
                theme={theme}
                revision={receipt.revision}
                decisions={tab === "Decisions"}
                disabled={active?.mode === "brainstorm"}
              />
            )}
          </>
        )}
        {own && follow && active && (
          <>
            {!active.recentTranscript.length && !active.liveCaptionText && (
              <Label theme={theme} muted>
                Final captions will appear here.
              </Label>
            )}
            {active.recentTranscript.map((t) => (
              <View
                key={t.id}
                style={{
                  gap: 5,
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: 12,
                  backgroundColor: t.role === "user" ? theme.colors.surface1 : theme.colors.surface0,
                }}
              >
                <Text
                  style={{
                    fontWeight: "600",
                    color: t.role === "user" ? theme.colors.accent : theme.colors.foregroundMuted,
                  }}
                >
                  {t.role === "user" ? "You" : "Voice"} · {new Date(t.observedAt).toLocaleTimeString()}
                </Text>
                <Text
                  selectable
                  accessibilityLiveRegion="polite"
                  style={{
                    fontSize: large ? 21 : 15,
                    lineHeight: large ? 29 : 22,
                    color: theme.colors.foreground,
                  }}
                >
                  {t.text}
                </Text>
              </View>
            ))}
            {!!active.liveCaptionText && (
              <Text style={{ fontSize: large ? 21 : 15, color: theme.colors.foregroundMuted }}>
                {active.liveCaptionText}
              </Text>
            )}
          </>
        )}
      </ScrollView>
      {follow && jump && <Button theme={theme} label="Jump to live" onPress={toLive} />}
      {own && <CallControls theme={theme} muted={state.muted} />}
      {!own && state.connectingAgentId && (
        <Button theme={theme} label="Cancel start" onPress={() => void store.stopActive(stop)} />
      )}
    </View>
  );
}
export function VoiceSidebarPanel(props: PluginWorkspacePanelProps) {
  const targets = useAgents({
    hosts: [props.host.id],
    where: (a) => a.workspaceId === props.workspaceId && !a.background && a.status !== "closed",
  });
  return <VoiceSurface {...props} agentId={targets.length === 1 ? targets[0].id : undefined} />;
}
export function VoiceScreen(props: PluginScreenProps) {
  const go = props.params.go;
  useEffect(() => {
    if (go) props.navigation?.openAgent({ agentId: go });
  }, [go, props.navigation]);
  return (
    <VoiceSurface
      {...props}
      work={props.params.work === "1"}
      agentId={props.params.agentId}
      workspaceId={props.params.workspaceId}
    />
  );
}
export function VoicePopover(props: PluginComposerPillPopoverProps) {
  return (
    <View style={{ height: 430, maxWidth: 420 }}>
      <VoiceSurface {...props} compact={props.layout.compact} />
    </View>
  );
}
function Footer(props: PluginPopoverProps) {
  return (
    <View style={{ height: 430, maxWidth: 380 }}>
      <VoiceSurface {...props} compact />
    </View>
  );
}
export function VoiceSidebarFooterItem({ openPopover }: PluginSidebarItemProps) {
  const state = useLocalVoiceState();
  if (!state.remoteSession && !state.receipt && !state.error) return null;
  return (
    <SidebarRow
      icon="AudioLines"
      label={state.remoteSession ? (state.muted ? "Voice muted" : "Voice live") : "Voice receipt"}
      active={!!state.remoteSession}
      onPress={() => openPopover(Footer)}
    />
  );
}
export function VoiceComposerPill({
  agentId,
  workspaceId,
  layout,
  openPopover,
}: PluginComposerPillItemProps) {
  const state = useLocalVoiceState();
  const settings = useSettings(gptVoiceSettings);
  const active = state.remoteSession;
  useEffect(() => {
    if (
      !layout.compact &&
      settings.status === "ready" &&
      settings.values.autoOpenExplorer &&
      state.pinnedToExplorer
    )
      store.followWorkspaceIfPinned(workspaceId);
  }, [layout.compact, settings.status, state.pinnedToExplorer, workspaceId, active?.sessionId]);
  return (
    <ComposerPill
      icon={state.muted ? "MicOff" : "Mic"}
      label={active ? (active.agentId === agentId ? "Voice live" : "Switch voice here") : "Voice"}
      onPress={() => openPopover(VoicePopover)}
    />
  );
}
export function VoiceTranscriptTimelineItem({ theme, item }: PluginTimelineItemProps<VoiceTranscriptEntry>) {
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
      <Text style={{ color: theme.colors.foreground, fontSize: 13, marginTop: 2 }}>{item.data.text}</Text>
    </View>
  );
}

export function VoiceContextSyncTimelineItem({ theme, item }: PluginTimelineItemProps<VoiceContextSyncData>) {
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
        Synced {item.data.syncedTurns} spoken turn{item.data.syncedTurns === 1 ? "" : "s"} to coding agent
        context
        {item.data.summaryPreview ? `: ${item.data.summaryPreview}` : ""}
      </Text>
    </View>
  );
}
