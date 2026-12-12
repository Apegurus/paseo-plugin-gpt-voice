import { AgentActivity } from "./activity";
import { Transcript, CallControls } from "./live-call";
import { AudioOptions, CallHeader, Setup } from "./audio";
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
import { memo, useEffect, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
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

type Page = "Transcript" | "Agent activity" | "Call options" | "Review" | "Decisions";

// Each visited page owns a scroll container for this call. In particular, switching
// modes must not destroy the review editor or its selection and preview.
const CallPage = memo(
  function CallPage({ name, current, children }: { name: Page; current: Page; children: ReactNode }) {
    const visible = name === current;
    const [visited, setVisited] = useState(false);
    useEffect(() => {
      if (visible) setVisited(true);
    }, [visible]);
    if (!visible && !visited) return null;
    return (
      <ScrollView
        accessibilityLabel={name}
        style={{ display: visible ? "flex" : "none", flex: 1, minHeight: 0 }}
        contentContainerStyle={{ gap: 12, padding: 12 }}
      >
        {children}
      </ScrollView>
    );
  },
  (previous, next) =>
    // Update on entry and exit, skip caption-driven rerenders of hidden review lists.
    previous.name === next.name && previous.name !== previous.current && next.name !== next.current,
);

type Place = {
  requestId?: string;
  initialView?: "Agent activity" | "Call options";
  theme: Theme;
  workspaceId?: string;
  agentId?: string;
  compact?: boolean;
  openScreen: PluginPopoverProps["openScreen"];
  navigation?: PluginScreenProps["navigation"];
};
function VoiceSurface({
  initialView,
  requestId,
  theme,
  workspaceId,
  agentId,
  compact,
  openScreen,
  navigation,
}: Place) {
  const state = useLocalVoiceState();
  const settings = useSettings(gptVoiceSettings);
  const start = useRpc(voiceStartRpc),
    stop = useRpc(voiceStopRpc),
    control = useRpc(voiceControlRpc);
  const [page, setPage] = useState<Page>(initialView ?? "Transcript");
  const [short, setShort] = useState(!!compact);
  const [narrow, setNarrow] = useState(!!compact);
  const [steer, setSteer] = useState(false);
  const [setup, setSetup] = useState(false);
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
    setShowHistory(false);
    setPreparing(false);
    if (active) setSwitching(false);
  }, [active?.sessionId, agentId]);
  useEffect(() => {
    setPage(initialView ?? "Transcript");
    setSteer(false);
  }, [active?.sessionId, agentId, initialView, requestId]);
  useEffect(() => {
    if (state.replacement?.agentId === agentId && state.replacement) setMode(state.replacement.mode);
  }, [state.replacement, agentId]);
  if (own && active && !other) {
    const live = page === "Transcript";
    const options = page === "Call options";
    const open = (next: Page, steering = false) => {
      setSteer(steering);
      setPage(next);
    };
    const modeNote =
      active.mode === "brainstorm"
        ? "Brainstorm · No delegation or automatic sync"
        : active.mode === "draft" || active.holding
          ? "Draft · Holding notes and requests for review"
          : null;
    const review = receipt?.unavailable
      ? "Recovery unavailable. Copy unsent text now."
      : receipt?.uncertain
        ? "Delivery unconfirmed"
        : receipt?.drafts
          ? "Unsent drafts"
          : null;
    const problem = state.error || active.lastError;
    const heading = (
      <View style={{ gap: 4 }}>
        <Label theme={theme} bold>
          {currentTitle}
        </Label>
        <Label theme={theme} muted>
          {[active.provider, active.model, active.modeLabel].filter(Boolean).join(" · ")}
        </Label>
        {problem && (
          <Label theme={theme} warn>
            {problem}
          </Label>
        )}
        {modeNote && (
          <Label theme={theme} warn>
            {modeNote}
          </Label>
        )}
      </View>
    );
    return (
      <View
        style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}
        onLayout={({ nativeEvent: { layout } }) => {
          if (layout.height) setShort(layout.height <= 500);
          if (layout.width) setNarrow(layout.width <= 345);
        }}
      >
        <CallHeader
          theme={theme}
          started={receipt?.call.started}
          muted={state.muted}
          compact={short}
          onDevices={options ? undefined : () => open("Call options")}
        />
        <View style={{ display: live ? "flex" : "none", flex: 1, minHeight: 0 }}>
          {live && (!agentId || problem || modeNote || review || active.pendingPermissionCount > 0) && (
            <ScrollView
              style={{ flexGrow: 0, maxHeight: "28%" }}
              contentContainerStyle={{ gap: 5, paddingHorizontal: 14, paddingVertical: 6 }}
            >
              {!agentId && (
                <Label theme={theme} bold>
                  Bound to {currentTitle}
                </Label>
              )}
              {problem && (
                <Label theme={theme} warn>
                  {problem}
                </Label>
              )}
              {active.pendingPermissionCount > 0 && (
                <Button
                  theme={theme}
                  label="Approval needed · See details"
                  onPress={() => open("Agent activity")}
                />
              )}
              {review && <Button theme={theme} label={review + " · Review"} onPress={() => open("Review")} />}
              {modeNote && <Button theme={theme} label={modeNote} onPress={() => open("Call options")} />}
            </ScrollView>
          )}
          <Transcript
            key={active.sessionId}
            session={active}
            theme={theme}
            compact={short}
            narrow={narrow}
            large={state.largeCaptions}
          />
        </View>
        <View key={active.sessionId} style={{ display: live ? "none" : "flex", flex: 1, minHeight: 0 }}>
          <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
            <Row>
              <Button theme={theme} label="Transcript" onPress={() => open("Transcript")} />
              {!options && <Button theme={theme} label="Call options" onPress={() => open("Call options")} />}
            </Row>
          </View>
          <CallPage name="Call options" current={page}>
            {heading}
            <Row>
              <Button theme={theme} label="Open bound chat" onPress={() => go(active.agentId)} />
              {state.pinnedToExplorer && (
                <Button
                  theme={theme}
                  label="Unpin"
                  onPress={() => store.unpinExplorer(workspaceId ?? active.workspaceId)}
                />
              )}
            </Row>
            <Row>
              <Button
                theme={theme}
                label={active.pendingPermissionCount ? "Agent activity · Approval needed" : "Agent activity"}
                onPress={() => open("Agent activity")}
              />
              <Button theme={theme} label="Decisions" onPress={() => open("Decisions")} />
              <Button theme={theme} label="Review transcript and sync" onPress={() => open("Review")} />
            </Row>
            <AudioOptions theme={theme} visible={options} />
            {modes(active.mode, true)}
            {active.holding && active.mode === "ordinary" && (
              <Button
                theme={theme}
                label="Resume ordinary voice"
                onPress={() => change({ mode: "ordinary" })}
              />
            )}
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
                selected={state.largeCaptions}
                onPress={() => store.toggleCaptions()}
              />
            </Row>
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
            {receipt && <Summary theme={theme} r={receipt} />}
          </CallPage>
          <CallPage name="Agent activity" current={page}>
            {heading}
            <AgentActivity
              theme={theme}
              session={active}
              visible={page === "Agent activity"}
              go={go}
              steer={() => open("Review", true)}
            />
            {receipt && <Summary theme={theme} r={receipt} />}
          </CallPage>
          {receipt &&
            (["Review", "Decisions"] as const).map((name) => (
              <CallPage key={name} name={name} current={page}>
                {heading}
                <CallReview
                  theme={theme}
                  call={receipt.call}
                  revision={receipt.revision}
                  visible={page === name}
                  steerInitially={name === "Review" && steer}
                  disabled={active.mode === "brainstorm"}
                  decisions={name === "Decisions"}
                />
              </CallPage>
            ))}
        </View>
        <CallControls theme={theme} compact={short} muted={state.muted} />
      </View>
    );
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
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 12, paddingBottom: 16 }}>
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
        {own && active && other && (
          <>
            <CallHeader theme={theme} started={receipt?.call.started} muted={state.muted} compact />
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
          </>
        )}
        {receipt && !active && (
          <>
            {!switching && !showHistory && <Summary theme={theme} r={receipt} />}
            <Button
              theme={theme}
              label={showHistory ? "Hide call details" : "Review transcript and sync"}
              onPress={() => setShowHistory(!showHistory)}
            />
            {showHistory && (
              <CallReview
                key={receipt.call.sessionId}
                call={receipt.call}
                theme={theme}
                revision={receipt.revision}
              />
            )}
          </>
        )}
      </ScrollView>
      {own && <CallControls theme={theme} compact muted={state.muted} />}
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
      requestId={props.params.requestId}
      initialView={
        props.params.work === "1"
          ? "Agent activity"
          : props.params.options === "1"
            ? "Call options"
            : undefined
      }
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
      <VoiceSurface {...props} compact initialView="Call options" />
    </View>
  );
}
export function VoiceSidebarFooterItem({ openPopover }: PluginSidebarItemProps) {
  const state = useLocalVoiceState();
  if (!state.remoteSession && !state.receipt && !state.error) return null;
  const owner = state.remoteSession && store.credentials()?.sessionId === state.remoteSession.sessionId;
  return (
    <SidebarRow
      icon="AudioLines"
      label={
        !state.remoteSession
          ? "Last voice call"
          : !owner
            ? "Voice in another window"
            : state.muted
              ? "Voice muted · Options"
              : "Voice live · Options"
      }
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
