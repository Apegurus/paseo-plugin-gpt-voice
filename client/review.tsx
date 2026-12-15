import { useAgent, useRpc, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  historyRpc,
  anchorRpc,
  reviewRpc,
  type CallInfo,
  type ReviewInput,
  type History,
  type Receipt,
  type Preview,
  type Delivery,
} from "../shared/delivery";
import { Line } from "./live-call";
import {
  Button,
  Choices,
  Control,
  Entry,
  Field,
  Fold,
  Label,
  Row,
  Section,
  callFont,
  size,
  type Theme,
} from "./controls";
import { voiceClientStore, useLocalVoiceState } from "./voice-store";
import { copyText } from "./web";

export function turnCount(total: number) {
  return total ? total + (total === 1 ? " turn" : " turns") : "No completed turns";
}

function counts(op: Delivery) {
  return op.edited
    ? "Edited text only. Review original turns separately."
    : op.included.length + " included · " + op.partial + " shortened · " + op.omitted.length + " omitted";
}

export function Summary({ theme, r, compact = false }: { theme: Theme; r: Receipt; compact?: boolean }) {
  const last = r.operations.at(-1);
  return (
    <View style={{ gap: 5 }}>
      <Label theme={theme} bold>
        {turnCount(r.total)}
        {r.pending ? " · " + r.pending + " unsent or partial" : ""}
      </Label>
      {last && (!compact || last.status !== "held") && (
        <>
          <Label theme={theme} small accent={last.status === "accepted"}>
            {last.status === "accepted"
              ? "Paseo accepted the " +
                (last.origin === "debrief" ? "debrief" : last.purpose === "sync" ? "notes" : "request")
              : "Latest delivery · " + last.status}
          </Label>
          {(!compact ||
            last.origin === "debrief" ||
            last.edited ||
            !!last.partial ||
            !!last.omitted.length) && (
            <Label theme={theme} small muted>
              {counts(last)}
            </Label>
          )}
        </>
      )}
      {!!(r.drafts + r.uncertain) && (
        <Label theme={theme} warn>
          {[
            r.drafts ? r.drafts + (r.drafts === 1 ? " unsent request" : " unsent requests") : "",
            r.uncertain ? r.uncertain + " awaiting confirmation" : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </Label>
      )}
      {r.call.interrupted && !!(r.pending || r.uncertain || r.drafts) && (
        <Label theme={theme} warn>
          Call interrupted. Review unsent notes before sharing.
        </Label>
      )}
      {r.call.syncHeld && (
        <Label theme={theme} warn>
          No automatic debrief sent. Review unsent notes here.
        </Label>
      )}
      {r.call.incomplete && (
        <Label theme={theme} warn>
          Last caption incomplete. Review before sharing.
        </Label>
      )}
      {r.call.ended && (!compact || r.call.work !== "idle") && (
        <Label theme={theme} muted small>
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

type ReviewTurn = History["turns"][number];

function Turn({
  theme,
  t,
  expanded,
  toggle,
  selected,
  decisions,
  children,
}: {
  theme: Theme;
  t: ReviewTurn;
  expanded: boolean;
  toggle: () => void;
  selected: boolean;
  decisions: boolean;
  children: React.ReactNode;
}) {
  const c = theme.colors;
  const status = t.delegated
    ? "Delegated"
    : t.held
      ? "Held"
      : t.offset === t.text.length
        ? "Accounted for"
        : t.offset
          ? "Partial"
          : t.private
            ? "Review only"
            : "Unsent";
  const time = new Date(t.observedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return (
    <View style={{ gap: 4 }}>
      <Line theme={theme} compact narrow large={false} role={t.role} text={t.text} />
      <Control
        theme={theme}
        accessibilityLabel={(decisions ? "Source and actions for turn " : "Actions for turn ") + t.seq}
        accessibilityHint={
          time + ", " + status + (t.pinned ? ", pinned" : "") + (t.bookmarked ? ", bookmarked" : "")
        }
        aria-expanded={expanded}
        accessibilityState={{ expanded, selected }}
        onPress={toggle}
        style={({ pressed }) => ({
          paddingLeft: Math.ceil(size(theme) * 2.9) + 7,
          paddingRight: 5,
          minHeight: 36,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderRadius: 8,
          backgroundColor: pressed || selected ? c.surface2 : "transparent",
        })}
      >
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: callFont,
            fontSize: size(theme) - 2,
            color: selected ? c.accent : c.foregroundMuted,
          }}
        >
          {time} · {decisions ? "Source" : status}
          {selected ? " · Selected" : ""}
        </Text>
        {t.pinned && <Icon name="Pin" size={14} color={c.accent} />}
        {t.bookmarked && <Icon name="Bookmark" size={14} color={c.accent} />}
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={c.foregroundMuted} />
      </Control>
      {expanded && children}
    </View>
  );
}

export function CallReview({
  theme,
  call,
  revision,
  decisions = false,
  disabledReason,
  visible = true,
  steerInitially = false,
  openReview,
}: {
  visible?: boolean;
  openReview?: () => void;
  steerInitially?: boolean;
  theme: Theme;
  call: Pick<CallInfo, "agentId" | "sessionId" | "started">;
  revision?: number;
  decisions?: boolean;
  disabledReason?: "brainstorm" | "read-only";
}) {
  const disabled = !!disabledReason;
  const history = useRpc(historyRpc),
    review = useRpc(reviewRpc);
  const agent = useAgent(call.agentId);
  const [data, setData] = useState<History>();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [draft, setDraft] = useState("");
  const previewOf = useRef<ReviewInput["action"] | undefined>(undefined);
  const [risk, setRisk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState(false);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [search, setSearch] = useState(false);
  const [bookmarks, setBookmarks] = useState(false);
  const [pages, setPages] = useState(1);
  const [steer, setSteer] = useState(steerInitially);
  const [expanded, setExpanded] = useState<string>();
  const [editing, setEditing] = useState(steerInitially);
  const [discard, setDiscard] = useState<Extract<ReviewInput["action"], { type: "discard" }>>();
  const [retrying, setRetrying] = useState(false);
  // An explicit Steer command or a failed verification invalidates even a
  // preview which hasn't returned yet. Keep the underlying instruction draft.
  const intent = useRef(0);
  const cancelConfirmation = () => {
    intent.current++;
    setPreview(undefined);
    setDiscard(undefined);
    setRetrying(false);
    setRisk(false);
  };
  useLayoutEffect(() => {
    if (steerInitially) {
      cancelConfirmation();
      setSteer(true);
      setEditing(true);
    }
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
      if (serial === seq.current) {
        const selectable = new Set(
          result.turns.filter((t) => !t.held && t.offset < t.text.length).map((t) => t.id),
        );
        // A live turn can push an earlier selection beyond the loaded page.
        // Keep it selected but require loading it again before acting on it.
        const loaded = new Set(result.turns.map((t) => t.id));
        setSelected((old) => old.filter((id) => selectable.has(id) || (result.more && !loaded.has(id))));
        setDiscard((old) => {
          if (!old) return;
          const valid = old.deliveryId
            ? result.receipt.operations.some(
                (op) => op.id === old.deliveryId && (op.status === "held" || op.status === "rejected"),
              )
            : old.ids.every((id) => selectable.has(id));
          return valid ? old : undefined;
        });
        setFailed(false);
        setData(result);
        voiceClientStore.updateLastCall(result.receipt);
        return result;
      }
    } catch (e) {
      if (serial === seq.current) {
        cancelConfirmation();
        setData(undefined);
        setFailed(true);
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
    const requested = intent.current;
    setBusy(true);
    setNote("");
    try {
      const result = await review({ ...ref(), revision: data.receipt.revision, action });
      voiceClientStore.updateLastCall(result.receipt);
      if (result.preview) {
        if (requested !== intent.current) return;
        setRetrying(action.type === "preview" && !!action.retryOf);
        previewOf.current = action;
        setPreview(result.preview);
        setDraft(result.preview.text);
        setRisk(false);
      } else {
        if (action.type === "send") {
          setPreview(undefined);
          if (!retrying) {
            setSelected([]);
            setPrompt("");
            if (requested === intent.current) {
              setSteer(false);
              setEditing(false);
            }
          }
        }
        if (action.type === "discard") {
          setDiscard(undefined);
          if (!action.deliveryId) setSelected([]);
        }
        await load();
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "Refresh this call before sending.";
      setNote(message);
      const fresh = await load();
      // A live call moves on while a request is open. Renew the request
      // against the current call and keep what the user typed.
      if (action.type === "send" && previewOf.current && fresh && /call changed/i.test(message)) {
        const renewed = await review({
          ...ref(),
          revision: fresh.receipt.revision,
          action: previewOf.current,
        }).catch(() => undefined);
        if (requested !== intent.current) return;
        if (renewed?.preview) {
          if (draft === preview?.text) setDraft(renewed.preview.text);
          setPreview(renewed.preview);
          setNote("The call moved on. Check the request and send again.");
        } else setPreview(undefined);
      }
    } finally {
      setBusy(false);
    }
  }
  const actionButton = (label: string, action: ReviewInput["action"], locked = false, primary = false) => (
    <Button
      theme={theme}
      label={label}
      disabled={busy || locked || data?.receipt.unavailable}
      onPress={() => (action.type === "discard" ? setDiscard(action) : void act(action))}
      danger={action.type === "discard"}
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
  const copy = (text: string) =>
    void copyText(text)
      .then(() => setNote("Copied."))
      .catch(() => setNote("Select the text to copy manually."));
  const target = agent?.title || call.agentId;
  const message = note ? (
    <Label theme={theme} warn={note !== "Copied."}>
      {note}
    </Label>
  ) : null;
  if (!data)
    return (
      <View style={{ gap: 10 }}>
        {failed ? (
          <>
            <Label theme={theme} warn>
              Could not verify this transcript. Reopen the call in Paseo.
            </Label>
            <Button theme={theme} label="Reload call" onPress={() => void load()} />
          </>
        ) : (
          <Label theme={theme} muted>
            Loading transcript…
          </Label>
        )}
      </View>
    );
  const { receipt, turns } = data;
  const selectedTurns = turns.filter((t) => selected.includes(t.id));
  const missingSelection = selectedTurns.length < selected.length;
  const pending = receipt.operations.filter((op) => !["accepted", "discarded"].includes(op.status));
  const resolved = receipt.operations.filter((op) => ["accepted", "discarded"].includes(op.status));
  const operation = (op: Delivery) => (
    <View key={op.id} style={{ gap: 6 }}>
      <Label theme={theme} bold>
        {op.origin === "debrief" ? "Debrief" : op.purpose === "sync" ? "Notes" : "Instruction"} · {op.status}
        {op.execution !== "unknown" ? " · " + op.execution : ""}
        {receipt.call.ended && (op.execution === "running" || op.execution === "queued") ? " at hang-up" : ""}
      </Label>
      <Label theme={theme} small>
        {op.reason}
      </Label>
      <Label theme={theme} small muted>
        {counts(op)}
      </Label>
      {!!op.preview && <Label theme={theme}>{op.preview}</Label>}
      {!!op.request && <Label theme={theme}>{op.request}</Label>}
      <Row>
        {op.status === "unknown" && actionButton("Check Paseo", { type: "reconcile", deliveryId: op.id })}
        {((op.checked && op.status === "unknown") || ["rejected", "held"].includes(op.status)) &&
          actionButton("Review request", { type: "preview", ids: [], retryOf: op.id }, disabled)}
        {["held", "rejected"].includes(op.status) &&
          actionButton("Discard unsent request", { type: "discard", ids: [], deliveryId: op.id })}
      </Row>
    </View>
  );
  const held = disabled && (
    <Label theme={theme} warn small>
      {disabledReason === "brainstorm"
        ? "Brainstorm blocks sending. Choose Voice in Call options to send after review."
        : "Sharing is unavailable here. You can still copy text."}
    </Label>
  );

  if (discard) {
    const op = receipt.operations.find((o) => o.id === discard.deliveryId);
    return (
      <View style={{ gap: 12 }}>
        <Label theme={theme} bold>
          {discard.deliveryId
            ? "Discard this unsent request?"
            : "Exclude " + discard.ids.length + " selected turns from delivery?"}
        </Label>
        {op && <Label theme={theme}>{op.request || op.preview}</Label>}
        <Label theme={theme} muted>
          The transcript will stay in this conversation. This action cannot be undone.
        </Label>
        {message}
        <Row>
          <Button theme={theme} label="Keep" disabled={busy} onPress={() => setDiscard(undefined)} />
          <Button
            theme={theme}
            label="Confirm discard"
            danger
            disabled={busy || receipt.unavailable}
            onPress={() => void act(discard)}
          />
        </Row>
      </View>
    );
  }
  if (preview)
    return (
      <View style={{ gap: 12 }}>
        <Label theme={theme} bold>
          {preview.mode === "steer" ? "Steer" : "Queue"} · {target}
        </Label>
        <Label theme={theme} muted small>
          {preview.included} included · {preview.partial} shortened · {preview.omitted} omitted
        </Label>
        <Field
          theme={theme}
          multiline
          numberOfLines={8}
          value={draft}
          editable={!busy}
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
        {held}
        {message}
        {actionButton(
          "Send to Paseo",
          { type: "send", previewId: preview.id, text: draft, acceptRisk: risk },
          disabled || !draft.trim() || (preview.risk && !risk),
          true,
        )}
        <Button
          theme={theme}
          quiet
          icon="ChevronLeft"
          label="Back to selection"
          disabled={busy}
          onPress={() => setPreview(undefined)}
        />
      </View>
    );

  if (editing)
    return (
      <View style={{ gap: 12 }}>
        <Label theme={theme} bold>
          {steer ? "Steer active work" : "Prepare one instruction"}
        </Label>
        <Label theme={theme} muted small>
          Review before sending to {target}. Your composer stays unchanged.
        </Label>
        <Field
          theme={theme}
          multiline
          value={prompt}
          accessibilityLabel="Instruction text"
          placeholder="Optional steps and constraints"
          editable={!busy}
          onChangeText={setPrompt}
        />
        {!!prompt.trim() && (
          <>
            <Choices
              theme={theme}
              label="Delivery"
              value={steer ? "steer" : "queue"}
              items={
                [
                  ["queue", "Queue", "Wait for active work to finish."],
                  ["steer", "Steer", "Send immediately. Some providers may interrupt active work."],
                ] as const
              }
              disabled={busy}
              onChange={(choice) => setSteer(choice === "steer")}
            />
          </>
        )}
        {held}
        {message}
        {actionButton(
          prompt.trim() ? "Review instruction" : "Review notes · " + selected.length,
          { type: "preview", ids: selected, request: prompt, mode: steer ? "steer" : "queue" },
          disabled || missingSelection || (!prompt.trim() && !selected.length),
          true,
        )}
        <Row spread>
          <Button
            theme={theme}
            quiet
            icon="ChevronLeft"
            label="Back to turns"
            disabled={busy}
            onPress={() => {
              setSteer(false);
              setEditing(false);
            }}
          />
          {!!prompt && <Button theme={theme} quiet label="Copy instruction" onPress={() => copy(prompt)} />}
        </Row>
        {!!selected.length && (
          <Section theme={theme} title={"Selected turns · " + selected.length}>
            {missingSelection && (
              <>
                <Label theme={theme} muted>
                  Load earlier turns to check the full selection before continuing.
                </Label>
                <Button theme={theme} label="Load earlier turns" onPress={() => setPages((n) => n + 1)} />
              </>
            )}
            {selectedTurns.map((t) => (
              <Line key={t.id} theme={theme} compact narrow large={false} role={t.role} text={t.text} />
            ))}
            <Row spread>
              <Button
                theme={theme}
                quiet
                label="Clear selection"
                disabled={busy}
                onPress={() => setSelected([])}
              />
              {actionButton("Discard selected", { type: "discard", ids: selected }, missingSelection)}
            </Row>
          </Section>
        )}
      </View>
    );

  return (
    <View style={{ gap: 14 }}>
      {message}
      {decisions ? (
        <>
          <Label theme={theme} muted small>
            Pinned in this call · {new Date(call.started).toLocaleString()}
          </Label>
          {!list.length && (
            <Label theme={theme}>Open a turn’s actions in the transcript to pin a decision here.</Label>
          )}
          {openReview && (
            <Button theme={theme} icon="TextQuote" quiet label="Review transcript" onPress={openReview} />
          )}
        </>
      ) : (
        <>
          <Summary theme={theme} r={receipt} />
          {pending.map(operation)}
          {!!resolved.length && (
            <Fold theme={theme} label="Delivery history" value={String(resolved.length)}>
              {resolved.map(operation)}
            </Fold>
          )}
          <View style={{ gap: 8 }}>
            <Row spread>
              <Button
                theme={theme}
                quiet
                icon="Search"
                label={search ? "Close search" : "Search"}
                onPress={() => {
                  if (search) {
                    setFilter("");
                    setBookmarks(false);
                    setPendingOnly(false);
                  }
                  setSearch(!search);
                }}
              />
              <Button
                theme={theme}
                quiet
                icon="Pencil"
                label={
                  prompt
                    ? "Continue writing"
                    : selected.length
                      ? "Review selection · " + selected.length
                      : "Prepare instruction"
                }
                onPress={() => {
                  setSteer(false);
                  setEditing(true);
                }}
              />
            </Row>
            {search && (
              <>
                <Field
                  theme={theme}
                  value={filter}
                  onChangeText={setFilter}
                  accessibilityLabel="Search transcript"
                  placeholder="Search transcript"
                />
                <Row>
                  <Button
                    theme={theme}
                    label="Unsent"
                    selected={pendingOnly}
                    onPress={() => setPendingOnly(!pendingOnly)}
                  />
                  <Button
                    theme={theme}
                    icon="Bookmark"
                    label="Bookmarks"
                    selected={bookmarks}
                    onPress={() => setBookmarks(!bookmarks)}
                  />
                </Row>
              </>
            )}
          </View>
        </>
      )}
      {data.more && (
        <>
          <Label theme={theme} muted small>
            Showing and searching loaded turns only.
          </Label>
          <Button theme={theme} label="Load earlier turns" onPress={() => setPages((n) => n + 1)} />
        </>
      )}
      {!decisions && !list.length && (
        <Label theme={theme} muted>
          {turns.length ? "No matching turns. Try clearing the filters." : "No completed turns yet."}
        </Label>
      )}
      {list.map((t) => (
        <Turn
          key={t.id}
          theme={theme}
          t={t}
          selected={selected.includes(t.id)}
          decisions={decisions}
          expanded={expanded === t.id}
          toggle={() => setExpanded(expanded === t.id ? undefined : t.id)}
        >
          {decisions && (
            <Section theme={theme} title={"Turn " + t.seq + " · " + new Date(t.observedAt).toLocaleString()}>
              {turns.slice(Math.max(0, turns.indexOf(t) - 1), turns.indexOf(t) + 2).map((source) => (
                <Line
                  key={source.id}
                  theme={theme}
                  compact
                  narrow
                  large={false}
                  role={source.role}
                  text={source.text}
                />
              ))}
            </Section>
          )}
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
            <Button theme={theme} label="Copy" onPress={() => copy(t.text)} />
            {!decisions && (
              <Button
                theme={theme}
                label="Use quote"
                onPress={() => {
                  setSteer(false);
                  setPrompt((p) => [p, t.text].filter(Boolean).join("\n"));
                  setEditing(true);
                }}
              />
            )}
          </Row>
          {!decisions && !!selected.length && (
            <Button
              theme={theme}
              quiet
              label={"Review selected · " + selected.length}
              onPress={() => {
                setSteer(false);
                setEditing(true);
              }}
            />
          )}
        </Turn>
      ))}
      {(receipt.call.ended || !revision || data.more) && (
        <Button theme={theme} quiet label="Refresh" onPress={() => void load()} />
      )}
    </View>
  );
}

export function CallCard({ theme, item }: PluginTimelineItemProps<CallInfo>) {
  const [visited, setVisited] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const open = expanded && visited === item.data.sessionId;
  const state = useLocalVoiceState();
  const current = state.remoteSession?.sessionId === item.data.sessionId ? state.remoteSession : null;
  return (
    <View style={{ paddingVertical: 6, paddingHorizontal: 4, gap: 10 }}>
      <Entry
        theme={theme}
        icon="AudioLines"
        label={item.data.interrupted ? "Interrupted voice call" : "Voice call"}
        // The notes and their acknowledgement are hidden, so say here that they went.
        detail={
          new Date(item.data.started).toLocaleString() +
          (item.data.synced
            ? " · Notes sent to your agent · " + turnCount(item.data.synced)
            : item.data.syncHeld
              ? " · Notes not sent"
              : "")
        }
        expanded={open}
        onPress={() => {
          setVisited(item.data.sessionId);
          setExpanded(!open);
        }}
      />
      {visited === item.data.sessionId && (
        <View style={{ display: open ? "flex" : "none" }}>
          <CallReview
            visible={open}
            key={item.data.sessionId}
            theme={theme}
            call={item.data}
            revision={current?.receipt?.revision}
            disabledReason={
              state.remoteSession?.agentId === item.data.agentId && state.remoteSession.mode === "brainstorm"
                ? "brainstorm"
                : undefined
            }
          />
        </View>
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
    <View style={{ padding: 4, gap: 6 }}>
      <Entry
        theme={theme}
        label="Recover transcript · incomplete record"
        warn
        expanded={open}
        onPress={() => setOpen(!open)}
      />
      {open && (
        <CallReview
          theme={theme}
          call={{ sessionId, agentId, started: timestamp.toISOString() }}
          disabledReason="read-only"
        />
      )}
    </View>
  );
}
