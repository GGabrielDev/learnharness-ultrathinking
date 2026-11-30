import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { ATTEMPT_LIMITS, ATTEMPT_OPERATION, PRACTICE_FORMATS, MAX_ATTEMPTS_PER_PLAN } from "../src/attempt.ts";
import type { AttemptResult } from "../src/attempt.ts";
import { activate } from "../src/backend.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanFields, PlanResult } from "../src/practice.ts";

const fixture = fs.readFileSync(new URL("./fixtures/velora/path-velora-beads.json", import.meta.url), "utf8");
const unit = { pathId: "path-velora-beads", moduleId: "module-velora-operations", nodeId: "n-velora-holistic" };
const fields: PlanFields = { objective: "Explain transferable counters", method: "drill", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "" };

function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-attempt-"));
  const dataDirectory = path.join(root, "ultrathinking", "data");
  const providerData = path.join(root, "learning-path", "data");
  const record = path.join(providerData, "paths", `${unit.pathId}.json`);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, fixture);
  const operations = new Map<string, (input?: unknown) => unknown>();
  const controller = new AbortController();
  // Forbidden host integrations throw even if accessed (no inference, chat, or worker calls).
  const ctx = {
    directory: path.join(root, "ultrathinking", "dist"), dataDirectory, signal: controller.signal,
    handle(name: string, handler: (input?: unknown) => unknown) { operations.set(name, handler); return () => operations.delete(name); },
    get inference() { return assert.fail("Unexpected model use"); },
    get learning() { return assert.fail("Unexpected native host access"); },
    get workers() { return assert.fail("Unexpected worker access"); },
  } as unknown as PluginBackendContext;
  let dispose = activate(ctx);
  t.after(() => { dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  const planCall = (input: unknown) => operations.get(PRACTICE_OPERATION)!(input) as PlanResult;
  const result = planCall({ kind: "create", unit, fields });
  assert.equal(result.status, "plan");
  const plan = result.plan;
  return {
    controller, operations, plan, planCall, providerData, record, dataDirectory,
    folder: path.join(dataDirectory, "attempts", plan.id),
    attempt(input: unknown) { return operations.get(ATTEMPT_OPERATION)!(input) as AttemptResult; },
    restart() { dispose(); dispose = activate(ctx); },
  };
}

test("generates one bounded, source-linked set per explicit request in each of the four formats", (t) => {
  const host = setup(t);
  const { id: planId, revision } = host.plan;
  assert.deepEqual(host.attempt({ kind: "list", planId }), { status: "list", entries: [] });
  assert.ok(!fs.existsSync(host.folder));
  const fixtureUnit = JSON.parse(fixture).path.modules[0].nodes[0];
  const firstPrompts = new Set<string>();
  for (const format of Object.keys(PRACTICE_FORMATS)) {
    const result = host.attempt({ kind: "generate", planId, revision, format, count: 3 });
    assert.equal(result.status, "attempt");
    const attempt = result.attempt;
    assert.equal(attempt.state, "pending");
    assert.equal(attempt.pathId, unit.pathId);
    assert.equal(attempt.nodeId, unit.nodeId);
    assert.equal(attempt.planRevision, revision);
    assert.deepEqual(attempt.sourceAnchor, fixtureUnit.sourceAnchor);
    assert.equal(new Set(attempt.prompts).size, 3);
    assert.ok(attempt.prompts.every((prompt) => prompt.length <= ATTEMPT_LIMITS.prompt));
    firstPrompts.add(attempt.prompts[0]!);
    if (format === "transfer") {
      assert.ok(attempt.prompts.every((prompt) => !prompt.includes(fixtureUnit.title) && !prompt.includes(fields.objective)));
    } else assert.ok(attempt.prompts[0]?.includes(fields.objective));
    assert.ok(!("feedback" in attempt) && !("answers" in attempt));
  }
  assert.equal(firstPrompts.size, 4);
  assert.equal(fs.readFileSync(host.record, "utf8"), fixture);
  assert.deepEqual(host.planCall({ kind: "get", id: planId }), { status: "plan", plan: host.plan });
});

test("requires a bounded response for each prompt before self-check, preserves completed evidence over offline restart", (t) => {
  const host = setup(t);
  const { id: planId, revision } = host.plan;
  const start = host.attempt({ kind: "generate", planId, revision, format: "free_recall", count: 2 });
  assert.equal(start.status, "attempt");
  const id = start.attempt.id;
  const read = { kind: "get", planId, id };
  const submit = { kind: "submit", planId, id, answers: ["First", "Second"], evidence: "Two written explanations" };
  for (const input of [{ answers: ["First"] }, { answers: ["First", "  "] }, { answers: ["F".repeat(2001), "Second"] },
    { evidence: "" }, { evidence: "X".repeat(1001) }, { feedback: "grade me" }]) {
    assert.deepEqual(host.attempt({ ...submit, ...input }), { status: "invalid" });
  }
  assert.deepEqual(host.attempt(read), start);
  fs.rmSync(host.providerData, { recursive: true });
  host.restart();
  assert.deepEqual(host.attempt(read), start);
  assert.deepEqual(host.attempt({ kind: "generate", planId, revision, format: "transfer", count: 1 }), { status: "provider_unavailable" });
  const submitted = host.attempt(submit);
  assert.equal(submitted.status, "attempt");
  assert.equal(submitted.attempt.state, "submitted");
  assert.deepEqual(submitted.attempt.answers, submit.answers);
  assert.equal(submitted.attempt.evidence, submit.evidence);
  assert.match(submitted.attempt.feedback, /^Self-check:/);
  assert.deepEqual(host.attempt(submit), { status: "conflict" });
  host.restart();
  assert.deepEqual(host.attempt(read), submitted);
  const list = host.attempt({ kind: "list", planId });
  assert.equal(list.status, "list");
  assert.deepEqual(list.entries, [{ status: "attempt", summary: { id, format: "free_recall", state: "submitted", createdAt: start.attempt.createdAt } }]);
});

test("rejects bad request shape, stale plans/units, corrupted or newer files, and caps generated sets", (t) => {
  const host = setup(t);
  const { id: planId, revision } = host.plan;
  const generate = { kind: "generate", planId, revision, format: "self_explanation", count: 1 };
  for (const data of [{ count: 4 }, { count: 0 }, { count: 1.1 }, { format: "toString" }, { planId: "../other" }, { sourceAnchor: {} }]) {
    assert.deepEqual(host.attempt({ ...generate, ...data }), { status: "invalid" });
  }
  assert.deepEqual(host.attempt({ ...generate, revision: 2 }), { status: "conflict" });
  assert.ok(!fs.existsSync(host.folder));
  const start = host.attempt(generate);
  assert.equal(start.status, "attempt");
  const { id } = start.attempt;
  const file = path.join(host.folder, `${id}.json`);
  const read = { kind: "get", planId, id };
  for (const [raw, status] of [["{", "corrupt"], [JSON.stringify({ ...start.attempt, feedback: "premature" }), "corrupt"], ["x".repeat(64 * 1024 + 1), "corrupt"], ['{"schemaVersion":2}', "incompatible"]] as const) {
    fs.writeFileSync(file, raw);
    assert.deepEqual(host.attempt(read), { status });
    assert.deepEqual(host.attempt({ ...read, kind: "submit", answers: ["Answer"], evidence: "Notes" }), { status });
    assert.equal(fs.readFileSync(file, "utf8"), raw);
  }
  for (let index = 1; index < MAX_ATTEMPTS_PER_PLAN; index++) {
    fs.writeFileSync(path.join(host.folder, `00000000-0000-4000-8000-${String(index).padStart(12, "0")}.json`), "{}");
  }
  assert.deepEqual(host.attempt(generate), { status: "limit" });
  const edited = JSON.parse(fixture);
  edited.path.modules[0].nodes = edited.path.modules[0].nodes.filter((node: { id: string }) => node.id !== unit.nodeId)
    .map((node: Record<string, unknown>) => ({ ...node, interleavesNodeIds: [] }));
  fs.writeFileSync(host.record, JSON.stringify(edited));
  assert.deepEqual(host.attempt(generate), { status: "stale" });
  host.controller.abort();
  assert.throws(() => host.attempt(read), /no longer active/);
});
