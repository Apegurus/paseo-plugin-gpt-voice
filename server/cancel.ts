import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveCliBinary, sanitizeErrorText } from "./auth";

const execFileAsync = promisify(execFile);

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
}): AgentCanceler {
  const paseoBin = options?.paseoBin ?? resolveCliBinary("paseo", process.env.PASEO_VOICE_CLI_BIN);
  const timeoutMs = options?.timeoutMs ?? 15_000;

  return {
    async cancel(agentId) {
      const daemonHome = options?.daemonHome ?? process.env.PASEO_VOICE_DAEMON_HOME;
      const args = daemonHome ? ["--home", daemonHome, "stop", agentId] : ["stop", agentId];
      try {
        await execFileAsync(paseoBin, args, {
          timeout: timeoutMs,
          windowsHide: true,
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
