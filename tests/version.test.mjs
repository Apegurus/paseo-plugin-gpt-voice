import { test } from "node:test";
import assert from "node:assert/strict";
import { manifest } from "../shared/version.ts";
import pkg from "../package.json" with { type: "json" };
test("the Codex handshake identifies the actual npm package", () => {
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.name, pkg.name);
});
