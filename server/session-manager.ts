import { deliverReply, Speech, type SpokenReply } from "./speech";
import { initiativeChange, initiativeInstruction } from "./conversation";
import { Activity, approval } from "./activity";
import { permissionReply } from "./routing";
import { trace } from "./trace";
import type { Approval } from "../shared/activity";
import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  type VoiceEvent,
  type VoiceSessionSnapshot,
  type VoiceSessionStatus,
  type VoiceWorkState,
} from "../shared/contracts";
import { DEFAULT_GPT_VOICE_SETTINGS, type GptVoiceSettings } from "../shared/settings";
import { sanitizeErrorText } from "./auth";
import { createPaseoCliCanceler, type AgentCanceler } from "./cancel";
import {
  buildVoiceStartupContext,
  computeBriefingUpdate,
  scrubVoiceText,
  type RawTimelineRow,
  type RetirementRange,
  type VoiceBriefingSnapshot,
  type VoiceContextBudgetOptions,
} from "./context";
import {
  boundSidebandContextText,
  buildVoiceInstructions,
  type VoiceDelegationEvent,
  type VoiceTransportAdapter,
  type VoiceTransportSession,
} from "./gpt-live";

type PaseoApi = PluginHandlerContext["paseo"];

// How long a request waits for the transcript of the words behind it.
const USER_WORDS_WAIT_MS = 1500;
// Words that arrived this recently are the ones a new request is about.
const USER_WORDS_FRESH_MS = 2500;
// A transcript can trail its speech. One that first appears this soon after
// leaving Brainstorm is treated as Brainstorm speech.
const BRAINSTORM_TAIL_MS = 1500;
const MAX_TIMELINE_PAGES = 5;
const TIMELINE_PAGE_LIMIT = 120;
import { Journal, type Handle } from "./journal";
import { createCandidate, dispatch, HELD_REASON, Reviews } from "./delivery";
import type { CallRef, ReviewInput, Receipt, Delivery, Turn } from "../shared/delivery";

type Mode = VoiceSessionSnapshot["mode"];
type TurnOutcome = "completed" | "failed" | "canceled";
type PendingRelay = {
  end?: { turnId: string; outcome: TurnOutcome; reply: string };
  // Settles once this request is registered or turned down.
  done?: Promise<void>;
};
// One request as Voice worded it: the copy that stands for it now.
type Handed = { op: Delivery };
interface CloseSummary {
  contextSynced: boolean;
  unsyncedTurns: number;
  runningWorkLeftActive: boolean;
  receipt?: Receipt;
}
interface ActiveSession {
  id: string;
  owner: string;
  agentId: string;
  agentTitle: string | null;
  workspaceId: string | null;
  provider: string;
  model: string | null;
  modeLabel: string | null;
  providerSessionId: string | null;
  abort: AbortController;
  paseo: PaseoApi;
  transport: VoiceTransportSession | null;
  status: VoiceSessionStatus;
  workState: VoiceWorkState;
  pendingPermissions: Map<string, Approval>;
  announcedPermissions: Set<string>;
  liveCaptionRole: "user" | "assistant" | null;
  liveCaptionText: string;
  lastError: string | null;
  closingPromise: Promise<CloseSummary> | null;
  briefing: VoiceBriefingSnapshot | null;
  briefingTimer: ReturnType<typeof setTimeout> | null;
  briefingReading: boolean;
  briefingDirty: boolean;
  cleanup: (() => void)[];
  journal: Journal;
  revision: number;
  mode: Mode;
  concise: boolean;
  generation: number;
  modeRevision: number;
  seen: Set<string>;
  submissions: Promise<void>;
  // Turn-ended notifications without an identity settle strictly in order.
  unidentified: Promise<void>;
  canceling?: { workId?: string; done: Promise<void> };
  cancelAllAt: number;
  active: Map<string, string>;
  relayMessages: Map<string, PendingRelay | null>;
  speech: Speech;
  syncAtStart: boolean;
  brainstormNotes: boolean;
  activity: Activity;
  updates: NonNullable<VoiceSessionSnapshot["updates"]>;
  // The latest finalized user turn, and the one the last request went out with.
  userSeq: number;
  userAt: number;
  claimed: number;
  // The requests handed over since the user's last finished turn, by their words.
  handed: { userSeq: number; byText: Map<string, Handed> };
  // The user's latest speech was private, even if it produced no turn.
  userPrivate: boolean;
  privateUntil: number;
  waiting: ((ending?: () => boolean) => void)[];
  lastAgentReply?: { seq: number; turn: string; text: string };
  settledTurns: Map<string, TurnOutcome>;
  captions: Set<Turn["role"]>;
  privateCaptions: Set<Turn["role"]>;
  lease?: ReturnType<typeof setTimeout>;
  deadline: number;
  degraded: boolean;
}
type TimelinePage = Awaited<ReturnType<Handle["timeline"]["refetch"]>>;
type TimelineEntry = TimelinePage["entries"][number];

// The live delegation already carries the request and owns its reply. Filter
// before budgeting so neither can return through history or an updated outline.
// Typed messages (including identical text) and later calls keep their history.
function briefingRows(entries: TimelineEntry[], live?: ActiveSession): RawTimelineRow[] {
  const turns = new Set<string>();
  if (live) {
    // The original request may already be outside the fetched page.
    for (const [id, pending] of live.relayMessages) {
      const turn = pending?.end?.turnId ?? live.journal.deliveries.get(id)?.turnId;
      if (turn) turns.add(turn);
    }
  }
  // Without turn identities, the request row itself marks where its answer starts.
  const anonymous = new Set<number>();
  const chat = entries.filter(({ item, turnId, seqEnd }) => {
    if (!live || item.type !== "user_message") return true;
    if (![item.messageId, item.clientMessageId].some((id) => id && live.relayMessages.has(id))) return true;
    // The timeline can also identify the turn before send() returns.
    if (turnId) turns.add(turnId);
    else anonymous.add(seqEnd);
    return false;
  });
  // Voice speaks the final answer of a relayed turn itself. Earlier messages
  // in that turn are background it still needs.
  const answers = new Set<number>();
  for (const turn of turns) {
    const answer = chat.findLast((e) => e.turnId === turn && e.item.type === "assistant_message");
    if (answer) answers.add(answer.seqEnd);
  }
  for (const start of anonymous) {
    const rest = entries.filter((e) => e.seqEnd > start);
    const next = rest.findIndex((e) => e.item.type === "user_message");
    const answer = (next < 0 ? rest : rest.slice(0, next)).findLast(
      (e) => e.item.type === "assistant_message",
    );
    if (answer) answers.add(answer.seqEnd);
  }
  return chat.filter((e) => !answers.has(e.seqEnd)).map(({ seqEnd, item }) => ({ seq: seqEnd, item }));
}

type Subscriber = { agentId?: string; owner?: string; push: (event: VoiceEvent) => Promise<void> };
export interface VoiceSessionManagerOptions {
  canceler?: AgentCanceler;
  contextBudget?: VoiceContextBudgetOptions;
  readSettings?: () => Promise<GptVoiceSettings>;
  delegationTimeoutMs?: number;
  leaseMs?: number;
  startTimeoutMs?: number;
  closeTimeoutMs?: number;
}
export class VoiceSessionManager {
  private readonly canceler: AgentCanceler;
  private readonly contextBudget?: VoiceContextBudgetOptions;
  private readonly readSettings: () => Promise<GptVoiceSettings>;
  private readonly timeout: number;
  private readonly leaseMs: number;
  private readonly startTimeout: number;
  private readonly closeTimeout: number;
  private session: ActiveSession | null = null;
  private startingAgentId: string | null = null;
  private startGeneration = 0;
  private disposed = false;
  private readonly subscribers = new Set<Subscriber>();
  private readonly reviews = new Reviews();
  // Keep pending writes authoritative until the final host acknowledgement.
  private readonly finishing = new Map<string, Journal>();
  private readonly closed = new Map<string, { owner: string; agentId: string; result: CloseSummary }>();

  private readonly transportAdapter: VoiceTransportAdapter;
  constructor(transportAdapter: VoiceTransportAdapter, options?: VoiceSessionManagerOptions) {
    this.transportAdapter = transportAdapter;
    this.canceler = options?.canceler ?? createPaseoCliCanceler();
    this.contextBudget = options?.contextBudget;
    this.readSettings = options?.readSettings ?? (async () => DEFAULT_GPT_VOICE_SETTINGS);
    this.timeout = options?.delegationTimeoutMs ?? 600000;
    this.leaseMs = options?.leaseMs ?? 45000;
    this.startTimeout = options?.startTimeoutMs ?? 45000;
    this.closeTimeout = options?.closeTimeoutMs ?? 20000;
  }
  // Keep observing already accepted work through a short media interruption.
  // Sending work or speaking still requires a healthy call.
  private current(s: ActiveSession) {
    return s === this.session && s.status === "live" && Date.now() < s.deadline && !this.disposed;
  }
  private live(s: ActiveSession) {
    return this.current(s) && !s.degraded;
  }
  private assertOwner(input: CallRef) {
    const s = this.session;
    if (
      !s ||
      s.id !== input.sessionId ||
      s.agentId !== input.agentId ||
      s.owner !== input.owner ||
      Date.now() >= s.deadline
    )
      throw new Error("Voice belongs to another window or has expired.");
    return s;
  }
  private renew(s: ActiveSession) {
    clearTimeout(s.lease);
    s.deadline = Date.now() + this.leaseMs;
    s.lease = setTimeout(() => {
      void this.close(s, false);
    }, this.leaseMs);
    if (typeof s.lease === "object") (s.lease as NodeJS.Timeout).unref?.();
  }
  private snapshot(s: ActiveSession | null, owner?: string): VoiceSessionSnapshot | null {
    if (!s || s.status === "closed") return null;
    const own = owner === s.owner;
    return {
      sessionId: s.id,
      agentId: s.agentId,
      workspaceId: s.workspaceId,
      status: s.status,
      revision: s.revision,
      agentTitle: own ? s.agentTitle : null,
      provider: own ? s.provider : "",
      model: own ? s.model : null,
      modeLabel: own ? s.modeLabel : null,
      providerSessionId: null,
      callId: null,
      workState: own ? s.workState : "idle",
      pendingPermissionCount: own ? s.pendingPermissions.size : 0,
      activeDelegations: own ? s.active.size : 0,
      liveCaptionRole: own ? s.liveCaptionRole : null,
      liveCaptionText: own ? s.liveCaptionText : "",
      recentTranscript: own ? s.journal.view().slice(-20) : [],
      lastError: own ? s.lastError : null,
      activity: own ? { ...s.activity.state } : undefined,
      approvals: own ? [...s.pendingPermissions.values()] : undefined,
      lastAgentReply:
        own && s.lastAgentReply ? boundSidebandContextText(s.lastAgentReply.text, 640) : undefined,
      updates: own ? s.updates : undefined,
      receipt: own ? s.journal.receipt(true) : undefined,
      mode: own ? s.mode : "ordinary",
      concise: own && s.concise,
      brainstormNotes: own && s.brainstormNotes,
    };
  }
  subscribe(agentId: string | undefined, push: Subscriber["push"], owner?: string) {
    const sub = { agentId, push, owner };
    this.subscribers.add(sub);
    void push({ type: "snapshot", activeSession: this.getStatus(agentId, owner).activeSession }).catch(
      () => {},
    );
    return () => {
      this.subscribers.delete(sub);
    };
  }
  getStatus(agentId?: string, owner?: string) {
    const activeSession = this.snapshot(
      agentId && this.session?.agentId !== agentId ? null : this.session,
      owner,
    );
    return { activeSession, agentSession: agentId ? activeSession : null };
  }
  private update(s: ActiveSession) {
    if (this.session !== s) return;
    s.revision++;
    for (const sub of this.subscribers) {
      if (sub.agentId && sub.agentId !== s.agentId) continue;
      void sub.push({ type: "snapshot", activeSession: this.snapshot(s, sub.owner) }).catch(() => {});
    }
  }
  private emit(s: ActiveSession, event: VoiceEvent) {
    for (const sub of this.subscribers) {
      if (sub.agentId && sub.agentId !== s.agentId) continue;
      if (sub.owner !== s.owner && event.type !== "closed") continue;
      void sub.push(event).catch(() => {});
    }
  }
  async start(
    paseo: PaseoApi,
    input: { agentId: string; offerSdp: string; voice?: string; mode?: Mode; concise?: boolean },
  ) {
    if (this.disposed) throw new Error("Plugin disposed.");
    if (this.startingAgentId || this.session)
      throw new Error("A voice call is already connecting, active or closing.");
    this.startingAgentId = input.agentId;
    const generation = ++this.startGeneration;
    let s: ActiveSession | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A host call that never returns must not hold the only voice slot.
      return await Promise.race([
        this.connect(paseo, input, generation, (created) => (s = created)),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Voice took too long to start.")), this.startTimeout);
          if (typeof timer === "object") (timer as NodeJS.Timeout).unref?.();
        }),
      ]);
    } catch (e) {
      // Invalidate a connect step that is still waiting on the host.
      if (generation === this.startGeneration) {
        ++this.startGeneration;
        this.startingAgentId = null;
      }
      if (s) await this.close(s, false);
      throw new Error(sanitizeErrorText(e));
    } finally {
      clearTimeout(timer);
      if (generation === this.startGeneration) this.startingAgentId = null;
    }
  }
  private async connect(
    paseo: PaseoApi,
    input: {
      agentId: string;
      offerSdp: string;
      voice?: string;
      mode?: Mode;
      concise?: boolean;
    },
    generation: number,
    created: (s: ActiveSession) => void,
  ) {
    const settings = await this.readSettings();
    const handle = paseo.agents.ref(input.agentId);
    const agent = (await handle.refresh())?.agent;
    if (!agent || agent.archivedAt) throw new Error("Conversation unavailable.");
    const briefing = await this.readBriefing(paseo, agent.id, agent.status, agent.pendingPermissions.length, {
      ...this.contextBudget,
      recentTokenBudget: settings.recentTokenBudget,
    });
    await this.readSettings();
    if (this.disposed || generation !== this.startGeneration || this.startingAgentId !== agent.id)
      throw new Error("Start cancelled.");
    const id = "vs_" + randomUUID();
    const journal = Journal.create(handle, id, briefing.epoch);
    const active: ActiveSession = {
      id,
      owner: randomUUID(),
      agentId: agent.id,
      agentTitle: agent.title ?? null,
      workspaceId: agent.workspaceId ?? null,
      provider: agent.provider,
      model: agent.runtimeInfo?.model ?? agent.model ?? null,
      modeLabel:
        agent.availableModes.find((m) => m.id === agent.currentModeId)?.label ?? agent.currentModeId ?? null,
      providerSessionId: agent.runtimeInfo?.sessionId ?? agent.persistence?.sessionId ?? null,
      abort: new AbortController(),
      paseo,
      transport: null,
      status: "connecting",
      workState: briefing.workState,
      pendingPermissions: new Map(agent.pendingPermissions.map((p) => [p.id, approval(p)])),
      announcedPermissions: new Set(),
      liveCaptionRole: null,
      liveCaptionText: "",
      lastError: null,
      closingPromise: null,
      briefing,
      briefingTimer: null,
      briefingReading: false,
      briefingDirty: false,
      cleanup: [],
      journal,
      revision: 0,
      mode: input.mode ?? "ordinary",
      concise: !!input.concise,
      generation: 0,
      modeRevision: 0,
      seen: new Set(),
      settledTurns: new Map(),
      submissions: Promise.resolve(),
      unidentified: Promise.resolve(),
      cancelAllAt: 0,
      active: new Map(),
      relayMessages: new Map(),
      deadline: Infinity,
      degraded: false,
      syncAtStart: settings.syncContextOnHangup,
      brainstormNotes: settings.syncContextOnHangup && settings.syncBrainstormNotes !== false,
      activity: new Activity(agent.cwd),
      speech: new Speech((settings.answerDelay ?? 2) * 1000),
      updates: settings.spokenUpdates ?? "milestones",
      userSeq: 0,
      userAt: 0,
      claimed: 0,
      handed: { userSeq: 0, byText: new Map() },
      userPrivate: false,
      privateUntil: 0,
      waiting: [],
      captions: new Set(),
      privateCaptions: new Set(),
    };
    if (agent.activeTurn) active.activity.start(agent.activeTurn.turnId, agent.activeTurn.startedAt);
    const s = active;
    this.session = s;
    created(s);
    this.update(s);
    const instructions = buildVoiceInstructions({
      agentTitle: agent.title ?? null,
      provider: agent.provider,
      model: active.model,
      earlierTurnsOmitted: briefing.earlierTurnsOmitted,
      hasUnfetchedOlderHistory: briefing.hasUnfetchedOlderHistory,
      truncatedMessages: briefing.truncatedMessages,
      customInstructions: settings.customInstructions,
      replaceBuiltIn: settings.customInstructionsMode === "replace",
    });
    const transport = await this.transportAdapter.open({
      offerSdp: input.offerSdp,
      instructions:
        instructions +
        " " +
        initiativeInstruction(active.updates, active.concise) +
        (active.mode === "ordinary" ? "" : " " + this.modeNote(active)),
      initialItems: briefing.initialItems,
      voice: input.voice ?? (settings.voice === "account-default" ? undefined : settings.voice),
      signal: s.abort.signal,
      callbacks: {
        onTranscriptDelta: (role, delta) => this.delta(active, role, delta),
        onTranscriptDone: (role, text) => this.turn(active, role, text),
        onDelegation: (d) => this.delegate(active, d),
        onError: () => {
          active.lastError = "Voice service unavailable.";
          this.update(active);
        },
        onClosed: () => {
          void this.close(active, false);
        },
      },
    });
    if (this.disposed || this.session !== s || s.abort.signal.aborted) {
      transport.close();
      throw new Error("Voice stopped while connecting.");
    }
    s.transport = transport;
    await this.attach(s);
    await this.refetchActivity(s);
    await s.journal.saveCall();
    await s.journal.flush();
    if (this.session !== s || s.abort.signal.aborted) throw new Error("Voice stopped while connecting.");
    s.status = "live";
    trace("started", { call: s.id.slice(-8), updates: s.updates });
    this.renew(s);
    this.update(s);
    this.scheduleBriefingRefresh(s);
    this.flushSpeech(s);
    return {
      sessionId: id,
      owner: s.owner,
      agentId: s.agentId,
      workspaceId: s.workspaceId,
      provider: s.provider,
      model: s.model,
      providerSessionId: s.providerSessionId,
      callId: transport.callId,
      answerSdp: transport.answerSdp,
      seededItems: transport.seed?.count ?? briefing.initialItems.length,
      estimatedSeedTokens: transport.seed?.tokens ?? briefing.estimatedTokens,
      earlierTurnsOmitted: briefing.earlierTurnsOmitted + (transport.seed?.trimmed ?? 0),
    };
  }
  private delta(s: ActiveSession, role: "user" | "assistant", delta: string) {
    if (this.session !== s || s.status !== "live") return;
    const first = !s.captions.has(role);
    s.captions.add(role);
    if (role === "user") s.speech.heard();
    else s.speech.voiced();
    // Speech that starts in Brainstorm stays private, even if the mode
    // changes before the sentence ends or before its transcript begins.
    if (s.mode !== "ordinary" || (first && Date.now() < s.privateUntil)) s.privateCaptions.add(role);
    if (!this.live(s)) return;
    s.liveCaptionText = ((s.liveCaptionRole === role ? s.liveCaptionText : "") + delta).slice(-2000);
    s.liveCaptionRole = role;
    this.emit(s, {
      type: "transcript_delta",
      sessionId: s.id,
      agentId: s.agentId,
      role,
      delta,
      fullText: s.liveCaptionText,
    });
  }
  private turn(s: ActiveSession, role: "user" | "assistant", text: string) {
    if (this.session !== s || s.status !== "live") return;
    const tail = !s.captions.has(role) && Date.now() < s.privateUntil;
    const privateCaption = s.privateCaptions.delete(role) || tail;
    s.captions.delete(role);
    if (s.liveCaptionRole === role) {
      s.liveCaptionText = "";
      s.liveCaptionRole = null;
    }
    s.lastError = null;
    if (role === "user") s.userPrivate = s.mode !== "ordinary" || privateCaption;
    // The end of Voice's turn, cut short or not, is its last moment on the floor.
    else s.speech.voiced();
    if (text.trim()) {
      const seq = s.journal.turns.size + 1;
      const turn = {
        id: s.id + ":" + seq,
        sessionId: s.id,
        seq,
        role,
        text: text.trim(),
        observedAt: new Date().toISOString(),
        // Brainstorm is the one privacy switch. Nothing a person says in
        // Voice mode is withheld from the agent because of its wording.
        private: s.mode !== "ordinary" || privateCaption,
        pinned: false,
        bookmarked: false,
      };
      if (role === "user") {
        s.userSeq = seq;
        s.userAt = Date.now();
      }
      if (role === "user" && turn.private) s.transport?.forgetUserSpeech?.();
      void s.journal.append(turn).then(() => {
        if (s.journal.failed) this.update(s);
      });
      this.emit(s, {
        type: "transcript_done",
        sessionId: s.id,
        agentId: s.agentId,
        entry: turn,
      });
    }
    this.update(s);
    if (role !== "user") return;
    for (const send of s.waiting.splice(0)) send();
  }

  // The few reasons a request stays with Voice. None of them reads the
  // user's wording, and Voice always hears that nothing was sent.
  private refusal(s: ActiveSession, prompt: string, sending = false, asked = false) {
    if (!prompt.trim()) return "Nothing sent. The request was empty. Ask the user what the agent should do.";
    if (s.mode !== "ordinary")
      return "Nothing sent. Brainstorm is on. The user can switch to Voice mode to involve the agent.";
    // Once the request is about to go, the user's latest words are known.
    const words = sending ? s.journal.turns.get(s.id + ":" + s.userSeq) : undefined;
    // A request that arrives right after Brainstorm, or whose latest words
    // were said there, can only come from Brainstorm speech.
    if (sending ? s.userPrivate || s.privateCaptions.has("user") : Date.now() < s.privateUntil)
      return "Nothing sent. The user's last words were said in Brainstorm, which sends no requests. They can repeat the request in Voice mode.";
    // One spoken approval refuses every request that follows it, until the
    // user says something else. `asked` covers a permission that was pending
    // when the request arrived and got resolved while it waited.
    if (
      (s.pendingPermissions.size || asked) &&
      (permissionReply(prompt) || (words && permissionReply(words.text)))
    )
      return "Nothing sent. Permission decisions happen only in the Paseo permission card.";
  }

  // The voice model decides when the agent is needed and writes the request.
  private delegate(s: ActiveSession, d: VoiceDelegationEvent) {
    if (this.session !== s || s.status !== "live" || s.seen.has(d.delegationId)) return;
    s.seen.add(d.delegationId);
    // Voice is taking its turn. Nothing waiting is handed over on top of it.
    s.speech.voiced();
    trace("handoff", { id: d.delegationId.slice(-6), result: "arrived", chars: d.prompt.length });
    const rev = s.modeRevision;
    const refusal = this.refusal(s, d.prompt);
    if (refusal) {
      trace("handoff", { id: d.delegationId.slice(-6), result: "refused" });
      s.claimed = s.userSeq;
      this.reply(s, d.delegationId, refusal);
      return;
    }
    // The request usually arrives just before the transcript of the words
    // behind it. Unless the user's words have only just arrived, wait
    // briefly so the agent reads those words too, then send regardless.
    if (
      s.userSeq > s.claimed &&
      Date.now() - s.userAt < USER_WORDS_FRESH_MS &&
      !s.userPrivate &&
      !s.captions.has("user")
    ) {
      this.relay(s, d, undefined, false, rev);
      return;
    }
    let sent = false;
    const asked = s.pendingPermissions.size > 0;
    const send = (ending?: () => boolean) => {
      if (sent) return;
      sent = true;
      clearTimeout(timer);
      const at = s.waiting.indexOf(send);
      if (at >= 0) s.waiting.splice(at, 1);
      this.relay(s, d, ending, asked, rev);
    };
    const timer = setTimeout(() => send(), USER_WORDS_WAIT_MS);
    s.waiting.push(send);
  }

  // A short media reconnect does not hold a request back. The request is
  // already spoken, and the user hears the outcome once audio returns.
  // `ending` is set for a request that goes out as its call ends.
  private relay(
    s: ActiveSession,
    d: VoiceDelegationEvent,
    ending?: () => boolean,
    asked = false,
    rev = s.modeRevision,
    repeatOf?: Handed,
  ) {
    if (!this.current(s)) return;
    // A stop in progress finishes first. The request then counts as new work.
    if (s.canceling) {
      void s.canceling.done.then(() => this.relay(s, d, ending, asked, rev, repeatOf));
      return;
    }
    const refusal = this.refusal(s, d.prompt, true, asked);
    // Sent or refused, these words are spent. A later request waits for new ones.
    s.claimed = s.userSeq;
    if (refusal) {
      trace("handoff", { id: d.delegationId.slice(-6), result: "refused" });
      this.reply(s, d.delegationId, refusal);
      return;
    }
    // Voice sometimes hands the same words over twice. With nothing new said
    // by the user, finished or still being recognised, that is one request.
    // Once matched, a repeat is decided by what becomes of the copy that
    // stands for the request, whatever is said in the meantime. If that copy
    // did not go out, one repeat takes its place and the others follow it.
    const text = d.prompt.trim();
    if (s.handed.userSeq !== s.userSeq) s.handed = { userSeq: s.userSeq, byText: new Map() };
    const same = repeatOf ?? (s.captions.has("user") ? undefined : s.handed.byText.get(text));
    const landing = same && s.relayMessages.get(same.op.id);
    if (same && landing) {
      void landing.done?.then(() => this.relay(s, d, ending, asked, rev, same));
      return;
    }
    if (same && (same.op.status === "accepted" || same.op.status === "unknown")) {
      trace("handoff", { id: d.delegationId.slice(-6), result: "repeat" });
      s.transport?.sendDelegationContext(
        d.delegationId,
        "commentary",
        same.op.status === "accepted"
          ? "Paseo: The agent already has this request. Stay silent."
          : "Paseo: This request was already handed over and its delivery is unconfirmed. Do not hand it over again. Stay silent.",
      );
      return;
    }
    const generation = s.generation;
    const candidate = createCandidate(s.journal, "queue", text, undefined, {
      userSeq: s.userSeq,
    });
    const op = candidate.delivery;
    if (same) same.op = op;
    else s.handed.byText.set(text, { op });
    void s.journal.save(op);
    const allowed = async () => {
      const settings = await this.readSettings();
      if (op.status === "held") op.mode = settings.activeTurnBehavior;
      // Stopping work uses an untargeted host stop. Never start a request under it.
      if (s.canceling) await s.canceling.done;
      const open = ending ? ending() : this.current(s) && s.generation === generation;
      return open && s.modeRevision === rev;
    };
    // Keep a single source of identity across acknowledgement, playback and
    // cancellation. A later manual retry or reconciliation has no live relay.
    const pending: PendingRelay = {};
    s.relayMessages.set(op.id, pending);
    s.submissions = dispatch(s.journal, candidate, allowed, s.submissions)
      .then(() => {
        s.relayMessages.set(op.id, null);
        trace("handoff", { id: d.delegationId.slice(-6), result: op.status });
        this.update(s);
        if (!this.current(s)) return;
        if (op.status === "unknown") {
          this.reply(
            s,
            d.delegationId,
            "Delivery unconfirmed. The agent may or may not have this request. The user can check the conversation in Paseo before repeating it.",
            op.id,
          );
          return;
        }
        if (op.status !== "accepted") {
          const why =
            op.status !== "held"
              ? op.reason
              : s.generation !== generation
                ? "The work was stopped while this request was on its way."
                : s.modeRevision !== rev
                  ? "Brainstorm was switched on."
                  : op.reason === HELD_REASON
                    ? "The conversation was not ready."
                    : op.reason;
          this.reply(
            s,
            d.delegationId,
            "Not sent to the agent. " + why + " The request is saved in Review.",
            op.id,
          );
          return;
        }
        // Stopping all work also covers a request accepted just before it.
        if (generation < s.cancelAllAt) return;
        s.active.set(op.id, d.delegationId);
        if (pending.end) {
          const { turnId, outcome, reply } = pending.end;
          op.turnId = turnId;
          this.finish(s, op, d.delegationId, outcome, reply);
          this.update(s);
          return;
        }
        s.transport?.sendDelegationContext(
          d.delegationId,
          "commentary",
          "Paseo: The agent has this request. No result yet.",
        );
        this.update(s);
        void this.follow(s, op, d.delegationId).catch(() => {});
      })
      .catch(() => {
        trace("handoff", { id: d.delegationId.slice(-6), result: "error" });
        this.update(s);
        this.reply(s, d.delegationId, "Not sent to the agent. The request is saved in Review.", op.id);
      })
      .finally(() => {
        if (op.status !== "accepted") s.relayMessages.delete(op.id);
      });
    pending.done = s.submissions;
    this.update(s);
  }

  private cancelBarrier(s: ActiveSession, turnId: string) {
    const cancel = s.canceling;
    return cancel && (!cancel.workId || cancel.workId === turnId) ? cancel.done : undefined;
  }

  private async follow(s: ActiveSession, op: Delivery, id: string) {
    // Mode switches block new sends. They do not cancel already accepted work.
    const valid = () => this.current(s) && s.active.has(op.id);
    if (!valid()) return;
    const h = s.journal.handle;
    const page = await h.timeline.refetch({ direction: "tail", projection: "projected", limit: 120 });
    const row = page.entries.find(
      (e) =>
        e.item.type === "user_message" && (e.item.messageId === op.id || e.item.clientMessageId === op.id),
    );
    if (!valid() || !row || page.epoch !== s.journal.epoch) return;
    if (page.gap || page.error || page.staleCursor) {
      s.activity.gap();
      s.speech.clearProgress();
      this.update(s);
      return;
    }
    // This provider publishes rows without a turn identity. Only its
    // turn-ended notification settles the request, one turn at a time.
    if (!row.turnId) return;
    op.turnId = row.turnId;
    const answered = s.settledTurns.get(row.turnId);
    if (answered) {
      this.finish(s, op, id, answered, "");
      this.update(s);
      return;
    }
    if (!s.activity.state.id || s.activity.state.outcome) this.beginWork(s, row.turnId);
    if (row.turnId === s.activity.state.id) {
      op.execution = "running";
      s.workState = s.pendingPermissions.size ? "awaiting_permission" : "working";
      this.update(s);
    }
    for (let i = 0; i < 3 && valid(); i++) {
      if (s.pendingPermissions.size) return;
      const result = await h.waitForFinish(this.timeout);
      if (!valid() || result.status === "permission") return;
      if (result.status === "timeout") continue;
      const tail = await h.timeline.refetch({ direction: "tail", projection: "projected", limit: 120 });
      const cancel = this.cancelBarrier(s, row.turnId);
      if (cancel) await cancel;
      if (!valid() || tail.epoch !== page.epoch) return;
      if (tail.gap || tail.error || tail.staleCursor) {
        s.activity.gap();
        s.speech.clearProgress();
        this.update(s);
        return;
      }
      const last = tail.entries.findLast((e) => e.turnId);
      if (last?.turnId !== row.turnId) return;
      const answer = tail.entries.findLast(
        (e) => e.turnId === row.turnId && e.seqEnd > row.seqEnd && e.item.type === "assistant_message",
      );
      if (result.status === "idle" && answer?.item.type === "assistant_message") {
        s.activity.observe(answer.item, row.turnId, answer.seqEnd);
        s.activity.end(row.turnId, "completed", answer.item.text);
        this.rememberReply(s, row.turnId, answer.seqEnd, answer.item.text);
        this.finish(s, op, id, "completed", answer.item.text);
        this.flushSpeech(s);
        this.update(s);
      } else if (result.status === "error") {
        s.activity.end(row.turnId, "failed");
        this.finish(s, op, id, "failed", "");
        this.flushSpeech(s);
      }
      return;
    }
  }

  // Without turn identities, one end notice is matched to one turn: the
  // earliest request Paseo had already accepted when the notice arrived and whose
  // own stretch, from its row to the next user message, shows agent activity.
  // Turns run one after another, so that is the turn that ended. A notice that
  // finds no such request belonged to some other turn. The answer is the last
  // agent message in that stretch.
  private async settleUnidentified(s: ActiveSession, outcome: TurnOutcome, sent: ReadonlySet<string>) {
    const waiting = () =>
      [...s.active].filter(([key]) => {
        const op = s.journal.deliveries.get(key);
        return op && !op.turnId && sent.has(key);
      });
    if (!waiting().length) return;
    const page = await s.journal.handle.timeline
      .refetch({ direction: "tail", projection: "projected", limit: 120 })
      .catch(() => null);
    if (s.canceling) await s.canceling.done;
    if (!page || !this.current(s) || page.epoch !== s.journal.epoch) return;
    if (page.gap || page.error || page.staleCursor) return;
    const row = (key: string) =>
      page.entries.findIndex(
        ({ item, turnId }) =>
          !turnId && item.type === "user_message" && (item.messageId === key || item.clientMessageId === key),
      );
    // The plugin's own record rows are not agent activity.
    const stretch = (at: number) => {
      const rest = page.entries.slice(at + 1).filter((e) => e.item.type !== "plugin");
      const next = rest.findIndex((e) => e.item.type === "user_message");
      return next < 0 ? rest : rest.slice(0, next);
    };
    const order = waiting()
      .map(([key, id]) => ({ key, id, at: row(key) }))
      .filter((w) => w.at >= 0)
      .sort((a, b) => a.at - b.at);
    const ended = order.findIndex((w) => stretch(w.at).length);
    if (ended < 0) return;
    const w = order[ended];
    const answer = stretch(w.at).findLast((e) => e.item.type === "assistant_message");
    const said = answer?.item.type === "assistant_message" ? answer.item.text : "";
    if (said) this.rememberReply(s, w.key, answer!.seqEnd, said);
    // Earlier requests with nothing of their own ended with this turn or
    // before it. Which is not known, so their outcome stays open in the record.
    for (const earlier of order.slice(0, ended)) {
      s.active.delete(earlier.key);
      s.transport?.sendDelegationContext(
        earlier.id,
        "commentary",
        "Paseo: No separate result for this request. Stay silent.",
      );
    }
    // Voice speaks the agent's own explanation of a failure when there is one.
    this.finish(s, s.journal.deliveries.get(w.key)!, w.id, outcome, outcome === "canceled" ? "" : said);
    this.flushSpeech(s);
    this.update(s);
  }
  private rememberReply(s: ActiveSession, turn: string, seq: number, reply: string) {
    if (!reply.trim() || (s.lastAgentReply && seq < s.lastAgentReply.seq)) return;
    s.lastAgentReply = {
      turn,
      seq,
      text: boundSidebandContextText(scrubVoiceText(reply)),
    };
  }

  private awaitingAcceptance(s: ActiveSession, turn?: string) {
    if (!turn) return false;
    for (const pending of s.relayMessages.values()) {
      if (pending?.end?.turnId === turn) return true;
    }
    return false;
  }
  private finish(s: ActiveSession, op: Delivery, id: string, outcome: TurnOutcome, reply: string) {
    if (!s.active.delete(op.id)) return;
    if (
      !s.active.size &&
      !s.pendingPermissions.size &&
      (!s.activity.state.id || s.activity.state.id === op.turnId || s.activity.state.outcome)
    )
      s.workState = outcome === "failed" ? "failed" : "idle";
    op.execution = outcome;
    void s.journal.save(op);
    // Paseo can group several user messages in one turn. Record every
    // delivery, but announce that turn's answer just once.
    const turn = op.turnId ?? op.id;
    if (outcome === "canceled") {
      s.settledTurns.set(turn, outcome);
      return;
    }
    if (s.settledTurns.has(turn)) {
      s.transport?.sendDelegationContext(
        id,
        "commentary",
        "Paseo: Already answered in the same agent turn. Stay silent.",
      );
      return;
    }
    s.settledTurns.set(turn, outcome);
    if (s.activity.state.id === turn) s.speech.clearProgress();
    // The agent's own words carry its name. Without any, Paseo states the outcome.
    const said = boundSidebandContextText(scrubVoiceText(reply));
    const text = said
      ? "Agent: " + said
      : outcome === "failed"
        ? "Paseo: The agent reported an error."
        : "Paseo: The agent finished without a public answer.";
    this.enqueueReply(s, id, { text, agentTurn: turn });
    this.scheduleBriefingRefresh(s);
    this.update(s);
  }
  private reply(s: ActiveSession, id: string, reply: string, reviewId?: string) {
    if (!this.current(s)) return;
    // A refusal or a failed delivery waits for the same pause as an answer.
    this.enqueueReply(s, id, { text: "Paseo: " + boundSidebandContextText(scrubVoiceText(reply)), reviewId });
  }
  // What Voice is told about the mode, on a switch or when a call starts in Brainstorm.
  private modeNote(s: Pick<ActiveSession, "mode" | "brainstormNotes">) {
    return s.mode === "ordinary"
      ? "Paseo: Brainstorm is off. Hand off only what the user asks for from now on, and leave out what was said in Brainstorm."
      : "Paseo: Brainstorm is on. Do not hand off until the user switches back. What is said now " +
          (s.brainstormNotes
            ? "reaches the agent only as notes after the call."
            : "is not sent to the agent.");
  }

  private enqueueReply(s: ActiveSession, id: string, reply: SpokenReply) {
    s.speech.replies.set(id, reply);
    this.flushSpeech(s);
  }
  private async attach(s: ActiveSession) {
    const h = s.journal.handle;
    const sub = h.timeline.subscribe(({ event }) => {
      if (this.session !== s || s.status === "closing") return;
      if (event.type === "error") {
        void this.close(s, false);
        return;
      }
      if (event.type === "rewind" || event.type === "replacement") {
        s.journal.retired = true;
        void this.close(s, false);
        return;
      }
      if (event.type === "subscription_restored") {
        s.activity.gap();
        s.speech.clearProgress();
        this.update(s);
        void this.refetchActivity(s)
          .then(() => {
            this.update(s);
            this.flushSpeech(s);
          })
          .catch(() => {});
        this.scheduleBriefingRefresh(s);
      }
      if (
        (event.type === "turn_started" || event.type === "timeline") &&
        event.turnId &&
        (s.settledTurns.has(event.turnId) ||
          (s.activity.state.outcome && event.turnId === s.activity.state.id))
      )
        return;
      if (event.type === "turn_started") {
        if (event.turnId) this.beginWork(s, event.turnId);
        else s.activity.gap(true);
        s.workState = "working";
        this.update(s);
      }
      if (event.type === "timeline") {
        if (event.item.type === "plugin" || event.item.type === "reasoning") return;
        if (event.item.type === "user_message" && event.turnId) {
          const message = event.item;
          const op = [...s.journal.deliveries.values()].find(
            (d) => d.id === message.messageId || d.id === message.clientMessageId,
          );
          if (op?.purpose === "request" && op.status === "accepted" && op.execution !== "running") {
            op.turnId = event.turnId;
            op.execution = "running";
            void s.journal.save(op);
          }
        }
        const priorTurn = s.activity.state.id;
        if (
          event.turnId &&
          (!s.activity.state.id || (s.activity.state.outcome && event.turnId !== s.activity.state.id))
        ) {
          this.beginWork(s, event.turnId);
          s.workState = s.pendingPermissions.size ? "awaiting_permission" : "working";
        }
        const previous = s.activity.state.reply;
        const wasIncomplete = s.activity.state.gap;
        const step = s.activity.observe(event.item, event.turnId);
        if (event.item.type === "user_message") this.scheduleBriefingRefresh(s);
        if (
          event.item.type === "assistant_message" &&
          priorTurn === s.activity.state.id &&
          previous === s.activity.state.reply &&
          wasIncomplete === s.activity.state.gap
        )
          return;
        if (s.activity.state.gap && s.activity.state.outcome) s.speech.clearProgress();
        if (step) this.queueSpeech(s, step, step.includes("failed"));
        this.flushSpeech(s);
        this.update(s);
      }
    });
    s.cleanup.push(sub);
    s.cleanup.push(
      h.subscribe((update) => {
        if (update.kind !== "upsert" || update.agent.id !== s.agentId || this.session !== s) return;
        const a = update.agent;
        if (a.archivedAt) {
          void this.close(s, false, false);
          return;
        }
        s.agentTitle = a.title ?? null;
        s.provider = a.provider;
        s.model = a.runtimeInfo?.model ?? a.model ?? null;
        s.modeLabel =
          a.availableModes.find((m) => m.id === a.currentModeId)?.label ?? a.currentModeId ?? null;
        s.pendingPermissions = new Map(a.pendingPermissions.map((p) => [p.id, approval(p)]));
        const stale = a.activeTurn && s.settledTurns.has(a.activeTurn.turnId);
        // An older turn's final upsert cannot demote newer confirmed work.
        if (
          stale &&
          s.activity.state.id !== a.activeTurn?.turnId &&
          !s.pendingPermissions.size &&
          !s.activity.state.outcome
        ) {
          this.update(s);
          return;
        }
        if (a.activeTurn && !stale) this.beginWork(s, a.activeTurn.turnId, a.activeTurn.startedAt);
        const working = s.workState === "working";
        s.workState = s.pendingPermissions.size
          ? "awaiting_permission"
          : a.status === "running" && !s.activity.state.outcome && !stale
            ? "working"
            : a.status === "error"
              ? "failed"
              : "idle";
        if (working && s.workState !== "working") {
          s.speech.clearProgress();
          this.scheduleBriefingRefresh(s);
        }
        this.flushSpeech(s);
        this.update(s);
      }),
    );
    if (h.queue?.subscribe)
      s.cleanup.push(
        h.queue.subscribe(
          (q) => {
            s.activity.state.queue = q.items.length;
            for (const op of s.journal.deliveries.values()) {
              if (op.status !== "accepted") continue;
              const prior = op.execution;
              if (q.items.some((i) => i.id === op.id)) op.execution = "queued";
              else if (op.execution === "queued") op.execution = "unknown";
              if (prior !== op.execution) void s.journal.save(op);
            }
            this.update(s);
          },
          { onError: () => {} },
        ),
      );
    await sub.ready;
  }
  async stop(input: {
    sessionId: string;
    syncContext?: boolean;
    interrupted?: boolean;
    agentId?: string;
    owner?: string;
  }) {
    const old = this.closed.get(input.sessionId);
    if (old && (!input.agentId || (input.owner === old.owner && old.agentId === input.agentId)))
      return { stopped: true, ...old.result };
    const s = this.session;
    if (input.agentId) this.assertOwner({ ...input, agentId: input.agentId });
    if (!s || s.id !== input.sessionId) throw new Error("Call expired. Check the conversation receipt.");
    const notes = input.syncContext !== false;
    return { stopped: true, ...(await this.close(s, notes && !input.interrupted, notes)) };
  }
  private close(s: ActiveSession, userEnd: boolean, notes = true): Promise<CloseSummary> {
    if (s.closingPromise) return s.closingPromise;
    const j = s.journal;
    const reachedLive = s.status === "live";
    // Every call that was live hands its notes over, including one that
    // dropped. Brainstorm turns are part of them unless that option is off.
    // An archived conversation or an unready host receives nothing.
    const sync = notes && s.syncAtStart && reachedLive && !this.disposed && !j.retired;
    j.call.syncHeld =
      s.syncAtStart &&
      reachedLive &&
      !sync &&
      j
        .view(true, s.brainstormNotes)
        .some((t) => t.role === "user" && !t.manual && !t.held && t.offset < t.text.length);
    // Once the close has timed out, nothing it left behind may still send.
    let expired = false;
    const open = () => !expired && !this.disposed && !j.retired;
    // A request Voice had just handed over still goes out when the call ends.
    const last = notes && reachedLive ? s.waiting.splice(0) : [];
    for (const send of last) send(open);
    j.call.ended = new Date().toISOString();
    j.call.interrupted = !userEnd;
    trace("closed", {
      by: userEnd ? "user" : "drop",
      // Absent for a call that never went live.
      sinceRenewal: Number.isFinite(s.deadline) ? Date.now() - (s.deadline - this.leaseMs) : undefined,
    });
    j.call.incomplete = !!s.captions.size;
    j.call.work =
      s.workState === "working" || s.pendingPermissions.size
        ? "active"
        : s.active.size || j.sending.size || last.length
          ? "unknown"
          : "idle";
    s.status = "closing";
    s.speech.close();
    s.generation++;
    s.activity.watch(false);
    clearTimeout(s.lease);
    clearTimeout(s.briefingTimer ?? undefined);
    for (const fn of s.cleanup.splice(0)) fn();
    const finish = async () => {
      let contextSynced = false;
      // The notes follow a request that left with the call.
      if (last.length) await s.submissions.catch(() => {});
      if (sync) {
        // Brainstorm joins the notes only if that option was on from the
        // start of the call and still is.
        const brainstorm =
          s.brainstormNotes &&
          (await this.readSettings()
            .then((now) => now.syncBrainstormNotes !== false)
            .catch(() => false));
        const candidate = createCandidate(
          j,
          "queue",
          undefined,
          undefined,
          brainstorm ? "debrief-with-brainstorm" : "debrief",
        );
        const allowed = async () => {
          const now = await this.readSettings();
          return now.syncContextOnHangup && (!brainstorm || now.syncBrainstormNotes !== false) && open();
        };
        const eligible = candidate.delivery.included.some((span) => j.turns.get(span.id)?.role === "user");
        if (eligible && (await allowed().catch(() => false))) {
          await j.save(candidate.delivery);
          await dispatch(j, candidate, allowed);
          contextSynced = candidate.delivery.status === "accepted";
          if (contextSynced) j.call.synced = candidate.delivery.included.length;
        }
        if (eligible && !contextSynced) j.call.syncHeld = true;
      }
      if (reachedLive || j.call.firstSeq || j.turns.size || j.deliveries.size) await j.saveCall();
      return contextSynced;
    };
    // A host call that never returns must not hold the only voice slot.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = finish().catch(() => false);
    s.closingPromise = Promise.race([
      work,
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          resolve(false);
        }, this.closeTimeout);
        if (typeof timer === "object") (timer as NodeJS.Timeout).unref?.();
      }),
    ])
      .then((contextSynced) => {
        clearTimeout(timer);
        if (j.sending.size) {
          this.finishing.set(s.id, j);
          void Promise.allSettled([work, s.submissions]).then(() => {
            if (!j.sending.size) this.finishing.delete(s.id);
          });
        }
        const receipt = j.receipt();
        const result = {
          contextSynced,
          unsyncedTurns: receipt.pending,
          runningWorkLeftActive: j.call.work === "active",
          receipt,
        };
        this.closed.set(s.id, { owner: s.owner, agentId: s.agentId, result });
        if (this.closed.size > 8) this.closed.delete(this.closed.keys().next().value!);
        return result;
      })
      .finally(() => {
        s.status = "closed";
        if (this.session === s) this.session = null;
        this.emit(s, { type: "closed", sessionId: s.id, agentId: s.agentId, reason: "Call ended." });
      });
    if (!userEnd)
      this.emit(s, {
        type: "closed",
        sessionId: s.id,
        agentId: s.agentId,
        reason: "Call interrupted.",
      });
    s.abort.abort();
    s.transport?.close();
    return s.closingPromise;
  }
  async cancelWork(sessionId: string, ref?: CallRef, workId?: string) {
    const s = ref ? this.assertOwner(ref) : this.session;
    if (!s || s.id !== sessionId || !this.live(s) || s.canceling)
      return { canceled: false, message: "No active voice call." };
    let release!: () => void;
    s.canceling = { workId, done: new Promise<void>((resolve) => (release = resolve)) };
    try {
      if (ref) {
        const agent = (await s.journal.handle.refresh())?.agent;
        if (
          !this.live(s) ||
          !agent ||
          agent.archivedAt ||
          !workId ||
          s.activity.state.id !== workId ||
          s.activity.state.outcome ||
          agent.activeTurn?.turnId !== workId
        )
          return { canceled: false, message: "Work changed. Check the bound conversation." };
      }
      const result = await this.canceler.cancel(s.agentId);
      if (result.canceled) {
        s.generation++;
        if (workId) s.settledTurns.set(workId, "canceled");
        else {
          s.cancelAllAt = s.generation;
          s.active.clear();
        }
        for (const op of s.journal.deliveries.values()) {
          if (
            !workId ||
            op.turnId !== workId ||
            op.status !== "accepted" ||
            (op.execution !== "running" && !s.active.has(op.id))
          )
            continue;
          op.execution = "canceled";
          s.active.delete(op.id);
          void s.journal.save(op);
        }
        if (!workId || s.activity.state.id === workId) {
          s.speech.clearProgress();
          s.activity.watch(false);
          if (workId) s.activity.end(workId, "canceled");
          s.workState = "idle";
        }
        this.update(s);
      }
      return result;
    } finally {
      s.canceling = undefined;
      release();
    }
  }
  private async load(paseo: PaseoApi, input: CallRef) {
    const closing = this.session;
    if (closing?.id === input.sessionId && closing.agentId === input.agentId && closing.closingPromise) {
      await closing.closingPromise;
    }
    if (this.session?.id === input.sessionId) {
      const current = this.assertOwner(input);
      if (current.status !== "live") throw Error("Call is closing. Reopen the receipt.");
      return current.journal;
    }
    const pending = this.finishing.get(input.sessionId);
    if (pending && pending.handle.id === input.agentId) return pending;
    return Journal.load(paseo.agents.ref(input.agentId), input.sessionId);
  }
  async history(paseo: PaseoApi, input: CallRef & { before?: number }) {
    return (await this.load(paseo, input)).history(input.before);
  }
  async review(paseo: PaseoApi, input: ReviewInput) {
    const s = this.session?.id === input.sessionId ? this.session : null;
    const gen = s?.generation;
    const modeRevision = s?.modeRevision;
    const result = await this.reviews.run(
      input,
      () => this.load(paseo, input),
      async () => {
        await this.readSettings();
        if (!s) {
          // Explicit history actions target the original call only. Keep an active
          // Brainstorm on that same conversation free of agent submissions.
          const now = this.session;
          return (
            !this.disposed &&
            now?.id !== input.sessionId &&
            !(now?.agentId === input.agentId && now.mode === "brainstorm")
          );
        }
        return (
          this.live(this.assertOwner(input)) &&
          s.generation === gen &&
          s.modeRevision === modeRevision &&
          s.mode !== "brainstorm" &&
          !s.canceling
        );
      },
    );
    if (s) this.update(s);
    const pending = this.finishing.get(input.sessionId);
    if (pending && !pending.sending.size) this.finishing.delete(input.sessionId);
    return result;
  }
  async control(
    input: CallRef & {
      workId?: string;
      interrupt?: boolean;
      updates?: VoiceSessionSnapshot["updates"];
      renew?: boolean;
      mode?: Mode;
      concise?: boolean;
      degraded?: boolean;
      permissionId?: string;
      watch?: boolean;
      playback?: boolean;
    },
  ) {
    const s = this.assertOwner(input);
    if (s.status !== "live") throw new Error("Voice is closing.");
    if (input.renew) this.renew(s);
    // While the browser blocks playback nobody can hear Voice. Everything waits.
    if (input.playback !== undefined) s.speech.muted = !input.playback;
    if (input.mode && input.mode !== s.mode) {
      // A sentence that is open across a mode change may hold Brainstorm speech.
      for (const role of s.captions) s.privateCaptions.add(role);
      if (s.mode !== "ordinary") s.privateUntil = Date.now() + BRAINSTORM_TAIL_MS;
      s.mode = input.mode;
      s.modeRevision++;
      s.speech.clearProgress();
      s.transport?.forgetUserSpeech?.();
      s.transport?.sendSessionContext("commentary", this.modeNote(s));
    }
    if (input.concise !== undefined) s.concise = input.concise;
    if (input.degraded !== undefined && s.degraded !== input.degraded) {
      s.degraded = input.degraded;
      if (!s.degraded) {
        this.scheduleBriefingRefresh(s);
        this.flushSpeech(s);
      }
    }
    if (input.permissionId) {
      const current = (await s.journal.handle.refresh())?.agent;
      if (!this.live(s) || !current || current.archivedAt) throw new Error("Conversation unavailable.");
      s.pendingPermissions = new Map(current.pendingPermissions.map((p) => [p.id, approval(p)]));
      s.workState = s.pendingPermissions.size
        ? "awaiting_permission"
        : current.status === "running"
          ? "working"
          : current.status === "error"
            ? "failed"
            : "idle";
      this.update(s);
      if (!s.pendingPermissions.has(input.permissionId))
        throw new Error("This permission has been resolved.");
    }
    if (input.watch !== undefined) {
      if (!input.workId || input.workId !== s.activity.state.id) throw new Error("Work changed.");
      s.activity.watch(input.watch);
    }
    if (input.updates) {
      s.updates = input.updates;
      s.speech.clearProgress();
    }
    if (input.updates || input.concise !== undefined)
      s.transport?.sendSessionContext("commentary", initiativeChange(s.updates, s.concise));
    if (input.interrupt) s.speech.interrupt();
    if (input.degraded) s.speech.clearProgress();
    else this.flushSpeech(s);
    this.update(s);
    return this.snapshot(s, s.owner)!;
  }
  async onAgentPermissionRequested(agentId: string, requestId: string, toolName: string, details?: Approval) {
    const s = this.session;
    if (!s || s.agentId !== agentId || !this.current(s)) return;
    s.pendingPermissions.set(requestId, details ?? approval({ id: requestId, name: toolName }));
    s.workState = "awaiting_permission";
    this.flushSpeech(s);
    this.update(s);
  }
  async onAgentPermissionResolved(agentId: string, requestId: string, _behavior: string) {
    const s = this.session;
    if (!s || s.agentId !== agentId || !this.current(s)) return;
    s.pendingPermissions.delete(requestId);
    s.speech.clearProgress();
    if (!s.pendingPermissions.size) {
      s.workState = s.active.size || (s.activity.state.id && !s.activity.state.outcome) ? "working" : "idle";
      for (const [key, id] of s.active) {
        const op = s.journal.deliveries.get(key);
        if (op) void this.follow(s, op, id).catch(() => {});
      }
    }
    this.flushSpeech(s);
    this.update(s);
  }
  async onAgentTurnEnded(agentId: string, outcome: string, turnId?: string | null) {
    const s = this.session;
    if (!s || s.agentId !== agentId || !this.current(s)) return;
    if (!turnId) {
      this.scheduleBriefingRefresh(s);
      // A provider without turn identities still owes its answer.
      // The host may wait for this hook before it confirms a stop.
      const settled = outcome === "completed" || outcome === "canceled" ? outcome : "failed";
      // A request Paseo accepts after this notice cannot be the turn that ended.
      // One it has accepted counts even while its record is being written,
      // and the notice then waits until that request is registered.
      const landing = [...s.relayMessages].filter(
        ([key, pending]) => pending && s.journal.deliveries.get(key)?.status === "accepted",
      );
      const sent = new Set([...s.active.keys(), ...landing.map(([key]) => key)]);
      const registered = Promise.all(landing.map(([, pending]) => pending?.done));
      s.unidentified = s.unidentified
        .then(() => registered)
        .then(() => this.settleUnidentified(s, settled, sent))
        .catch(() => {});
      return;
    }
    const generation = s.generation;
    const page = await s.journal.handle.timeline
      .refetch({ direction: "tail", limit: 120, wholeTurns: true, projection: "projected" })
      .catch(() => null);
    // The host may be waiting for this hook to return before confirming
    // cancellation. Defer only the affected turn and release the hook now.
    const apply = () => {
      if (this.current(s) && generation >= s.cancelAllAt) this.applyTurnEnd(s, turnId, outcome, page);
    };
    const cancel = this.cancelBarrier(s, turnId);
    if (cancel) void cancel.then(apply).catch(() => {});
    else apply();
  }

  private applyTurnEnd(s: ActiveSession, turnId: string, outcome: string, page: TimelinePage | null) {
    if (s.settledTurns.get(turnId) === "canceled") outcome = "canceled";
    if (!page || s.journal.epoch !== page.epoch || page.gap || page.staleCursor || page.error) {
      if (s.activity.state.id === turnId) {
        s.activity.gap();
        s.activity.end(turnId, outcome);
        s.workState = s.pendingPermissions.size
          ? "awaiting_permission"
          : outcome === "failed"
            ? "failed"
            : "idle";
        s.speech.clearProgress();
        this.update(s);
      }
      return;
    }
    const entries = page.entries.filter((e) => e.turnId === turnId);
    const answer = [...entries].reverse().find((e) => e.item.type === "assistant_message");
    const finalReply = answer?.item.type === "assistant_message" ? answer.item.text : undefined;
    if (outcome === "completed" && answer && finalReply)
      this.rememberReply(s, turnId, answer.seqEnd, finalReply);
    let announceCompletion = false;
    if (s.activity.state.id === turnId && !s.activity.state.outcome) {
      for (const e of entries) s.activity.observe(e.item, e.turnId, e.seqEnd);
      if (s.activity.end(turnId, outcome, finalReply)) {
        s.workState = outcome === "failed" ? "failed" : "idle";
        s.speech.clearProgress();
        announceCompletion = outcome !== "canceled" && !s.active.size;
      }
    }
    this.scheduleBriefingRefresh(s);
    const execution = outcome === "completed" ? "completed" : outcome === "canceled" ? "canceled" : "failed";
    const reply = execution === "failed" ? "" : (finalReply ?? "");
    for (const op of s.journal.deliveries.values()) {
      if (op.purpose !== "request") continue;
      if (
        !entries.some(
          ({ item }) =>
            item.type === "user_message" && (item.messageId === op.id || item.clientMessageId === op.id),
        )
      )
        continue;
      // An early result belongs to this message only. Wait for acceptance.
      const pending = s.relayMessages.get(op.id);
      if (pending) {
        pending.end ??= {
          turnId,
          outcome: execution,
          reply: boundSidebandContextText(scrubVoiceText(reply)),
        };
        continue;
      }
      if (op.status !== "accepted") continue;
      op.turnId = turnId;
      const id = s.active.get(op.id);
      if (id !== undefined) this.finish(s, op, id, execution, reply);
      else if (op.execution !== execution) {
        op.execution = execution;
        void s.journal.save(op);
      }
    }
    // A matched live result will speak for itself once send() resolves.
    if (announceCompletion && !this.awaitingAcceptance(s, turnId))
      this.queueSpeech(s, s.activity.state.step, true);
    this.flushSpeech(s);
    this.update(s);
  }
  archive(agentId: string) {
    if (this.startingAgentId === agentId) {
      ++this.startGeneration;
      this.startingAgentId = null;
    }
    if (this.session?.agentId === agentId) void this.close(this.session, false, false);
  }
  invalidate() {
    ++this.startGeneration;
    this.startingAgentId = null;
    if (this.session) void this.close(this.session, false, false);
  }
  dispose() {
    this.disposed = true;
    this.invalidate();
    this.subscribers.clear();
  }
  private beginWork(s: ActiveSession, id: string, started?: string | null) {
    if (s.activity.start(id, started)) s.speech.clearProgress(true);
  }
  private async refetchActivity(s: ActiveSession) {
    const h = s.journal.handle;
    const id = s.activity.state.id;
    const page = await h.timeline.refetch({ direction: "tail", limit: 100, projection: "projected" });
    if (this.session !== s || s.activity.state.id !== id) return;
    if (s.journal.epoch !== page.epoch || page.gap || page.error || page.staleCursor) {
      s.activity.gap();
      s.speech.clearProgress();
      return;
    }
    const turn = page.agent?.activeTurn;
    if (turn) this.beginWork(s, turn.turnId, turn.startedAt);
    const current = s.activity.state.id;
    if (!current) return;
    const rows = page.entries.filter((e) => e.turnId === current);
    const first = rows[0]?.seqStart;
    if (
      first !== undefined &&
      page.entries.some(
        (e) =>
          e.seqStart >= first &&
          !e.turnId &&
          ["assistant_message", "tool_call", "todo", "error"].includes(e.item.type),
      )
    )
      s.activity.gap(true);
    s.activity.restored(
      rows.length > 0 && (!page.hasOlder || rows.some((e) => e.item.type === "user_message")),
    );
    for (const e of rows) s.activity.observe(e.item, current, e.seqEnd);
  }
  private queueSpeech(s: ActiveSession, message: string, important = false) {
    if (!this.live(s) || s.activity.state.gap) return;
    s.speech.progress(message, important, s.updates);
    this.flushSpeech(s);
  }

  private flushSpeech(s: ActiveSession) {
    if (!this.live(s) || !s.transport) return;
    const speech = s.speech;
    const replies = speech.replies;
    const alert = () =>
      s.updates !== "on-demand" &&
      [...s.pendingPermissions.keys()].some((id) => !s.announcedPermissions.has(id));
    const ready = () =>
      s.activity.readiness(s.pendingPermissions.size) && !this.awaitingAcceptance(s, s.activity.state.id);
    const sendReply = () => {
      for (const [id, entry] of replies) {
        replies.delete(id);
        if (entry.reviewId) {
          const op = s.journal.deliveries.get(entry.reviewId);
          if (!op || !["held", "rejected", "unknown"].includes(op.status)) continue;
        }
        if (entry.agentTurn === s.activity.state.id && s.activity.readiness(s.pendingPermissions.size)) {
          s.activity.announced();
          this.update(s);
        }
        deliverReply(s.transport!, id, entry);
        return true;
      }
      return false;
    };
    const sendAlert = () => {
      if (!alert()) return false;
      for (const id of s.pendingPermissions.keys()) s.announcedPermissions.add(id);
      s.transport!.sendSessionContext(
        "speakable",
        "Paseo: The agent is waiting for a permission. Only the user can decide it, on the Paseo permission card.",
      );
      return true;
    };
    // What must not ride on an earlier item's pause: each answer, each
    // permission not yet announced and each review notice.
    const urgent = [
      ...replies.keys(),
      ...(alert()
        ? [...s.pendingPermissions.keys()]
            .filter((id) => !s.announcedPermissions.has(id))
            .map((id) => "permission:" + id)
        : []),
      ...(ready() ? ["ready:" + s.activity.state.id] : []),
    ];
    speech.wait(urgent.length > 0 || speech.noticed, urgent, () => {
      if (!this.live(s) || !s.transport) return;
      trace("floor", { quiet: speech.quiet, voice: speech.voiceQuiet });
      if (sendAlert() || sendReply()) {
        // An alert or a final answer supersedes stale progress.
        speech.clearProgress();
      } else if (ready()) {
        s.activity.announced();
        s.transport.sendSessionContext("speakable", "Paseo: The work is ready for review.");
        speech.clearProgress();
        this.update(s);
      } else {
        const message = speech.takeProgress(s.updates, s.concise);
        if (!message) return;
        s.transport.sendSessionContext("speakable", "Agent step: " + message);
      }
      // Whatever is still waiting gets its own pause.
      this.flushSpeech(s);
    });
  }
  private scheduleBriefingRefresh(session: ActiveSession): void {
    if (!this.canRefresh(session)) return;
    session.briefingDirty = true;
    if (session.briefingTimer || session.briefingReading) return;
    session.briefingTimer = setTimeout(() => {
      session.briefingTimer = null;
      void this.refreshBriefing(session);
    }, 250);
  }

  private canRefresh(s: ActiveSession) {
    return this.live(s) && !s.abort.signal.aborted && s.workState !== "working";
  }
  private async refreshBriefing(session: ActiveSession): Promise<void> {
    if (!this.canRefresh(session)) return;
    session.briefingReading = true;
    session.briefingDirty = false;
    try {
      const settings = await this.readSettings();
      const budget: VoiceContextBudgetOptions = {
        ...this.contextBudget,
        recentTokenBudget: this.contextBudget?.recentTokenBudget ?? settings.recentTokenBudget,
      };
      const next = await this.readBriefing(
        session.paseo,
        session.agentId,
        session.workState === "working" ? "running" : "idle",
        session.pendingPermissions.size,
        budget,
        session,
      );
      if (!this.canRefresh(session)) return;
      const update = computeBriefingUpdate(session.briefing, next);
      session.briefing = next;
      if (update) {
        session.transport?.sendBriefing(update);
      }
    } catch (err) {
      console.warn("[gpt-voice] Briefing refresh failed.");
    } finally {
      session.briefingReading = false;
      if (session.briefingDirty && session.status === "live") {
        this.scheduleBriefingRefresh(session);
      }
    }
  }

  private async readBriefing(
    paseo: PaseoApi,
    agentId: string,
    agentStatus: string,
    pendingPermissionCount: number,
    budget?: VoiceContextBudgetOptions,
    live?: ActiveSession,
  ): Promise<VoiceBriefingSnapshot> {
    const previous = live?.briefing;
    const timeline = paseo.agents.ref(agentId).timeline;
    const tailPage = await timeline.refetch({
      direction: "tail",
      limit: TIMELINE_PAGE_LIMIT,
      projection: "projected",
    });

    if (tailPage.error || tailPage.gap || tailPage.staleCursor)
      throw new Error("Recent history unavailable. Reopen this conversation.");
    const retirements: RetirementRange[] = [];
    const seenRetirementKeys = new Set<string>();
    const addRetirements = (list?: ReadonlyArray<RetirementRange>) => {
      for (const r of list ?? []) {
        const key = `${r.retireFromSeq}:${r.seq}`;
        if (!seenRetirementKeys.has(key)) {
          seenRetirementKeys.add(key);
          retirements.push(r);
        }
      }
    };
    addRetirements(tailPage.retirements);

    const rowMap = new Map<number, TimelineEntry>();
    for (const entry of tailPage.entries) rowMap.set(entry.seqEnd, entry);

    const tailRetirementCount = tailPage.retirements?.length ?? 0;
    const needsFullPaging =
      !previous || previous.epoch !== tailPage.epoch || previous.retirementCount !== tailRetirementCount;

    let hasOlder = Boolean(tailPage.hasOlder);
    let cursor = tailPage.startCursor ?? null;
    if (needsFullPaging) {
      for (let pageIndex = 1; pageIndex < MAX_TIMELINE_PAGES && hasOlder && cursor; pageIndex++) {
        try {
          const olderPage = await timeline.refetch({
            direction: "before",
            cursor,
            limit: TIMELINE_PAGE_LIMIT,
            projection: "projected",
          });
          if (
            olderPage.error ||
            olderPage.gap ||
            olderPage.staleCursor ||
            olderPage.epoch !== tailPage.epoch ||
            olderPage.entries.length === 0
          )
            break;
          addRetirements(olderPage.retirements);
          for (const entry of olderPage.entries) rowMap.set(entry.seqEnd, entry);
          hasOlder = Boolean(olderPage.hasOlder);
          cursor = olderPage.startCursor ?? null;
        } catch (err) {
          console.warn("[gpt-voice] Older history unavailable.");
          break;
        }
      }
    }

    const rows = briefingRows(
      [...rowMap.values()].sort((a, b) => a.seqEnd - b.seqEnd),
      live,
    );
    const startup = buildVoiceStartupContext(rows, retirements, {
      ...(budget ?? this.contextBudget),
      hasUnfetchedOlderHistory: needsFullPaging ? hasOlder : (previous?.hasUnfetchedOlderHistory ?? hasOlder),
    });

    const liveStatus = tailPage.agent?.status ?? agentStatus;
    const livePerms = tailPage.agent?.pendingPermissions.length ?? pendingPermissionCount;
    const workState: VoiceWorkState =
      livePerms > 0
        ? "awaiting_permission"
        : liveStatus === "running"
          ? "working"
          : liveStatus === "error"
            ? "failed"
            : "idle";

    return {
      history: startup.recentEntries,
      initialItems: startup.initialItems,
      briefText: startup.briefText,
      estimatedTokens: startup.estimatedTokens,
      earlierTurnsOmitted: startup.earlierTurnsOmitted,
      hasUnfetchedOlderHistory: startup.hasUnfetchedOlderHistory,
      truncatedMessages: startup.truncatedMessages,
      workState,
      epoch: tailPage.epoch,
      maxSeq: tailPage.window.maxSeq,
      retirementCount: tailRetirementCount,
    };
  }
}
