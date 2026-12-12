import { memo, useEffect, useState } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import { View, Text } from "react-native";
import {
  voiceCancelWorkRpc,
  voiceControlRpc,
  voiceStopRpc,
  type VoiceSessionSnapshot,
} from "../shared/contracts";
import { Button, Label, Row, type Theme } from "./controls";
import { elapsed } from "./audio";
import { voiceClientStore as store } from "./voice-store";

export const CallControls = memo(function CallControls({ theme, muted }: { theme: Theme; muted: boolean }) {
  const stop = useRpc(voiceStopRpc);
  return (
    <View style={{ borderTopWidth: 1, borderColor: theme.colors.border, paddingTop: 10 }}>
      <Row>
        <Button
          theme={theme}
          selected={muted}
          label={muted ? "Unmute" : "Mute"}
          onPress={() => store.toggleMute()}
        />
        <Button theme={theme} label="Interrupt speech" onPress={() => store.interruptSpeech()} />
        <Button theme={theme} danger label="Hang up" onPress={() => void store.stopActive(stop)} />
      </Row>
    </View>
  );
});

function Duration({ started }: { started: string }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return <> · {elapsed(started)}</>;
}
export function AgentActivity({
  theme,
  session,
  detail,
  go,
  steer,
}: {
  theme: Theme;
  session: VoiceSessionSnapshot;
  detail: boolean;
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
  }, [session.sessionId, id]);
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
    <View style={{ padding: 12, borderRadius: 12, gap: 7, backgroundColor: c.surface1 }}>
      <Text
        accessibilityLiveRegion="polite"
        style={{ color: a.blocked || count ? c.statusWarning : c.accent, fontSize: 14, fontWeight: "700" }}
      >
        {status}
        {running && a.started && <Duration started={a.started} />}
      </Text>
      {a.id && (
        <Label theme={theme} bold>
          {a.step}
        </Label>
      )}
      {a.gap && (
        <Label theme={theme} warn>
          Some progress could not be verified.
        </Label>
      )}
      {a.changes.length > 0 && (
        <Label theme={theme} muted>
          Changed · {(detail ? a.changes : a.changes.slice(-1)).join(", ")}
        </Label>
      )}
      {a.blocked && (
        <Label theme={theme} warn>
          {a.error || "Check the last result in Paseo."}
        </Label>
      )}
      {count > 0 && (
        <Label theme={theme} bold>
          {count} pending in {title}
        </Label>
      )}
      {session.approvals?.map((p) => (
        <View key={p.id} style={{ gap: 6 }}>
          <Label theme={theme}>
            {p.effect} · {p.title} · {p.id.slice(-6)}
          </Label>
          <Button
            theme={theme}
            primary
            disabled={busy}
            label="Open in Paseo"
            onPress={() => void request({ permissionId: p.id })}
          />
        </View>
      ))}
      {running && (
        <Row>
          <Button
            theme={theme}
            label="Steer"
            disabled={busy || session.mode !== "ordinary"}
            onPress={steer}
          />
          <Button theme={theme} label="Cancel work" danger disabled={busy} onPress={() => setConfirm(id)} />
        </Row>
      )}
      {confirm === id && running && (
        <>
          <Label theme={theme} warn>
            Stop this turn in {title}? Voice will stay connected.
          </Label>
          <Row>
            <Button theme={theme} danger label="Confirm stop" onPress={() => void stop()} />
            <Button theme={theme} label="Keep running" onPress={() => setConfirm(undefined)} />
          </Row>
        </>
      )}
      {detail && (
        <>
          <Label theme={theme} muted>
            {a.queue === undefined ? "Queue status unavailable" : a.queue + " in Paseo queue"}
            {a.lastAt ? " · Last event " + new Date(a.lastAt).toLocaleTimeString() : ""}
          </Label>
          {a.done.map((d) => (
            <Label key={d} theme={theme}>
              ✓ {d}
            </Label>
          ))}
          {a.error && !a.blocked && <Label theme={theme}>Last error · {a.error}</Label>}
          {a.retry && <Label theme={theme}>{a.retry}</Label>}
          {a.proposal && <Label theme={theme}>Proposed · {a.proposal}</Label>}
          {a.reply && a.reply !== a.proposal && <Label theme={theme}>Agent reported · {a.reply}</Label>}
          {!a.reply && a.changes.length > 0 && (
            <Label theme={theme} muted>
              Reason for changes unconfirmed.
            </Label>
          )}
          <Row>
            {running && (
              <Button
                theme={theme}
                label={a.watching ? "Clear watch" : "Watch for review"}
                selected={a.watching}
                disabled={busy}
                onPress={() => void request({ watch: !a.watching })}
              />
            )}
            <Button theme={theme} label="Show in chat" onPress={() => go(session.agentId)} />
          </Row>
          {a.watching && <Label theme={theme}>Watching this turn during this call only.</Label>}
          <Label theme={theme} muted>
            Spoken updates
          </Label>
          <Row>
            {(["on-demand", "important", "milestones", "detailed"] as const).map((level) => (
              <Button
                key={level}
                theme={theme}
                label={level.charAt(0).toUpperCase() + level.slice(1)}
                selected={session.updates === level}
                disabled={busy}
                onPress={() => void request({ updates: level })}
              />
            ))}
          </Row>
        </>
      )}
      {!!note && <Label theme={theme}>{note}</Label>}
    </View>
  );
}
