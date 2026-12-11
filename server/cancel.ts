import { execCommand } from "@getpaseo/plugin/server";
import { resolveCliBinary, sanitizeErrorText } from "./auth";

export interface AgentCancelResult {
  canceled: boolean;
  message: string;
}

export interface AgentCanceler {
  cancel(agentId: string): Promise<AgentCancelResult>;
}

export function createPaseoCliCanceler(options?: {
  paseoBin?: string;
  daemonHome?: string;
  timeoutMs?: number;
  execImpl?: typeof execCommand;
}): AgentCanceler {
  const paseoBin = options?.paseoBin ?? resolveCliBinary("paseo", process.env.PASEO_VOICE_CLI_BIN);
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const runExec = options?.execImpl ?? execCommand;

  return {
    async cancel(agentId) {
      const daemonHome =
        options?.daemonHome ??
        process.env.PASEO_VOICE_DAEMON_HOME?.trim() ??
        process.env.PASEO_HOME?.trim();
      const args = daemonHome ? ["--home", daemonHome, "stop", agentId] : ["stop", agentId];
      try {
        await runExec(paseoBin, args, {
          timeout: timeoutMs,
          env: process.env,
        });
        return {
          canceled: true,
          message: "Stopped active turn on the selected agent without reopening its session.",
        };
      } catch (err) {
        return {
          canceled: false,
          message: `Could not stop active turn: ${sanitizeErrorText(err)}`,
        };
      }
    },
  };
}
