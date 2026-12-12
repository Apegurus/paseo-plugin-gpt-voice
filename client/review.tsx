import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import {
  historyRpc,
  anchorRpc,
  reviewRpc,
  type CallInfo,
  type ReviewInput,
  type History,
  type Receipt,
  type Preview,
} from "../shared/delivery";
import { Button, Label, Row, type Theme } from "./controls";
import { voiceClientStore, useLocalVoiceState } from "./voice-store";
import { copyText } from "./web";

export function Summary({ theme, r }: { theme: Theme; r: Receipt }) {
  const last = r.operations.at(-1);
  return (
    <View style={{ gap: 4 }}>
      <Label theme={theme} bold>
        {r.total} turns · {r.pending} unsent or partial
      </Label>
      {last && (
        <Label theme={theme}>
          {last.status === "accepted" ? "Paseo accepted" : "Latest · " + last.status} ·{" "}
          {last.edited
            ? "edited text · review original turns"
            : last.included.length +
              " context turns · " +
              last.partial +
              " shortened · " +
              last.omitted.length +
              " omitted"}
        </Label>
      )}
      {!!(r.drafts + r.uncertain) && (
        <Label theme={theme} warn>
          {r.drafts} drafts · {r.uncertain} awaiting confirmation
        </Label>
      )}
      {r.call.interrupted && (
        <Label theme={theme} warn>
          Call interrupted. Review unsent notes before sharing.
        </Label>
      )}
      {r.call.syncHeld && (
        <Label theme={theme} warn>
          Automatic sync paused. Review any unsent notes here.
        </Label>
      )}
      {r.call.incomplete && (
        <Label theme={theme} warn>
          Last caption incomplete. Review before sharing.
        </Label>
      )}
      {r.call.ended && (
        <Label theme={theme} muted>
          {r.call.work === "active"
            ? "Work left running"
            : r.call.work === "unknown"
              ? "Check work status in Paseo"
              : "No active work observed at close"}
        </Label>
      )}
      {r.unavailable && (
        <Label theme={theme} warn>
          Recovery unavailable. Copy unsent text now.
        </Label>
      )}
    </View>
  );
}
export function CallReview({
  theme,
  call,
  revision,
  decisions = false,
  disabled = false,
  visible = true,
  steerInitially = false,
}: {
  visible?: boolean;
  steerInitially?: boolean;
  theme: Theme;
  call: Pick<CallInfo, "agentId" | "sessionId" | "started">;
  revision?: number;
  decisions?: boolean;
  disabled?: boolean;
}) {
  const history = useRpc(historyRpc),
    review = useRpc(reviewRpc);
  const agent = useAgent(call.agentId);
  const [data, setData] = useState<History>();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [draft, setDraft] = useState("");
  const [risk, setRisk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [bookmarks, setBookmarks] = useState(false);
  const [pages, setPages] = useState(1);
  const [steer, setSteer] = useState(steerInitially);
  useEffect(() => {
    if (steerInitially) setSteer(true);
  }, [steerInitially]);
  const seq = useRef(0);
  const ref = () => ({
    sessionId: call.sessionId,
    agentId: call.agentId,
    owner:
      voiceClientStore.credentials()?.sessionId === call.sessionId
        ? voiceClientStore.credentials()?.owner
        : undefined,
  });
  const load = async () => {
    const serial = ++seq.current;
    try {
      const result = await history(ref());
      for (let i = 1; i < pages && result.more; i++) {
        const page = await history({ ...ref(), before: result.turns[0]?.seq });
        if (page.receipt.revision !== result.receipt.revision) throw new Error("Call changed. Refresh.");
        result.turns.unshift(...page.turns);
        result.more = page.more;
      }
      if (serial === seq.current) setData(result);
    } catch (e) {
      if (serial === seq.current) {
        setData(undefined);
        setPreview(undefined);
        setNote("Could not verify this transcript. Reopen the call in Paseo.");
      }
    }
  };
  useEffect(() => {
    if (!visible) return;
    void load();
    return () => {
      seq.current++;
    };
  }, [revision, pages, call.sessionId, visible]);
  async function act(action: ReviewInput["action"]) {
    if (busy || !data) return;
    setBusy(true);
    setNote("");
    try {
      const result = await review({ ...ref(), revision: data.receipt.revision, action });
      if (result.preview) {
        setPreview(result.preview);
        setDraft(result.preview.text);
        setRisk(false);
      } else {
        if (action.type === "send" || action.type === "discard") {
          setPreview(undefined);
          setSelected([]);
          setPrompt("");
        }
        await load();
      }
    } catch (e) {
      setNote(e instanceof Error ? e.message : "Refresh this call before sending.");
      await load();
    } finally {
      setBusy(false);
    }
  }
  const actionButton = (label: string, action: ReviewInput["action"], locked = false, primary = false) => (
    <Button
      theme={theme}
      label={label}
      disabled={busy || locked || data?.receipt.unavailable}
      onPress={() => void act(action)}
      primary={primary}
    />
  );
  const list =
    data?.turns.filter(
      (t) =>
        (!decisions || t.pinned) &&
        (!bookmarks || t.bookmarked) &&
        (!pendingOnly || t.offset < t.text.length) &&
        t.text.toLowerCase().includes(filter.toLowerCase()),
    ) ?? [];
  return (
    <View style={{ gap: 10 }}>
      {note !== "" && (
        <Label theme={theme} warn>
          {note}
        </Label>
      )}
      {!!note && !data && <Button theme={theme} label="Reload call" onPress={() => void load()} />}
      {data && <Summary theme={theme} r={data.receipt} />}
      <Row>
        <Button theme={theme} label="Refresh" onPress={() => void load()} />
        {data?.more && (
          <Button theme={theme} label="Load earlier turns" onPress={() => setPages((n) => n + 1)} />
        )}
      </Row>
      {data?.more && (
        <Label theme={theme} muted>
          Showing and searching loaded turns only.
        </Label>
      )}
      {!decisions &&
        data?.receipt.operations.map((op) => (
          <View
            key={op.id}
            style={{ padding: 10, borderRadius: 10, gap: 5, backgroundColor: theme.colors.surface1 }}
          >
            <Label theme={theme} bold>
              {op.purpose === "sync" ? "Notes" : "Instruction"} · {op.status}
              {op.execution !== "unknown" ? " · " + op.execution : ""}
            </Label>
            <Label theme={theme}>{op.reason}</Label>
            <Label theme={theme} muted>
              {op.edited
                ? "Edited by you · review original sources"
                : op.included.length +
                  " included · " +
                  op.partial +
                  " shortened · " +
                  op.omitted.length +
                  " omitted"}
            </Label>
            {!!op.preview && <Label theme={theme}>{op.preview}</Label>}
            {!!op.request && <Label theme={theme}>{op.request}</Label>}
            <Row>
              {op.status === "unknown" &&
                actionButton("Check Paseo", { type: "reconcile", deliveryId: op.id })}
              {((op.checked && op.status === "unknown") || ["rejected", "held"].includes(op.status)) &&
                actionButton("Review request", { type: "preview", ids: [], retryOf: op.id }, disabled)}
              {["held", "rejected"].includes(op.status) &&
                actionButton("Discard draft", { type: "discard", ids: [], deliveryId: op.id })}
            </Row>
          </View>
        ))}
      {!decisions && (
        <>
          <TextInput
            value={filter}
            onChangeText={setFilter}
            accessibilityLabel="Search transcript"
            placeholder="Search transcript"
          />
          <Row>
            <Button
              theme={theme}
              label="Review omitted"
              selected={pendingOnly}
              onPress={() => setPendingOnly(!pendingOnly)}
            />
            <Button
              theme={theme}
              label="Bookmarks"
              selected={bookmarks}
              onPress={() => setBookmarks(!bookmarks)}
            />
          </Row>
        </>
      )}
      {decisions && (
        <Label theme={theme} muted>
          Pinned in this call · {new Date(call.started).toLocaleString()}
        </Label>
      )}
      {decisions && !list.length && (
        <Label theme={theme} muted>
          Pin a transcript excerpt to keep it as a decision.
        </Label>
      )}
      {list.map((t) => (
        <View
          key={t.id}
          style={{ gap: 6, paddingVertical: 7, borderBottomWidth: 1, borderColor: theme.colors.border }}
        >
          <Label theme={theme} muted>
            {t.role === "user" ? "You" : "Voice"} · {new Date(t.observedAt).toLocaleTimeString()} ·{" "}
            {t.delegated
              ? "Delegated"
              : t.held
                ? "Held"
                : t.offset === t.text.length
                  ? "Accounted for"
                  : t.offset
                    ? "Partial"
                    : t.private
                      ? "Review only"
                      : "Unsent"}
          </Label>
          <Label theme={theme}>{t.text}</Label>
          <Row>
            {!decisions && !t.held && t.offset < t.text.length && (
              <Button
                theme={theme}
                selected={selected.includes(t.id)}
                label={selected.includes(t.id) ? "Selected" : "Select"}
                onPress={() =>
                  setSelected((old) => (old.includes(t.id) ? old.filter((i) => i !== t.id) : [...old, t.id]))
                }
              />
            )}
            {actionButton(t.pinned ? "Unpin decision" : "Pin decision", {
              type: "mark",
              turnId: t.id,
              field: "pinned",
              value: !t.pinned,
            })}
            {!decisions &&
              actionButton(t.bookmarked ? "Unbookmark" : "Bookmark", {
                type: "mark",
                turnId: t.id,
                field: "bookmarked",
                value: !t.bookmarked,
              })}
            <Button
              theme={theme}
              label="Copy"
              onPress={() =>
                void copyText(t.text)
                  .then(() => setNote("Copied."))
                  .catch(() => setNote("Select the text to copy manually."))
              }
            />
            {!decisions && (
              <Button
                theme={theme}
                label="Draft quote"
                onPress={() => setPrompt((p) => [p, t.text].filter(Boolean).join("\n"))}
              />
            )}
          </Row>
        </View>
      ))}
      {!decisions &&
        (!preview ? (
          <View style={{ gap: 8 }}>
            <Label theme={theme} bold>
              {steer ? "Steer active work" : "Prepare one instruction"}
            </Label>
            <Label theme={theme} muted>
              Review before sending to {agent?.title || call.agentId}. Your composer stays unchanged.
            </Label>
            <TextInput
              multiline
              value={prompt}
              accessibilityLabel="Instruction draft"
              placeholder="Optional steps and constraints"
              onChangeText={setPrompt}
            />
            <Row>
              {!!prompt && (
                <Button
                  theme={theme}
                  label="Copy draft"
                  onPress={() =>
                    void copyText(prompt)
                      .then(() => setNote("Copied."))
                      .catch(() => setNote("Select to copy."))
                  }
                />
              )}
              {!!prompt && (
                <Button
                  theme={theme}
                  label={steer ? "Steer" : "Queue"}
                  selected={steer}
                  onPress={() => setSteer(!steer)}
                />
              )}
              {actionButton(
                prompt ? "Review instruction" : "Sync now · " + selected.length,
                { type: "preview", ids: selected, request: prompt, mode: steer ? "steer" : "queue" },
                disabled || (!prompt.trim() && !selected.length),
                true,
              )}
              {!!selected.length && actionButton("Discard selected", { type: "discard", ids: selected })}
            </Row>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            <Label theme={theme} bold>
              {preview.mode} · {agent?.title || call.agentId}
            </Label>
            <Label theme={theme}>
              {preview.included} included · {preview.partial} shortened · {preview.omitted} omitted
            </Label>
            <TextInput
              multiline
              value={draft}
              accessibilityLabel="Outgoing message"
              onChangeText={setDraft}
            />
            {preview.text !== draft && (
              <Label theme={theme} warn>
                Only the edited text will be sent. Review or discard the original turns separately.
              </Label>
            )}
            {preview.risk && (
              <Button
                theme={theme}
                label="I understand this could repeat work"
                selected={risk}
                onPress={() => setRisk(!risk)}
              />
            )}
            <Row>
              {actionButton(
                "Send to Paseo",
                { type: "send", previewId: preview.id, text: draft, acceptRisk: risk },
                disabled || !draft.trim() || (preview.risk && !risk),
                true,
              )}
              <Button theme={theme} label="Back to selection" onPress={() => setPreview(undefined)} />
            </Row>
          </View>
        ))}
    </View>
  );
}
export function CallCard({ theme, item }: PluginTimelineItemProps<CallInfo>) {
  const [open, setOpen] = useState(false);
  const state = useLocalVoiceState();
  const current = state.remoteSession?.sessionId === item.data.sessionId ? state.remoteSession : null;
  return (
    <View style={{ paddingVertical: 8, gap: 8 }}>
      <Button
        theme={theme}
        label={
          (open ? "Collapse" : "Review") + " voice call · " + new Date(item.data.started).toLocaleString()
        }
        onPress={() => setOpen(!open)}
      />
      {open && (
        <CallReview
          key={item.data.sessionId}
          theme={theme}
          call={item.data}
          revision={current?.receipt?.revision}
          disabled={current?.mode === "brainstorm"}
        />
      )}
    </View>
  );
}

// The first transcript record can still provide a read-only recovery view
// when the timeline no longer has the call summary. Never render raw chunks.
export function RecordFallback({
  agentId,
  item,
  timestamp,
  theme,
}: PluginTimelineItemProps<{
  sessionId: string;
  key: string;
  index: number;
  anchor?: { seq: number; epoch: string };
}>) {
  const hasCall = useRpc(anchorRpc);
  const [missing, setMissing] = useState<string>();
  const [open, setOpen] = useState(false);
  const { sessionId, key, index, anchor } = item.data;
  useEffect(() => {
    let valid = true;
    setOpen(false);
    setMissing(undefined);
    if (!anchor || key !== "t1" || index !== 0 || voiceClientStore.credentials()?.sessionId === sessionId)
      return;
    void hasCall({ agentId, sessionId, anchor })
      .then((exists) => {
        if (valid && !exists) setMissing(sessionId);
      })
      .catch(() => {});
    return () => {
      valid = false;
    };
  }, [agentId, sessionId, key, index, anchor?.epoch, anchor?.seq]);
  if (missing !== sessionId) return null;
  return (
    <View style={{ gap: 6 }}>
      <Button theme={theme} label="Recover transcript · incomplete record" onPress={() => setOpen(!open)} />
      {open && (
        <CallReview theme={theme} call={{ sessionId, agentId, started: timestamp.toISOString() }} disabled />
      )}
    </View>
  );
}
