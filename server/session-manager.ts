import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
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
  isVoiceContextSyncAck,
  normalizePromptText,
  type RawTimelineRow,
  type RetirementRange,
  type VoiceBriefingSnapshot,
  type VoiceContextBudgetOptions,
} from "./context";
import {
  buildVoiceInstructions,
  type VoiceDelegationEvent,
  type VoiceTransportAdapter,
  type VoiceTransportSession,
} from "./gpt-live";

type PaseoApi = PluginHandlerContext["paseo"];

const MAX_TIMELINE_PAGES = 5;
const TIMELINE_PAGE_LIMIT = 120;
const DELEGATION_WAIT_TIMEOUT_MS = 10 * 60_000;
const MAX_TIMEOUT_CONTINUATIONS = 2;
const MAX_STORED_TRANSCRIPT_ITEMS = 200;

interface TranscriptRecord {
  readonly seq: number;
  readonly entry: VoiceTranscriptEntry;
}

interface CloseSummary {
  contextSynced: boolean;
  unsyncedTurns: number;
  runningWorkLeftActive: boolean;
}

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
  announcedPermissions: Set<string>;
  permissionWaiters: Set<() => void>;
  activeDelegations: number;
  activeDelegationSubmitted: boolean;
  delegationGeneration: number;
  cancelInFlight: Promise<void> | null;
  liveCaptionRole: "user" | "assistant" | null;
  liveCaptionText: string;
  lastError: string | null;
  transcript: TranscriptRecord[];
  lastSyncedTurnSeq: number;
  delegatedPrompts: Set<string>;
  seenDelegations: Set<string>;
  turnCounter: number;
  delegationTail: Promise<void>;
  closingPromise: Promise<CloseSummary> | null;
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
  delegationTimeoutMs?: number;
}

export class VoiceSessionManager {
  private readonly transportAdapter: VoiceTransportAdapter;
  private readonly canceler: AgentCanceler;
  private readonly contextBudget?: VoiceContextBudgetOptions;
  private readonly readSettings: () => Promise<GptVoiceSettings>;
  private readonly delegationTimeoutMs: number;
  private sessions = new Map<string, ActiveSession>();
  private agentToSession = new Map<string, string>();
  private subscribers = new Set<Subscriber>();
  private startingAgentId: string | null = null;
  private disposed = false;

  constructor(transportAdapter: VoiceTransportAdapter, options?: VoiceSessionManagerOptions) {
    this.transportAdapter = transportAdapter;
    this.canceler = options?.canceler ?? createPaseoCliCanceler();
    this.contextBudget = options?.contextBudget;
    this.readSettings = options?.readSettings ?? (async () => DEFAULT_GPT_VOICE_SETTINGS);
    this.delegationTimeoutMs = options?.delegationTimeoutMs ?? DELEGATION_WAIT_TIMEOUT_MS;
  }

  subscribe(agentId: string | undefined, push: (event: VoiceEvent) => Promise<void>): () => void {
    const sub: Subscriber = { agentId, push };
    this.subscribers.add(sub);
    void push({
      type: "snapshot",
      activeSession: this.getSnapshotForSubscriber(agentId),
    }).catch(() => {});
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
    if (this.disposed) {
      throw new Error("Voice session manager has been disposed.");
    }
    if (this.startingAgentId) {
      if (this.startingAgentId === input.agentId) {
        throw new Error("A voice session is already connecting for this conversation.");
      }
      throw new Error(
        `Voice is already starting on another conversation (${this.startingAgentId}). Wait or end that call before starting a new one.`,
      );
    }

    const existingForAgent = this.agentToSession.get(input.agentId);
    if (existingForAgent) {
      const existing = this.sessions.get(existingForAgent);
      if (existing && existing.status === "closing") {
        throw new Error("The previous voice call is still finishing cleanup. Please try again in a moment.");
      }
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

    this.startingAgentId = input.agentId;
    let session: ActiveSession | null = null;
    try {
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
        true,
      );

      const commands = await this.readLoadedCommands(handle);
      const modeLabel =
        agent.availableModes.find((m) => m.id === agent.currentModeId)?.label ??
        agent.currentModeId ??
        null;

      const configuredVoice =
        input.voice ??
        (settings.voice && settings.voice !== "account-default" ? settings.voice : undefined);

      if (this.disposed) {
        throw new Error("Voice session manager was disposed while starting.");
      }

      const sessionId = `vs_${randomUUID().slice(0, 12)}`;
      session = {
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
        announcedPermissions: new Set(),
        permissionWaiters: new Set(),
        activeDelegations: 0,
        activeDelegationSubmitted: false,
        delegationGeneration: 0,
        cancelInFlight: null,
        liveCaptionRole: null,
        liveCaptionText: "",
        lastError: null,
        transcript: [],
        lastSyncedTurnSeq: 0,
        delegatedPrompts: new Set(),
        seenDelegations: new Set(),
        turnCounter: 0,
        delegationTail: Promise.resolve(),
        closingPromise: null,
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
        hasUnfetchedOlderHistory: initialBriefing.hasUnfetchedOlderHistory,
        truncatedMessages: initialBriefing.truncatedMessages,
        customInstructions: settings.customInstructions,
      });

      const activeSession = session;
      const transport = await this.transportAdapter.open({
        offerSdp: input.offerSdp,
        instructions,
        initialItems: initialBriefing.initialItems,
        voice: configuredVoice,
        signal: activeSession.abort.signal,
        callbacks: {
          onTranscriptDelta: (role, delta) => this.handleTranscriptDelta(activeSession, role, delta),
          onTranscriptDone: (role, text) => void this.handleTranscriptDone(activeSession, role, text),
          onDelegation: (delegation) => void this.handleDelegation(activeSession, delegation),
          onError: (message) => this.handleTransportError(activeSession, message),
          onClosed: (reason) => void this.handleTransportClosed(activeSession, reason),
        },
      });

      if (
        this.disposed ||
        activeSession.status !== "connecting" ||
        activeSession.abort.signal.aborted ||
        !this.sessions.has(activeSession.id)
      ) {
        transport.close();
        throw new Error("Voice session was stopped while connecting.");
      }

      activeSession.transport = transport;
      activeSession.status = "live";
      this.attachWatchers(activeSession);
      this.broadcastSnapshot();
      // Catch up any chat updates that landed during the WebRTC handshake.
      this.scheduleBriefingRefresh(activeSession);

      return {
        sessionId: activeSession.id,
        agentId: activeSession.agentId,
        workspaceId: activeSession.workspaceId,
        provider: activeSession.provider,
        model: activeSession.model,
        providerSessionId: activeSession.providerSessionId,
        callId: transport.callId,
        answerSdp: transport.answerSdp,
        seededItems: initialBriefing.initialItems.length,
        estimatedSeedTokens: initialBriefing.estimatedTokens,
        earlierTurnsOmitted: initialBriefing.earlierTurnsOmitted,
      };
    } catch (err) {
      const cleanMessage = sanitizeErrorText(err);
      if (session && this.sessions.has(session.id) && session.status !== "closed" && session.status !== "closing") {
        this.cleanupSession(session, "error", cleanMessage);
      }
      throw new Error(cleanMessage);
    } finally {
      if (this.startingAgentId === input.agentId) {
        this.startingAgentId = null;
      }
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
    const summary = await this.beginSessionClose(session, {
      reason: "Voice call ended by user.",
      syncContextOverride: input.syncContext,
      cancelRunningWork: input.cancelRunningWork === true,
    });
    return {
      stopped: true,
      ...summary,
    };
  }

  async cancelWork(sessionId: string): Promise<{ canceled: boolean; message: string }> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== "live") {
      return { canceled: false, message: "Voice session is not active." };
    }

    let releaseCancel!: () => void;
    const cancelGate = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    const prevCancel = session.cancelInFlight;
    session.cancelInFlight = prevCancel ? prevCancel.then(() => cancelGate) : cancelGate;

    try {
      const result = await this.canceler.cancel(session.agentId);
      if (result.canceled) {
        session.delegationGeneration++;
        const canceledDelegationId = session.activeDelegationId;
        session.activeDelegationId = null;
        session.activeDelegationSubmitted = false;
        session.pendingPermissions.clear();
        session.announcedPermissions.clear();
        this.notifyPermissionWaiters(session);
        if (canceledDelegationId) {
          session.transport?.sendDelegationContext(
            canceledDelegationId,
            "commentary",
            "The user canceled the running task on the bound agent.",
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
    } finally {
      releaseCancel();
      if (session.cancelInFlight === cancelGate) {
        session.cancelInFlight = null;
      }
    }
  }

  async onAgentPermissionRequested(agentId: string, requestId: string, toolName: string): Promise<void> {
    const session = this.getLiveSessionForAgent(agentId);
    if (!session) return;
    session.pendingPermissions.add(requestId);
    session.workState = "awaiting_permission";
    const notice = `The bound agent needs your permission approval in Paseo for ${toolName || "an action"}. Use Paseo's approval card to allow or deny it.`;
    if (!session.announcedPermissions.has(requestId)) {
      session.announcedPermissions.add(requestId);
      if (session.activeDelegationId) {
        session.transport?.sendDelegationContext(session.activeDelegationId, "speakable", notice);
      } else {
        session.transport?.sendSessionContext("speakable", notice);
      }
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
    session.announcedPermissions.delete(requestId);
    if (session.pendingPermissions.size === 0) {
      this.notifyPermissionWaiters(session);
    }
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
    if (outcomeKind === "failed" && session.activeDelegations === 0) {
      session.workState = "failed";
      this.broadcastSnapshot();
    } else if (outcomeKind !== "failed" && session.activeDelegations === 0 && session.pendingPermissions.size === 0) {
      session.workState = "idle";
      this.broadcastSnapshot();
    }
    this.scheduleBriefingRefresh(session);
  }

  dispose(): void {
    this.disposed = true;
    this.startingAgentId = null;
    for (const session of this.sessions.values()) {
      session.status = "closed";
      session.delegationGeneration++;
      this.notifyPermissionWaiters(session);
      this.detachWatchers(session);
      session.transport?.close();
      session.abort.abort();
    }
    this.sessions.clear();
    this.agentToSession.clear();
    this.subscribers.clear();
  }

  private notifyPermissionWaiters(session: ActiveSession): void {
    for (const wake of [...session.permissionWaiters]) {
      session.permissionWaiters.delete(wake);
      wake();
    }
  }

  private async waitForPermissionsCleared(
    session: ActiveSession,
    handle: ReturnType<PaseoApi["agents"]["ref"]>,
    myGeneration: number,
  ): Promise<boolean> {
    const isStillValid = () =>
      session.status === "live" &&
      !session.abort.signal.aborted &&
      myGeneration === session.delegationGeneration;

    // First check live daemon state so we never hang if approval happened before we entered wait.
    try {
      const snap = await handle.refresh();
      if (!isStillValid()) return false;
      const livePending = snap?.agent?.pendingPermissions ?? [];
      if (livePending.length === 0) {
        session.pendingPermissions.clear();
        session.announcedPermissions.clear();
        return true;
      }
      for (const perm of livePending) {
        if (perm?.id) session.pendingPermissions.add(perm.id);
      }
    } catch {
      if (!isStillValid()) return false;
      if (session.pendingPermissions.size === 0) return true;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        session.permissionWaiters.delete(done);
        session.abort.signal.removeEventListener("abort", done);
        clearTimeout(safetyTimer);
        resolve();
      };
      // Safety wakeup only as a backstop if a host misses a permission-resolved event.
      const safetyTimer = setTimeout(done, Math.min(this.delegationTimeoutMs, 15_000));
      if (typeof safetyTimer === "object" && safetyTimer !== null && "unref" in safetyTimer) {
        (safetyTimer as NodeJS.Timeout).unref();
      }
      session.permissionWaiters.add(done);
      session.abort.signal.addEventListener("abort", done, { once: true });
      if (!isStillValid() || session.pendingPermissions.size === 0) {
        done();
      }
    });

    return isStillValid();
  }

  private beginSessionClose(
    session: ActiveSession,
    options: {
      reason: string;
      syncContextOverride?: boolean;
      cancelRunningWork: boolean;
    },
  ): Promise<CloseSummary> {
    if (session.closingPromise) return session.closingPromise;

    const wasWorking = session.workState === "working" || session.activeDelegations > 0;
    // Transition synchronously before any await so concurrent stop() and handleTransportClosed()
    // cannot both run teardown or double-sync context.
    session.status = "closing";
    session.delegationGeneration++;
    this.notifyPermissionWaiters(session);
    this.detachWatchers(session);
    session.transport?.close();
    session.abort.abort();

    session.closingPromise = (async () => {
      // Fail closed on hang-up sync if host settings cannot be read and no override was given.
      let syncContext = options.syncContextOverride;
      if (syncContext === undefined) {
        try {
          const settings = await this.readSettings();
          syncContext = settings.syncContextOnHangup;
        } catch (err) {
          console.warn(
            `[gpt-voice] failed to read settings during close; skipping hang-up sync: ${sanitizeErrorText(err)}`,
          );
          syncContext = false;
        }
      }

      let runningWorkLeftActive = wasWorking;
      if (options.cancelRunningWork && wasWorking) {
        const cancelResult = await this.canceler.cancel(session.agentId);
        runningWorkLeftActive = !cancelResult.canceled;
      }

      const unsyncedRecords = session.transcript.filter((r) => r.seq > session.lastSyncedTurnSeq);
      const unsyncedEntries = unsyncedRecords.map((r) => r.entry);
      const maxUnsyncedSeq = unsyncedRecords.at(-1)?.seq ?? session.lastSyncedTurnSeq;
      let contextSynced = false;
      if (syncContext && unsyncedEntries.length > 0) {
        contextSynced = await this.syncUnsyncedVoiceContext(
          session,
          unsyncedEntries,
          maxUnsyncedSeq,
        );
      }

      this.finalizeSession(session, "closed", options.reason);
      return {
        contextSynced,
        unsyncedTurns: unsyncedEntries.length,
        runningWorkLeftActive,
      };
    })();

    return session.closingPromise;
  }

  private async safeReadSettings(): Promise<GptVoiceSettings> {
    try {
      return await this.readSettings();
    } catch (err) {
      console.warn(`[gpt-voice] failed to read settings, using defaults: ${sanitizeErrorText(err)}`);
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
    } catch (err) {
      console.warn(`[gpt-voice] failed to read loaded commands: ${sanitizeErrorText(err)}`);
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

  private getSnapshotForSubscriber(agentId?: string): VoiceSessionSnapshot | null {
    const primary = this.getPrimaryActiveSession();
    if (!primary) return null;
    if (agentId && primary.agentId !== agentId) return null;
    return this.toSnapshot(primary);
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
      recentTranscript: session.transcript.slice(-20).map((r) => r.entry),
    };
  }

  private broadcast(event: VoiceEvent): void {
    for (const sub of this.subscribers) {
      if (sub.agentId && "agentId" in event && event.agentId !== sub.agentId) continue;
      void sub.push(event).catch(() => {});
    }
  }

  private broadcastSnapshot(): void {
    for (const sub of this.subscribers) {
      const activeSession = this.getSnapshotForSubscriber(sub.agentId);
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
        if (itemType === "user_message") {
          this.scheduleBriefingRefresh(session);
        } else if (
          itemType === "assistant_message" &&
          session.workState !== "working" &&
          session.activeDelegations === 0
        ) {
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
        if (update.agent.pendingPermissions.length === 0 && session.pendingPermissions.size > 0) {
          session.pendingPermissions.clear();
          session.announcedPermissions.clear();
          this.notifyPermissionWaiters(session);
        }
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
          if (nextWorkState !== "working") {
            this.scheduleBriefingRefresh(session);
          }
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
        false,
        session.briefing,
      );
      if (session.status !== "live" || session.abort.signal.aborted) return;
      const update = computeBriefingUpdate(session.briefing, next);
      session.briefing = next;
      if (update) {
        session.transport?.sendBriefing(update);
      }
    } catch (err) {
      console.warn(`[gpt-voice] briefing refresh failed: ${sanitizeErrorText(err)}`);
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
    isInitial = true,
    previous?: VoiceBriefingSnapshot | null,
  ): Promise<VoiceBriefingSnapshot> {
    const timeline = paseo.agents.ref(agentId).timeline;
    const tailPage = await timeline.refetch({
      direction: "tail",
      limit: TIMELINE_PAGE_LIMIT,
      projection: "projected",
    });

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

    const rowMap = new Map<number, RawTimelineRow>();
    for (const entry of tailPage.entries) {
      rowMap.set(entry.seqEnd, {
        seq: entry.seqEnd,
        item: entry.item as RawTimelineRow["item"],
      });
    }

    const tailRetirementCount = tailPage.retirements?.length ?? 0;
    const needsFullPaging =
      isInitial ||
      !previous ||
      previous.epoch !== tailPage.epoch ||
      previous.retirementCount !== tailRetirementCount;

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
        } catch (err) {
          console.warn(`[gpt-voice] failed to page older timeline: ${sanitizeErrorText(err)}`);
          break;
        }
      }
    }

    const rows = [...rowMap.values()].sort((a, b) => a.seq - b.seq);
    const startup = buildVoiceStartupContext(rows, retirements, {
      ...(budget ?? this.contextBudget),
      hasUnfetchedOlderHistory: needsFullPaging
        ? hasOlder
        : (previous?.hasUnfetchedOlderHistory ?? hasOlder),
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
    const entry: VoiceTranscriptEntry = {
      id: entryId,
      sessionId: session.id,
      role,
      text: trimmed,
      observedAt: new Date().toISOString(),
    };
    session.transcript.push({ seq, entry });
    if (session.transcript.length > MAX_STORED_TRANSCRIPT_ITEMS) {
      session.transcript.splice(0, session.transcript.length - MAX_STORED_TRANSCRIPT_ITEMS);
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
    } catch (err) {
      console.warn(`[gpt-voice] failed to append transcript entry: ${sanitizeErrorText(err)}`);
    }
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

    const myGeneration = session.delegationGeneration;

    // Only steer immediately if the active delegation has already been submitted to Paseo
    // so a follow-up cannot overtake the first delegation during its preflight refetch.
    if (session.activeDelegations > 0 && session.activeDelegationSubmitted) {
      return this.maybeSteerOrQueueDelegation(session, delegation, myGeneration);
    }

    return this.enqueueDelegation(session, delegation, myGeneration);
  }

  private async maybeSteerOrQueueDelegation(
    session: ActiveSession,
    delegation: VoiceDelegationEvent,
    myGeneration: number,
  ): Promise<void> {
    if (session.cancelInFlight) await session.cancelInFlight;
    const settings = await this.safeReadSettings();
    if (
      session.status !== "live" ||
      session.abort.signal.aborted ||
      myGeneration !== session.delegationGeneration
    ) {
      return;
    }
    if (
      settings.activeTurnBehavior === "steer" &&
      session.activeDelegations > 0 &&
      session.activeDelegationSubmitted
    ) {
      const unsyncedRecords = session.transcript.filter((r) => r.seq > session.lastSyncedTurnSeq);
      const syncedUpToSeq = unsyncedRecords.at(-1)?.seq ?? session.lastSyncedTurnSeq;
      const composedPrompt = buildDelegatedPrompt(
        delegation.prompt,
        unsyncedRecords.map((r) => r.entry),
      );
      const handle = session.paseo.agents.ref(session.agentId);
      try {
        session.lastSyncedTurnSeq = Math.max(session.lastSyncedTurnSeq, syncedUpToSeq);
        await handle.send(composedPrompt, {
          activeTurnBehavior: "steer",
          messageId: `voice-delegation:${session.id}:${delegation.delegationId}`,
        });
        session.transport?.sendDelegationContext(
          delegation.delegationId,
          "commentary",
          "Sent steering update to the running agent.",
        );
        return;
      } catch (err) {
        console.warn(`[gpt-voice] steering send failed, falling back to queue: ${sanitizeErrorText(err)}`);
      }
    }
    return this.enqueueDelegation(session, delegation, myGeneration);
  }

  private enqueueDelegation(
    session: ActiveSession,
    delegation: VoiceDelegationEvent,
    myGeneration: number,
  ): Promise<void> {
    const isStillValid = () =>
      session.status === "live" &&
      !session.abort.signal.aborted &&
      myGeneration === session.delegationGeneration;

    const run = async () => {
      if (session.cancelInFlight) await session.cancelInFlight;
      if (!isStillValid()) return;
      const settings = await this.safeReadSettings();
      if (session.cancelInFlight) await session.cancelInFlight;
      if (!isStillValid()) return;

      session.activeDelegations++;
      session.activeDelegationId = delegation.delegationId;
      session.activeDelegationSubmitted = false;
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
        if (isStillValid() && session.activeDelegationId === delegation.delegationId) {
          session.transport?.sendDelegationContext(
            delegation.delegationId,
            "commentary",
            "The bound agent is still working. Stay available for follow-up questions.",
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
        if (session.cancelInFlight) await session.cancelInFlight;
        if (!isStillValid()) return;

        const beforeSeq = beforePage.window.maxSeq;
        const beforeEpoch = beforePage.epoch;

        const unsyncedRecords = session.transcript.filter((r) => r.seq > session.lastSyncedTurnSeq);
        const syncedUpToSeq = unsyncedRecords.at(-1)?.seq ?? session.lastSyncedTurnSeq;
        const composedPrompt = buildDelegatedPrompt(
          delegation.prompt,
          unsyncedRecords.map((r) => r.entry),
        );

        // Advance synced marker when submitting the delegated turn so hanging up while it runs
        // does not re-send those same turns in [Voice Context Sync].
        session.lastSyncedTurnSeq = Math.max(session.lastSyncedTurnSeq, syncedUpToSeq);
        session.activeDelegationSubmitted = true;

        let result = await handle.run(composedPrompt, {
          activeTurnBehavior: settings.activeTurnBehavior,
          messageId: `voice-delegation:${session.id}:${delegation.delegationId}`,
          timeoutMs: this.delegationTimeoutMs,
        });

        if (session.cancelInFlight) await session.cancelInFlight;
        if (!isStillValid()) return;

        // If the agent paused for permission or exceeded a wait window, wait reactively until
        // permissions clear before calling waitForFinish() so we never busy-poll the daemon.
        let timeoutContinuations = 0;
        let announcedGenericPermission = false;
        while (result.status === "permission" || result.status === "timeout") {
          if (result.status === "permission") {
            const wasAwaiting = session.workState === "awaiting_permission";
            session.workState = "awaiting_permission";
            if (!announcedGenericPermission && session.announcedPermissions.size === 0) {
              announcedGenericPermission = true;
              session.transport?.sendDelegationContext(
                delegation.delegationId,
                "speakable",
                "The bound agent paused for a permission approval in Paseo. Approve or deny it in the conversation view.",
              );
            }
            if (!wasAwaiting) {
              this.broadcastSnapshot();
            }
            const canContinue = await this.waitForPermissionsCleared(session, handle, myGeneration);
            if (session.cancelInFlight) await session.cancelInFlight;
            if (!canContinue || !isStillValid()) return;
          } else if (result.status === "timeout") {
            session.workState = "working";
            if (timeoutContinuations >= MAX_TIMEOUT_CONTINUATIONS) {
              session.transport?.sendDelegationContext(
                delegation.delegationId,
                "speakable",
                "The bound agent is still working on that long-running task. You can check its progress in the conversation view or ask me to check on it later.",
              );
              this.broadcast({
                type: "work_lifecycle",
                sessionId: session.id,
                agentId: session.agentId,
                workState: "working",
                detail: "Delegated task is still running.",
              });
              return;
            }
            timeoutContinuations++;
            session.transport?.sendDelegationContext(
              delegation.delegationId,
              "commentary",
              "The bound agent is still running this task; continue waiting for completion.",
            );
          }

          if (typeof handle.waitForFinish !== "function") {
            return;
          }

          result = await handle.waitForFinish(this.delegationTimeoutMs);
          if (session.cancelInFlight) await session.cancelInFlight;
          if (!isStillValid()) return;
        }

        if (result.status === "error") {
          session.workState = "failed";
          const msg = sanitizeErrorText(
            result.error ?? "The bound agent failed to complete that task.",
          );
          session.transport?.sendDelegationContext(
            delegation.delegationId,
            "speakable",
            `The bound agent encountered an error: ${msg}`,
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

        const directLastMessage =
          typeof result.lastMessage === "string" &&
          result.lastMessage.trim() &&
          !isVoiceContextSyncAck(result.lastMessage.trim())
            ? result.lastMessage.trim()
            : "";

        let reply = directLastMessage;
        if (!reply) {
          const afterPage = await handle.timeline.refetch({
            direction: "tail",
            limit: 40,
            projection: "projected",
          });
          if (session.cancelInFlight) await session.cancelInFlight;
          if (!isStillValid()) return;
          const rows = afterPage.entries.map((entry) => ({
            seq: entry.seqEnd,
            item: entry.item as RawTimelineRow["item"],
          }));
          const normComposed = normalizePromptText(composedPrompt);
          let foundComposedSeq: number | null = null;
          for (let i = rows.length - 1; i >= 0; i--) {
            const row = rows[i];
            if (
              row.item.type === "user_message" &&
              typeof row.item.text === "string" &&
              normalizePromptText(row.item.text) === normComposed
            ) {
              foundComposedSeq = row.seq;
              break;
            }
          }
          if (foundComposedSeq !== null) {
            reply = extractLatestAssistantReply(rows, foundComposedSeq, afterPage.retirements);
          } else if (afterPage.epoch === beforeEpoch) {
            reply = extractLatestAssistantReply(rows, beforeSeq, afterPage.retirements);
          }
        }

        session.workState = "idle";
        const finalText = reply || "The bound agent finished without a text response.";
        session.transport?.sendDelegationContext(delegation.delegationId, "speakable", finalText);
        this.broadcast({
          type: "work_lifecycle",
          sessionId: session.id,
          agentId: session.agentId,
          workState: "idle",
          detail: "Delegated task completed.",
        });
      } catch (err) {
        if (session.cancelInFlight) await session.cancelInFlight;
        if (!isStillValid()) return;
        const msg = sanitizeErrorText(err);
        session.workState = "failed";
        session.transport?.sendDelegationContext(
          delegation.delegationId,
          "speakable",
          `Could not complete that request on the bound agent: ${msg}`,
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
          session.activeDelegationSubmitted = false;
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
    maxUnsyncedSeq: number,
  ): Promise<boolean> {
    const syncPayload = buildVoiceContextSyncPrompt(
      session.id,
      unsyncedTurns,
      session.delegatedPrompts,
    );
    if (!syncPayload) return false;
    const handle = session.paseo.agents.ref(session.agentId);
    const syncMessageId = `voice-context-sync:${session.id}:${maxUnsyncedSeq}`;
    try {
      await handle.send(syncPayload.prompt, {
        activeTurnBehavior: "queue",
        messageId: syncMessageId,
      });
      session.lastSyncedTurnSeq = Math.max(session.lastSyncedTurnSeq, maxUnsyncedSeq);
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
        .catch((err) => {
          console.warn(`[gpt-voice] failed to append context sync card: ${sanitizeErrorText(err)}`);
        });
      await handle
        .setMetadata({
          "gptVoice.lastSync": {
            sessionId: session.id,
            syncedTurns: syncPayload.turnCount,
            syncedAt: new Date().toISOString(),
          },
        })
        .catch((err) => {
          console.warn(`[gpt-voice] failed to persist lastSync metadata: ${sanitizeErrorText(err)}`);
        });
      return true;
    } catch (err) {
      console.warn(`[gpt-voice] context sync failed: ${sanitizeErrorText(err)}`);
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
    await this.beginSessionClose(session, {
      reason,
      cancelRunningWork: false,
    });
  }

  private cleanupSession(session: ActiveSession, status: "closed" | "error", reason: string): void {
    session.delegationGeneration++;
    this.detachWatchers(session);
    session.transport?.close();
    session.abort.abort();
    this.finalizeSession(session, status, reason);
  }

  private finalizeSession(session: ActiveSession, status: "closed" | "error", reason: string): void {
    if (session.status === "closed" && !this.sessions.has(session.id)) return;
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
