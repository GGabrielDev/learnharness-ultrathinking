import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const adapter = path.join(root, "scripts", "smoke", "real.mjs");

test("real adapter rejects implicit host/browser setup", () => {
  const result = spawnSync(process.execPath, [adapter, "--base-url", "http://127.0.0.1:1"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /requires --browser, --evidence/);
});

test("real adapter help is deterministic and does not contact a host", () => {
  const result = spawnSync(process.execPath, [adapter, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--base-url URL/);
  assert.match(result.stdout, /--plugin-id ID/);
});
