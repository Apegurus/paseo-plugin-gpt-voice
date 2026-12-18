import type { PluginClientContext } from "@getpaseo/plugin/client";
import { historyRpc, type Receipt } from "../shared/delivery";
type Owner = { agentId: string; sessionId: string; owner: string };
type Stop = (
  input: Owner & { syncContext?: false; interrupted?: true },
) => Promise<{ stopped: boolean; receipt?: Receipt }>;
import { useSyncExternalStore } from "react";
import {
  voiceControlRpc,
  voiceEventsSubscription,
  voiceStopRpc,
  type VoiceSessionSnapshot,
} from "../shared/contracts";
import {
  readDevices,
  onConnectionChange,
  onPageExit,
  type MediaStatus,
  type Devices,
  createWebVoicePeer,
  isWebVoiceSupported,
  type WebVoicePeer,
} from "./web";

export interface LocalVoiceClientState {
  replacement: { agentId: string; muted: boolean; mode: VoiceSessionSnapshot["mode"] } | null;
  receipt: Receipt | null;
  supported: boolean;
  connectingAgentId: string | null;
  localSessionId: string | null;
  localAgentId: string | null;
  largeCaptions: boolean;
  muted: boolean;
  pinnedToExplorer: boolean;
  error: string | null;
  remoteSession: VoiceSessionSnapshot | null;
}

export interface ExplorerBridge {
  open(
    workspaceId: string,
    intent: "reveal" | "background",
  ): { tabId: string; wasHidden: boolean; priorTabIds?: readonly string[] } | null;
  close(workspaceId: string, tabId: string, hideIfWasHidden: boolean, priorTabIds?: readonly string[]): void;
}

export interface VoiceClientStoreDeps {
  createPeer?: typeof createWebVoicePeer;
  isSupported?: () => boolean;
}

export class VoiceClientStore {
  private client?: PluginClientContext;
  private owner: Owner | null = null;
  private release?: () => void;
  private heartbeat?: ReturnType<typeof setInterval>;
  private expires = 0;
  private captionTimer?: ReturnType<typeof setTimeout>;
  private pendingCaption?: { sessionId: string; role: "user" | "assistant"; text: string };
  private approved?: { agentId: string; revision: string };
  rememberDisclosure(agentId: string, revision: string) {
    this.approved = { agentId, revision };
  }
  canStartDirect(agentId: string, revision: string) {
    return (
      !this.state.remoteSession &&
      !this.state.replacement &&
      !this.state.connectingAgentId &&
      this.approved?.agentId === agentId &&
      this.approved.revision === revision
    );
  }
  private pageExit?: () => void;
  private media: MediaStatus | null = null;
  private listenersMedia = new Set<() => void>();
  private retryTimers: ReturnType<typeof setTimeout>[] = [];
  private deadline?: ReturnType<typeof setTimeout>;
  private bootTimer?: ReturnType<typeof setTimeout>;
  attach(client: PluginClientContext) {
    this.client = client;
    this.pageExit = onPageExit(
      () => void this.stopActive((i) => client.rpc(voiceStopRpc, i), { interrupted: true }),
    );
  }
  subscribeMedia = (f: () => void) => {
    this.listenersMedia.add(f);
    return () => {
      this.listenersMedia.delete(f);
    };
  };
  getMedia = () => this.media;
  resumeAudio() {
    void this.peer?.resume();
  }
  async changeDevice(patch: Partial<Devices>) {
    await this.peer?.changeDevice(patch);
  }
  private sendSignal(update: { interrupt?: boolean; degraded?: boolean; playback?: boolean }) {
    if (this.owner && this.client)
      void this.client.rpc(voiceControlRpc, { ...this.owner, ...update }).catch(() => {});
  }
  private setMedia(status: MediaStatus | null) {
    const was = this.media;
    this.media = status;
    if (status) {
      if (!!was?.reconnectUntil !== !!status.reconnectUntil)
        this.sendSignal({ degraded: !!status.reconnectUntil });
      if (!!was?.blocked !== status.blocked) this.sendSignal({ playback: !status.blocked });
      if (status.deviceLost && !was?.deviceLost) this.update({ muted: true });
    }
    for (const f of this.listenersMedia) f();
  }
  private replacement() {
    return this.state.localAgentId
      ? {
          agentId: this.state.localAgentId,
          muted: this.state.muted,
          mode: this.state.remoteSession?.mode ?? ("ordinary" as const),
        }
      : null;
  }
  openSettings() {
    this.client?.openSettings("gpt-voice");
  }
  credentials() {
    return this.owner;
  }
  private clearRetries() {
    this.retryTimers.forEach((t) => clearTimeout(t));
    this.retryTimers = [];
  }
  private takeOwnership(ref: Owner) {
    this.owner = ref;
    const client = this.client;
    if (!client) return;
    const sub = client.subscribe(
      voiceEventsSubscription,
      { owner: ref.owner, agentId: ref.agentId },
      (event) => {
        if (this.owner !== ref) return;
        if (event.type === "snapshot" && event.activeSession?.sessionId === ref.sessionId) {
          // The snapshot holds the caption as it is now. A buffered one is older,
          // and an empty final transcript sends nothing else to cancel it.
          this.clearCaption();
          this.setRemoteSession(event.activeSession);
        }
        if (event.type === "transcript_delta") this.caption(ref.sessionId, event.role, event.fullText);
        if (event.type === "transcript_done") this.clearCaption();
        if (event.type === "closed") this.handleRemoteClosed(event.sessionId);
      },
      { onClosed: () => this.loseOwner(ref) },
    );
    void sub.ready.catch(() => this.loseOwner(ref));
    this.expires = Date.now() + 42000;
    const scheduleExpiry = () => {
      clearTimeout(this.deadline);
      this.deadline = setTimeout(() => this.loseOwner(ref), Math.max(0, this.expires - Date.now()));
    };
    scheduleExpiry();
    let attempt = 0;
    const recover = () => {
      if (this.owner !== ref || this.retryTimers.length) return;
      ++attempt;
      this.retryTimers = [1000, 3000, 7000].map((delay) => setTimeout(beat, delay));
      this.retryTimers.push(setTimeout(() => this.loseOwner(ref), 10000));
      this.peer?.suspend(Date.now() + 10000);
    };
    const beat = () => {
      if (this.owner !== ref) return;
      const started = Date.now(),
        id = ++attempt;
      if (started >= this.expires) {
        this.loseOwner(ref);
        return;
      }
      // One slow host reply is not a lost call. Mute and retry only after a real stall.
      const lag = setTimeout(() => {
        if (id === attempt) recover();
      }, 8000);
      void client
        .rpc(voiceControlRpc, {
          ...ref,
          renew: true,
          degraded: !!this.media?.reconnectUntil,
          playback: !this.media?.blocked,
        })
        .then((snapshot) => {
          if (this.owner !== ref || id !== attempt) return;
          if (Date.now() >= this.expires || snapshot.sessionId !== ref.sessionId || !snapshot.receipt) {
            this.loseOwner(ref);
            return;
          }
          if (this.retryTimers.length) {
            this.clearRetries();
            this.peer?.suspend(0);
          }
          this.expires = Math.max(this.expires, started + 42000);
          scheduleExpiry();
          this.setRemoteSession(snapshot);
        })
        .catch(() => {
          if (id === attempt) recover();
        })
        .finally(() => clearTimeout(lag));
    };
    const detach = onConnectionChange(recover, () => {
      recover();
      beat();
    });
    this.release = () => {
      detach();
      void sub.release().catch(() => {});
    };
    this.heartbeat = setInterval(() => {
      if (!this.retryTimers.length) beat();
    }, 10000);
    beat();
  }
  private async refreshInterrupted(ref: Owner, stopping?: ReturnType<Stop>) {
    const attempt = this.activeAttemptId;
    const client = this.client;
    const response = await stopping?.catch(() => undefined);
    const current = () => this.activeAttemptId === attempt && !this.owner && !this.state.remoteSession;
    if (!current()) return;
    const result =
      response?.receipt ??
      (
        await client
          ?.rpc(historyRpc, {
            agentId: ref.agentId,
            sessionId: ref.sessionId,
          })
          .catch(() => undefined)
      )?.receipt;
    if (
      !current() ||
      !result ||
      result.call.sessionId !== ref.sessionId ||
      result.call.agentId !== ref.agentId
    )
      return;
    // A close can finalize metadata at the same revision as the last live
    // snapshot. A newer reviewed receipt must still win a late refresh.
    const prior = this.state.receipt;
    if (
      prior?.call.sessionId === ref.sessionId &&
      prior.call.agentId === ref.agentId &&
      (prior.revision > result.revision || (prior.revision === result.revision && prior.call.ended))
    )
      return;
    this.update({ receipt: result });
  }
  private loseOwner(ref: Owner) {
    if (this.owner !== ref) return;
    const replacement = this.replacement();
    this.teardownPeerOnly();
    void this.refreshInterrupted(ref, this.client?.rpc(voiceStopRpc, { ...ref, interrupted: true }));
    this.closeAutoOpenedTabs();
    this.update({
      replacement,
      muted: false,
      pinnedToExplorer: false,
      connectingAgentId: null,
      localSessionId: null,
      localAgentId: null,
      remoteSession: null,
      error: "Voice connection lost. Start a new call to continue.",
    });
  }
  private clearCaption() {
    clearTimeout(this.captionTimer);
    this.captionTimer = undefined;
    this.pendingCaption = undefined;
  }
  private caption(sessionId: string, role: "user" | "assistant", text: string) {
    this.pendingCaption = { sessionId, role, text };
    if (!this.captionTimer)
      this.captionTimer = setTimeout(() => {
        const latest = this.pendingCaption;
        this.clearCaption();
        if (latest) this.applyLiveCaption(latest.sessionId, latest.role, latest.text);
      }, 50);
  }
  private readonly createPeer: typeof createWebVoicePeer;
  private readonly checkSupported: () => boolean;
  private peer: WebVoicePeer | null = null;
  private abort: AbortController | null = null;
  private listeners = new Set<() => void>();
  private explorerBridge: ExplorerBridge | null = null;
  private pinnedTabs = new Map<
    string,
    { tabId: string; wasHidden: boolean; priorTabIds?: readonly string[] }
  >();
  private attemptCounter = 0;
  private activeAttemptId = 0;
  private state: LocalVoiceClientState;

  constructor(deps?: VoiceClientStoreDeps) {
    this.createPeer = deps?.createPeer ?? createWebVoicePeer;
    this.checkSupported = deps?.isSupported ?? isWebVoiceSupported;
    this.state = this.createInitialState();
  }

  private createInitialState(): LocalVoiceClientState {
    return {
      replacement: null,
      receipt: null,
      largeCaptions: false,
      supported: this.checkSupported(),
      connectingAgentId: null,
      localSessionId: null,
      localAgentId: null,
      muted: false,
      pinnedToExplorer: false,
      error: null,
      remoteSession: null,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): LocalVoiceClientState => this.state;

  setExplorerBridge(bridge: ExplorerBridge | null): void {
    this.explorerBridge = bridge;
  }

  openInExplorer(workspaceId: string | null | undefined, intent: "reveal" | "background" = "reveal"): void {
    if (!workspaceId || !this.explorerBridge) return;
    try {
      const opened = this.explorerBridge.open(workspaceId, intent);
      if (opened && !opened.priorTabIds?.includes(opened.tabId) && !this.pinnedTabs.has(workspaceId)) {
        this.pinnedTabs.set(workspaceId, opened);
      }
      if (!this.state.pinnedToExplorer) {
        this.update({ pinnedToExplorer: true });
      }
    } catch {}
  }

  followWorkspaceIfPinned(workspaceId: string | null | undefined): void {
    if (!workspaceId || !this.state.pinnedToExplorer || !this.explorerBridge) return;
    if (this.pinnedTabs.has(workspaceId)) return;
    const isLiveOrConnecting = Boolean(
      this.state.connectingAgentId ||
      (this.state.remoteSession &&
        (this.state.remoteSession.status === "live" || this.state.remoteSession.status === "connecting")),
    );
    if (!isLiveOrConnecting) return;
    try {
      const opened = this.explorerBridge.open(workspaceId, "reveal");
      if (opened && !opened.priorTabIds?.includes(opened.tabId)) this.pinnedTabs.set(workspaceId, opened);
    } catch {}
  }

  unpinExplorer(currentWorkspaceId?: string | null): void {
    this.closeAutoOpenedTabs(currentWorkspaceId ? new Set([currentWorkspaceId]) : undefined);
    this.update({ pinnedToExplorer: false });
  }

  private closeAutoOpenedTabs(keepWorkspaces?: ReadonlySet<string>): void {
    if (!this.explorerBridge) {
      this.pinnedTabs.clear();
      return;
    }
    for (const [wsId, entry] of [...this.pinnedTabs.entries()]) {
      if (keepWorkspaces?.has(wsId)) {
        this.pinnedTabs.delete(wsId);
        continue;
      }
      try {
        this.explorerBridge.close(wsId, entry.tabId, entry.wasHidden, entry.priorTabIds);
      } catch {}
      this.pinnedTabs.delete(wsId);
    }
  }

  private update(patch: Partial<LocalVoiceClientState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  // The last-call surface survives navigation to review and the timeline.
  // Never let a late response overwrite a newer call or live owner snapshot.
  updateLastCall(next: Receipt) {
    const { remoteSession, connectingAgentId, receipt } = this.state;
    if (
      !remoteSession &&
      !connectingAgentId &&
      receipt &&
      receipt.call.sessionId === next.call.sessionId &&
      receipt.call.agentId === next.call.agentId &&
      next.revision > receipt.revision
    ) {
      this.update({ receipt: next });
    }
  }

  setRemoteSession(session: VoiceSessionSnapshot | null): void {
    if (session && this.owner && (session.sessionId !== this.owner.sessionId || !session.receipt)) return;
    if (
      session &&
      session.sessionId === this.state.remoteSession?.sessionId &&
      session.revision < this.state.remoteSession.revision
    )
      return;
    const patch: Partial<LocalVoiceClientState> = { remoteSession: session };
    if (session?.receipt) patch.receipt = session.receipt;
    if (!session) {
      if (this.state.localSessionId) {
        this.activeAttemptId = ++this.attemptCounter;
        this.teardownPeerOnly();
        patch.connectingAgentId = null;
        patch.localSessionId = null;
        patch.localAgentId = null;
        patch.muted = false;
      }
      if (!this.state.connectingAgentId && this.state.pinnedToExplorer) {
        this.closeAutoOpenedTabs();
        patch.pinnedToExplorer = false;
      }
    }
    this.update(patch);
  }

  handleRemoteClosed(sessionId: string): void {
    const currentRemoteId = this.state.remoteSession?.sessionId ?? null;
    const currentLocalId = this.state.localSessionId;
    if (
      (currentRemoteId && currentRemoteId !== sessionId) ||
      (currentLocalId && currentLocalId !== sessionId)
    ) {
      return;
    }
    if (!currentRemoteId && !currentLocalId) return;
    const replacement = this.replacement();
    const ref = this.owner;
    this.setRemoteSession(null);
    if (ref?.sessionId === sessionId) void this.refreshInterrupted(ref);
    if (replacement)
      this.update({
        replacement,
        error: "Call interrupted. Start a new call to continue.",
      });
  }

  handleRemoteError(sessionId: string, message: string): void {
    const currentRemoteId = this.state.remoteSession?.sessionId ?? null;
    const currentLocalId = this.state.localSessionId;
    if (
      (currentRemoteId && currentRemoteId !== sessionId) ||
      (currentLocalId && currentLocalId !== sessionId)
    ) {
      return;
    }
    this.setRemoteError(message);
  }

  applyLiveCaption(sessionId: string, role: "user" | "assistant", fullText: string): void {
    const remote = this.state.remoteSession;
    if (!remote || remote.sessionId !== sessionId) return;
    this.update({
      remoteSession: {
        ...remote,
        liveCaptionRole: role,
        liveCaptionText: fullText,
      },
    });
  }

  setRemoteError(message: string): void {
    this.update({ error: message });
  }

  async startForAgent(
    agentId: string,
    rpcStart: (input: {
      agentId: string;
      offerSdp: string;
      protocol: 3;
      concise?: boolean;
      mode?: "ordinary" | "brainstorm";
    }) => Promise<{
      owner: string;
      sessionId: string;
      agentId: string;
      workspaceId: string | null;
      answerSdp: string;
    }>,
    rpcStop: Stop,
    options?: {
      autoOpenExplorer?: boolean;
      workspaceId?: string | null;
      concise?: boolean;
      mode?: "ordinary" | "brainstorm";
    },
  ): Promise<boolean> {
    if (this.state.connectingAgentId) return false;
    if (
      this.state.localAgentId === agentId ||
      (this.state.remoteSession &&
        this.state.remoteSession.agentId === agentId &&
        (this.state.remoteSession.status === "live" || this.state.remoteSession.status === "connecting"))
    ) {
      return false;
    }
    if (this.state.remoteSession && this.state.remoteSession.agentId !== agentId) {
      this.update({
        error: "Voice is active on another conversation. End that call before starting here.",
      });
      return false;
    }

    const replacement = this.state.replacement?.agentId === agentId ? this.state.replacement : null;
    const myAttempt = ++this.attemptCounter;
    this.activeAttemptId = myAttempt;
    const abort = new AbortController();
    this.abort = abort;
    const isCurrentAttempt = () => this.activeAttemptId === myAttempt && !abort.signal.aborted;

    this.update({
      connectingAgentId: agentId,
      error: null,
      pinnedToExplorer: options?.autoOpenExplorer ? true : this.state.pinnedToExplorer,
    });

    if (options?.autoOpenExplorer && options.workspaceId) {
      this.openInExplorer(options.workspaceId, "reveal");
    }

    let localPeer: WebVoicePeer | null = null;
    let sessionId: string | null = null;
    let ref: Owner | null = null;
    let failedDuringSetup = false;

    try {
      this.bootTimer = setTimeout(() => {
        if (!isCurrentAttempt()) return;
        // Retire the attempt so a late failure cannot replace this message.
        this.activeAttemptId = ++this.attemptCounter;
        abort.abort();
        this.teardownPeerOnly();
        this.closeAutoOpenedTabs();
        this.update({
          connectingAgentId: null,
          localAgentId: null,
          localSessionId: null,
          muted: false,
          pinnedToExplorer: false,
          error: "Voice start timed out. Check setup before retrying.",
        });
      }, 75000);
      localPeer = await this.createPeer({
        initialMuted: replacement?.muted,
        onMedia: (status) => {
          if (isCurrentAttempt()) this.setMedia(status);
        },
        signal: abort.signal,
        onFailure: (message) => {
          if (this.activeAttemptId !== myAttempt) return;
          failedDuringSetup = true;
          const activeId = sessionId ?? this.state.localSessionId;
          this.activeAttemptId = ++this.attemptCounter;
          this.teardownPeerOnly();
          this.closeAutoOpenedTabs();
          this.update({
            connectingAgentId: null,
            localSessionId: null,
            localAgentId: null,
            muted: false,
            pinnedToExplorer: false,
            replacement: ref
              ? { agentId, muted: this.state.muted, mode: this.state.remoteSession?.mode ?? "ordinary" }
              : null,
            remoteSession: null,
            error: message,
          });
          if (activeId && ref) {
            void this.refreshInterrupted(ref, rpcStop({ ...ref, interrupted: true }));
          }
        },
      });

      if (!isCurrentAttempt()) {
        localPeer.close();
        return false;
      }

      this.peer = localPeer;
      const started = await rpcStart({
        agentId,
        offerSdp: localPeer.offerSdp,
        protocol: 3,
        concise: options?.concise ?? readDevices().quiet,
        mode: options?.mode ?? replacement?.mode,
      });
      sessionId = started.sessionId;
      ref = { sessionId, agentId, owner: started.owner };

      if (!isCurrentAttempt()) {
        localPeer.close();
        void rpcStop({ ...ref!, syncContext: false }).catch(() => {});
        return false;
      }

      // Bind localSessionId before acceptAnswer so any failure during ontrack/autoplay knows the sessionId.
      this.update({
        localSessionId: started.sessionId,
        localAgentId: started.agentId,
      });

      this.takeOwnership(ref);
      await localPeer.acceptAnswer(started.answerSdp);

      if (!isCurrentAttempt() || failedDuringSetup) {
        localPeer.close();
        if (!failedDuringSetup) {
          void rpcStop({ ...ref!, syncContext: false }).catch(() => {});
        }
        return false;
      }

      clearTimeout(this.bootTimer);
      this.update({
        replacement: null,
        connectingAgentId: null,
        localSessionId: started.sessionId,
        localAgentId: started.agentId,
        muted: localPeer.isMuted(),
        error: null,
      });
      if (options?.autoOpenExplorer) {
        this.openInExplorer(started.workspaceId ?? options.workspaceId, "reveal");
      }
      return true;
    } catch (err) {
      localPeer?.close();

      if (sessionId) {
        void rpcStop({ ...ref!, syncContext: false }).catch(() => {});
      }
      if (this.activeAttemptId === myAttempt) {
        this.teardownPeerOnly();
        this.closeAutoOpenedTabs();
        this.update({
          connectingAgentId: null,
          localSessionId: null,
          localAgentId: null,
          muted: false,
          pinnedToExplorer: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return false;
    }
  }

  async stopActive(rpcStop: Stop, options?: { interrupted?: true }): Promise<void> {
    const ref = this.owner;
    const attempt = (this.activeAttemptId = ++this.attemptCounter);
    const result = ref ? rpcStop({ ...ref, ...options }) : null;
    this.teardownPeerOnly();
    this.closeAutoOpenedTabs();
    this.update({
      connectingAgentId: null,
      localSessionId: null,
      localAgentId: null,
      muted: false,
      pinnedToExplorer: false,
      // The server keeps the call while it sends the notes.
      ...(result && this.state.remoteSession
        ? { remoteSession: { ...this.state.remoteSession, status: "closing" as const } }
        : {}),
    });
    if (!result) return;
    try {
      const response = await result;
      if (this.activeAttemptId === attempt)
        this.update({ remoteSession: null, receipt: response.receipt ?? null, error: null });
    } catch {
      if (this.activeAttemptId === attempt)
        this.update({
          remoteSession: null,
          error: "Couldn’t confirm the call ended. Check the conversation.",
        });
    }
  }

  toggleCaptions() {
    this.update({ largeCaptions: !this.state.largeCaptions });
  }

  toggleMute(): void {
    if (!this.peer) return;
    if (this.owner && this.client && Date.now() >= this.expires) {
      this.loseOwner(this.owner);
      return;
    }
    const nextMuted = !this.peer.isMuted();
    this.peer.setMuted(nextMuted);
    this.update({ muted: this.peer.isMuted() });
  }

  interruptSpeech(): void {
    this.peer?.interruptSpeech();
    this.sendSignal({ interrupt: true });
  }

  dispose(): void {
    this.activeAttemptId = ++this.attemptCounter;
    if (this.owner && this.client)
      void this.client.rpc(voiceStopRpc, { ...this.owner, interrupted: true }).catch(() => {});
    this.pageExit?.();
    this.pageExit = undefined;
    this.closeAutoOpenedTabs();
    this.explorerBridge = null;
    this.client = undefined;
    this.approved = undefined;
    this.teardownPeerOnly();
    this.state = this.createInitialState();
    for (const listener of this.listeners) listener();
  }

  private teardownPeerOnly(): void {
    this.clearRetries();
    clearTimeout(this.bootTimer);
    clearTimeout(this.deadline);
    this.setMedia(null);
    this.owner = null;
    this.release?.();
    this.release = undefined;
    clearInterval(this.heartbeat);
    this.clearCaption();
    this.abort?.abort();
    this.abort = null;
    this.peer?.close();
    this.peer = null;
  }
}

export const voiceClientStore = new VoiceClientStore();

export function useLocalVoiceState(): LocalVoiceClientState {
  return useSyncExternalStore(voiceClientStore.subscribe, voiceClientStore.getSnapshot);
}
const pauseMeter = () => () => {};
export function useMedia(visible = true) {
  return useSyncExternalStore(
    visible ? voiceClientStore.subscribeMedia : pauseMeter,
    voiceClientStore.getMedia,
  );
}
