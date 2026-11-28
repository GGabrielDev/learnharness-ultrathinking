import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { BROWSER_OPERATION, DETAIL_LIMIT, PAGE_SIZE } from "../src/browser.ts";
import type { BrowserResult } from "../src/browser.ts";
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
  const operations = new Map<string, (input?: unknown) => unknown>();
  const dispose = activate({
    directory, dataDirectory, signal: signal.signal,
    handle(name, handler) {
      operations.set(name, handler);
      return () => { operations.delete(name); };
    },
  } as Pick<PluginBackendContext, "directory" | "dataDirectory" | "signal" | "handle"> as PluginBackendContext);
  return {
    signal, dispose, learningPathData, dataDirectory, recordPath,
    call: (input?: unknown) => operations.get(DIAGNOSTICS_OPERATION)?.(input),
    browse: (input: unknown) => operations.get(BROWSER_OPERATION)?.(input) as BrowserResult,
    put(raw: string, id?: string) {
      fs.mkdirSync(pathsDir, { recursive: true });
      fs.writeFileSync(id ? path.join(pathsDir, `${id}.json`) : recordPath, raw);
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

const pathId = "path-velora-beads";
const moduleId = "module-velora-operations";
const nodeId = "n-velora-holistic";
const pathsRequest = { kind: "paths", offset: 0 };
const nodeRequest = { kind: "node", pathId, moduleId, nodeId };

test("browser scopes lists and unit details and projects no private fields", (t) => {
  const host = setup(t);
  const record = JSON.parse(fixture);
  const [node, other] = record.path.modules[0].nodes;
  const stamp = record.path.updatedAt;
  const longText = "x".repeat(398) + "😀 trailing text";
  node.progression = "in_progress";
  node.artifactNote = "not needed in the browser";
  node.errors = Array.from({ length: DETAIL_LIMIT + 1 }, (_, n) => ({
    id: `error-${n}`, category: "procedural_slip", summary: longText, resolved: false,
    notes: "private error notes", createdAt: stamp,
  }));
  node.errors.push({ id: "old-error", category: "procedural_slip", summary: "resolved error", resolved: true, createdAt: stamp, resolvedAt: stamp });
  const pivot = { id: "pivot-1", status: "pending", proposalType: "bridge", title: "Revisit totals", rationale: "Work from one transfer.", createdAt: stamp };
  node.pivotSuggestions = [pivot, { ...pivot, id: "pivot-done", status: "dismissed", title: "dismissed pivot", resolvedAt: stamp }];
  other.pivotSuggestions = [{ ...pivot, id: "pivot-other", title: "other unit's pivot" }];
  node.childSessions = [{ chatId: "chat-velora", kind: "teaching", label: "Velora lesson", createdAt: stamp }];
  const saved = JSON.stringify(record);
  host.put(saved);
  assert.deepEqual(host.browse(pathsRequest), { status: "list", page: { items: [{ id: pathId, title: record.path.title }], total: 1 } });
  assert.deepEqual(host.browse({ kind: "modules", pathId, offset: 0 }), {
    status: "list", page: { items: record.path.modules.map(({ id, title }: { id: string; title: string }) => ({ id, title })), total: record.path.modules.length },
  });
  const nodes = host.browse({ kind: "nodes", pathId, moduleId, offset: 0 });
  assert.equal(nodes.status, "list");
  assert.equal(nodes.page.items.length, record.path.modules[0].nodes.length);
  const selected = host.browse(nodeRequest);
  assert.equal(selected.status, "node");
  assert.deepEqual(selected.node.sourceAnchor, node.sourceAnchor);
  assert.equal(selected.node.progression, "in_progress");
  assert.equal(selected.node.errors.total, DETAIL_LIMIT + 1);
  assert.equal(selected.node.errors.items.length, DETAIL_LIMIT);
  assert.equal(selected.node.errors.items[0]?.summary, "x".repeat(398) + "…");
  assert.deepEqual(selected.node.pivots, { total: 1, items: [{ title: pivot.title, proposalType: pivot.proposalType, rationale: pivot.rationale }] });
  assert.deepEqual(selected.node.sessions, { total: 1, items: node.childSessions });
  assert.doesNotMatch(JSON.stringify(selected), /private error notes|resolved error|not needed in the browser/);
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), saved);
  assert.ok(!fs.existsSync(host.dataDirectory));
});

test("browser pages selections and handles missing, empty, incompatible, corrupt and stale stores", (t) => {
  const host = setup(t);
  assert.deepEqual(host.browse(pathsRequest), { status: "missing" });
  fs.mkdirSync(host.learningPathData, { recursive: true });
  assert.deepEqual(host.browse(pathsRequest), { status: "list", page: { total: 0, items: [] } });
  host.put(JSON.stringify({ ...JSON.parse(fixture), schemaVersion: 2 }));
  assert.deepEqual(host.browse(pathsRequest), { status: "incompatible" });
  host.put("{");
  assert.deepEqual(host.browse(pathsRequest), { status: "corrupt" });
  host.put(fixture);
  assert.deepEqual(host.browse({ ...nodeRequest, moduleId: "old-module" }), { status: "stale" });
  assert.deepEqual(host.browse({ ...nodeRequest, nodeId: "old-node" }), { status: "stale" });
  fs.unlinkSync(host.recordPath);
  assert.deepEqual(host.browse({ kind: "modules", pathId, offset: 0 }), { status: "stale" });
  for (let n = 0; n <= PAGE_SIZE; n++) {
    const record = JSON.parse(fixture);
    record.path.id = `path-${String(n).padStart(3, "0")}`;
    host.put(JSON.stringify(record), record.path.id);
  }
  const first = host.browse(pathsRequest);
  assert.equal(first.status, "list");
  assert.equal(first.page.total, PAGE_SIZE + 1);
  assert.equal(first.page.items.length, PAGE_SIZE);
  const second = host.browse({ ...pathsRequest, offset: PAGE_SIZE });
  assert.equal(second.status, "list");
  assert.deepEqual(second.page.items.map(({ id }) => id), ["path-050"]);
});

test("browser validates selection parameters and refuses requests after shutdown", (t) => {
  const host = setup(t);
  assert.throws(() => host.browse({ kind: "modules", pathId: "../other", offset: 0 }), /Invalid Learning Path identifier/);
  for (const offset of [-1, Infinity, 1.1, "1"]) {
    assert.throws(() => host.browse({ ...pathsRequest, offset }), /Invalid browser page offset/);
  }
  assert.throws(() => host.browse(null), /Invalid browser request/);
  host.signal.abort();
  assert.throws(() => host.browse(pathsRequest), /no longer active/);
});
