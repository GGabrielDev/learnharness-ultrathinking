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
import { PLAN_LIMITS, PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanFields, PlanResult } from "../src/practice.ts";
import { SESSION_LIMIT, SESSION_OPERATION, SESSION_PAGE_SIZE } from "../src/sessions.ts";
import type { SessionResult } from "../src/sessions.ts";

const fixture = fs.readFileSync(new URL("./fixtures/velora/path-velora-beads.json", import.meta.url), "utf8");
const capabilities = ["paths", "structure", "workspace", "errors", "pivots"];

function setup(t: TestContext, listSessions?: () => readonly unknown[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, "learnharness-ultrathinking", "dist");
  const dataDirectory = path.join(root, "learnharness-ultrathinking", "data");
  const learningPathData = path.join(root, "learning-path", "data");
  const pathsDir = path.join(learningPathData, "paths");
  const recordPath = path.join(pathsDir, "path-velora-beads.json");
  const signal = new AbortController();
  const operations = new Map<string, (input?: unknown) => unknown>();
  const ctx = {
    directory, dataDirectory, signal: signal.signal,
    handle(name, handler) {
      operations.set(name, handler);
      return () => { operations.delete(name); };
    },
  } satisfies Pick<PluginBackendContext, "directory" | "dataDirectory" | "signal" | "handle">;
  const start = () => activate({ ...ctx, learning: {
    listSessions() { assert.ok(listSessions, "unexpected native session discovery"); return listSessions(); },
    getSession() { assert.fail("should not read transcripts"); },
  } } as unknown as PluginBackendContext);
  let dispose = start();
  return {
    signal, dispose: () => dispose(), learningPathData, dataDirectory, recordPath,
    restart() { dispose(); dispose = start(); },
    sessions: (input: unknown) => operations.get(SESSION_OPERATION)?.(input) as SessionResult,
    plan: (input: unknown) => operations.get(PRACTICE_OPERATION)?.(input) as PlanResult,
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

const planFields: PlanFields = {
  objective: "Explain one transfer without looking", method: "retrieval", attemptStatus: "not_started",
  evidence: "A written explanation", feedbackSource: "self", reflection: "",
};
const createPlan = { kind: "create", unit: { pathId, moduleId, nodeId }, fields: planFields } as const;

test("creates from a current unit, then reads and edits after restart without Learning Path", (t) => {
  const host = setup(t);
  assert.deepEqual(host.plan({ kind: "list", offset: 0 }), { status: "list", entries: [], total: 0 });
  assert.deepEqual(host.plan(createPlan), { status: "provider_unavailable" });
  host.put(fixture);
  for (const unit of [{ pathId: "deleted" }, { moduleId: "moved" }, { nodeId: "deleted" }]) {
    assert.deepEqual(host.plan({ ...createPlan, unit: { ...createPlan.unit, ...unit } }), { status: "stale" });
  }
  assert.ok(!fs.existsSync(host.dataDirectory));
  const saved = host.plan(createPlan);
  assert.equal(saved.status, "plan");
  assert.equal(saved.plan.schemaVersion, 1);
  assert.equal(saved.plan.revision, 1);
  assert.equal(saved.plan.pathId, pathId);
  assert.equal(saved.plan.nodeId, nodeId);
  const directory = path.join(host.dataDirectory, "plans");
  assert.deepEqual(fs.readdirSync(directory), [`${saved.plan.id}.json`]);
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), fixture);
  fs.rmSync(host.learningPathData, { recursive: true });
  host.restart();
  const reader = { kind: "get", id: saved.plan.id };
  assert.deepEqual(host.plan(reader), saved);
  assert.deepEqual(host.plan({ kind: "list", offset: 0 }), {
    status: "list", total: 1, entries: [{ status: "plan", summary: {
      id: saved.plan.id, unitTitle: saved.plan.unitTitle, objective: planFields.objective, attemptStatus: "not_started",
    } }],
  });
  const changes = { ...planFields, attemptStatus: "completed", reflection: "Needed another attempt." };
  const update = { kind: "update", id: saved.plan.id, revision: saved.plan.revision, fields: changes };
  const updated = host.plan(update);
  assert.equal(updated.status, "plan");
  assert.equal(updated.plan.reflection, changes.reflection);
  assert.equal(updated.plan.revision, 2);
  assert.equal(updated.plan.pathId, pathId);
  assert.equal(updated.plan.nodeId, nodeId);
  assert.deepEqual(host.plan(update), { status: "conflict" });
  host.restart();
  assert.deepEqual(host.plan(reader), updated);
  assert.deepEqual(fs.readdirSync(directory), [`${saved.plan.id}.json`]);
  assert.ok(!fs.existsSync(host.learningPathData));
});

test("rejects invalid input and refuses to rewrite corrupt, oversize or newer records", (t) => {
  const host = setup(t);
  host.put(fixture);
  for (const fields of [
    { ...planFields, objective: " " }, { ...planFields, objective: "x".repeat(PLAN_LIMITS.objective + 1) },
    { ...planFields, method: "unknown" }, { ...planFields, file: "somewhere.json" },
  ]) assert.deepEqual(host.plan({ ...createPlan, fields }), { status: "invalid" });
  assert.deepEqual(host.plan({ kind: "get", id: "../../other" }), { status: "invalid" });
  assert.ok(!fs.existsSync(host.dataDirectory));
  const saved = host.plan(createPlan);
  assert.equal(saved.status, "plan");
  const id = saved.plan.id;
  const filename = path.join(host.dataDirectory, "plans", `${id}.json`);
  const unaffected = host.plan(createPlan);
  assert.equal(unaffected.status, "plan");
  for (const [bytes, status] of [
    ["{", "corrupt"], [JSON.stringify({ ...saved.plan, nodeId: "../bad" }), "corrupt"],
    ["x".repeat(24 * 1024 + 1), "corrupt"], [JSON.stringify({ ...saved.plan, schemaVersion: 2 }), "incompatible"],
  ] as const) {
    fs.writeFileSync(filename, bytes);
    assert.deepEqual(host.plan({ kind: "get", id }), { status });
    assert.deepEqual(host.plan({ kind: "update", id, revision: 1, fields: planFields }), { status });
    const listed = host.plan({ kind: "list", offset: 0 });
    assert.equal(listed.status, "list");
    assert.ok(listed.entries.some((entry) => entry.status === status && entry.id === id));
    assert.ok(listed.entries.some((entry) => entry.status === "plan" && entry.summary.id === unaffected.plan.id));
    assert.equal(fs.readFileSync(filename, "utf8"), bytes);
  }
  host.signal.abort();
  assert.throws(() => host.plan({ kind: "list", offset: 0 }), /no longer active/);
  host.dispose();
  assert.equal(host.plan({ kind: "list", offset: 0 }), undefined);
});


test("saved-plan session discovery is scoped, bounded and read-only; opening rechecks the SDK", (t) => {
  let reads = 0;
  let native: { id: string; kind: "teach" | "practice"; title?: string }[] = [
    { id: "lesson-a", kind: "teach", title: "host-private title" }, { id: "practice-a", kind: "practice" },
    { id: "changed-kind", kind: "teach" }, { id: "other-unit", kind: "teach" },
  ];
  const host = setup(t, () => { reads++; return native; });
  const record = JSON.parse(fixture);
  const [node, other] = record.path.modules[0].nodes;
  const link = (chatId: string, kind: "teaching" | "practice" = "teaching") => ({ chatId, kind, label: chatId, createdAt: record.path.updatedAt });
  node.childSessions = [link("lesson-a"), link("practice-a", "practice"), link("missing-chat"), link("changed-kind", "practice"),
    ...Array.from({ length: SESSION_PAGE_SIZE }, (_, index) => link(`page-${index}`))];
  other.childSessions = [link("other-unit")];
  const saved = JSON.stringify(record);
  host.put(saved);
  const created = host.plan({ kind: "create", unit: { pathId, moduleId, nodeId }, fields: {
    objective: "Review one exercise", method: "retrieval", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "",
  } });
  assert.equal(created.status, "plan");
  const planId = created.plan.id;
  const entries = host.sessions({ kind: "list", planId, offset: 0 });
  assert.equal(entries.status, "list");
  assert.equal(entries.discovery, "ready");
  assert.deepEqual(entries.candidates.slice(0, 4).map(({ availability }) => availability), ["available", "available", "missing", "kind_changed"]);
  assert.equal(entries.total, SESSION_PAGE_SIZE + 4);
  assert.equal(entries.candidates.length, SESSION_PAGE_SIZE);
  assert.doesNotMatch(JSON.stringify(entries), /host-private title|other-unit/);
  assert.deepEqual(entries.remembered, []);
  assert.equal(reads, 1);
  const next = host.sessions({ kind: "list", planId, offset: SESSION_PAGE_SIZE });
  assert.equal(next.status, "list");
  assert.equal(next.candidates.length, 4);
  assert.deepEqual(host.sessions({ kind: "open", planId, chatId: "other-unit" }), { status: "unlinked" });
  assert.deepEqual(host.sessions({ kind: "open", planId, chatId: "../not-a-session" }), { status: "invalid" });
  assert.deepEqual(host.sessions({ kind: "open", planId, chatId: "lesson-a" }), { status: "open", chatId: "lesson-a" });
  assert.ok(!fs.existsSync(path.join(host.dataDirectory, "sessions")));
  native = native.filter(({ id }) => id !== "lesson-a");
  assert.deepEqual(host.sessions({ kind: "open", planId, chatId: "lesson-a" }), { status: "missing" });
  assert.deepEqual(host.sessions({ kind: "remember", planId, chatId: "changed-kind" }), { status: "kind_changed" });
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), saved);
  host.signal.abort();
  assert.throws(() => host.sessions({ kind: "list", planId, offset: 0 }), /no longer active/);
  host.dispose();
  assert.equal(host.sessions({ kind: "list", planId, offset: 0 }), undefined);
});

test("ignores malformed host summaries and enforces the remembered-session cap", (t) => {
  const native = Array.from({ length: SESSION_LIMIT + 1 }, (_, index) => ({
    id: `cap-${index}`,
    kind: "practice",
  }));
  native.push({ id: "malformed", kind: "future" });
  const host = setup(t, () => [null, { id: 42, kind: "practice" }, ...native]);
  const record = JSON.parse(fixture);
  const node = record.path.modules[0].nodes[0];
  const links = native.slice(0, SESSION_LIMIT + 1).map(({ id }) => ({
    chatId: id,
    kind: "practice",
    label: id,
    createdAt: record.path.updatedAt,
  }));
  links.push({ chatId: "malformed", kind: "practice", label: "malformed", createdAt: record.path.updatedAt });
  node.childSessions = links;
  host.put(JSON.stringify(record));
  const created = host.plan({ kind: "create", unit: { pathId, moduleId, nodeId }, fields: {
    objective: "Remember sessions", method: "retrieval", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "",
  } });
  assert.equal(created.status, "plan");
  const planId = created.plan.id;
  assert.deepEqual(host.sessions({ kind: "remember", planId, chatId: "malformed" }), { status: "missing" });
  for (let index = 0; index < SESSION_LIMIT; index += 1) {
    assert.deepEqual(host.sessions({ kind: "remember", planId, chatId: `cap-${index}` }), { status: "saved" });
  }
  const before = fs.readFileSync(path.join(host.dataDirectory, "sessions", `${planId}.json`), "utf8");
  assert.deepEqual(host.sessions({ kind: "remember", planId, chatId: `cap-${SESSION_LIMIT}` }), { status: "limit" });
  assert.equal(fs.readFileSync(path.join(host.dataDirectory, "sessions", `${planId}.json`), "utf8"), before);
});

test("remembered session metadata persists across restart and stays manageable when links cannot be verified", (t) => {
  let hostUnavailable = false;
  const host = setup(t, () => {
    if (hostUnavailable) throw new Error("SDK source unavailable");
    return [{ id: "session-a", kind: "practice" }];
  });
  const record = JSON.parse(fixture);
  const node = record.path.modules[0].nodes[0];
  node.childSessions = [{ chatId: "session-a", kind: "practice", label: "Existing practice", createdAt: record.path.updatedAt }];
  host.put(JSON.stringify(record));
  const created = host.plan({ kind: "create", unit: { pathId, moduleId, nodeId }, fields: {
    objective: "Recall the steps", method: "drill", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "",
  } });
  assert.equal(created.status, "plan");
  const planId = created.plan.id;
  const chatId = "session-a";
  const remember = { kind: "remember", planId, chatId };
  const list = { kind: "list", planId, offset: 0 };
  const open = { kind: "open", planId, chatId };
  const forget = { kind: "forget", planId, chatId };
  assert.deepEqual(host.sessions(remember), { status: "saved" });
  const file = path.join(host.dataDirectory, "sessions", `${planId}.json`);
  const original = fs.readFileSync(file, "utf8");
  assert.deepEqual(host.sessions(remember), { status: "saved" });
  assert.equal(fs.readFileSync(file, "utf8"), original);
  const result = host.sessions(list);
  assert.equal(result.status, "list");
  assert.deepEqual(result.candidates, []);
  assert.equal(result.remembered[0]?.availability, "available");
  assert.equal(result.remembered[0]?.label, "Existing practice");
  host.restart();
  assert.deepEqual(host.sessions(list), result);
  hostUnavailable = true;
  const hostError = host.sessions(list);
  assert.equal(hostError.status, "list");
  assert.equal(hostError.discovery, "host_unavailable");
  assert.equal(hostError.remembered[0]?.availability, "unverified");
  assert.deepEqual(host.sessions(open), { status: "host_unavailable" });
  node.childSessions = [];
  host.put(JSON.stringify(record));
  const staleLink = host.sessions(list);
  assert.equal(staleLink.status, "list");
  assert.equal(staleLink.remembered[0]?.availability, "unlinked");
  assert.deepEqual(host.sessions(open), { status: "unlinked" });
  fs.rmSync(host.recordPath);
  const stalePath = host.sessions(list);
  assert.equal(stalePath.status, "list");
  assert.equal(stalePath.discovery, "unit_missing");
  assert.deepEqual(host.sessions(open), { status: "unit_missing" });
  fs.rmSync(host.learningPathData, { recursive: true });
  const offline = host.sessions(list);
  assert.equal(offline.status, "list");
  assert.equal(offline.discovery, "provider_unavailable");
  assert.equal(offline.remembered[0]?.availability, "unverified");
  assert.deepEqual(host.sessions(open), { status: "provider_unavailable" });
  for (const [contents, status] of [["{", "corrupt"], ['{"schemaVersion":2}', "incompatible"]] as const) {
    fs.writeFileSync(file, contents);
    assert.deepEqual(host.sessions(forget), { status });
    assert.equal(fs.readFileSync(file, "utf8"), contents);
  }
  fs.writeFileSync(file, original);
  assert.deepEqual(host.sessions(forget), { status: "removed" });
  const clean = host.sessions(list);
  assert.equal(clean.status, "list");
  assert.deepEqual(clean.remembered, []);
});
