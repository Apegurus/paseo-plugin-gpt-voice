import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";

type PaseoApi = PluginHandlerContext["paseo"];
import {
  VOICE_CONTEXT_SYNC_KIND,
  VOICE_TRANSCRIPT_KIND,
  type VoiceEvent,
  type VoiceSessionSnapshot,
  type VoiceSessionStatus,
  type VoiceTranscriptEntry,
  type VoiceWorkState,
} from "../shared/contracts";
import { DEFAULT_GPT_VOICE_SETTINGS, type GptVoiceSettings } from "../shared/settings";
import { sanitizeErrorText } from "./auth";
import { createPaseoCliCanceler, type AgentCanceler } from "./cancel";
import {
  buildDelegatedPrompt,
  buildVoiceContextSyncPrompt,
  buildVoiceStartupContext,
  computeBriefingUpdate,
  extractLatestAssistantReply,
  normalizePromptText,
  type RawTimelineRow,
  type VoiceBriefingSnapshot,
  type VoiceContextBudgetOptions,
} from "./context";
import {
  buildVoiceInstructions,
  type VoiceDelegationEvent,
  type VoiceTransportAdapter,
  type VoiceTransportSession,
} from "./gpt-live";

const MAX_TIMELINE_PAGES = 5;
const TIMELINE_PAGE_LIMIT = 120;

interface ActiveSession {
  readonly id: string;
  readonly agentId: string;
  readonly agentTitle: string | null;
  readonly workspaceId: string | null;
  readonly provider: string;
  readonly model: string | null;
  readonly modeLabel: string | null;
  readonly providerSessionId: string | null;
  readonly abort: AbortController;
  readonly paseo: PaseoApi;
  transport: VoiceTransportSession | null;
  status: VoiceSessionStatus;
  workState: VoiceWorkState;
  pendingPermissions: Set<string>;
  activeDelegations: number;
  liveCaptionRole: "user" | "assistant" | null;
  liveCaptionText: string;
  lastError: string | null;
  transcript: VoiceTranscriptEntry[];
  lastSyncedTranscriptCount: number;
  delegatedPrompts: Set<string>;
  seenDelegations: Set<string>;
  persistedTurnIds: Set<string>;
  turnCounter: number;
  delegationTail: Promise<void>;
  briefing: VoiceBriefingSnapshot | null;
  briefingTimer: ReturnType<typeof setTimeout> | null;
  briefingReading: boolean;
  briefingDirty: boolean;
  unsubscribeTimeline: (() => void) | null;
  unsubscribeAgent: (() => void) | null;
  activeDelegationId: string | null;
}

type Subscriber = {
  agentId?: string;
  push: (event: VoiceEvent) => Promise<void>;
};

export interface VoiceSessionManagerOptions {
  canceler?: AgentCanceler;
  contextBudget?: VoiceContextBudgetOptions;
  readSettings?: () => Promise<GptVoiceSettings>;
}

export class VoiceSessionManager {
  private readonly transportAdapter: VoiceTransportAdapter;
  private readonly canceler: AgentCanceler;
  private readonly contextBudget?: VoiceContextBudgetOptions;
  private readonly readSettings: () => Promise<GptVoiceSettings>;
  private sessions = new Map<string, ActiveSession>();
  private agentToSession = new Map<string, string>();
  private subscribers = new Set<Subscriber>();

  constructor(transportAdapter: VoiceTransportAdapter, options?: VoiceSessionManagerOptions) {
    this.transportAdapter = transportAdapter;
    this.canceler = options?.canceler ?? createPaseoCliCanceler();
    this.contextBudget = options?.contextBudget;
    this.readSettings = options?.readSettings ?? (async () => DEFAULT_GPT_VOICE_SETTINGS);
  }

  subscribe(agentId: string | undefined, push: (event: VoiceEvent) => Promise<void>): () => void {
    const sub: Subscriber = { agentId, push };
    this.subscribers.add(sub);
    void push({ type: "snapshot", activeSession: this.getPrimaryActiveSnapshot() }).catch(() => {});
    return () => {
      this.subscribers.delete(sub);
    };
  }

  getStatus(agentId?: string): {
    activeSession: VoiceSessionSnapshot | null;
    agentSession: VoiceSessionSnapshot | null;
  } {
    const activeSession = this.getPrimaryActiveSnapshot();
    const agentSessionId = agentId ? this.agentToSession.get(agentId) : undefined;
    const agentSession = agentSessionId
      ? this.toSnapshot(this.sessions.get(agentSessionId) ?? null)
      : null;
    return { activeSession, agentSession };
  }

  async start(
    paseo: PaseoApi,
    input: { agentId: string; offerSdp: string; voice?: string },
  ): Promise<{
    sessionId: string;
    agentId: string;
    workspaceId: string | null;
    provider: string;
    model: string | null;
    providerSessionId: string | null;
    callId: string;
    answerSdp: string;
    seededItems: number;
    estimatedSeedTokens: number;
    earlierTurnsOmitted: number;
  }> {
    const existingForAgent = this.agentToSession.get(input.agentId);
    if (existingForAgent) {
      const existing = this.sessions.get(existingForAgent);
      if (existing && (existing.status === "connecting" || existing.status === "live")) {
        throw new Error("A voice session is already active for this conversation.");
      }
    }

    const otherActive = this.getPrimaryActiveSession();
    if (otherActive && otherActive.agentId !== input.agentId) {
      throw new Error(
        `Voice is already active on another conversation (${otherActive.agentId}). End that call before starting a new one.`,
      );
    }

    const settings = await this.safeReadSettings();
    const budget: VoiceContextBudgetOptions = {
      ...this.contextBudget,
      recentTokenBudget: this.contextBudget?.recentTokenBudget ?? settings.recentTokenBudget,
    };

    const handle = paseo.agents.ref(input.agentId);
    const refreshed = await handle.refresh();
    if (!refreshed?.agent) {
      throw new Error(`Conversation agent ${input.agentId} was not found.`);
    }
    const agent = refreshed.agent;
    const initialBriefing = await this.readBriefing(
      paseo,
      input.agentId,
      agent.status,
      agent.pendingPermissions.length,
      budget,
    );

    const commands = await this.readLoadedCommands(handle);
    const modeLabel =
      agent.availableModes.find((m) => m.id === agent.currentModeId)?.label ??
      agent.currentModeId ??
      null;

    const configuredVoice =
      input.voice ??
      (settings.voice && settings.voice !== "account-default" ? settings.voice : undefined);

    const sessionId = `vs_${randomUUID().slice(0, 12)}`;
    const session: ActiveSession = {
      id: sessionId,
      agentId: agent.id,
      agentTitle: agent.title ?? null,
      workspaceId: agent.workspaceId ?? null,
      provider: agent.provider,
      model: agent.runtimeInfo?.model ?? agent.model ?? null,
      modeLabel,
      providerSessionId: agent.runtimeInfo?.sessionId ?? agent.persistence?.sessionId ?? null,
      abort: new AbortController(),
      paseo,
      transport: null,
      status: "connecting",
      workState: initialBriefing.workState,
      pendingPermissions: new Set(agent.pendingPermissions.map((p) => p.id)),
      activeDelegations: 0,
      liveCaptionRole: null,
      liveCaptionText: "",
      lastError: null,
      transcript: [],
      lastSyncedTranscriptCount: 0,
      delegatedPrompts: new Set(),
      seenDelegations: new Set(),
      persistedTurnIds: new Set(),
      turnCounter: 0,
      delegationTail: Promise.resolve(),
      briefing: initialBriefing,
      briefingTimer: null,
      briefingReading: false,
      briefingDirty: false,
      unsubscribeTimeline: null,
      unsubscribeAgent: null,
      activeDelegationId: null,
    };

    this.sessions.set(sessionId, session);
    this.agentToSession.set(agent.id, sessionId);
    this.broadcastSnapshot();

    try {
      const instructions = buildVoiceInstructions({
        agentTitle: session.agentTitle,
        provider: session.provider,
        model: session.model,
        cwd: agent.cwd ?? null,
        modeId: agent.currentModeId ?? null,
        modeLabel,
        supportsToolInvocations: agent.capabilities?.supportsToolInvocations ?? true,
        supportsMcpServers: agent.capabilities?.supportsMcpServers ?? false,
        commands,
        earlierTurnsOmitted: initialBriefing.earlierTurnsOmitted,
        truncatedMessages: initialBriefing.truncatedMessages,
      });

      const transport = await this.transportAdapter.open({
        offerSdp: input.offerSdp,
        instructions,
        initialItems: initialBriefing.initialItems,
        voice: configuredVoice,
        signal: session.abort.signal,
        callbacks: {
          onTranscriptDelta: (role, delta) => this.handleTranscriptDelta(session, role, delta),
          onTranscriptDone: (role, text) => void this.handleTranscriptDone(session, role, text),
          onDelegation: (delegation) => void this.handleDelegation(session, delegation),
          onError: (message) => this.handleTransportError(session, message),
          onClosed: (reason) => void this.handleTransportClosed(session, reason),
        },
      });

      session.transport = transport;
      session.status = "live";
      this.attachWatchers(session);
      this.broadcastSnapshot();

      return {
        sessionId: session.id,
        agentId: session.agentId,
        workspaceId: session.workspaceId,
        provider: session.provider,
        model: session.model,
        providerSessionId: session.providerSessionId,
        callId: transport.callId,
        answerSdp: transport.answerSdp,
        seededItems: initialBriefing.initialItems.length,
        estimatedSeedTokens: initialBriefing.estimatedTokens,
        earlierTurnsOmitted: initialBriefing.earlierTurnsOmitted,
      };
    } catch (err) {
      this.cleanupSession(session, "error", sanitizeErrorText(err));
      throw err;
    }
  }

  async stop(input: {
    sessionId: string;
    syncContext?: boolean;
    cancelRunningWork?: boolean;
  }): Promise<{
    stopped: boolean;
    contextSynced: boolean;
    unsyncedTurns: number;
    runningWorkLeftActive: boolean;
  }> {
    const session = this.sessions.get(input.sessionId);
    if (!session) {
      return { stopped: true, contextSynced: false, unsyncedTurns: 0, runningWorkLeftActive: false };
    }

    const settings = await this.safeReadSettings();
    const wasWorking = session.workState === "working" || session.activeDelegations > 0;
    const syncContext = input.syncContext ?? settings.syncContextOnHangup;
    const cancelRunningWork = input.cancelRunningWork === true;

    session.status = "closing";
    this.detachWatchers(session);
    session.transport?.close();
    session.abort.abort();

    let runningWorkLeftActive = wasWorking;
    if (cancelRunningWork && wasWorking) {
      const cancelResult = await this.canceler.cancel(session.agentId);
      runningWorkLeftActive = !cancelResult.canceled;
    }

    const unsynced = session.transcript.slice(session.lastSyncedTranscriptCount);
    let contextSynced = false;
    if (syncContext && unsynced.length > 0) {
      contextSynced = await this.syncUnsyncedVoiceContext(session, unsynced);
    }

    this.finalizeSession(session, "closed", "Voice call ended by user.");
    return {
      stopped: true,
      contextSynced,
      unsyncedTurns: unsynced.length,
      runningWorkLeftActive,
    };
  }

  async cancelWork(sessionId: string): Promise<{ canceled: boolean; message: string }> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== "live") {
      return { canceled: false, message: "Voice session is not active." };
    }
    const result = await this.canceler.cancel(session.agentId);
    if (result.canceled) {
      if (session.activeDelegationId) {
        session.transport?.sendDelegationContext(
          session.activeDelegationId,
          "commentary",
          "The user canceled the running task on the coding agent.",
        );
      }
      session.workState = "idle";
      this.broadcast({
        type: "work_lifecycle",
        sessionId: session.id,
        agentId: session.agentId,
        workState: "idle",
        detail: result.message,
      });
      this.broadcastSnapshot();
    }
    return result;
  }

  async onAgentPermissionRequested(agentId: string, requestId: string, toolName: string): Promise<void> {
    const session = this.getLiveSessionForAgent(agentId);
    if (!session) return;
    session.pendingPermissions.add(requestId);
    session.workState = "awaiting_permission";
    const notice = `The coding agent needs your permission approval in Paseo for ${toolName || "an action"}. Use Paseo's approval card to allow or deny it.`;
    if (session.activeDelegationId) {
      session.transport?.sendDelegationContext(session.activeDelegationId, "speakable", notice);
    } else {
      session.transport?.sendSessionContext("speakable", notice);
    }
    this.broadcast({
      type: "work_lifecycle",
      sessionId: session.id,
      agentId: session.agentId,
      workState: "awaiting_permission",
      detail: notice,
    });
    this.broadcastSnapshot();
  }

  async onAgentPermissionResolved(agentId: string, requestId: string, behavior: string): Promise<void> {
    const session = this.getLiveSessionForAgent(agentId);
    if (!session) return;
    session.pendingPermissions.delete(requestId);
    if (session.pendingPermissions.size === 0 && session.activeDelegations > 0) {
      session.workState = "working";
    } else if (session.pendingPermissions.size === 0) {
      session.workState = "idle";
    }
    const detail = `Permission request ${behavior}.`;
    if (session.activeDelegationId) {
      session.transport?.sendDelegationContext(session.activeDelegationId, "commentary", detail);
    }
    this.broadcast({
      type: "work_lifecycle",
      sessionId: session.id,
      agentId: session.agentId,
      workState: session.workState,
      detail,
    });
    this.broadcastSnapshot();
  }

  async onAgentTurnEnded(agentId: string, outcomeKind: string): Promise<void> {
    const session = this.getLiveSessionForAgent(agentId);
    if (!session) return;
    this.scheduleBriefingRefresh(session);
    if (outcomeKind === "failed" && session.activeDelegations === 0) {
      session.workState = "failed";
      this.broadcastSnapshot();
    }
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      this.detachWatchers(session);
      session.transport?.close();
      session.abort.abort();
    }
    this.sessions.clear();
    this.agentToSession.clear();
    this.subscribers.clear();
  }

  private async safeReadSettings(): Promise<GptVoiceSettings> {
    try {
      return await this.readSettings();
    } catch {
      return DEFAULT_GPT_VOICE_SETTINGS;
    }
  }

  private async readLoadedCommands(
    handle: ReturnType<PaseoApi["agents"]["ref"]>,
  ): Promise<string[]> {
    if (typeof handle.commands !== "function") return [];
    try {
      const res = await Promise.race([
        handle.commands(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
      if (!res || res.error || !Array.isArray(res.commands)) return [];
      return res.commands
        .map((cmd) => (typeof cmd?.name === "string" ? cmd.name.trim() : ""))
        .filter(Boolean)
        .slice(0, 15);
    } catch {
      return [];
    }
  }

  private getLiveSessionForAgent(agentId: string): ActiveSession | null {
    const id = this.agentToSession.get(agentId);
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session || session.status !== "live") return null;
    return session;
  }

  private getPrimaryActiveSession(): ActiveSession | null {
    for (const session of this.sessions.values()) {
      if (session.status === "live" || session.status === "connecting") {
        return session;
      }
    }
    return null;
  }

  private getPrimaryActiveSnapshot(): VoiceSessionSnapshot | null {
    return this.toSnapshot(this.getPrimaryActiveSession());
  }

  private toSnapshot(session: ActiveSession | null): VoiceSessionSnapshot | null {
    if (!session) return null;
    return {
      sessionId: session.id,
      agentId: session.agentId,
      agentTitle: session.agentTitle,
      workspaceId: session.workspaceId,
      provider: session.provider,
      model: session.model,
      modeLabel: session.modeLabel,
      providerSessionId: session.providerSessionId,
      callId: session.transport?.callId ?? null,
      status: session.status,
      workState: session.workState,
      pendingPermissionCount: session.pendingPermissions.size,
      activeDelegations: session.activeDelegations,
      liveCaptionRole: session.liveCaptionRole,
      liveCaptionText: session.liveCaptionText,
      lastError: session.lastError,
      recentTranscript: session.transcript.slice(-20),
    };
  }

  private broadcast(event: VoiceEvent): void {
    for (const sub of this.subscribers) {
      if (sub.agentId && "agentId" in event && event.agentId !== sub.agentId) continue;
      void sub.push(event).catch(() => {});
    }
  }

  private broadcastSnapshot(): void {
    const activeSession = this.getPrimaryActiveSnapshot();
    for (const sub of this.subscribers) {
      void sub.push({ type: "snapshot", activeSession }).catch(() => {});
    }
  }

  private attachWatchers(session: ActiveSession): void {
    const handle = session.paseo.agents.ref(session.agentId);
    const timelineSub = handle.timeline.subscribe((ev) => {
      if (session.status !== "live") return;
      if (
        ev.event.type === "replacement" ||
        ev.event.type === "rewind" ||
        ev.event.type === "subscription_restored"
      ) {
        this.scheduleBriefingRefresh(session);
        return;
      }
      if (ev.event.type === "timeline") {
        const itemType = ev.event.item.type;
        if (itemType === "user_message" || itemType === "assistant_message") {
          this.scheduleBriefingRefresh(session);
        }
      }
    });
    session.unsubscribeTimeline = () => {
      timelineSub();
    };

    session.unsubscribeAgent = handle.subscribe((update) => {
      if (session.status !== "live") return;
      if (update.kind === "upsert" && update.agent.id === session.agentId) {
        const nextWorkState: VoiceWorkState =
          update.agent.pendingPermissions.length > 0
            ? "awaiting_permission"
            : update.agent.status === "running"
              ? "working"
              : update.agent.status === "error"
                ? "failed"
                : "idle";
        if (nextWorkState !== session.workState) {
          session.workState = nextWorkState;
          this.scheduleBriefingRefresh(session);
          this.broadcastSnapshot();
        }
      }
    });
  }

  private detachWatchers(session: ActiveSession): void {
    if (session.briefingTimer) {
      clearTimeout(session.briefingTimer);
      session.briefingTimer = null;
    }
    session.unsubscribeTimeline?.();
    session.unsubscribeTimeline = null;
    session.unsubscribeAgent?.();
    session.unsubscribeAgent = null;
  }

  private scheduleBriefingRefresh(session: ActiveSession): void {
    if (session.status !== "live" || session.abort.signal.aborted) return;
    session.briefingDirty = true;
    if (session.briefingTimer || session.briefingReading) return;
    session.briefingTimer = setTimeout(() => {
      session.briefingTimer = null;
      void this.refreshBriefing(session);
    }, 250);
  }

  private async refreshBriefing(session: ActiveSession): Promise<void> {
    if (session.status !== "live" || session.abort.signal.aborted) return;
    session.briefingReading = true;
    session.briefingDirty = false;
    try {
      const settings = await this.safeReadSettings();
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
      );
      if (session.status !== "live" || session.abort.signal.aborted) return;
      const update = computeBriefingUpdate(session.briefing, next);
      session.briefing = next;
      if (update) {
        session.transport?.sendBriefing(update);
      }
    } catch {} finally {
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
  ): Promise<VoiceBriefingSnapshot> {
    const timeline = paseo.agents.ref(agentId).timeline;
    const tailPage = await timeline.refetch({
      direction: "tail",
      limit: TIMELINE_PAGE_LIMIT,
      projection: "projected",
    });

    const retired = new Set<number>();
    const addRetirements = (list?: ReadonlyArray<{ seq: number; retireFromSeq: number }>) => {
      for (const r of list ?? []) {
        for (let seq = r.retireFromSeq; seq < r.seq; seq++) retired.add(seq);
      }
    };
    addRetirements(tailPage.retirements);

    const rowMap = new Map<number, RawTimelineRow>();
    for (const entry of tailPage.entries) {
      rowMap.set(entry.seqEnd, {
        seq: entry.seqEnd,
        item: entry.item as RawTimelineRow["item"],
      });
    }

    let hasOlder = Boolean(tailPage.hasOlder);
    let cursor = tailPage.startCursor ?? null;
    for (let pageIndex = 1; pageIndex < MAX_TIMELINE_PAGES && hasOlder && cursor; pageIndex++) {
      try {
        const olderPage = await timeline.refetch({
          direction: "before",
          cursor,
          limit: TIMELINE_PAGE_LIMIT,
          projection: "projected",
        });
        if (olderPage.epoch !== tailPage.epoch || olderPage.entries.length === 0) break;
        addRetirements(olderPage.retirements);
        for (const entry of olderPage.entries) {
          rowMap.set(entry.seqEnd, {
            seq: entry.seqEnd,
            item: entry.item as RawTimelineRow["item"],
          });
        }
        hasOlder = Boolean(olderPage.hasOlder);
        cursor = olderPage.startCursor ?? null;
      } catch {
        break;
      }
    }

    const rows = [...rowMap.values()].sort((a, b) => a.seq - b.seq);
    const startup = buildVoiceStartupContext(rows, retired, budget ?? this.contextBudget);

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
      truncatedMessages: startup.truncatedMessages,
      workState,
      epoch: tailPage.epoch,
      maxSeq: tailPage.window.maxSeq,
      retirementCount: tailPage.retirements?.length ?? 0,
    };
  }

  private handleTranscriptDelta(
    session: ActiveSession,
    role: "user" | "assistant",
    delta: string,
  ): void {
    if (session.status !== "live") return;
    if (session.liveCaptionRole !== role) {
      session.liveCaptionRole = role;
      session.liveCaptionText = delta;
    } else {
      session.liveCaptionText = `${session.liveCaptionText}${delta}`.slice(-2000);
    }
    this.broadcast({
      type: "transcript_delta",
      sessionId: session.id,
      agentId: session.agentId,
      role,
      delta,
      fullText: session.liveCaptionText,
    });
  }

  private async handleTranscriptDone(
    session: ActiveSession,
    role: "user" | "assistant",
    text: string,
  ): Promise<void> {
    if (session.status !== "live") return;
    const trimmed = text.trim();
    if (!trimmed) return;

    session.liveCaptionRole = null;
    session.liveCaptionText = "";

    const seq = ++session.turnCounter;
    const entryId = `voice-turn:${session.id}:${seq}`;
    if (session.persistedTurnIds.has(entryId)) return;
    session.persistedTurnIds.add(entryId);

    const entry: VoiceTranscriptEntry = {
      id: entryId,
      sessionId: session.id,
      role,
      text: trimmed,
      observedAt: new Date().toISOString(),
    };
    session.transcript.push(entry);
    if (session.transcript.length > 200) {
      const removed = session.transcript.length - 200;
      session.transcript.splice(0, removed);
      session.lastSyncedTranscriptCount = Math.max(0, session.lastSyncedTranscriptCount - removed);
    }

    this.broadcast({
      type: "transcript_done",
      sessionId: session.id,
      agentId: session.agentId,
      entry,
    });
    this.broadcastSnapshot();

    try {
      await session.paseo.agents.ref(session.agentId).timeline.append({
        type: "plugin",
        id: entryId,
        kind: VOICE_TRANSCRIPT_KIND,
        version: 1,
        data: entry,
      });
    } catch {}
  }

  private handleDelegation(
    session: ActiveSession,
    delegation: VoiceDelegationEvent,
  ): Promise<void> {
    if (session.status !== "live" || session.abort.signal.aborted) {
      return Promise.resolve();
    }
    if (session.seenDelegations.has(delegation.delegationId)) {
      return Promise.resolve();
    }
    session.seenDelegations.add(delegation.delegationId);
    session.delegatedPrompts.add(normalizePromptText(delegation.prompt));

    const run = async () => {
      if (session.status !== "live" || session.abort.signal.aborted) return;
      session.activeDelegations++;
      session.activeDelegationId = delegation.delegationId;
      session.workState = "working";
      this.broadcast({
        type: "work_lifecycle",
        sessionId: session.id,
        agentId: session.agentId,
        workState: "working",
        detail: `Delegated to ${session.provider}: ${delegation.prompt.slice(0, 120)}`,
      });
      this.broadcastSnapshot();

      const heartbeat = setInterval(() => {
        if (session.status === "live" && session.activeDelegationId === delegation.delegationId) {
          session.transport?.sendDelegationContext(
            delegation.delegationId,
            "commentary",
            "The coding agent is still working. Stay available for follow-up questions.",
          );
        }
      }, 15_000);
      if (typeof heartbeat === "object" && heartbeat !== null && "unref" in heartbeat) {
        (heartbeat as NodeJS.Timeout).unref();
      }

      try {
        const handle = session.paseo.agents.ref(session.agentId);
        const beforePage = await handle.timeline.refetch({
          direction: "tail",
          limit: 5,
          projection: "projected",
        });
        const beforeSeq = beforePage.window.maxSeq;

        const unsyncedSnapshot = session.transcript.slice(session.lastSyncedTranscriptCount);
        const syncedUpTo = session.transcript.length;
        const composedPrompt = buildDelegatedPrompt(delegation.prompt, unsyncedSnapshot);

        const result = await handle.run(composedPrompt, {
          activeTurnBehavior: "queue",
          messageId: `voice-delegation:${session.id}:${delegation.delegationId}`,
          timeoutMs: 10 * 60_000,
        });

        session.lastSyncedTranscriptCount = Math.max(session.lastSyncedTranscriptCount, syncedUpTo);

        if (session.status !== "live" || session.abort.signal.aborted) return;

        if (result.status === "permission") {
          session.workState = "awaiting_permission";
          session.transport?.sendDelegationContext(
            delegation.delegationId,
            "speakable",
            "The coding agent paused for a permission approval in Paseo. Approve or deny it in the conversation view.",
          );
          return;
        }

        const afterPage = await handle.timeline.refetch({
          direction: "tail",
          limit: 40,
          projection: "projected",
        });
        const rows = afterPage.entries.map((entry) => ({
          seq: entry.seqEnd,
          item: entry.item as RawTimelineRow["item"],
        }));
        const reply = extractLatestAssistantReply(rows, beforeSeq);

        if (result.status === "error") {
          session.workState = "failed";
          const msg = sanitizeErrorText(result.error ?? "The coding agent failed to complete that task.");
          session.transport?.sendDelegationContext(
            delegation.delegationId,
            "speakable",
            `The coding agent encountered an error: ${msg}`,
          );
          this.broadcast({
            type: "work_lifecycle",
            sessionId: session.id,
            agentId: session.agentId,
            workState: "failed",
            detail: msg,
          });
          return;
        }

        session.workState = "idle";
        const finalText = reply || "The coding agent finished without a text response.";
        session.transport?.sendDelegationContext(delegation.delegationId, "speakable", finalText);
        this.broadcast({
          type: "work_lifecycle",
          sessionId: session.id,
          agentId: session.agentId,
          workState: "idle",
          detail: "Delegated task completed.",
        });
      } catch (err) {
        if (session.status !== "live" || session.abort.signal.aborted) return;
        const msg = sanitizeErrorText(err);
        session.workState = "failed";
        session.transport?.sendDelegationContext(
          delegation.delegationId,
          "speakable",
          `Could not complete that request on the coding agent: ${msg}`,
        );
        this.broadcast({
          type: "work_lifecycle",
          sessionId: session.id,
          agentId: session.agentId,
          workState: "failed",
          detail: msg,
        });
      } finally {
        clearInterval(heartbeat);
        session.activeDelegations = Math.max(0, session.activeDelegations - 1);
        if (session.activeDelegationId === delegation.delegationId) {
          session.activeDelegationId = null;
        }
        if (session.status === "live") {
          this.scheduleBriefingRefresh(session);
          this.broadcastSnapshot();
        }
      }
    };

    session.delegationTail = session.delegationTail.then(run, run);
    return session.delegationTail;
  }

  private async syncUnsyncedVoiceContext(
    session: ActiveSession,
    unsyncedTurns: readonly VoiceTranscriptEntry[],
  ): Promise<boolean> {
    const syncPayload = buildVoiceContextSyncPrompt(
      session.id,
      unsyncedTurns,
      session.delegatedPrompts,
    );
    if (!syncPayload) return false;
    const handle = session.paseo.agents.ref(session.agentId);
    const syncMessageId = `voice-context-sync:${session.id}:${session.transcript.length}`;
    try {
      await handle.send(syncPayload.prompt, {
        activeTurnBehavior: "queue",
        messageId: syncMessageId,
      });
      session.lastSyncedTranscriptCount = session.transcript.length;
      await handle.timeline
        .append({
          type: "plugin",
          id: syncMessageId,
          kind: VOICE_CONTEXT_SYNC_KIND,
          version: 1,
          data: {
            sessionId: session.id,
            syncedTurns: syncPayload.turnCount,
            summaryPreview: syncPayload.preview,
            syncedAt: new Date().toISOString(),
          },
        })
        .catch(() => {});
      await handle
        .setMetadata({
          "gptVoice.lastSync": {
            sessionId: session.id,
            syncedTurns: syncPayload.turnCount,
            syncedAt: new Date().toISOString(),
          },
        })
        .catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  private handleTransportError(session: ActiveSession, message: string): void {
    if (session.status === "closed" || session.status === "closing") return;
    session.lastError = message;
    this.broadcast({
      type: "error",
      sessionId: session.id,
      agentId: session.agentId,
      message,
    });
    this.broadcastSnapshot();
  }

  private async handleTransportClosed(session: ActiveSession, reason: string): Promise<void> {
    if (session.status === "closed" || session.status === "closing") return;
    this.detachWatchers(session);
    const settings = await this.safeReadSettings();
    const unsynced = session.transcript.slice(session.lastSyncedTranscriptCount);
    if (settings.syncContextOnHangup && unsynced.length > 0) {
      await this.syncUnsyncedVoiceContext(session, unsynced);
    }
    this.finalizeSession(session, "closed", reason);
  }

  private cleanupSession(session: ActiveSession, status: "closed" | "error", reason: string): void {
    this.detachWatchers(session);
    session.transport?.close();
    session.abort.abort();
    this.finalizeSession(session, status, reason);
  }

  private finalizeSession(session: ActiveSession, status: "closed" | "error", reason: string): void {
    session.status = status;
    if (status === "error") session.lastError = reason;
    if (this.agentToSession.get(session.agentId) === session.id) {
      this.agentToSession.delete(session.agentId);
    }
    this.sessions.delete(session.id);
    this.broadcast({
      type: "closed",
      sessionId: session.id,
      agentId: session.agentId,
      reason,
    });
    this.broadcastSnapshot();
  }
}
