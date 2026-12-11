import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveInstalled(pkgName) {
  const anchors = [
    path.join(PLUGIN_DIR, "package.json"),
    "/usr/local/lib/node_modules/@getpaseo/cli/package.json",
  ];
  for (const anchor of anchors) {
    if (!fs.existsSync(anchor)) continue;
    try {
      const req = createRequire(anchor);
      return pathToFileURL(req.resolve(pkgName)).href;
    } catch {
      continue;
    }
  }
  return null;
}

const ZOD_URL = resolveInstalled("zod");
const WS_URL = resolveInstalled("ws");
const PASEO_SERVER_URL = resolveInstalled("@getpaseo/plugin/server");

const PASEO_STUB_URL = `data:text/javascript,${encodeURIComponent(
  "export const defineRpc = (c) => c; export const defineSubscription = (c) => c; export const defineSettings = (c) => c; export const settingsRpc = (id) => ({ read: { name: `${id}.read` }, write: { name: `${id}.write` }, reset: { name: `${id}.reset` } });",
)}`;
const RN_STUB_URL = `data:text/javascript,${encodeURIComponent(
  'export const Platform = { OS: "web" };',
)}`;
const REACT_STUB_URL = `data:text/javascript,${encodeURIComponent(
  "export const useSyncExternalStore = (_sub, snap) => snap();",
)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "zod" && ZOD_URL) {
      return { url: ZOD_URL, shortCircuit: true };
    }
    if (specifier === "ws" && WS_URL) {
      return { url: WS_URL, shortCircuit: true };
    }
    if (specifier === "@getpaseo/plugin/server" && PASEO_SERVER_URL) {
      return { url: PASEO_SERVER_URL, shortCircuit: true };
    }
    if (specifier === "@getpaseo/plugin") {
      return { url: PASEO_STUB_URL, shortCircuit: true };
    }
    if (specifier === "react-native") {
      return { url: RN_STUB_URL, shortCircuit: true };
    }
    if (specifier === "react") {
      return { url: REACT_STUB_URL, shortCircuit: true };
    }
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL?.startsWith(pathToFileURL(PLUGIN_DIR).href)
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      if (!path.extname(base)) {
        if (fs.existsSync(`${base}.ts`)) {
          return { url: pathToFileURL(`${base}.ts`).href, shortCircuit: true };
        }
        if (fs.existsSync(`${base}.tsx`)) {
          return { url: pathToFileURL(`${base}.tsx`).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

export { PLUGIN_DIR };
