import { settingsRpc } from "@getpaseo/plugin";
import { GptVoiceSettingsSchema } from "./shared/settings";
import { CALL_KIND, RECORD_KIND, callSchema, partSchema } from "./shared/delivery";
import { CallCard, RecordFallback } from "./client/review";
import type { PluginClientContext } from "@getpaseo/plugin/client";

import {
  VOICE_CONTEXT_SYNC_KIND,
  VOICE_TRANSCRIPT_KIND,
  voiceContextSyncDataSchema,
  voiceEventsSubscription,
  voiceStopRpc,
  voiceStartRpc,
  voiceTranscriptEntrySchema,
} from "./shared/contracts";

import { GptVoiceSettingsScreen } from "./client/settings-screen";
import { voiceClientStore } from "./client/voice-store";
import {
  VoiceComposerPill,
  VoiceScreen,
  VoiceContextSyncTimelineItem,
  VoiceSidebarFooterItem,
  VoiceSidebarPanel,
  VoiceTranscriptTimelineItem,
} from "./client/voice-ui";

function readExplorerTabIds(layout: ReturnType<PluginClientContext["workspaceLayout"]>): string[] {
  const explorerPane = layout.get().panes.find((p) => p.kind === "explorer");
  return explorerPane ? [...explorerPane.tabIds] : [];
}

export default function contribute(client: PluginClientContext) {
  voiceClientStore.attach(client);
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
      if (!voiceClientStore.credentials()) voiceClientStore.setRemoteSession(event.activeSession);
    } else if (event.type === "transcript_delta") {
      voiceClientStore.applyLiveCaption(event.sessionId, event.role, event.fullText);
    } else if (event.type === "error") {
      voiceClientStore.handleRemoteError(event.sessionId, event.message);
    } else if (event.type === "closed") {
      voiceClientStore.handleRemoteClosed(event.sessionId);
    }
  });

  void eventSub.ready.catch(() => voiceClientStore.setRemoteError("Paseo unavailable. Reopen GPT Voice."));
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

  const notes = client.addTimelineTransformer({
    id: "voice-synced-notes",
    query: { itemType: "user_message" },
    transform({ item }) {
      if (
        [item.clientMessageId, item.messageId].some((id) => id?.startsWith("voice-sync-")) &&
        item.text.startsWith("[Voice Context Sync] session=vs_")
      )
        return { items: [] };
    },
  });
  // The notes message is hidden, so its fixed acknowledgement is hidden too.
  const acks = client.addTimelineTransformer({
    id: "voice-synced-notes-ack",
    query: { itemType: "assistant_message" },
    transform({ item }) {
      if (/^voice context noted\.?$/i.test(item.text.trim())) return { items: [] };
    },
  });
  const screen = client.addScreen({
    id: "voice-home",
    title: "GPT Voice",
    Component: VoiceScreen,
  });
  const call = client.addTimelineRenderer({
    kind: CALL_KIND,
    version: 1,
    schema: callSchema,
    Component: CallCard,
  });
  const record = client.addTimelineRenderer({
    kind: RECORD_KIND,
    version: 1,
    schema: partSchema,
    Component: RecordFallback,
  });
  let viewRequest = 0;
  const open = (agentId?: string, workspaceId?: string, view?: "work" | "options") =>
    client.openScreen({
      screenId: "voice-home",
      params: {
        ...(agentId ? { agentId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(view ? { [view]: "1", requestId: String(++viewRequest) } : {}),
      },
    });
  const stop = () => voiceClientStore.stopActive((input) => client.rpc(voiceStopRpc, input));
  const stopSlash = client.addSlashCommand({
    name: "voice",
    context: "agent",
    description: "Start voice, open call options or stop voice",
    argumentHint: "[stop]",
    async onSubmit({ agent, workspace, args }) {
      if (args.trim().toLowerCase() === "stop") {
        if (voiceClientStore.credentials()?.agentId === agent.id) await stop();
        return;
      }
      open(
        agent.id,
        workspace.id,
        voiceClientStore.credentials()?.agentId === agent.id ? "options" : undefined,
      );
    },
  });
  const actions = [
    client.addAction({
      id: "toggle-voice",
      context: "agent",
      title: "Start or end voice",
      run: async ({ agent, workspace }) => {
        if (voiceClientStore.credentials()?.agentId === agent.id) await stop();
        else {
          const policy = await client.rpc(settingsRpc("gpt-voice").read, {}).catch(() => null);
          const parsed = policy?.status === "ready" ? GptVoiceSettingsSchema.safeParse(policy.values) : null;
          if (
            !parsed?.success ||
            policy?.status !== "ready" ||
            !voiceClientStore.canStartDirect(agent.id, policy.revision)
          ) {
            open(agent.id, workspace.id);
            return;
          }
          await voiceClientStore.startForAgent(
            agent.id,
            (input) => client.rpc(voiceStartRpc, input),
            (input) => client.rpc(voiceStopRpc, input),
            { workspaceId: workspace.id, autoOpenExplorer: parsed.data.autoOpenExplorer },
          );
        }
      },
    }),
    client.addAction({
      id: "mute-voice",
      context: "global",
      title: "Mute or unmute voice",
      run: () => voiceClientStore.toggleMute(),
    }),
    client.addAction({
      id: "interrupt-voice",
      context: "global",
      title: "Interrupt speech",
      run: () => voiceClientStore.interruptSpeech(),
    }),
    client.addAction({
      id: "show-work",
      context: "global",
      title: "Show active work",
      run: () => {
        const active = voiceClientStore.getSnapshot().remoteSession;
        open(active?.agentId, active?.workspaceId ?? undefined, "work");
      },
    }),
  ];
  for (const [action, key] of [
    ["toggle-voice", "V"],
    ["mute-voice", "M"],
    ["interrupt-voice", "I"],
    ["show-work", "W"],
  ]) {
    actions.push(client.addKeybinding({ action, combo: "Mod+Alt+Shift+" + key }));
    actions.push(client.addCommandCenterItem({ id: action, action }));
  }
  return () => {
    eventSub.release();
    for (const fn of [
      stopSettings,
      stopPanel,
      stopFooter,
      stopPill,
      stopTranscriptRenderer,
      stopSyncRenderer,
      call,
      record,
      notes,
      acks,
      screen,
      stopSlash,
      ...actions,
    ])
      fn();
    voiceClientStore.dispose();
  };
}
