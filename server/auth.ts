import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { VOICE_PRESET_OPTIONS } from "../shared/settings";

export interface CodexVoiceAuth {
  accessToken: string;
  accountId: string;
  expiresAtMs: number | null;
}

export interface AuthProvider {
  getCredentials(options?: { forceRefresh?: boolean }): Promise<CodexVoiceAuth>;
}

export interface VoiceCatalogResult {
  accountSelected: string | null;
  voices: Array<{ value: string; label: string }>;
}

const REFRESH_MARGIN_MS = 5 * 60_000;

export function resolveCliBinary(name: string, envOverride?: string): string {
  if (envOverride && envOverride.trim()) return envOverride.trim();
  return process.platform === "win32" ? `${name}.cmd` : name;
}

export function sanitizeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted-jwt]")
    .slice(0, 400);
}

export function decodeJwtExpMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const payload = JSON.parse(
      Buffer.from(padded + "=".repeat(padLen), "base64").toString("utf8"),
    ) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp * 1000
      : null;
  } catch {
    return null;
  }
}

export function resolveCodexAuthPath(): string {
  return process.env.CODEX_AUTH_FILE || join(homedir(), ".codex", "auth.json");
}

async function readCodexAuthFile(path: string): Promise<CodexVoiceAuth> {
  const raw = await readFile(path, "utf8").catch(() => {
    throw new Error("Sign in to ChatGPT in Codex CLI on the daemon host to use voice mode.");
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Codex auth file could not be parsed. Re-authenticate with `codex login`.");
  }
  const tokens = (parsed as { tokens?: Record<string, unknown> })?.tokens;
  const accessToken = typeof tokens?.access_token === "string" ? tokens.access_token.trim() : "";
  const accountId = typeof tokens?.account_id === "string" ? tokens.account_id.trim() : "";
  if (!accessToken || !accountId) {
    throw new Error("Codex ChatGPT sign-in is missing access credentials. Run `codex login`.");
  }
  return {
    accessToken,
    accountId,
    expiresAtMs: decodeJwtExpMs(accessToken),
  };
}

async function runCodexAppServerCall<T>(
  method: string,
  params: unknown,
  options?: { enableRealtime?: boolean; timeoutMs?: number },
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const args = ["app-server", "--stdio"];
  if (options?.enableRealtime) args.push("--enable", "realtime_conversation");
  const codexBin = resolveCliBinary("codex", process.env.PASEO_VOICE_CODEX_BIN);

  const child = spawn(codexBin, args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let buffer = "";
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  const request = (rpcMethod: string, rpcParams: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex ${rpcMethod} timed out.`));
      }, timeoutMs);
      if (typeof timer === "object" && timer !== null && "unref" in timer) {
        (timer as NodeJS.Timeout).unref();
      }
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, method: rpcMethod, params: rpcParams })}\n`);
    });

  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as {
          id?: number;
          error?: { message?: string };
          result?: unknown;
        };
        if (typeof msg.id === "number" && pending.has(msg.id)) {
          const entry = pending.get(msg.id)!;
          pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(sanitizeErrorText(msg.error.message ?? "Codex request failed.")));
          } else {
            entry.resolve(msg.result);
          }
        }
      } catch {}
    }
  });

  try {
    await request("initialize", {
      clientInfo: { name: "paseo-plugin-gpt-voice", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
    return (await request(method, params)) as T;
  } finally {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Codex app-server call closed."));
    }
    pending.clear();
    child.stdin.end();
    child.kill("SIGTERM");
  }
}

export async function refreshViaCodexAppServer(timeoutMs = 15_000): Promise<void> {
  await runCodexAppServerCall("account/read", { refreshToken: true }, { timeoutMs });
}

export async function listAvailableVoices(): Promise<VoiceCatalogResult> {
  const fallback: VoiceCatalogResult = {
    accountSelected: null,
    voices: VOICE_PRESET_OPTIONS.map((v) => ({ value: v.value, label: v.label })),
  };
  try {
    const [settingsRes, listRes] = await Promise.all([
      runCodexAppServerCall<{ selected?: string; voices?: Array<{ voice?: string; name?: string }> }>(
        "account/voiceSettings/read",
        undefined,
        { enableRealtime: true, timeoutMs: 8_000 },
      ).catch(() => null),
      runCodexAppServerCall<{ voices?: { v3?: string[] } }>(
        "thread/realtime/listVoices",
        {},
        { enableRealtime: true, timeoutMs: 8_000 },
      ).catch(() => null),
    ]);

    const nameMap = new Map<string, string>();
    for (const v of settingsRes?.voices ?? []) {
      if (v.voice && v.name) {
        nameMap.set(v.voice.toLowerCase(), v.name);
        nameMap.set(v.name.toLowerCase(), v.name);
      }
    }

    const v3List = listRes?.voices?.v3 ?? [];
    if (v3List.length === 0) return fallback;

    const selectedRaw = typeof settingsRes?.selected === "string" ? settingsRes.selected : null;
    const selectedLabel = selectedRaw ? (nameMap.get(selectedRaw.toLowerCase()) ?? selectedRaw) : null;

    const voices: Array<{ value: string; label: string }> = [
      {
        value: "account-default",
        label: selectedLabel
          ? `Account default (${selectedLabel})`
          : "Account default (ChatGPT setting)",
      },
    ];
    const seen = new Set<string>(["account-default"]);
    for (const id of v3List) {
      const normalized = id.trim().toLowerCase();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      const display =
        nameMap.get(normalized) ?? normalized.charAt(0).toUpperCase() + normalized.slice(1);
      voices.push({ value: normalized, label: display });
    }
    return { accountSelected: selectedLabel, voices };
  } catch {
    return fallback;
  }
}

export function createCodexAuthProvider(options?: {
  authPath?: string;
  refresh?: () => Promise<void>;
  now?: () => number;
}): AuthProvider {
  const authPath = options?.authPath ?? resolveCodexAuthPath();
  const refresh = options?.refresh ?? refreshViaCodexAppServer;
  const now = options?.now ?? Date.now;

  return {
    async getCredentials(req) {
      let creds = await readCodexAuthFile(authPath);
      const needsRefresh =
        req?.forceRefresh === true ||
        (creds.expiresAtMs !== null && creds.expiresAtMs - now() < REFRESH_MARGIN_MS);
      if (needsRefresh) {
        await refresh();
        creds = await readCodexAuthFile(authPath);
      }
      if (creds.expiresAtMs !== null && creds.expiresAtMs <= now()) {
        throw new Error("Codex ChatGPT sign-in has expired. Run `codex login` on the daemon host.");
      }
      return creds;
    },
  };
}
