import { HttpsProxyAgent } from "https-proxy-agent";

// `ws` uses Node's http/https agents, so it does not use the daemon's undici
// EnvHttpProxyAgent and does not read HTTPS_PROXY by itself. Paseo routes its
// own WebSockets through webSocketProxyAgent; the plugin runs in a separate
// process and needs the same proxy handling for the sideband connection.
function readEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const direct = env[name];
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === lower && value !== undefined) return value;
  }
  return undefined;
}

function readProxyUrl(env: NodeJS.ProcessEnv, ...names: string[]): string | undefined {
  for (const name of names) {
    const raw = readEnv(env, name)?.trim();
    if (!raw) continue;
    try {
      const url = new URL(raw.includes("://") ? raw : `http://${raw}`);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      decodeURIComponent(url.username);
      decodeURIComponent(url.password);
      return url.href;
    } catch {
      // Ignore malformed proxy variables, matching the host's behavior.
    }
  }
  return undefined;
}

function noProxyMatches(address: URL, noProxy: string): boolean {
  const hostname = address.hostname.toLowerCase();
  const port = address.port || (address.protocol === "wss:" ? "443" : "80");
  const entries = `${noProxy},localhost,127.0.0.1,[::1],::1`.toLowerCase().split(/[,\s]+/);
  return entries.some((entry) => {
    if (entry === "*") return true;
    const match = entry.match(/^(.+):(\d+)$/);
    if (match && Number(match[2]) !== Number(port)) return false;
    const host = (match ? match[1] : entry).replace(/^\*?\./, "");
    return host !== "" && (hostname === host || hostname.endsWith(`.${host}`));
  });
}

export function webSocketProxyAgent(
  address: string | URL,
  env: NodeJS.ProcessEnv = process.env,
): HttpsProxyAgent<string> | undefined {
  let target: URL;
  try {
    target = typeof address === "string" ? new URL(address) : address;
  } catch {
    return undefined;
  }
  if (target.protocol !== "wss:" && target.protocol !== "ws:") return undefined;
  if (noProxyMatches(target, readEnv(env, "no_proxy") ?? readEnv(env, "NO_PROXY") ?? "")) {
    return undefined;
  }
  const proxyUrl =
    target.protocol === "wss:"
      ? readProxyUrl(env, "https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY")
      : readProxyUrl(env, "http_proxy", "HTTP_PROXY");
  return proxyUrl ? new HttpsProxyAgent(proxyUrl) : undefined;
}
