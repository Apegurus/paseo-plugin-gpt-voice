import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "./bundles.mjs";

const dir = mkdtempSync(join(tmpdir(), "voice-package-"));
const npm = (cwd, ...args) => execFileSync("npm", args, { cwd, encoding: "utf8" });
try {
  const archive = execFileSync("git", ["archive", "HEAD"], { cwd: root, maxBuffer: 64000000 });
  execFileSync("tar", ["-x", "-C", dir], { input: archive });
  const [pkg] = JSON.parse(npm(dir, "pack", "--dry-run", "--json", "--ignore-scripts"));
  const files = pkg.files.map((f) => f.path);
  const manifest = JSON.parse(readFileSync(join(dir, "paseo-plugin.json"), "utf8"));
  for (const required of [
    "OVERVIEW.md",
    "LICENSE",
    "package.json",
    "paseo-plugin.json",
    "index.server.ts",
    "index.client.tsx",
    manifest.icon,
    ...manifest.media,
  ])
    assert(files.includes(required), "Missing " + required);
  const sources = execFileSync(
    "git",
    ["ls-tree", "-r", "--name-only", "HEAD", "client", "server", "shared"],
    { cwd: root, encoding: "utf8" },
  )
    .trim()
    .split("\n");
  for (const source of sources) assert(files.includes(source), "Missing source " + source);
  for (const path of files)
    assert(
      /^(?:[\w.-]+\.(?:md|json)|LICENSE|assets\/[\w.-]+\.png|index\.(?:server\.ts|client\.tsx)|(?:client|server|shared)\/[\w.-]+\.tsx?)$/.test(
        path,
      ),
      "Unexpected package file " + path,
    );
  for (const path of [...files, "package-lock.json"]) {
    assert.deepEqual(
      readFileSync(join(dir, path)),
      readFileSync(join(root, path)),
      path + " differs from HEAD",
    );
  }
  assert.deepEqual(manifest.build, [["npm", "ci", "--omit=dev", "--ignore-scripts"]]);
  npm(dir, ...manifest.build[0].slice(1), "--no-audit", "--no-fund");
  for (const path of ["esbuild", "@getpaseo/plugin", "playwright", "typescript", "react", "zod"])
    assert(!existsSync(join(dir, "node_modules", path)), "Development dependency in production: " + path);
  if (process.env.VOICE_HOST_COMPILER) {
    const { compileDirectoryPlugin } = await import(process.env.VOICE_HOST_COMPILER);
    const compiled = await compileDirectoryPlugin(dir, process.env.VOICE_HOST_VERSION);
    assert(compiled.clientBundle && compiled.serverBundle);
    console.log("Both entries compiled with Paseo", process.env.VOICE_HOST_VERSION);
  }
  console.log("Verified " + files.length + " packaged files and isolated production dependencies.");
  execFileSync(process.execPath, ["--test", "tests/browser.test.mjs"], {
    cwd: root,
    env: { ...process.env, VOICE_PRODUCTION_TREE: dir },
    stdio: "inherit",
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
