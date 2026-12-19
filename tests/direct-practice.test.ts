import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { DIRECT_OPERATION, DIRECT_SCHEMA_VERSION, DIRECT_TASKS, newTask, type DirectRequest, type DirectResult } from "../src/direct-practice.ts";
import { PRACTICE_OPERATION, type PracticePlan, type PlanFields, type PlanResult } from "../src/practice.ts";

const rawFixture = fs.readFileSync(new URL("./fixtures/velora/path-velora-beads.json", import.meta.url), "utf8");

const unit = { pathId: "path-velora-beads", moduleId: "module-velora-operations", nodeId: "n-velora-holistic" };
const fields: PlanFields = {
  objective: "Explain a transfer", method: "direct_practice", attemptStatus: "not_started",
  evidence: "Try one example", feedbackSource: "none", reflection: "",
};
const session = { chatId: "chat-direct", sessionKind: "teaching" as const };

function setup(t: import("node:test").TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-direct-"));
  const dataDirectory = path.join(root, "plugin", "data");
  const providerData = path.join(root, "learning-path", "data");
  const pathFile = path.join(providerData, "paths", `${unit.pathId}.json`);
  fs.mkdirSync(path.dirname(pathFile), { recursive: true });
  const fixture = JSON.parse(rawFixture);
  fixture.path.modules[0].nodes[0].childSessions = [{ chatId: session.chatId, kind: session.sessionKind, label: "Synthetic", createdAt: fixture.path.updatedAt }];
  const originalPath = JSON.stringify(fixture);
  fs.writeFileSync(pathFile, originalPath);
  const operations = new Map<string, (input?: unknown) => unknown>();
  let native: unknown[] = [{ id: session.chatId, kind: "teach" }];
  const controller = new AbortController();
  const ctx = {
    directory: path.join(root, "plugin", "dist"), dataDirectory, signal: controller.signal,
    handle(name: string, handler: (input?: unknown) => unknown) {
      assert.equal(operations.has(name), false, `duplicate operation ${name}`);
      operations.set(name, handler);
      return () => operations.delete(name);
    },
    learning: {
      listSessions: () => native,
      getSession: () => assert.fail("M6 must not read native transcripts"),
    },
    get inference() { return assert.fail("M6 must not call models"); },
    get agents() { return assert.fail("M6 must not use agents"); },
    get workers() { return assert.fail("M6 must not start workers"); },
  } as unknown as PluginBackendContext;
  let dispose = activate(ctx);
  t.after(() => { dispose(); controller.abort(); fs.rmSync(root, { recursive: true, force: true }); });
  const planResult = operations.get(PRACTICE_OPERATION)!({ kind: "create", unit, fields }) as PlanResult;
  assert.equal(planResult.status, "plan");
  const plan = planResult.plan;
  const call = (request: unknown) => operations.get(DIRECT_OPERATION)!(request) as DirectResult;
  return {
    plan, dataDirectory, pathFile, providerData, originalPath, controller, call,
    restart() { dispose(); dispose = activate(ctx); },
    setSessions(summaries: unknown[]) { native = summaries; },
    removeNode() {
      const record = JSON.parse(fs.readFileSync(pathFile, "utf8"));
      record.path.modules[0].nodes = record.path.modules[0].nodes.filter((node: { id: string }) => node.id !== unit.nodeId);
      for (const node of record.path.modules[0].nodes) node.interleavesNodeIds = [];
      fs.writeFileSync(pathFile, JSON.stringify(record));
    },
    get file() { return path.join(dataDirectory, "direct-practice", `${plan.id}.json`); },
  };
}

function task(kind: keyof typeof DIRECT_TASKS, allChecked = true) {
  const value = newTask(kind);
  return { ...value, checklist: value.checklist.map((item, index) => ({ ...item, checked: allChecked || index < 2 })) };
}
function checklistRequest(plan: PracticePlan, revision: number, kind: keyof typeof DIRECT_TASKS, allChecked = true): DirectRequest {
  return { kind: "checklist", planId: plan.id, planRevision: plan.revision, revision, session, task: task(kind, allChecked) };
}
function submitRequest(plan: PracticePlan, revision: number, kind: keyof typeof DIRECT_TASKS = "constraint"): Extract<DirectRequest, { kind: "submit" }> {
  return {
    kind: "submit", planId: plan.id, planRevision: plan.revision, revision, session, task: task(kind),
    evidence: {
      account: "I tried one real task and compared the result.", observedErrors: "The first result surprised me.",
      constraints: "Only a short time was available.",
      feedback: [{ provenance: "human", attribution: "Practice partner", text: "The second explanation was clearer." },
        { provenance: "environment", attribution: "Test runner", text: "One edge case failed." },
        { provenance: "audience", attribution: "New learner", text: "I needed another example." }],
    },
  };
}

test("direct-practice journal is atomic, versioned, bounded, and reopens checklist and evidence offline", (t) => {
  const host = setup(t);
  assert.deepEqual(host.call({ kind: "list", planId: host.plan.id }), { status: "list", revision: 0, active: null, entries: [] });
  assert.equal(fs.existsSync(path.join(host.dataDirectory, "direct-practice")), false);
  assert.deepEqual(host.call(checklistRequest(host.plan, 0, "constraint", false)), { status: "saved" });
  const active = host.call({ kind: "list", planId: host.plan.id });
  assert.equal(active.status, "list");
  if (active.status !== "list") return;
  assert.equal(active.revision, 1);
  assert.equal(active.active?.kind, "constraint");
  assert.equal(active.active?.checklist.every(({ checked }) => checked), false);
  assert.doesNotMatch(fs.readFileSync(host.file, "utf8"), /techniqueHint|rubric|debrief/);
  host.restart();
  assert.deepEqual(host.call({ kind: "list", planId: host.plan.id }), active);
  const saved = host.call(submitRequest(host.plan, active.revision, "constraint"));
  assert.equal(saved.status, "attempt");
  if (saved.status !== "attempt") return;
  assert.equal(host.call(submitRequest(host.plan, active.revision)).status, "conflict");
  assert.equal(fs.readFileSync(host.pathFile, "utf8"), host.originalPath);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(host.dataDirectory, "plans", `${host.plan.id}.json`), "utf8")), host.plan);
  assert.equal(saved.attempt.origin, "learner_reported");
  assert.equal(saved.attempt.session?.chatId, session.chatId);
  assert.deepEqual(saved.attempt.feedback.map(({ provenance }) => provenance), ["human", "environment", "audience"]);
  assert.ok(saved.attempt.review?.hint);
  assert.ok(saved.attempt.review?.rubric);
  assert.ok(saved.attempt.review?.debrief);
  const original = fs.readFileSync(host.file, "utf8");
  const record = JSON.parse(original);
  assert.equal(record.schemaVersion, DIRECT_SCHEMA_VERSION);
  assert.equal(record.pathId, unit.pathId);
  assert.equal(record.nodeId, unit.nodeId);
  assert.equal(record.revision, 2);
  assert.equal(record.active, null);
  assert.equal(record.attempts.length, 1);
  host.restart();
  fs.rmSync(host.providerData, { recursive: true, force: true });
  const offline = host.call({ kind: "list", planId: host.plan.id });
  assert.equal(offline.status, "list");
  if (offline.status === "list") assert.equal(offline.entries.length, 1);
  assert.deepEqual(host.call({ kind: "get", planId: host.plan.id, id: saved.attempt.id }), saved);
  assert.equal(fs.readFileSync(host.file, "utf8"), original);
  assert.equal(host.call(checklistRequest(host.plan, 2, "direct")).status, "provider_unavailable");
  assert.equal(fs.readFileSync(host.file, "utf8"), original);
});

test("validates checklist, account, limits, external feedback sources and exact request shapes", (t) => {
  const host = setup(t);
  const good = checklistRequest(host.plan, 0, "direct");
  const invalid = [
    null, [], { ...good, unknown: true }, { ...good, planId: "../outside" }, { ...good, revision: -1 },
    { ...good, task: { ...task("direct"), prompt: "Use a specific technique" } },
    { ...good, task: { ...task("direct"), checklist: task("direct").checklist.slice(1) } },
    { ...good, task: { ...task("direct"), checklist: task("direct").checklist.map((item, index) => index === 0 ? { ...item, checked: "yes" } : item) } },
    { ...submitRequest(host.plan, 0), evidence: { account: " ", observedErrors: "", constraints: "", feedback: [] } },
    { ...submitRequest(host.plan, 0), evidence: { ...submitRequest(host.plan, 0).evidence, account: "x".repeat(2001) } },
    { ...submitRequest(host.plan, 0), evidence: { ...submitRequest(host.plan, 0).evidence, feedback: [{ provenance: "ai", attribution: "model", text: "good" }] } },
    { ...submitRequest(host.plan, 0), evidence: { ...submitRequest(host.plan, 0).evidence, feedback: [
      { provenance: "human", attribution: "Peer", text: "One" }, { provenance: "human", attribution: "Peer", text: "Two" },
    ] } },
  ];
  for (const request of invalid) assert.deepEqual(host.call(request), { status: "invalid" });
  assert.equal(fs.existsSync(path.join(host.dataDirectory, "direct-practice")), false);
  const checked = { ...task("direct"), checklist: task("direct").checklist.map((item) => ({ ...item, checked: true })) };
  const malformedAttempt = { ...submitRequest(host.plan, 0), task: checked };
  assert.equal(host.call({ ...malformedAttempt, evidence: { ...malformedAttempt.evidence, feedback: [
    { provenance: "audience", attribution: "", text: "Suggestion" },
  ] } }).status, "invalid");
});

test("rechecks plan path/node and native session link before writes; reads remain safe on stale links", (t) => {
  const host = setup(t);
  const request = checklistRequest(host.plan, 0, "direct");
  host.setSessions([]);
  assert.equal(host.call(request).status, "session_missing");
  host.setSessions([{ id: session.chatId, kind: "practice" }]);
  assert.equal(host.call(request).status, "session_kind_changed");
  host.setSessions([{ id: session.chatId, kind: "teach" }]);
  fs.writeFileSync(host.pathFile, rawFixture);
  assert.deepEqual(host.call(request), { status: "unlinked" });
  assert.deepEqual(host.call(submitRequest(host.plan, 0)), { status: "unlinked" });
  const pathBefore = fs.readFileSync(host.pathFile, "utf8");
  host.removeNode();
  const deletedUnit = fs.readFileSync(host.pathFile, "utf8");
  assert.equal(host.call(request).status, "stale");
  assert.equal(fs.readFileSync(host.pathFile, "utf8"), deletedUnit);
  assert.equal(fs.existsSync(path.join(host.dataDirectory, "direct-practice")), false);
  assert.notEqual(deletedUnit, pathBefore);
  fs.rmSync(host.pathFile);
  assert.deepEqual(host.call(request), { status: "stale" });
  assert.deepEqual(host.call(submitRequest(host.plan, 0)), { status: "stale" });
  fs.writeFileSync(host.pathFile, "{");
  assert.deepEqual(host.call(request), { status: "provider_unavailable" });
  assert.equal(fs.existsSync(host.file), false);
});

test("keeps checklist editable after the attempt history reaches its limit", (t) => {
  const host = setup(t);
  let revision = 0;
  for (let index = 0; index < 20; index += 1) {
    const saved = host.call(submitRequest(host.plan, revision));
    assert.equal(saved.status, "attempt", `attempt ${index + 1}`);
    revision += 1;
  }
  assert.deepEqual(host.call(submitRequest(host.plan, revision)), { status: "limit" });
  assert.deepEqual(host.call(checklistRequest(host.plan, revision, "audience", false)), { status: "saved" });
  const saved = host.call({ kind: "list", planId: host.plan.id });
  assert.equal(saved.status, "list");
  if (saved.status === "list") {
    assert.equal(saved.entries.length, 20);
    assert.equal(saved.revision, revision + 1);
    assert.equal(saved.active?.kind, "audience");
    assert.deepEqual(saved.active?.checklist.map(({ checked }) => checked), [true, true, false]);
  }
});

test("refuses corrupt and newer direct-practice records without rewriting them", (t) => {
  const host = setup(t);
  const taskSave = host.call(checklistRequest(host.plan, 0, "audience"));
  assert.equal(taskSave.status, "saved");
  const corrupt = "{";
  fs.writeFileSync(host.file, corrupt);
  assert.deepEqual(host.call({ kind: "list", planId: host.plan.id }), { status: "corrupt" });
  assert.deepEqual(host.call(submitRequest(host.plan, 1)), { status: "corrupt" });
  assert.equal(fs.readFileSync(host.file, "utf8"), corrupt);
  const newer = JSON.stringify({ schemaVersion: DIRECT_SCHEMA_VERSION + 1 });
  fs.writeFileSync(host.file, newer);
  assert.deepEqual(host.call({ kind: "list", planId: host.plan.id }), { status: "incompatible" });
  assert.deepEqual(host.call(submitRequest(host.plan, 1)), { status: "incompatible" });
  assert.equal(fs.readFileSync(host.file, "utf8"), newer);
});
