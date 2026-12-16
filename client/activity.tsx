import { useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { View, Text } from "react-native";
import { voiceCancelWorkRpc, voiceControlRpc, type VoiceSessionSnapshot } from "../shared/contracts";
import {
  Button,
  ChoiceHint,
  Control,
  Label,
  Pair,
  Row,
  Section,
  callFont,
  size,
  type Theme,
} from "./controls";
import { elapsed } from "./audio";
import { voiceClientStore as store } from "./voice-store";

function Duration({ started }: { started: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{elapsed(started)}</>;
}
const levels = [
  ["on-demand", "Relay", "Hear requested answers. Ask for progress when you want it."],
  ["important", "Important", "Also hear about failures, approvals and completed work."],
  ["milestones", "Milestones", "Hear meaningful progress and decisions that need your input."],
  ["detailed", "Companion", "Hear individual steps and a useful next suggestion when there’s a pause."],
] as const;

function SpokenUpdates({
  theme,
  value,
  disabled,
  choose,
}: {
  theme: Theme;
  value: VoiceSessionSnapshot["updates"];
  disabled: boolean;
  choose: (value: NonNullable<VoiceSessionSnapshot["updates"]>) => void;
}) {
  const [preview, setPreview] = useState<number>();
  const c = theme.colors;
  const current = levels.findIndex(([level]) => level === value);
  const hint = preview !== undefined && preview !== current ? levels[preview] : undefined;
  return (
    <Section theme={theme}>
      <Row spread>
        <Label theme={theme} bold>
          Spoken updates
        </Label>
        <Label theme={theme} accent small bold>
          {levels[current]?.[1] ?? "Unavailable"}
        </Label>
      </Row>
      <View>
        <View style={{ flexDirection: "row" }}>
          {levels.map(([level, label, hint], i) => {
            const color = i <= current ? c.accent : c.foregroundMuted;
            return (
              <Control
                theme={theme}
                key={level}
                accessibilityLabel={label}
                accessibilityHint={hint}
                aria-pressed={level === value}
                accessibilityState={{ selected: level === value, busy: disabled }}
                aria-busy={disabled}
                onPreview={(active) => setPreview((old) => (active ? i : old === i ? undefined : old))}
                onPress={() => {
                  // Disabling a focused web button drops the keyboard back to the page.
                  if (disabled) return;
                  setPreview(undefined);
                  choose(level);
                }}
                style={({ pressed }) => ({
                  flex: 1,
                  minHeight: 44,
                  justifyContent: "center",
                  alignItems: "center",
                  borderRadius: 12,
                  opacity: pressed || disabled ? 0.6 : 1,
                })}
              >
                {(ring) => (
                  <>
                    <View
                      style={{
                        position: "absolute",
                        left: i === 0 ? "50%" : 0,
                        right: i === levels.length - 1 ? "50%" : 0,
                        borderTopWidth: 2,
                        borderColor: c.border,
                      }}
                    />
                    <View
                      style={{
                        ...ring,
                        width: level === value ? 20 : 10,
                        height: level === value ? 20 : 10,
                        borderRadius: 10,
                        backgroundColor: i <= current ? color : c.surface0,
                        borderColor: color,
                        borderWidth: 2,
                        justifyContent: "center",
                        alignItems: "center",
                      }}
                    >
                      {level === value && (
                        <View
                          style={{
                            width: 8,
                            height: 8,
                            backgroundColor: c.accentForeground,
                            borderRadius: 4,
                          }}
                        />
                      )}
                    </View>
                  </>
                )}
              </Control>
            );
          })}
        </View>
        <Row spread>
          <Label theme={theme} small muted>
            Relay
          </Label>
          <Label theme={theme} small muted>
            Companion
          </Label>
        </Row>
      </View>
      {current >= 0 && (
        <ChoiceHint
          theme={theme}
          label="About spoken updates"
          help={
            <>
              <Label theme={theme} bold>
                How much should Voice volunteer?
              </Label>
              {levels.map(([level, label, tip]) => (
                <View key={level}>
                  <Label theme={theme} small accent bold>
                    {label}
                  </Label>
                  <Label theme={theme} small>
                    {tip}
                  </Label>
                </View>
              ))}
              <Label theme={theme} muted small>
                This choice lasts for one call. Set the level new calls start at in Settings. It changes what
                Voice volunteers, never what it can send. Ask “Read the agent’s last reply” to hear the answer
                again.
              </Label>
              <Label theme={theme} muted small>
                For shorter reports, turn on Concise updates in Call options. Neither setting changes your
                agent’s permissions.
              </Label>
            </>
          }
        >
          {hint ? hint[1] + " · " + hint[2] : levels[current][2]}
        </ChoiceHint>
      )}
    </Section>
  );
}

export function AgentActivity({
  theme,
  session,
  visible,
  go,
  steer,
}: {
  theme: Theme;
  session: VoiceSessionSnapshot;
  visible: boolean;
  go: (id: string) => void;
  steer: () => void;
}) {
  const control = useRpc(voiceControlRpc),
    cancel = useRpc(voiceCancelWorkRpc);
  const [confirm, setConfirm] = useState<string>();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const a = session.activity,
    ref = store.credentials();
  const count = session.pendingPermissionCount;
  const running =
    !!a?.id && !a.outcome && (session.workState === "working" || session.workState === "awaiting_permission");
  const title = session.agentTitle ?? session.agentId;
  const id = a?.id;
  useEffect(() => {
    setConfirm(undefined);
    setNote("");
  }, [session.sessionId, id, visible]);
  if (!a || !ref || ref.sessionId !== session.sessionId) return null;
  const request = async (input: {
    watch?: boolean;
    permissionId?: string;
    updates?: VoiceSessionSnapshot["updates"];
  }) => {
    setNote("");
    setBusy(true);
    try {
      const next = await control({ ...ref, ...input, workId: id });
      if (store.credentials() !== ref) return;
      store.setRemoteSession(next);
      if (input.permissionId && next.approvals?.some((p) => p.id === input.permissionId)) go(session.agentId);
    } catch {
      setNote(
        input.permissionId
          ? "Request changed or resolved. Check Paseo."
          : input.updates
            ? "Could not change. Try again."
            : "Work changed. Review the current turn.",
      );
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    if (!confirm || confirm !== id || !running) return;
    setBusy(true);
    setConfirm(undefined);
    try {
      const result = await cancel({ ...ref, workId: confirm });
      setNote(result.message);
    } catch {
      setNote("Stop unconfirmed. Check Paseo before retrying.");
    } finally {
      setBusy(false);
    }
  };
  const c = theme.colors;
  const status = a.ready
    ? "Ready for review"
    : count
      ? "Approval needed"
      : a.blocked
        ? "Blocked"
        : running
          ? "Working"
          : (a.outcome ??
            (session.workState === "working"
              ? "Working · identity unavailable"
              : "Agent · " + session.workState));
  return (
    <View style={{ gap: 18 }}>
      <View style={{ gap: 8 }}>
        <Row spread>
          <Text
            accessibilityLiveRegion="polite"
            style={{
              color: a.blocked || count ? c.statusWarning : c.accent,
              fontFamily: callFont,
              fontSize: size(theme),
              fontWeight: "600",
            }}
          >
            {status}
          </Text>
          {visible && running && a.started && (
            <Label theme={theme} muted small>
              <Duration started={a.started} />
            </Label>
          )}
        </Row>
        {!!a.id && (
          <Label theme={theme} bold>
            {a.step}
          </Label>
        )}
        {a.gap && (
          <Label theme={theme} warn>
            Some progress could not be verified.
          </Label>
        )}
        {a.blocked && (
          <Label theme={theme} warn>
            {a.error || "Check the last result in Paseo."}
          </Label>
        )}
        {!!note && <Label theme={theme}>{note}</Label>}
        {count > 0 && (
          <Label theme={theme} bold>
            {count} pending in {title}
          </Label>
        )}
        {session.approvals?.map((p) => (
          <View key={p.id} style={{ gap: 8 }}>
            <Label theme={theme}>
              {p.effect} · {p.title} · {p.id.slice(-6)}
            </Label>
            <Button
              theme={theme}
              primary
              disabled={busy}
              icon="Shield"
              label="Open in Paseo"
              onPress={() => void request({ permissionId: p.id })}
            />
          </View>
        ))}
        <Label theme={theme} muted small>
          {a.queue === undefined ? "Queue status unavailable" : a.queue + " in Paseo queue"}
          {a.lastAt ? " · Last event " + new Date(a.lastAt).toLocaleTimeString() : ""}
        </Label>
        {running &&
          (confirm === id ? (
            <>
              <Label theme={theme} warn>
                Stop this turn in {title}? Voice will stay connected.
              </Label>
              <Row>
                <Button
                  theme={theme}
                  danger
                  label="Confirm stop"
                  disabled={busy}
                  onPress={() => void stop()}
                />
                <Button theme={theme} label="Keep running" onPress={() => setConfirm(undefined)} />
              </Row>
            </>
          ) : (
            <>
              <Row>
                <Button
                  theme={theme}
                  label="Steer"
                  disabled={busy || session.mode !== "ordinary"}
                  onPress={steer}
                />
                <Button
                  theme={theme}
                  label={a.watching ? "Clear watch" : "Watch for review"}
                  selected={a.watching}
                  disabled={busy}
                  onPress={() => void request({ watch: !a.watching })}
                />
              </Row>
            </>
          ))}
        {a.watching && (
          <Row spread>
            <Label theme={theme} muted small>
              Watching this turn during this call only.
            </Label>
            {!running && (
              <Button
                theme={theme}
                quiet
                label="Clear watch"
                disabled={busy}
                onPress={() => void request({ watch: false })}
              />
            )}
          </Row>
        )}
        <Row spread>
          <Button
            quiet
            theme={theme}
            icon="MessageSquare"
            label="Show in chat"
            onPress={() => go(session.agentId)}
          />
          {running && confirm !== id && (
            <Button
              quiet
              theme={theme}
              label="Cancel work"
              danger
              disabled={busy}
              onPress={() => setConfirm(id)}
            />
          )}
        </Row>
      </View>
      {!!(
        session.lastAgentReply ||
        a.changes.length ||
        a.done.length ||
        a.retry ||
        a.proposal ||
        a.reply ||
        (a.error && !a.blocked)
      ) && (
        <Section theme={theme}>
          {!!session.lastAgentReply && (
            <Pair theme={theme} label="Last agent reply">
              <Label theme={theme}>{session.lastAgentReply}</Label>
            </Pair>
          )}
          {!!a.changes.length && (
            <Pair theme={theme} label="Files">
              {a.changes.map((file) => (
                <Label key={file} theme={theme}>
                  {file}
                </Label>
              ))}
              {!a.reply && (
                <Label theme={theme} small muted>
                  Reason for changes unconfirmed.
                </Label>
              )}
            </Pair>
          )}
          {!!a.done.length && (
            <Pair theme={theme} label="Done">
              {a.done.map((d) => (
                <Label key={d} theme={theme}>
                  {d}
                </Label>
              ))}
            </Pair>
          )}
          {a.error && !a.blocked && (
            <Pair theme={theme} label="Error">
              <Label theme={theme}>{a.error}</Label>
            </Pair>
          )}
          {a.retry && (
            <Pair theme={theme} label="Retry">
              <Label theme={theme}>{a.retry}</Label>
            </Pair>
          )}
          {a.proposal && (
            <Pair theme={theme} label="Plan">
              <Label theme={theme}>{a.proposal}</Label>
            </Pair>
          )}
          {a.reply && a.reply !== a.proposal && (!session.lastAgentReply || !a.outcome) && (
            <Pair theme={theme} label="Agent">
              <Label theme={theme}>{a.reply}</Label>
            </Pair>
          )}
        </Section>
      )}
      <SpokenUpdates
        theme={theme}
        value={session.updates}
        disabled={busy}
        choose={(updates) => void request({ updates })}
      />
    </View>
  );
}
