import { manifest } from "../shared/version";
import { spawnProcess, terminateProcess, execCommand } from "@getpaseo/plugin/server";
import { scrubVoiceText } from "./context";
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
  source: "account" | "presets" | "cached" | "live-api";
  accountSelected: string | null;
  voices: Array<{ value: string; label: string }>;
}

const REFRESH_MARGIN_MS = 5 * 60_000;

export function resolveCliBinary(name: string, envOverride?: string): string {
  if (envOverride && envOverride.trim()) return envOverride.trim();
  return name;
}

// Error text comes from sign-in and network failures, so anything after
// "Bearer" goes, however short. Conversation text uses scrubVoiceText alone,
// which leaves ordinary words such as "risk-assessment" intact.
export function sanitizeErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return scrubVoiceText(text)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted-jwt]")
    .slice(0, 400);
}

export function decodeJwtExpMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const payload = JSON.parse(Buffer.from(padded + "=".repeat(padLen), "base64").toString("utf8")) as {
      exp?: unknown;
    };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function resolveCodexAuthPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicitFile = env.CODEX_AUTH_FILE?.trim();
  if (explicitFile) return explicitFile;
  const codexHome = env.CODEX_HOME?.trim();
  if (codexHome) return join(codexHome, "auth.json");
  return join(homedir(), ".codex", "auth.json");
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

export interface CodexAppServerCallSpec {
  method: string;
  params: unknown;
}

export async function runCodexAppServerCalls(
  calls: readonly CodexAppServerCallSpec[],
  options?: { timeoutMs?: number; codexBin?: string },
): Promise<Array<{ ok: true; value: unknown } | { ok: false; error: Error }>> {
  const timeoutMs = options?.timeoutMs ?? 15_000;
  const args = ["app-server", "--stdio"];

  const codexBin = options?.codexBin ?? resolveCliBinary("codex", process.env.PASEO_VOICE_CODEX_BIN);

  const child = spawnProcess(codexBin, args, {
    stdio: "pipe",
    windowsHide: true,
    env: process.env,
  });

  let buffer = "";
  let nextId = 1;
  let fatalError: Error | null = null;
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  const failPending = (err: Error) => {
    if (!fatalError) fatalError = err;
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };

  child.on("error", (err) => {
    failPending(new Error(`Codex CLI could not be started: ${sanitizeErrorText(err)}`));
  });
  child.stdin.on("error", (err) => {
    failPending(new Error(`Codex CLI stdin closed: ${sanitizeErrorText(err)}`));
  });
  child.on("close", (code, signal) => {
    const detail = signal ? `signal ${signal}` : `exit code ${code ?? "unknown"}`;
    failPending(new Error(`Codex app-server exited unexpectedly (${detail}).`));
  });

  const writeLine = (payload: Record<string, unknown>) => {
    if (fatalError || child.stdin.destroyed || !child.stdin.writable) {
      throw fatalError ?? new Error("Codex app-server stdin is not writable.");
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  };

  const request = (rpcMethod: string, rpcParams: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      if (fatalError) {
        reject(fatalError);
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex ${rpcMethod} timed out.`));
      }, timeoutMs);
      if (typeof timer === "object" && timer !== null && "unref" in timer) {
        (timer as NodeJS.Timeout).unref();
      }
      pending.set(id, { resolve, reject, timer });
      try {
        writeLine({ id, method: rpcMethod, params: rpcParams });
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(sanitizeErrorText(err)));
      }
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
      clientInfo: { name: manifest.name, version: manifest.version },
      capabilities: { experimentalApi: true },
    });
    writeLine({ method: "initialized" });
    return await Promise.all(
      calls.map((call) =>
        request(call.method, call.params).then(
          (value) => ({ ok: true as const, value }),
          (err) => ({
            ok: false as const,
            error: err instanceof Error ? err : new Error(sanitizeErrorText(err)),
          }),
        ),
      ),
    );
  } finally {
    failPending(new Error("Codex app-server call closed."));
    try {
      child.stdin.end();
    } catch {}
    void terminateProcess(child, "SIGTERM").catch(() => {});
  }
}

export async function refreshViaCodexAppServer(
  timeoutMs = 15_000,
  options?: { codexBin?: string },
): Promise<void> {
  const [res] = await runCodexAppServerCalls([{ method: "account/read", params: { refreshToken: true } }], {
    timeoutMs,
    codexBin: options?.codexBin,
  });
  if (!res || !res.ok) {
    throw res?.error ?? new Error("Codex token refresh failed.");
  }
}

export async function listAvailableVoices(options?: { codexBin?: string }): Promise<VoiceCatalogResult> {
  const fallback: VoiceCatalogResult = {
    source: "presets",
    accountSelected: null,
    voices: VOICE_PRESET_OPTIONS.map((v) => ({ value: v.value, label: v.label })),
  };
  try {
    const [settingsOutcome, listOutcome] = await runCodexAppServerCalls(
      [
        { method: "account/voiceSettings/read", params: undefined },
        { method: "thread/realtime/listVoices", params: {} },
      ],
      { timeoutMs: 8_000, codexBin: options?.codexBin },
    );

    const settingsRes = settingsOutcome?.ok
      ? (settingsOutcome.value as {
          selected?: string;
          voices?: Array<{ voice?: string; name?: string }>;
        } | null)
      : null;
    const listRes = listOutcome?.ok ? (listOutcome.value as { voices?: { v3?: string[] } } | null) : null;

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
        label: selectedLabel ? `Account default (${selectedLabel})` : "Account default (ChatGPT setting)",
      },
    ];
    const seen = new Set<string>(["account-default"]);
    for (const id of v3List) {
      const normalized = id.trim().toLowerCase();
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      const display = nameMap.get(normalized) ?? normalized.charAt(0).toUpperCase() + normalized.slice(1);
      voices.push({ value: normalized, label: display });
    }
    return { source: "account", accountSelected: selectedLabel, voices };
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

  let refreshing: Promise<void> | undefined;
  return {
    async getCredentials(req) {
      let creds = await readCodexAuthFile(authPath);
      const needsRefresh =
        req?.forceRefresh === true ||
        (creds.expiresAtMs !== null && creds.expiresAtMs - now() < REFRESH_MARGIN_MS);
      if (needsRefresh) {
        refreshing ??= refresh().finally(() => {
          refreshing = undefined;
        });
        const account = creds.accountId;
        await refreshing;
        creds = await readCodexAuthFile(authPath);
        if (creds.accountId !== account) throw new Error("Codex account changed. Start again.");
      }
      if (creds.expiresAtMs !== null && creds.expiresAtMs <= now()) {
        throw new Error("Codex ChatGPT sign-in has expired. Run `codex login` on the daemon host.");
      }
      return creds;
    },
  };
}

export async function checkSetup() {
  async function has(name: string, override?: string) {
    try {
      await execCommand(resolveCliBinary(name, override), ["--version"], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }
  const [codex, paseo, auth] = await Promise.all([
    has("codex", process.env.PASEO_VOICE_CODEX_BIN),
    has("paseo", process.env.PASEO_VOICE_CLI_BIN),
    readCodexAuthFile(resolveCodexAuthPath()).catch(() => null),
  ]);
  const login: "missing" | "expired" | "present" = !auth
    ? "missing"
    : auth.expiresAtMs !== null && auth.expiresAtMs <= Date.now()
      ? "expired"
      : "present";
  return { codex, paseo, login };
}

export function voiceCatalog(
  account = async () => (await readCodexAuthFile(resolveCodexAuthPath()).catch(() => null))?.accountId,
  list: () => Promise<VoiceCatalogResult> = listAvailableVoices,
) {
  let cache: { account: string; until: number; value: Promise<VoiceCatalogResult> } | undefined;
  return async (): Promise<VoiceCatalogResult> => {
    const accountId = await account();
    if (!accountId) {
      cache = undefined;
      return {
        source: "presets",
        accountSelected: null,
        voices: VOICE_PRESET_OPTIONS.map((v) => ({ ...v })),
      };
    }
    if (cache && cache.account === accountId && cache.until > Date.now()) {
      const result = await cache.value;
      return { ...result, source: result.source === "account" ? "cached" : result.source };
    }
    cache = { account: accountId, until: Date.now() + 60000, value: list() };
    return cache.value;
  };
}
