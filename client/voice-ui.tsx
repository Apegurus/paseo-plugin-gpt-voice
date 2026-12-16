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
import { Icon, ComposerPill, ScrollView, SidebarRow, Shortcut } from "@getpaseo/plugin/client/ui";
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import {
  voiceStartRpc,
  voiceStopRpc,
  voiceControlRpc,
  type VoiceContextSyncData,
  type VoiceTranscriptEntry,
} from "../shared/contracts";
import { gptVoiceSettings } from "../shared/settings";
import { useLocalVoiceState, voiceClientStore as store } from "./voice-store";
import {
  Button,
  Choices,
  column,
  Entry,
  Fold,
  Heading,
  Label,
  Pair,
  Row,
  Section,
  type Theme,
} from "./controls";
import { CallReview, Summary, turnCount } from "./review";

type Page = "Transcript" | "Agent activity" | "Call options" | "Review" | "Decisions";

type Mode = "ordinary" | "brainstorm";
function ConversationMode({
  theme,
  value,
  onChange,
  notes,
}: {
  theme: Theme;
  value: Mode;
  onChange: (mode: Mode) => void;
  // Brainstorm discussion joins the notes when the call ends.
  notes: boolean;
}) {
  return (
    <Choices
      theme={theme}
      label="Conversation mode"
      items={[
        ["ordinary", "Voice", "Speak naturally. Voice can send your requests directly to your agent."],
        ["brainstorm", "Brainstorm", "Talk it through. Requests to your agent are off."],
      ]}
      value={value}
      onChange={onChange}
      helpLabel="Compare modes"
      help={
        <>
          <Label theme={theme} bold>
            What reaches your agent?
          </Label>
          <Label theme={theme} small>
            <ModeName theme={theme}>Voice</ModeName> can talk things through with you or ask your agent to do
            work. Ask for Voice’s own opinion to keep the answer conversational.
          </Label>
          <Label theme={theme} small>
            <ModeName theme={theme}>Brainstorm</ModeName> blocks new requests and manual sends while you talk
            it through.{" "}
            {notes
              ? "What you say there reaches your agent only in the notes when the call ends."
              : "The plugin sends none of it unless you select it yourself. Voice still remembers it until the call ends."}
          </Label>
          <Label theme={theme} small>
            Everything said in Voice can travel with a request and appears in the notes when the call ends.{" "}
            {notes
              ? "To keep Brainstorm out of the notes, turn off “Include Brainstorm in the notes” in Settings."
              : "For anything the agent should never see, keep the whole call in Brainstorm."}
          </Label>
          <Label theme={theme} muted small>
            Both modes save the transcript here. Switching modes leaves existing work running. Approvals stay
            in Paseo.
          </Label>
        </>
      }
    />
  );
}

function ModeName({ theme, children }: { theme: Theme; children: string }) {
  return (
    <Label theme={theme} small bold accent>
      {children}
    </Label>
  );
}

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
        contentContainerStyle={{
          ...column,
          gap: 18,
          paddingHorizontal: 18,
          paddingTop: 10,
          paddingBottom: 24,
        }}
      >
        {children}
      </ScrollView>
    );
  },
  (previous, next) =>
    // Update on entry and exit, skip caption-driven rerenders of hidden review lists.
    previous.name === next.name && previous.name !== previous.current && next.name !== next.current,
);

function Sharing({
  theme,
  repeat,
  auto,
  brainstorm,
  ready,
  mode,
}: {
  theme: Theme;
  // The notes include what was said in Brainstorm.
  brainstorm: boolean;
  repeat: boolean;
  auto: boolean;
  ready: boolean;
  mode: Mode;
}) {
  const details = (
    <>
      <Pair theme={theme} label="Voice">
        <Label theme={theme} small>
          OpenAI receives audio, recent chat, an outline and live updates.
        </Label>
      </Pair>
      <Pair theme={theme} label="Chat">
        <Label theme={theme} small>
          {mode === "ordinary" ? "Requests can start work hands-free." : "Agent requests are off."} People in
          this chat can read the transcript.
        </Label>
      </Pair>
      <Pair theme={theme} label="Sync">
        <Label theme={theme} small>
          {!ready
            ? "Check settings before starting."
            : !auto
              ? "Automatic sync is off."
              : brainstorm
                ? mode !== "ordinary"
                  ? "No request is sent in Brainstorm. When the call ends, notes of what was said go to the agent."
                  : "When the call ends, notes of what was said go to the agent, Brainstorm included."
                : mode !== "ordinary"
                  ? "Nothing said in Brainstorm is sent. Notes from Voice mode still go out when the call ends."
                  : "When the call ends, notes of what was said in Voice mode go to the agent."}
        </Label>
      </Pair>
      {auto && (
        <Label theme={theme} muted small>
          {brainstorm
            ? "Change sync, or keep Brainstorm out of the notes, in Settings."
            : "Brainstorm stays out of the notes. Change sync in Settings."}
        </Label>
      )}
      {!ready && (
        <Button theme={theme} label="Check GPT Voice settings" onPress={() => store.openSettings()} />
      )}
    </>
  );
  // Only fold a disclosure the user has already seen in this conversation,
  // in this window and under the same saved settings.
  if (repeat && mode === "ordinary")
    return (
      <Fold
        theme={theme}
        label="Sharing details"
        icon="Shield"
        detail={auto ? "Eligible notes sync on hang-up" : "Automatic sync is off"}
      >
        {details}
      </Fold>
    );
  return <Section theme={theme}>{details}</Section>;
}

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
  // A host that saved its settings before this option existed has it on.
  const brainstormNotes =
    settings.status === "ready" &&
    settings.values.syncContextOnHangup &&
    settings.values.syncBrainstormNotes !== false;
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
  const [mode, setMode] = useState<Mode>(state.replacement?.mode ?? "ordinary");
  const active = state.remoteSession;
  const ref = store.credentials();
  const own = !!active && ref?.sessionId === active.sessionId;
  const ending = active?.status === "closing";
  const target = useAgent(agentId ?? "");
  const other = !!agentId && !!active && agentId !== active.agentId;
  const previous = state.receipt;
  const receipt =
    active?.receipt ??
    (!active && (!agentId || previous?.call.agentId === agentId || switching) ? previous : null);
  const prior = useAgent(previous?.call.agentId ?? "");
  const previousTitle = prior?.title ?? previous?.call.agentId;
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
  const change = (input: { mode?: Mode; concise?: boolean }) => {
    if (ref)
      void control({ ...ref, ...input })
        .then((s) => {
          if (store.credentials() === ref) store.setRemoteSession(s);
        })
        .catch(() => store.setRemoteError("Could not change mode. Use the window that started this call."));
  };
  useEffect(() => {
    setShowHistory(false);
    setPreparing(false);
    if (active) setSwitching(false);
  }, [active?.sessionId, agentId]);
  // A command can arrive before the first owner snapshot. Consume it once
  // on hydration so starting another call here opens the live transcript.
  const handled = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    // An observer command must never carry into a future owner session.
    // Keep an owner's request alive while its first snapshot is in flight.
    if (!ref) handled.current = requestId;
    if (!own || other) return;
    const requested = !requestId || requestId !== handled.current;
    setPage(requested && initialView ? initialView : "Transcript");
    handled.current = requestId;
    setSteer(false);
  }, [active?.sessionId, ref?.sessionId, own, other, initialView, requestId]);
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
      active.mode !== "brainstorm"
        ? null
        : active.brainstormNotes
          ? "Brainstorm · No requests, notes when the call ends"
          : "Brainstorm · No requests, no notes";
    const review = receipt?.unavailable
      ? "Recovery unavailable. Copy unsent text now."
      : receipt?.uncertain
        ? "Delivery unconfirmed"
        : receipt?.drafts
          ? "Unsent requests"
          : null;
    const problem = state.error || active.lastError;
    const heading = (
      <View style={{ gap: 5 }}>
        <Heading theme={theme}>{options ? currentTitle : page}</Heading>
        <Label theme={theme} muted small>
          {options
            ? [active.provider, active.model, active.modeLabel].filter(Boolean).join(" · ")
            : currentTitle}
        </Label>
        {problem && (
          <Label theme={theme} warn>
            {problem}
          </Label>
        )}
        {modeNote && (
          <Label theme={theme} warn small>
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
                  quiet
                  icon="Shield"
                  theme={theme}
                  label="Approval needed · See details"
                  onPress={() => open("Agent activity")}
                />
              )}
              {review && (
                <Button quiet theme={theme} label={review + " · Review"} onPress={() => open("Review")} />
              )}
              {modeNote && (
                <Button quiet theme={theme} label={modeNote} onPress={() => open("Call options")} />
              )}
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
          <View style={{ ...column, paddingHorizontal: 14, paddingTop: 3 }}>
            <Row spread>
              <Button
                quiet
                icon="ChevronLeft"
                theme={theme}
                label="Transcript"
                onPress={() => open("Transcript")}
              />
              {options ? (
                <Label theme={theme} small muted>
                  Call options
                </Label>
              ) : (
                <Button
                  quiet
                  theme={theme}
                  icon="Settings2"
                  label="Call options"
                  onPress={() => open("Call options")}
                />
              )}
            </Row>
          </View>
          <CallPage name="Call options" current={page}>
            {heading}
            <ConversationMode
              theme={theme}
              value={active.mode}
              onChange={(mode) => change({ mode })}
              notes={active.brainstormNotes}
            />
            <View>
              <Entry
                theme={theme}
                icon="Activity"
                warn={active.pendingPermissionCount > 0}
                label={active.pendingPermissionCount ? "Agent activity · Approval needed" : "Agent activity"}
                onPress={() => open("Agent activity")}
              />
              <Entry
                theme={theme}
                icon="TextQuote"
                label="Review transcript"
                detail={review ?? undefined}
                onPress={() => open("Review")}
              />
              <Entry theme={theme} icon="Pin" label="Decisions" onPress={() => open("Decisions")} />
              <Entry
                theme={theme}
                icon="MessageSquare"
                label="Open chat"
                onPress={() => go(active.agentId)}
              />
            </View>
            <Section theme={theme}>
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
            </Section>
            <Section theme={theme}>
              <AudioOptions theme={theme} visible={options} />
              <Fold theme={theme} icon="Keyboard" label="Shortcuts">
                {[
                  ["toggle-voice", "Start or end voice"],
                  ["mute-voice", "Mute"],
                  ["interrupt-voice", "Interrupt speech"],
                  ["show-work", "Show work"],
                ].map(([id, label]) => (
                  <Row spread key={id}>
                    <Label theme={theme} muted>
                      {label}
                    </Label>
                    <Shortcut action={id} />
                  </Row>
                ))}
              </Fold>
              {state.pinnedToExplorer && (
                <Button
                  quiet
                  theme={theme}
                  label="Unpin"
                  onPress={() => store.unpinExplorer(workspaceId ?? active.workspaceId)}
                />
              )}
            </Section>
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
                  disabledReason={active.mode === "brainstorm" ? "brainstorm" : undefined}
                  decisions={name === "Decisions"}
                  openReview={() => open("Review")}
                />
              </CallPage>
            ))}
        </View>
        <CallControls theme={theme} compact={short} muted={state.muted} />
      </View>
    );
  }
  const connecting = !!state.connectingAgentId;
  const ready = settings.status === "ready";
  const replacing = !!agentId && state.replacement?.agentId === agentId;
  const startable = !active && !connecting && !switching && state.supported && !!agentId;
  const history = !!receipt && !active && !connecting && showHistory;
  const last = receipt?.operations.at(-1);
  // Keep warnings ahead of setup during recovery and deliberate switches.
  // An ordinary completed call only needs a compact link back to its details.
  const reviewFirst =
    !startable ||
    replacing ||
    !receipt?.call.ended ||
    receipt.call.interrupted ||
    receipt.call.incomplete ||
    receipt.call.syncHeld ||
    (last?.origin === "debrief" && (last.omitted.length > 0 || last.partial > 0)) ||
    receipt.unavailable ||
    (receipt.pending > 0 && receipt.hasUserSpeech !== false) ||
    receipt.drafts > 0 ||
    receipt.uncertain > 0 ||
    receipt.call.work === "unknown";
  const c = theme.colors;
  const status = connecting
    ? "Connecting…"
    : active
      ? own
        ? "Call in progress"
        : ending
          ? "Call ending…"
          : "Voice in another window"
      : switching
        ? "Switch conversation"
        : receipt
          ? receipt.call.interrupted
            ? "Call interrupted"
            : "Call ended"
          : "GPT Voice";
  return (
    <View
      style={{ flex: 1, minHeight: 0, backgroundColor: c.surface0 }}
      onLayout={({ nativeEvent: { layout } }) => {
        if (layout.height) setShort(layout.height <= 500);
      }}
    >
      {own && active ? (
        <CallHeader theme={theme} started={receipt?.call.started} muted={state.muted} compact />
      ) : (
        <View style={{ borderBottomWidth: 1, borderColor: c.border }}>
          <View
            style={{
              ...column,
              paddingHorizontal: 17,
              minHeight: compact ? 46 : 56,
              justifyContent: "center",
            }}
          >
            <Row spread>
              {history ? (
                <Button
                  theme={theme}
                  quiet
                  icon="ChevronLeft"
                  label="Back to call summary"
                  onPress={() => setShowHistory(false)}
                />
              ) : (
                <View style={{ flexDirection: "row", gap: 11, alignItems: "center", flexShrink: 1 }}>
                  <Icon name="Headphones" size={20} color={c.accent} />
                  <View style={{ flexShrink: 1 }}>
                    <Label theme={theme} bold accent>
                      {status}
                    </Label>
                  </View>
                </View>
              )}
              {!history && !active && !connecting && !switching && (
                <Button
                  quiet
                  theme={theme}
                  label="Settings"
                  icon="Settings2"
                  onPress={() => store.openSettings()}
                />
              )}
            </Row>
          </View>
        </View>
      )}
      {receipt && !active && !connecting && (
        <CallPage name="Review" key={receipt.call.sessionId} current={history ? "Review" : "Transcript"}>
          <Heading theme={theme}>{previousTitle}</Heading>
          <CallReview call={receipt.call} theme={theme} revision={receipt.revision} visible={history} />
        </CallPage>
      )}
      {!history && (
        <ScrollView
          style={{ flex: 1, minHeight: 0 }}
          contentContainerStyle={{ ...column, paddingHorizontal: 20, paddingVertical: 18, gap: 18 }}
        >
          {active && (
            <View style={{ gap: 6 }}>
              <Heading theme={theme}>
                {own ? currentTitle : ending ? "Call ending" : "Call in progress"}
              </Heading>
              <Label theme={theme} muted>
                {own
                  ? [active.provider, active.model, active.modeLabel].filter(Boolean).join(" · ")
                  : ending
                    ? "You can start a new call once this one has finished."
                    : "Use the window that started voice to see captions or control audio."}
              </Label>
              <Row>
                <Button
                  theme={theme}
                  quiet
                  icon="MessageSquare"
                  label="Open chat"
                  onPress={() => go(active.agentId)}
                />
                {workspaceId && state.pinnedToExplorer && (
                  <Button
                    quiet
                    theme={theme}
                    label="Unpin"
                    onPress={() => store.unpinExplorer(workspaceId)}
                  />
                )}
              </Row>
            </View>
          )}
          {state.error && (
            <View style={{ gap: 6 }}>
              <Label theme={theme} warn>
                {state.error}
              </Label>
              <Entry
                theme={theme}
                icon="Settings2"
                label="Troubleshoot setup"
                expanded={setup}
                onPress={() => setSetup(!setup)}
              />
              {setup && (
                <>
                  <Setup theme={theme} />
                  <Button
                    theme={theme}
                    label="Open GPT Voice settings"
                    onPress={() => store.openSettings()}
                  />
                </>
              )}
            </View>
          )}
          {active?.lastError && (
            <Label theme={theme} warn>
              {active.lastError}
            </Label>
          )}
          {own && active && other && (
            <Section theme={theme} title="Switch conversation?">
              <Pair theme={theme} label="Next">
                <Label theme={theme}>{targetTitle}</Label>
              </Pair>
              <Label theme={theme} muted>
                End this call first. Unsent requests stay in the original chat.
              </Label>
              {preparing ? (
                <>
                  <Button
                    theme={theme}
                    danger
                    label="End call and review"
                    onPress={() => {
                      setSwitching(true);
                      void store.stopActive(stop);
                    }}
                  />
                  <Button theme={theme} quiet label="Keep current call" onPress={() => setPreparing(false)} />
                </>
              ) : (
                <Button theme={theme} label="Switch voice here" onPress={() => setPreparing(true)} />
              )}
            </Section>
          )}
          {receipt && !active && !connecting && reviewFirst && (
            <View style={{ gap: 10 }}>
              <Heading theme={theme}>{previousTitle}</Heading>
              <Summary theme={theme} r={receipt} compact />
              <Entry
                theme={theme}
                icon="TextQuote"
                label="Review transcript"
                onPress={() => setShowHistory(true)}
              />
            </View>
          )}
          {switching && !active && (
            <Section theme={theme}>
              <Pair theme={theme} label="Next">
                <Label theme={theme}>{targetTitle}</Label>
              </Pair>
              <Button
                theme={theme}
                primary
                label={receipt ? "Keep notes there and continue" : "Return to setup"}
                onPress={() => {
                  setSwitching(false);
                  setPreparing(false);
                  setShowHistory(false);
                }}
              />
            </Section>
          )}
          {connecting && (
            <Label theme={theme} muted>
              Waiting for audio and the voice service.
            </Label>
          )}
          {!active &&
            !connecting &&
            !switching &&
            (!state.supported ? (
              <Label theme={theme}>Open Paseo desktop or secure web with microphone access.</Label>
            ) : !agentId ? (
              <Label theme={theme} muted>
                Choose a conversation and open its Voice control to begin.
              </Label>
            ) : (
              <>
                {receipt && reviewFirst ? (
                  <Section theme={theme} title={replacing ? "Replacement call" : "New call"}>
                    <ConversationMode theme={theme} value={mode} onChange={setMode} notes={brainstormNotes} />
                  </Section>
                ) : (
                  <View style={{ gap: 12 }}>
                    <Heading theme={theme}>{targetTitle}</Heading>
                    {!!receipt && (
                      <Label theme={theme} bold>
                        New call
                      </Label>
                    )}
                    <ConversationMode theme={theme} value={mode} onChange={setMode} notes={brainstormNotes} />
                  </View>
                )}
                {replacing && state.replacement?.muted && (
                  <Label theme={theme} bold>
                    The microphone will start muted.
                  </Label>
                )}
                <Sharing
                  theme={theme}
                  repeat={!!receipt && ready && store.canStartDirect(agentId, settings.revision)}
                  auto={ready && settings.values.syncContextOnHangup}
                  brainstorm={brainstormNotes}
                  ready={ready}
                  mode={mode}
                />
                {receipt && !reviewFirst && (
                  <Section theme={theme} title="Previous call">
                    <Entry
                      theme={theme}
                      icon="TextQuote"
                      label="Review transcript"
                      detail={[
                        turnCount(receipt.total),
                        last?.status === "accepted" &&
                          (last.purpose === "sync"
                            ? last.origin === "debrief"
                              ? "Paseo accepted the debrief · " + last.included.length + " included"
                              : "Paseo accepted the notes"
                            : "Paseo accepted the request"),
                        receipt.call.work === "active" && "Work left running",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      onPress={() => setShowHistory(true)}
                    />
                  </Section>
                )}
              </>
            ))}
        </ScrollView>
      )}
      {own && <CallControls theme={theme} compact muted={state.muted} />}
      {!history && (startable || (!own && connecting)) && (
        <View
          style={{
            backgroundColor: c.surface1,
            borderTopWidth: 1,
            borderColor: c.border,
            paddingVertical: 12,
            paddingHorizontal: 18,
          }}
        >
          <View style={{ ...column, maxWidth: 400, gap: 6 }}>
            {short && ready && !connecting && (
              <View style={{ alignItems: "center" }}>
                <Label theme={theme} muted small>
                  {!settings.values.syncContextOnHangup
                    ? "Automatic sync is off"
                    : mode !== "ordinary" && !brainstormNotes
                      ? "Brainstorm notes held for review"
                      : "Eligible notes sync on hang-up"}
                </Label>
              </View>
            )}
            {connecting ? (
              <Button theme={theme} label="Cancel start" onPress={() => void store.stopActive(stop)} />
            ) : (
              <Button
                theme={theme}
                primary
                icon={replacing && state.replacement?.muted ? "MicOff" : "Mic"}
                label={replacing ? "Start replacement call" : "Start voice"}
                disabled={!ready}
                onPress={begin}
              />
            )}
          </View>
        </View>
      )}
    </View>
  );
}
export function VoiceSidebarPanel(props: PluginWorkspacePanelProps) {
  const targets = useAgents({
    hosts: [props.host.id],
    where: (a) => a.workspaceId === props.workspaceId && !a.background && a.status !== "closed",
  });
  // A call on another conversation stays visible here, as it does in a
  // workspace with several conversations.
  const live = useLocalVoiceState().remoteSession;
  const only = targets.length === 1 && (!live || live.agentId === targets[0].id) ? targets[0].id : undefined;
  return <VoiceSurface {...props} agentId={only} />;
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
            ? state.remoteSession.status === "closing"
              ? "Voice call ending…"
              : "Voice in another window"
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
  return (
    <View style={{ paddingVertical: 8 }}>
      <Pair theme={theme} label={item.data.role === "user" ? "You (voice)" : "Voice"}>
        <Label theme={theme}>{item.data.text}</Label>
      </Pair>
    </View>
  );
}

export function VoiceContextSyncTimelineItem({ theme, item }: PluginTimelineItemProps<VoiceContextSyncData>) {
  return (
    <View style={{ paddingVertical: 6 }}>
      <Pair theme={theme} label="Sync">
        <Label theme={theme} muted small>
          Sent {item.data.syncedTurns} spoken turn{item.data.syncedTurns === 1 ? "" : "s"} to your agent.
        </Label>
        {!!item.data.summaryPreview && <Label theme={theme}>{item.data.summaryPreview}</Label>}
      </Pair>
    </View>
  );
}
