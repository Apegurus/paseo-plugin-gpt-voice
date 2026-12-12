import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Receipt } from "../shared/delivery";
type Owner={agentId:string;sessionId:string;owner:string};
type Stop=(input:Owner&{syncContext?:false})=>Promise<{stopped:boolean;receipt?:Receipt}>;
import { useSyncExternalStore } from "react";
import {voiceControlRpc,voiceEventsSubscription,voiceStopRpc, type VoiceSessionSnapshot } from "../shared/contracts";
import { createWebVoicePeer, isWebVoiceSupported, type WebVoicePeer } from "./web";

export interface LocalVoiceClientState {
  receipt:Receipt|null;
  supported: boolean;
  connectingAgentId: string | null;
  localSessionId: string | null;
  localAgentId: string | null;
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
  close(
    workspaceId: string,
    tabId: string,
    hideIfWasHidden: boolean,
    priorTabIds?: readonly string[],
  ): void;
}

export interface VoiceClientStoreDeps {
  createPeer?: typeof createWebVoicePeer;
  isSupported?: () => boolean;
}

export class VoiceClientStore {
  private client?:PluginClientContext;
  private owner:Owner|null=null;
  private release?:()=>void;
  private heartbeat?:ReturnType<typeof setInterval>;
  private expires=0;
  private captionTimer?:ReturnType<typeof setTimeout>;
  private pendingCaption?:{sessionId:string;role:"user"|"assistant";text:string};
  attach(client:PluginClientContext){this.client=client}
  credentials(){return this.owner}
  private takeOwnership(ref:Owner){
    this.owner=ref;
    const client=this.client;
    if(!client)return;
    const sub=client.subscribe(voiceEventsSubscription,{owner:ref.owner,agentId:ref.agentId},event=>{
      if(this.owner!==ref)return;
      if(event.type==="snapshot"&&event.activeSession?.sessionId===ref.sessionId)this.setRemoteSession(event.activeSession);
      if(event.type==="transcript_delta")this.caption(ref.sessionId,event.role,event.fullText);
      if(event.type==="transcript_done")this.clearCaption();
      if(event.type==="closed")this.handleRemoteClosed(event.sessionId);
    });
    this.release=()=>{void sub.release()};
    this.expires=Date.now()+42000;
    const beat=()=>{
      if(this.owner!==ref)return;
      const started=Date.now();
      if(started>=this.expires){this.loseOwner(ref);return;}
      void client.rpc(voiceControlRpc,{...ref,renew:true}).then(snapshot=>{
        if(this.owner!==ref)return;
        if(Date.now()>=this.expires){this.loseOwner(ref);return;}
        this.expires=Math.max(this.expires,started+42000);
        this.setRemoteSession(snapshot);
      }).catch(()=>{if(this.owner===ref)this.setRemoteError("Reconnecting to Paseo…")});
    };
    this.heartbeat=setInterval(beat,10000);
    beat();
  }
  private loseOwner(ref:Owner){
    if(this.owner!==ref)return;
    this.teardownPeerOnly();
    this.update({connectingAgentId:null,localSessionId:null,localAgentId:null,remoteSession:null,error:"Voice connection lost. Review the call before starting a replacement."});
  }
  private clearCaption(){
    clearTimeout(this.captionTimer);this.captionTimer=undefined;this.pendingCaption=undefined;
  }
  private caption(sessionId:string,role:"user"|"assistant",text:string){
    this.pendingCaption={sessionId,role,text};
    if(!this.captionTimer)this.captionTimer=setTimeout(()=>{
      const latest=this.pendingCaption;
      this.clearCaption();
      if(latest)this.applyLiveCaption(latest.sessionId,latest.role,latest.text);
    },50);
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
      receipt:null,supported: this.checkSupported(),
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

  openInExplorer(
    workspaceId: string | null | undefined,
    intent: "reveal" | "background" = "reveal",
  ): void {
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
          (this.state.remoteSession.status === "live" ||
            this.state.remoteSession.status === "connecting")),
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
      if (keepWorkspaces?.has(wsId)){ this.pinnedTabs.delete(wsId);continue;}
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

  setRemoteSession(session: VoiceSessionSnapshot | null): void {
    if(session && this.owner && (session.sessionId!==this.owner.sessionId || !session.receipt))return;
    if(session && session.sessionId===this.state.remoteSession?.sessionId && session.revision<this.state.remoteSession.revision)return;
    const patch: Partial<LocalVoiceClientState> = { remoteSession: session };
    if(session?.receipt)patch.receipt=session.receipt;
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
    this.setRemoteSession(null);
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
    rpcStart: (input: { agentId: string; offerSdp: string;protocol:2; mode?:"ordinary"|"brainstorm"|"draft" }) => Promise<{
      owner:string;
      sessionId: string;
      agentId: string;
      workspaceId: string | null;
      answerSdp: string;
    }>,
    rpcStop: Stop,
    options?: { autoOpenExplorer?: boolean; workspaceId?: string | null; mode?:"ordinary"|"brainstorm"|"draft" },
  ): Promise<boolean> {
    if (this.state.connectingAgentId) return false;
    if (
      this.state.localAgentId === agentId ||
      (this.state.remoteSession &&
        this.state.remoteSession.agentId === agentId &&
        (this.state.remoteSession.status === "live" ||
          this.state.remoteSession.status === "connecting"))
    ) {
      return false;
    }
    if (this.state.remoteSession && this.state.remoteSession.agentId !== agentId) {
      this.update({
        error: "Voice is active on another conversation. End that call before starting here.",
      });
      return false;
    }

    const myAttempt = ++this.attemptCounter;
    this.activeAttemptId = myAttempt;
    const abort = new AbortController();
    this.abort = abort;
    const isCurrentAttempt = () => this.activeAttemptId === myAttempt && !abort.signal.aborted;

    this.update({
      receipt:null,connectingAgentId: agentId,
      error: null,
      pinnedToExplorer: options?.autoOpenExplorer ? true : this.state.pinnedToExplorer,
    });

    if (options?.autoOpenExplorer && options.workspaceId) {
      this.openInExplorer(options.workspaceId, "reveal");
    }

    let localPeer: WebVoicePeer | null = null;
    let sessionId: string | null = null;
    let ref:Owner|null=null;
    let failedDuringSetup = false;

    try {
      localPeer = await this.createPeer({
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
            error: message,
          });
          if (activeId&&ref) {
            void rpcStop({ ...ref,syncContext:false }).catch(() => {});
          }
        },
      });

      if (!isCurrentAttempt()) {
        localPeer.close();
        return false;
      }

      this.peer = localPeer;
      const started = await rpcStart({ agentId, offerSdp: localPeer.offerSdp,protocol:2,mode:options?.mode });
      sessionId = started.sessionId;
      ref={sessionId,agentId,owner:started.owner};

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

      this.update({
        connectingAgentId: null,
        localSessionId: started.sessionId,
        localAgentId: started.agentId,
        muted: false,
        error: null,
      });
      if (options?.autoOpenExplorer) {
        this.openInExplorer(started.workspaceId ?? options.workspaceId, "reveal");
      }
      return true;
    } catch (err) {
      localPeer?.close();
      if(this.activeAttemptId===myAttempt)this.teardownPeerOnly();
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

  async stopActive(rpcStop:Stop,options?:{syncContext?:false}):Promise<void>{
    const ref=this.owner;
    const attempt=this.activeAttemptId=++this.attemptCounter;
    const result=ref?rpcStop({...ref,...options}):null;
    this.teardownPeerOnly();
    this.closeAutoOpenedTabs();
    this.update({connectingAgentId:null,localSessionId:null,localAgentId:null,muted:false,pinnedToExplorer:false});
    if(!result)return;
    try{
      const response=await result;
      if(this.activeAttemptId===attempt)this.update({remoteSession:null,receipt:response.receipt??null});
    }catch{
      if(this.activeAttemptId===attempt)this.update({remoteSession:null,error:"Stop unconfirmed. Check the conversation receipt."});
    }
  }

  toggleMute(): void {
    if (!this.peer) return;
    const nextMuted = !this.peer.isMuted();
    this.peer.setMuted(nextMuted);
    this.update({ muted: nextMuted });
  }

  interruptSpeech(): void {
    this.peer?.interruptSpeech();
  }

  dispose(): void {
    this.activeAttemptId = ++this.attemptCounter;
    if(this.owner&&this.client)void this.client.rpc(voiceStopRpc,{...this.owner,syncContext:false}).catch(()=>{});
    this.closeAutoOpenedTabs();
    this.explorerBridge = null;this.client=undefined;
    this.teardownPeerOnly();
    this.state = this.createInitialState();
    for (const listener of this.listeners) listener();
  }

  private teardownPeerOnly(): void {
    this.owner=null;this.release?.();this.release=undefined;clearInterval(this.heartbeat);this.clearCaption();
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
