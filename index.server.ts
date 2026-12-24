import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  voiceCancelWorkRpc,
  voiceControlRpc,
  setupRpc,
  voiceEventsSubscription,
  voiceListVoicesRpc,
  voiceStartRpc,
  voiceStatusRpc,
  voiceStopRpc,
} from "./shared/contracts";
import { Journal } from "./server/journal";
import { anchorRpc, historyRpc, reviewRpc } from "./shared/delivery";
import { gptVoiceSettings } from "./shared/settings";
import { createCodexAuthProvider, voiceCatalog, checkSetup } from "./server/auth";
import { createDirectGptLiveTransport, type VoiceTransportAdapter } from "./server/gpt-live";
import {
  checkLiveApiSetup,
  createLiveApiTransport,
  liveApiVoiceCatalog,
  resolveLiveApiConfig,
  type LiveApiConfig,
} from "./server/live-api";
import { approval } from "./server/activity";
import { VoiceSessionManager } from "./server/session-manager";

export default function contribute(server: PluginServerContext) {
  const liveApi = resolveLiveApiConfig();
  if (liveApi) return registerVoice(server, createLiveApiTransport(liveApi), { liveApi });
  return registerVoice(server, createDirectGptLiveTransport(createCodexAuthProvider()));
}
export function registerVoice(
  server: PluginServerContext,
  transport: VoiceTransportAdapter,
  options?: { liveApi?: LiveApiConfig },
) {
  const settingsStore = server.registerSettings(gptVoiceSettings);
  const manager = new VoiceSessionManager(transport, {
    async readSettings() {
      const state = await settingsStore.read();
      if (state.status !== "ready") throw new Error("Repair invalid GPT Voice settings before starting.");
      return state.values;
    },
  });

  const stopSettings = settingsStore.subscribe((state) => {
    if (state.status !== "ready") manager.invalidate();
  });
  const stopArchive = server.addHook("agent.archive.after", async ({ agent }) => {
    manager.archive(agent.id);
  });
  server.handle(anchorRpc, (input, { paseo }) =>
    Journal.hasCall(paseo.agents.ref(input.agentId), input.sessionId, input.anchor),
  );
  server.handle(historyRpc, (input, { paseo }) => manager.history(paseo, input));
  server.handle(reviewRpc, (input, { paseo }) => manager.review(paseo, input));
  server.handle(voiceControlRpc, (input) => manager.control(input));
  server.handle(voiceStartRpc, (input, { paseo }) => manager.start(paseo, input));
  server.handle(voiceStopRpc, (input) => manager.stop(input));
  server.handle(voiceCancelWorkRpc, (input) => manager.cancelWork(input.sessionId, input, input.workId));
  server.handle(voiceStatusRpc, (input) => manager.getStatus(input.agentId, input.owner));
  server.handle(voiceListVoicesRpc, options?.liveApi ? async () => liveApiVoiceCatalog() : voiceCatalog());
  server.handle(setupRpc, options?.liveApi ? () => checkLiveApiSetup(options.liveApi!) : checkSetup);

  server.handle(voiceEventsSubscription, (input, { push, signal }) => {
    if (signal.aborted) return;
    const unsubscribe = manager.subscribe(input.agentId, push, input.owner);
    signal.addEventListener("abort", unsubscribe, { once: true });
  });

  const stopPermBefore = server.addHook("agent.permission.before", async ({ agent, request }) => {
    await manager.onAgentPermissionRequested(agent.id, request.id, request.name, approval(request));
  });

  const stopPermAfter = server.addHook("agent.permission.after", async ({ agent, requestId, resolution }) => {
    await manager.onAgentPermissionResolved(agent.id, requestId, resolution.behavior);
  });

  const stopTurnAfter = server.addHook("agent.turn.after", async ({ agent, outcome, turnId }) => {
    await manager.onAgentTurnEnded(agent.id, outcome.kind, turnId);
  });

  return () => {
    stopSettings();
    stopArchive();
    stopPermBefore();
    stopPermAfter();
    stopTurnAfter();
    manager.dispose();
  };
}
