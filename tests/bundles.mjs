import esbuild from "esbuild";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createFakePaseo, createFakeTransport } from "./host.mjs";
const require = createRequire(import.meta.url);
export const root = resolve(import.meta.dirname, "..");
const sdk = ["@getpaseo/plugin", "zod"];
const modules = {
  client: [
    ...sdk,
    "react",
    "react-native",
    "react/jsx-runtime",
    "@getpaseo/plugin/client",
    "@getpaseo/plugin/client/ui",
    "@tanstack/react-query",
  ],
  server: [...sdk, "@getpaseo/plugin/server"],
};
export async function bundle(kind, dir = root) {
  const result = await esbuild.build({
    entryPoints: [join(dir, kind === "client" ? "index.client.tsx" : "index.server.ts")],
    write: false,
    define: { "process.env.WS_NO_BUFFER_UTIL": "true", "process.env.WS_NO_UTF_8_VALIDATE": "true" },
    platform: kind === "client" ? "browser" : "node",
    format: "cjs",
    jsx: "automatic",
    external: modules[kind],
    bundle: true,
    metafile: true,
  });
  for (const path of Object.keys(result.metafile.inputs)) {
    if (!resolve(path).startsWith(dir + "/")) throw new Error("Non-production input " + path);
  }
  for (const item of Object.values(result.metafile.outputs).flatMap((o) => o.imports)) {
    if (
      !modules[kind].includes(item.path) &&
      !(kind === "server" && require("node:module").isBuiltin(item.path))
    )
      throw new Error("Forbidden import: " + item.path);
  }
  return result.outputFiles[0].text;
}

export async function boot(dir = root, options = {}) {
  const compiled = await bundle("server", dir);
  const api = { exports: {} };
  new Function("require", "module", "exports", compiled)(require, api, api.exports);
  const handlers = new Map(),
    hooks = new Map();
  let change,
    valid = true;
  const server = {
    registerSettings(def) {
      return {
        read: async () =>
          valid
            ? // Browser tests are not about timing and run without the pause before an answer.
              { status: "ready", values: { ...def.schema.parse(options.settings ?? {}), answerDelay: 0 } }
            : { status: "invalid" },
        subscribe(f) {
          change = f;
          return () => {
            change = null;
          };
        },
      };
    },
    handle(def, fn) {
      handlers.set(def.name, { def, fn });
    },
    addHook(id, fn) {
      hooks.set(id, fn);
      return () => hooks.delete(id);
    },
  };
  const clean = api.exports.default(server);
  clean();
  const host = createFakePaseo(options),
    transport = createFakeTransport();
  const second = createFakePaseo({ agentId: "second" });
  const primary = host.api.agents.ref;
  host.api.agents.ref = (id) => (id === "second" ? second.api.agents.ref(id) : primary(id));
  const stop = api.exports.registerVoice(server, transport.adapter);
  const rpc = async (name, input) => {
    const { def, fn } = handlers.get(name);
    if (name === "voice.list-voices") return { source: "presets", accountSelected: null, voices: [] };
    if (name === "voice.check-setup") return { codex: true, paseo: true, login: "present" };
    return def.output.parse(await fn(def.input.parse(input), { paseo: host.api }));
  };
  function subscribe(input, push, signal) {
    const { def, fn } = handlers.get("voice.events");
    fn(def.input.parse(input), { signal, paseo: host.api, push: async (e) => push(def.event.parse(e)) });
  }
  return {
    host,
    second,
    transport,
    stop,
    rpc,
    subscribe,
    handlers,
    hooks,
    invalidate() {
      valid = false;
      change({ status: "invalid" });
    },
  };
}
