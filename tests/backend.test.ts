import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { DIAGNOSTICS_OPERATION } from "../src/diagnostics.ts";

const fixture = fs.readFileSync(new URL("./fixtures/velora/path-velora-beads.json", import.meta.url), "utf8");
const capabilities = ["paths", "structure", "workspace", "errors", "pivots"];

function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, "learnharness-ultrathinking", "dist");
  const dataDirectory = path.join(root, "learnharness-ultrathinking", "data");
  const learningPathData = path.join(root, "learning-path", "data");
  const pathsDir = path.join(learningPathData, "paths");
  const recordPath = path.join(pathsDir, "path-velora-beads.json");
  const signal = new AbortController();
  let operation: ((input?: unknown) => unknown) | undefined;
  const dispose = activate({
    directory, dataDirectory, signal: signal.signal,
    handle(name, handler) {
      assert.equal(name, DIAGNOSTICS_OPERATION);
      operation = handler;
      return () => { operation = undefined; };
    },
  } as Pick<PluginBackendContext, "directory" | "dataDirectory" | "signal" | "handle"> as PluginBackendContext);
  return {
    signal, dispose, learningPathData, dataDirectory, recordPath,
    call: (input?: unknown) => operation?.(input),
    put(raw: string) {
      fs.mkdirSync(pathsDir, { recursive: true });
      fs.writeFileSync(recordPath, raw);
    },
  };
}

function result(status: string, pathCount: number | null = null) {
  return {
    transport: "learning-path-file-store", apiVersion: 1,
    status, pathCount, capabilities: pathCount === null ? [] : capabilities,
  };
}

test("discovers a sibling store without creating data and distinguishes missing from empty", (t) => {
  const host = setup(t);
  assert.deepEqual(host.call(), result("missing"));
  assert.ok(!fs.existsSync(host.learningPathData));
  assert.ok(!fs.existsSync(host.dataDirectory));
  fs.mkdirSync(host.learningPathData, { recursive: true });
  assert.deepEqual(host.call(null), result("empty", 0));
});

test("reads the pinned Velora fixture and returns only aggregate capability metadata", (t) => {
  const host = setup(t);
  host.put(fixture);
  assert.deepEqual(host.call(), result("ready", 1));
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), fixture);
  assert.ok(!fs.existsSync(host.dataDirectory));
});

test("fails closed on newer schemas and invalid records without leaking error details", (t) => {
  const host = setup(t);
  const newer = JSON.stringify({ ...JSON.parse(fixture), schemaVersion: 2 });
  host.put(newer);
  assert.deepEqual(host.call(), result("incompatible"));
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), newer);
  for (const invalid of ["{", JSON.stringify({ schemaVersion: 1, path: {} })]) {
    host.put(invalid);
    assert.deepEqual(host.call(), result("corrupt"));
    assert.equal(fs.readFileSync(host.recordPath, "utf8"), invalid);
  }
});

test("does not accept caller-selected storage or serve diagnostics after shutdown", (t) => {
  const host = setup(t);
  assert.throws(() => host.call({ dataDirectory: "/tmp" }), /takes no input/);
  host.signal.abort();
  assert.throws(() => host.call(), /no longer active/);
  host.dispose();
  assert.equal(host.call(), undefined);
});
