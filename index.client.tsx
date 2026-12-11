import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import {
  VOICE_CONTEXT_SYNC_KIND,
  VOICE_CONTEXT_SYNC_PREFIX,
  VOICE_TRANSCRIPT_KIND,
  voiceContextSyncDataSchema,
  voiceEventsSubscription,
  voiceStartRpc,
  voiceStopRpc,
  voiceTranscriptEntrySchema,
} from "./shared/contracts";
import { DEFAULT_GPT_VOICE_SETTINGS, gptVoiceSettings } from "./shared/settings";
import { GptVoiceSettingsScreen } from "./client/settings-screen";
import { voiceClientStore } from "./client/voice-store";
import {
  VoiceComposerPill,
  VoiceContextSyncTimelineItem,
  VoiceSidebarFooterItem,
  VoiceSidebarPanel,
  VoiceTranscriptTimelineItem,
} from "./client/voice-ui";

const voiceSettingsRpc = settingsRpc(gptVoiceSettings.id);

function readExplorerTabIds(layout: ReturnType<PluginClientContext["workspaceLayout"]>): string[] {
  const explorerPane = layout.get().panes.find((p) => p.kind === "explorer");
  return explorerPane ? [...explorerPane.tabIds] : [];
}

async function resolveAutoOpenExplorer(
  rpc: <I, O>(contract: { name: string }, input: I) => Promise<O>,
): Promise<boolean> {
  if (Platform.OS !== "web") return false;
  try {
    const res = (await (
      rpc as (
        contract: typeof voiceSettingsRpc.read,
        input: Record<string, never>,
      ) => Promise<{ status: string; values?: { autoOpenExplorer?: boolean } }>
    )(voiceSettingsRpc.read, {})) as {
      status?: string;
      values?: { autoOpenExplorer?: boolean };
    };
    if (res?.status === "ready" && typeof res.values?.autoOpenExplorer === "boolean") {
      return res.values.autoOpenExplorer;
    }
  } catch {}
  return DEFAULT_GPT_VOICE_SETTINGS.autoOpenExplorer;
}

export default function contribute(client: PluginClientContext) {
  voiceClientStore.setExplorerBridge({
    open(workspaceId, intent) {
      const layout = client.workspaceLayout(workspaceId);
      const wasHidden = !layout.get().explorer.visible;
      const priorTabIds = readExplorerTabIds(layout);
      layout.explorer.show();
      const loc = layout.open({ panelId: "voice" }, { placement: { type: "explorer" }, intent });
      return { tabId: loc.tabId, wasHidden, priorTabIds };
    },
    close(workspaceId, tabId, hideIfWasHidden, priorTabIds) {
      const layout = client.workspaceLayout(workspaceId);
      layout.close(tabId);
      if (!hideIfWasHidden) return;
      const remainingTabIds = readExplorerTabIds(layout);
      const priorSet = new Set(priorTabIds ?? []);
      const userOpenedNewTab = remainingTabIds.some((id) => id !== tabId && !priorSet.has(id));
      if (!userOpenedNewTab) {
        layout.explorer.hide();
      }
    },
  });

  const eventSub = client.subscribe(voiceEventsSubscription, {}, (event) => {
    if (event.type === "snapshot") {
      voiceClientStore.setRemoteSession(event.activeSession);
    } else if (event.type === "transcript_delta") {
      voiceClientStore.applyLiveCaption(event.sessionId, event.role, event.fullText);
    } else if (event.type === "error") {
      voiceClientStore.handleRemoteError(event.sessionId, event.message);
    } else if (event.type === "closed") {
      voiceClientStore.handleRemoteClosed(event.sessionId);
    }
  });

  const stopSettings = client.addSettingsScreen({
    id: "gpt-voice",
    title: "GPT Voice",
    icon: "AudioLines",
    Component: GptVoiceSettingsScreen,
  });

  const stopPanel = client.addWorkspacePanel({
    id: "voice",
    title: "Voice",
    icon: "AudioLines",
    locations: ["workspace", "explorer"],
    minWidth: 320,
    Component: VoiceSidebarPanel,
  });

  const stopFooter = client.addSidebarFooterItem({
    id: "voice-live",
    title: "Voice Live",
    Component: VoiceSidebarFooterItem,
  });

  const stopPill = client.addComposerPillItem({
    id: "gpt-voice-pill",
    title: "GPT Voice",
    Component: VoiceComposerPill,
  });

  const stopTranscriptRenderer = client.addTimelineRenderer({
    kind: VOICE_TRANSCRIPT_KIND,
    version: 1,
    schema: voiceTranscriptEntrySchema,
    Component: VoiceTranscriptTimelineItem,
  });

  const stopSyncRenderer = client.addTimelineRenderer({
    kind: VOICE_CONTEXT_SYNC_KIND,
    version: 1,
    schema: voiceContextSyncDataSchema,
    Component: VoiceContextSyncTimelineItem,
  });

  // Hide the raw [Voice Context Sync] user message; the server appends a single authoritative
  // VOICE_CONTEXT_SYNC_KIND timeline card carrying the real turn count and timestamp.
  const stopSyncUserTransformer = client.addTimelineTransformer({
    id: "voice-context-sync-collapse",
    query: { itemType: "user_message" },
    transform({ item }) {
      if (!item.text.trimStart().startsWith(VOICE_CONTEXT_SYNC_PREFIX)) return undefined;
      return { items: [] };
    },
  });

  const stopSyncAckTransformer = client.addTimelineTransformer({
    id: "voice-context-sync-ack-hide",
    query: { itemType: "assistant_message" },
    transform({ item }) {
      if (!/^voice context noted\.?$/i.test(item.text.trim())) return undefined;
      return { items: [] };
    },
  });

  const stopSlash = client.addSlashCommand({
    name: "voice",
    description: "Start or stop live GPT Voice for this conversation",
    argumentHint: "[stop]",
    context: "agent",
    async onSubmit({ agent, workspace, args, rpc }) {
      if (args.trim().toLowerCase() === "stop") {
        await voiceClientStore.stopActive((input) => rpc(voiceStopRpc, input));
        return;
      }
      const autoOpenExplorer = await resolveAutoOpenExplorer(
        rpc as unknown as <I, O>(contract: { name: string }, input: I) => Promise<O>,
      );
      await voiceClientStore.startForAgent(
        agent.id,
        (input) => rpc(voiceStartRpc, input),
        (input) => rpc(voiceStopRpc, input),
        { autoOpenExplorer, workspaceId: workspace.id },
      );
    },
  });

  const stopCommand = client.addCommandCenterItem({
    id: "toggle-gpt-voice",
    title: "Toggle GPT Voice",
    icon: "Mic",
    context: "agent",
    async onSelect({ agent, workspace, rpc }) {
      const snap = voiceClientStore.getSnapshot();
      if (snap.remoteSession?.agentId === agent.id) {
        await voiceClientStore.stopActive((input) => rpc(voiceStopRpc, input));
      } else {
        const autoOpenExplorer = await resolveAutoOpenExplorer(
          rpc as unknown as <I, O>(contract: { name: string }, input: I) => Promise<O>,
        );
        await voiceClientStore.startForAgent(
          agent.id,
          (input) => rpc(voiceStartRpc, input),
          (input) => rpc(voiceStopRpc, input),
          { autoOpenExplorer, workspaceId: workspace.id },
        );
      }
    },
  });

  return () => {
    eventSub.release();
    stopSettings();
    stopPanel();
    stopFooter();
    stopPill();
    stopTranscriptRenderer();
    stopSyncRenderer();
    stopSyncUserTransformer();
    stopSyncAckTransformer();
    stopSlash();
    stopCommand();
    voiceClientStore.dispose();
  };
}
