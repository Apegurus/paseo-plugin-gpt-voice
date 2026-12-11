import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  voiceCancelWorkRpc,
  voiceEventsSubscription,
  voiceListVoicesRpc,
  voiceStartRpc,
  voiceStatusRpc,
  voiceStopRpc,
} from "./shared/contracts";
import { DEFAULT_GPT_VOICE_SETTINGS, gptVoiceSettings } from "./shared/settings";
import { createCodexAuthProvider, listAvailableVoices } from "./server/auth";
import { createDirectGptLiveTransport } from "./server/gpt-live";
import { VoiceSessionManager } from "./server/session-manager";

export default function contribute(server: PluginServerContext) {
  const settingsStore = server.registerSettings(gptVoiceSettings);
  const authProvider = createCodexAuthProvider();
  const transport = createDirectGptLiveTransport(authProvider);
  const manager = new VoiceSessionManager(transport, {
    async readSettings() {
      const state = await settingsStore.read();
      return state.status === "ready" ? state.values : DEFAULT_GPT_VOICE_SETTINGS;
    },
  });

  server.handle(voiceStartRpc, (input, { paseo }) => manager.start(paseo, input));
  server.handle(voiceStopRpc, (input) => manager.stop(input));
  server.handle(voiceCancelWorkRpc, (input) => manager.cancelWork(input.sessionId));
  server.handle(voiceStatusRpc, (input) => manager.getStatus(input.agentId));
  server.handle(voiceListVoicesRpc, () => listAvailableVoices());

  server.handle(voiceEventsSubscription, (input, { push, signal }) => {
    if (signal.aborted) return;
    const unsubscribe = manager.subscribe(input.agentId, push);
    signal.addEventListener("abort", unsubscribe, { once: true });
  });

  const stopPermBefore = server.addHook("agent.permission.before", async ({ agent, request }) => {
    await manager.onAgentPermissionRequested(agent.id, request.id, request.name);
  });

  const stopPermAfter = server.addHook(
    "agent.permission.after",
    async ({ agent, requestId, resolution }) => {
      await manager.onAgentPermissionResolved(agent.id, requestId, resolution.behavior);
    },
  );

  const stopTurnAfter = server.addHook("agent.turn.after", async ({ agent, outcome }) => {
    await manager.onAgentTurnEnded(agent.id, outcome.kind);
  });

  return () => {
    stopPermBefore();
    stopPermAfter();
    stopTurnAfter();
    manager.dispose();
  };
}
