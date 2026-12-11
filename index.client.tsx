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
import { GptVoiceSettingsScreen } from "./client/settings-screen";
import { voiceClientStore } from "./client/voice-store";
import {
  VoiceComposerPill,
  VoiceContextSyncTimelineItem,
  VoiceSidebarFooterItem,
  VoiceSidebarPanel,
  VoiceTranscriptTimelineItem,
} from "./client/voice-ui";

export default function contribute(client: PluginClientContext) {
  voiceClientStore.setExplorerBridge({
    open(workspaceId, intent) {
      const layout = client.workspaceLayout(workspaceId);
      const wasHidden = !layout.get().explorer.visible;
      layout.explorer.show();
      const loc = layout.open({ panelId: "voice" }, { placement: { type: "explorer" }, intent });
      return { tabId: loc.tabId, wasHidden };
    },
    close(workspaceId, tabId, hideIfWasHidden) {
      const layout = client.workspaceLayout(workspaceId);
      layout.close(tabId);
      if (hideIfWasHidden) layout.explorer.hide();
    },
  });

  const eventSub = client.subscribe(voiceEventsSubscription, {}, (event) => {
    if (event.type === "snapshot") {
      voiceClientStore.setRemoteSession(event.activeSession);
    } else if (event.type === "transcript_delta") {
      voiceClientStore.applyLiveCaption(event.sessionId, event.role, event.fullText);
    } else if (event.type === "error") {
      voiceClientStore.setRemoteError(event.message);
    } else if (event.type === "closed") {
      voiceClientStore.setRemoteSession(null);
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

  const stopSyncUserTransformer = client.addTimelineTransformer({
    id: "voice-context-sync-collapse",
    query: { itemType: "user_message" },
    transform({ item }) {
      const text = item.text.trim();
      if (!text.startsWith(VOICE_CONTEXT_SYNC_PREFIX)) return undefined;
      const firstLine = text.split("\n")[0] ?? "";
      const sessionMatch = /session=([^\s]+)/.exec(firstLine);
      return {
        items: [
          {
            type: "plugin",
            kind: VOICE_CONTEXT_SYNC_KIND,
            version: 1,
            data: {
              sessionId: sessionMatch?.[1] ?? "unknown",
              syncedTurns: 1,
              summaryPreview: "Spoken context handed off to agent",
              syncedAt: new Date().toISOString(),
            },
          },
        ],
      };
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
      await voiceClientStore.startForAgent(
        agent.id,
        (input) => rpc(voiceStartRpc, input),
        (input) => rpc(voiceStopRpc, input),
        { autoOpenExplorer: Platform.OS === "web", workspaceId: workspace.id },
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
        await voiceClientStore.startForAgent(
          agent.id,
          (input) => rpc(voiceStartRpc, input),
          (input) => rpc(voiceStopRpc, input),
          { autoOpenExplorer: Platform.OS === "web", workspaceId: workspace.id },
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
