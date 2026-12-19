import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import {
  CONFIDENCE_STOPS, EMPTY_EXPERIMENT_FILTERS, EXPERIMENT_COMPARE_EVIDENCE_LIMIT, EXPERIMENT_EXPORT_VERSION,
  EXPERIMENT_OPERATION, EXPERIMENT_SCHEMA_VERSION, LEGACY_EXPERIMENT_SCHEMA_VERSION, MAX_EXPERIMENTS_PER_PLAN,
  MAX_EXPERIMENT_EXPORT_BYTES, PREVIOUS_EXPERIMENT_SCHEMA_VERSION, compareExperimentSources,
  parseErrorCategoryList, readExperimentRequest,
} from "../src/experiments.ts";
import type {
  CompletedExperimentAttempt, ExperimentFilters, ExperimentRecordSource, ExperimentResult, PendingExperimentAttempt,
} from "../src/experiments.ts";
import { PLAN_LIMITS, PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanFields, PlanResult, PlanUnit, PracticePlan } from "../src/practice.ts";

const rawFixture = fs.readFileSync(new URL("./fixtures/velora/path-velora-beads.json", import.meta.url), "utf8");
const pathId = "path-velora-beads";
const unit: PlanUnit = { pathId, moduleId: "module-velora-operations", nodeId: "n-velora-holistic" };
const unit2: PlanUnit = { pathId, moduleId: "module-velora-reachability", nodeId: "n-velora-bridge" };
const fields: PlanFields = {
  objective: "Compare two practice methods", method: "retrieval", attemptStatus: "in_progress",
  evidence: "Try a checked problem", feedbackSource: "none", reflection: "",
};
const sleep = (ms = 2) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-experiments-"));
  const dataDirectory = path.join(root, "plugin", "data");
  const providerData = path.join(root, "learning-path", "data");
  const recordPath = path.join(providerData, "paths", `${pathId}.json`);
  fs.mkdirSync(path.dirname(recordPath), { recursive: true });
  fs.writeFileSync(recordPath, rawFixture);
  const operations = new Map<string, (input?: unknown) => unknown>();
  const controller = new AbortController();
  const ctx = {
    directory: path.join(root, "plugin", "dist"), dataDirectory, signal: controller.signal,
    handle(name: string, handler: (input?: unknown) => unknown) {
      assert.equal(operations.has(name), false, `duplicate operation ${name}`);
      operations.set(name, handler);
      return () => operations.delete(name);
    },
    learning: {
      listSessions() { return assert.fail("M7 must not read native sessions"); },
      getSession() { return assert.fail("M7 must not read transcripts"); },
    },
    get inference() { return assert.fail("M7 must not call models"); },
    get agents() { return assert.fail("M7 must not use agents"); },
    get workers() { return assert.fail("M7 must not start workers"); },
  } as unknown as PluginBackendContext;
  let dispose = activate(ctx);
  t.after(() => { dispose(); controller.abort(); fs.rmSync(root, { recursive: true, force: true }); });
  const planCall = (input: unknown) => operations.get(PRACTICE_OPERATION)!(input) as PlanResult;
  const call = (input: unknown) => operations.get(EXPERIMENT_OPERATION)!(input) as ExperimentResult;
  function createPlan(target: PlanUnit = unit, overrides: Partial<PlanFields> = {}): PracticePlan {
    const result = planCall({ kind: "create", unit: target, fields: { ...fields, ...overrides } });
    assert.equal(result.status, "plan");
    if (result.status !== "plan") throw new Error("plan creation failed");
    return result.plan;
  }
  return {
    dataDirectory, providerData, recordPath, controller, call, planCall, createPlan,
    planFile: (id: string) => path.join(dataDirectory, "plans", `${id}.json`),
    experimentFile: (id: string) => path.join(dataDirectory, "experiments", `${id}.json`),
    restart() { dispose(); dispose = activate(ctx); },
    removeNode() {
      const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
      record.path.modules[0].nodes = record.path.modules[0].nodes.filter((node: { id: string }) => node.id !== unit.nodeId);
      for (const node of record.path.modules[0].nodes) node.interleavesNodeIds = [];
      fs.writeFileSync(recordPath, JSON.stringify(record));
    },
    restorePath() { fs.writeFileSync(recordPath, rawFixture); },
  };
}

type Host = ReturnType<typeof setup>;

function createRequest(plan: PracticePlan, revision: number, question: string, overrides: Record<string, unknown> = {}) {
  return { kind: "create", planId: plan.id, planRevision: plan.revision, revision, question, ...overrides };
}
function beginRequest(plan: PracticePlan, revision: number, experimentId: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: "begin", planId: plan.id, planRevision: plan.revision, revision, experimentId,
    phase: "before", method: "retrieval", confidence: 70, ...overrides,
  };
}
function completeRequest(plan: PracticePlan, revision: number, experimentId: string, attemptId: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: "complete", planId: plan.id, planRevision: plan.revision, revision, experimentId, attemptId,
    performanceEvidence: "Checked six answers against the answer key; four matched.",
    errorCategories: ["Step missed"], independentEvidence: null,
    feedback: [
      { provenance: "human", attribution: "Study partner", text: "The second explanation was clearer." },
      { provenance: "environment", attribution: "Answer key", text: "Two answers did not match." },
      { provenance: "audience", attribution: "New learner", text: "I needed a worked example." },
      { provenance: "ai", attribution: "AI critique note", text: "Show the intermediate step." },
    ],
    reflection: "I still miss the same step when I skip the check.",
    ...overrides,
  };
}

function expectStatus<T extends ExperimentResult["status"]>(result: ExperimentResult, status: T): Extract<ExperimentResult, { status: T }> {
  if (result.status !== status) throw new Error(`unexpected ${result.status}, expected ${status}`);
  return result as Extract<ExperimentResult, { status: T }>;
}
function expectExperiment(result: ExperimentResult) { return expectStatus(result, "experiment"); }
function expectList(result: ExperimentResult) { return expectStatus(result, "list"); }
function expectComparison(result: ExperimentResult) { return expectStatus(result, "comparison"); }
function expectExport(result: ExperimentResult) { return expectStatus(result, "export"); }
function filters(overrides: Partial<ExperimentFilters> = {}): ExperimentFilters {
  return { ...EMPTY_EXPERIMENT_FILTERS, ...overrides };
}

async function createCompleted(host: Host, plan: PracticePlan, revision: number, experimentId: string,
  begin: Record<string, unknown>, complete: Record<string, unknown> = {}) {
  const begun = expectExperiment(host.call(beginRequest(plan, revision, experimentId, begin)));
  const attempt = begun.experiment.attempts[0]!;
  assert.equal(attempt.status, "pending");
  const completed = expectExperiment(host.call(completeRequest(plan, begun.revision, experimentId, attempt.id, complete)));
  return { ...completed, attemptId: attempt.id };
}

test("experiments persist pre-feedback confidence before evidence, remain atomic/versioned and read/export offline", async (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const originalPlan = fs.readFileSync(host.planFile(plan.id), "utf8");
  assert.deepEqual(host.call({ kind: "list", planId: plan.id }), { status: "list", revision: 0, experiments: [] });
  assert.equal(fs.existsSync(host.experimentFile(plan.id)), false);
  assert.equal(fs.existsSync(path.join(host.dataDirectory, "experiments")), false);

  const created = expectExperiment(host.call(createRequest(plan, 0, "Does retrieval reduce missed steps?")));
  assert.equal(created.revision, 1);
  assert.equal(created.experiment.question, "Does retrieval reduce missed steps?");
  assert.deepEqual(created.experiment.attempts, []);
  const experimentId = created.experiment.id;
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), rawFixture);

  const begun = expectExperiment(host.call(beginRequest(plan, 1, experimentId)));
  assert.equal(begun.revision, 2);
  const pending = begun.experiment.attempts[0]!;
  assert.equal(pending.status, "pending");
  assert.equal(pending.phase, "before");
  assert.equal(pending.method, "retrieval");
  assert.equal(pending.confidenceBefore, 70);
  assert.equal(pending.planRevision, plan.revision);
  assert.deepEqual(pending.taskContext, { objective: plan.objective, evidenceRequirements: plan.evidence });
  const pendingFile = JSON.parse(fs.readFileSync(host.experimentFile(plan.id), "utf8"));
  assert.equal(pendingFile.schemaVersion, EXPERIMENT_SCHEMA_VERSION);
  assert.equal(pendingFile.planId, plan.id);
  assert.equal(pendingFile.pathId, plan.pathId);
  assert.equal(pendingFile.nodeId, plan.nodeId);
  assert.equal(pendingFile.unitTitle, plan.unitTitle);
  assert.equal(pendingFile.revision, 2);
  assert.equal(pendingFile.experiments[0].attempts[0].status, "pending");
  assert.equal(pendingFile.experiments[0].attempts[0].confidenceBefore, 70);
  assert.deepEqual(pendingFile.experiments[0].attempts[0].taskContext,
    { objective: plan.objective, evidenceRequirements: plan.evidence });
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8").match(/performanceEvidence|errorCategories|feedback|reflection/g), null,
    "a pending attempt stores confidence and task context only, before any performance evidence or feedback");
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), rawFixture);
  assert.equal(fs.readFileSync(host.planFile(plan.id), "utf8"), originalPlan);
  assert.equal(expectList(host.call({ kind: "list", planId: plan.id })).experiments[0]?.pending, 1);

  assert.equal(host.call(beginRequest(plan, 2, experimentId, { phase: "after", method: "drill", confidence: 90 })).status, "conflict",
    "only one pending attempt is allowed per experiment");

  const completed = expectExperiment(host.call(completeRequest(plan, 2, experimentId, pending.id)));
  assert.equal(completed.revision, 3);
  const record = completed.experiment.attempts[0] as CompletedExperimentAttempt;
  assert.equal(record.status, "completed");
  assert.equal(record.id, pending.id);
  assert.equal(record.phase, "before");
  assert.equal(record.method, "retrieval");
  assert.equal(record.confidenceBefore, 70, "completion preserves confidence captured at start");
  assert.equal(record.startedAt, pending.startedAt);
  assert.equal(record.planRevision, plan.revision);
  assert.deepEqual(record.taskContext, pending.taskContext);
  assert.ok(record.completedAt >= record.startedAt);
  assert.equal(record.performanceEvidence, "Checked six answers against the answer key; four matched.");
  assert.deepEqual(record.errorCategories, ["Step missed"]);
  assert.deepEqual(record.feedback.map(({ provenance }) => provenance), ["human", "environment", "audience", "ai"]);
  assert.equal(record.feedback[3]?.text, "Show the intermediate step.");
  assert.equal(record.reflection, "I still miss the same step when I skip the check.");
  assert.equal(fs.existsSync(path.join(host.dataDirectory, "experiments", "..", "sessions")), false);
  assert.equal(fs.readFileSync(host.planFile(plan.id), "utf8"), originalPlan);

  const beginAfter = expectExperiment(host.call(beginRequest(plan, 3, experimentId, { phase: "after", method: "drill", confidence: 90 })));
  const afterAttempt = beginAfter.experiment.attempts[0]!;
  const completeAfter = expectExperiment(host.call(completeRequest(plan, 4, experimentId, afterAttempt.id, {
    performanceEvidence: "Solved five new problems unaided.", errorCategories: [],
    feedback: [], reflection: "A different method seemed to help on new problems.",
  })));
  assert.equal(completeAfter.revision, 5);
  assert.deepEqual(completeAfter.experiment.attempts.map(({ status, phase }) => [status, phase]),
    [["completed", "after"], ["completed", "before"]]);
  assert.deepEqual((completeAfter.experiment.attempts[0] as CompletedExperimentAttempt).errorCategories, []);
  assert.deepEqual((completeAfter.experiment.attempts[0] as CompletedExperimentAttempt).feedback, []);

  const listed = expectList(host.call({ kind: "list", planId: plan.id }));
  assert.equal(listed.revision, 5);
  assert.deepEqual(listed.experiments[0], {
    id: experimentId, question: "Does retrieval reduce missed steps?", createdAt: created.experiment.createdAt,
    attempts: 2, completed: 2, pending: 0, before: 1, after: 1,
  });
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), {
    status: "experiment", revision: 5, experiment: completeAfter.experiment,
  });
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), rawFixture);
  const savedFile = fs.readFileSync(host.experimentFile(plan.id), "utf8");

  host.restart();
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), {
    status: "experiment", revision: 5, experiment: completeAfter.experiment,
  });
  assert.deepEqual(host.call({ kind: "list", planId: plan.id }), listed);

  // Offline: reads and export still work; new consequential writes require a current unit.
  fs.rmSync(host.providerData, { recursive: true, force: true });
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), {
    status: "experiment", revision: 5, experiment: completeAfter.experiment,
  });
  assert.equal(expectList(host.call({ kind: "list", planId: plan.id })).revision, 5);
  const offlineExport = expectExport(host.call({ kind: "export", planId: plan.id, experimentId }));
  assert.ok(offlineExport.content.includes("I still miss the same step"));
  assert.equal(host.call(createRequest(plan, 5, "Another test")).status, "provider_unavailable");
  assert.equal(host.call(beginRequest(plan, 5, experimentId)).status, "provider_unavailable");
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), savedFile);
  assert.equal(fs.readFileSync(host.planFile(plan.id), "utf8"), originalPlan);
});

test("validates request shapes, confidence stops, counts, feedback provenance and size limits without writing", (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const experimentId = expectExperiment(host.call(createRequest(plan, 0, "Question"))).experiment.id;
  const begun = expectExperiment(host.call(beginRequest(plan, 1, experimentId)));
  const attemptId = begun.experiment.attempts[0]!.id;
  const beforeBytes = fs.readFileSync(host.experimentFile(plan.id), "utf8");

  assert.deepEqual(CONFIDENCE_STOPS, [0, 30, 50, 70, 90, 100]);
  assert.deepEqual(parseErrorCategoryList(" Sign error, step missed , "), ["Sign error", "step missed"]);
  assert.equal(parseErrorCategoryList("Sign error, sign error"), null);
  assert.deepEqual(parseErrorCategoryList(""), []);
  assert.equal(parseErrorCategoryList(Array.from({ length: 7 }, (_, index) => `c${index}`).join(",")), null);
  assert.equal(parseErrorCategoryList("a".repeat(81)), null);

  const goodComplete = completeRequest(plan, 2, experimentId, attemptId);
  const goodBegin = beginRequest(plan, 2, experimentId);
  const clientTaskContext = { objective: "Client supplied", evidenceRequirements: "Client supplied" };
  const completeWithoutIndependentEvidence = { ...goodComplete } as Record<string, unknown>;
  delete completeWithoutIndependentEvidence.independentEvidence;
  const goodIndependentEvidence = { provenance: "human", attribution: "Peer observer", observation: "Four of six matched." };
  const invalid: unknown[] = [
    null, [], {}, { ...goodBegin, unknown: true },
    { ...createRequest(plan, 2, "Q"), planId: "../outside" },
    { ...createRequest(plan, 2, "Q"), planRevision: 0 },
    { ...createRequest(plan, 2, "Q"), revision: -1 },
    { ...createRequest(plan, 2, "Q"), revision: 1.5 },
    { ...createRequest(plan, 2, " ") }, { ...createRequest(plan, 2, " Q") },
    { ...createRequest(plan, 2, "Q\nsecond line") },
    { ...createRequest(plan, 2, "q".repeat(301)) },
    { ...goodBegin, phase: "during" }, { ...goodBegin, method: "reading" },
    { ...goodBegin, phase: ["before"] }, { ...goodBegin, method: ["retrieval"] },
    { ...goodBegin, confidence: 40 }, { ...goodBegin, confidence: "50" },
    { ...goodBegin, experimentId: "not-a-uuid" },
    { ...goodBegin, taskContext: clientTaskContext },
    { ...goodBegin, independentEvidence: goodIndependentEvidence }, { ...goodBegin, independentEvidence: null },
    { ...goodBegin, performanceEvidence: "not allowed before confidence capture" },
    { ...goodBegin, known: true },
    { ...goodComplete, confidenceBefore: 50 }, { ...goodComplete, phase: "after" },
    { ...goodComplete, method: "drill" }, { ...goodComplete, planRevision: 0 },
    { ...goodComplete, taskContext: clientTaskContext }, { ...goodComplete, taskContext: null },
    completeWithoutIndependentEvidence, { ...goodComplete, independentEvidence: undefined },
    { ...goodComplete, independentEvidence: "human" }, { ...goodComplete, independentEvidence: [] },
    { ...goodComplete, independentEvidence: { provenance: "ai", attribution: "AI note", observation: "Good." } },
    { ...goodComplete, independentEvidence: { provenance: "self", attribution: "Me", observation: "Good." } },
    { ...goodComplete, independentEvidence: { provenance: ["human"], attribution: "Peer", observation: "Good." } },
    { ...goodComplete, independentEvidence: { ...goodIndependentEvidence, extra: "no" } },
    { ...goodComplete, independentEvidence: { ...goodIndependentEvidence, attribution: " " } },
    { ...goodComplete, independentEvidence: { ...goodIndependentEvidence, observation: "  Peer said four matched" } },
    { ...goodComplete, independentEvidence: { ...goodIndependentEvidence, attribution: "line\nbreak" } },
    { ...goodComplete, independentEvidence: { ...goodIndependentEvidence, attribution: "x".repeat(121) } },
    { ...goodComplete, independentEvidence: { ...goodIndependentEvidence, observation: "" } },
    { ...goodComplete, independentEvidence: { ...goodIndependentEvidence, observation: "x".repeat(1201) } },
    { ...goodComplete, revision: -1 }, { ...goodComplete, attemptId: "not-a-uuid" },
    { ...goodComplete, performanceEvidence: "  " }, { ...goodComplete, performanceEvidence: " x" },
    { ...goodComplete, performanceEvidence: "x".repeat(1201) },
    { ...goodComplete, reflection: "" }, { ...goodComplete, reflection: "x".repeat(1001) },
    { ...goodComplete, errorCategories: ["a, b"] },
    { ...goodComplete, errorCategories: ["a", "b", "c", "d", "e", "f", "g"] },
    { ...goodComplete, errorCategories: ["Sign", "sign"] },
    { ...goodComplete, errorCategories: ["x".repeat(81)] },
    { ...goodComplete, errorCategories: ["line\nbreak"] },
    { ...goodComplete, feedback: [{ provenance: "self", attribution: "Me", text: "Fine" }] },
    { ...goodComplete, feedback: [{ provenance: ["human"], attribution: "Peer", text: "Fine" }] },
    { ...goodComplete, feedback: [{ provenance: "ai", attribution: " ", text: "Fine" }] },
    { ...goodComplete, feedback: [{ provenance: "human", attribution: "Peer", text: "" }] },
    { ...goodComplete, feedback: [
      { provenance: "human", attribution: "One", text: "First" },
      { provenance: "human", attribution: "Two", text: "Second" },
    ] },
    { ...goodComplete, feedback: [{ provenance: "human", attribution: "Peer", text: "x".repeat(801) }] },
    { kind: "discard", planId: plan.id, planRevision: plan.revision, revision: 2, experimentId },
    { kind: "get", planId: plan.id }, { kind: "export", planId: plan.id, experimentId: "nope" },
    { kind: "list", planId: "nope" },
    { kind: "compare", filters: { ...EMPTY_EXPERIMENT_FILTERS, method: "unknown" } },
    { kind: "compare", filters: { ...EMPTY_EXPERIMENT_FILTERS, provenance: "self" } },
    { kind: "compare", filters: { method: null, provenance: null, unit: { pathId: "../x", nodeId: unit.nodeId } } },
    { kind: "compare", filters: { ...EMPTY_EXPERIMENT_FILTERS, extra: null } },
  ];
  for (const request of invalid) {
    assert.equal(readExperimentRequest(request), null, JSON.stringify(request)?.slice(0, 120));
    assert.deepEqual(host.call(request), { status: "invalid" });
  }
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), beforeBytes);

  // A zero confidence rating is valid, but only before any feedback/evidence exists.
  expectExperiment(host.call({
    kind: "discard", planId: plan.id, planRevision: plan.revision, revision: 2, experimentId, attemptId,
  }));
  const zero = expectExperiment(host.call(beginRequest(plan, 3, experimentId, { confidence: 0 })));
  assert.ok(zero);
});

test("enforces experiment and attempt limits and keeps saved history readable", async (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  let revision = 0;
  const experimentIds: string[] = [];
  for (let index = 0; index < MAX_EXPERIMENTS_PER_PLAN; index += 1) {
    const created = expectExperiment(host.call(createRequest(plan, revision, `Experiment ${index + 1}`)));
    experimentIds.push(created.experiment.id);
    revision = created.revision;
  }
  assert.deepEqual(host.call(createRequest(plan, revision, "Too many")), { status: "limit" });
  assert.equal(expectList(host.call({ kind: "list", planId: plan.id })).experiments.length, MAX_EXPERIMENTS_PER_PLAN);
  assert.equal(expectList(host.call({ kind: "list", planId: plan.id })).revision, revision);

  const first = experimentIds[0]!;
  for (let index = 0; index < 20; index += 1) {
    const begin = expectExperiment(host.call(beginRequest(plan, revision, first, { phase: index % 2 ? "after" : "before", method: "drill" })));
    revision = begin.revision;
    const pending = begin.experiment.attempts[0]!;
    const complete = expectExperiment(host.call(completeRequest(plan, revision, first, pending.id, {
      performanceEvidence: `Attempt ${index + 1}`, errorCategories: [], feedback: [], reflection: "Kept going.",
    })));
    revision = complete.revision;
  }
  assert.deepEqual(host.call(beginRequest(plan, revision, first)), { status: "limit" });
  assert.equal(expectList(host.call({ kind: "list", planId: plan.id })).revision, revision);
  const saved = expectExperiment(host.call({ kind: "get", planId: plan.id, experimentId: first }));
  assert.equal(saved.experiment.attempts.length, 20);
  const firstSummary = expectList(host.call({ kind: "list", planId: plan.id })).experiments.find(({ id }) => id === first);
  assert.equal(firstSummary?.completed, 20);
  assert.equal(firstSummary?.pending, 0);

  // Twenty more on a second experiment reach the per-plan attempt cap of 40.
  const second = experimentIds[1]!;
  await sleep(1);
  for (let index = 0; index < 20; index += 1) {
    const begin = expectExperiment(host.call(beginRequest(plan, revision, second, { method: "other" })));
    revision = begin.revision;
    const pending = begin.experiment.attempts[0]!;
    const complete = expectExperiment(host.call(completeRequest(plan, revision, second, pending.id, {
      performanceEvidence: `Second attempt ${index + 1}`, errorCategories: [], feedback: [], reflection: "Second method.",
    })));
    revision = complete.revision;
  }
  assert.deepEqual(host.call(beginRequest(plan, revision, experimentIds[2]!)), { status: "limit" });
});

test("rejects corrupt, newer and tampered experiment journals without rewriting them; plan failures map cleanly", (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const created = expectExperiment(host.call(createRequest(plan, 0, "Tamper check")));
  const experimentId = created.experiment.id;
  const begun = expectExperiment(host.call(beginRequest(plan, 1, experimentId)));
  const attemptId = begun.experiment.attempts[0]!.id;
  const original = fs.readFileSync(host.experimentFile(plan.id), "utf8");

  fs.writeFileSync(host.experimentFile(plan.id), "{");
  assert.deepEqual(host.call({ kind: "list", planId: plan.id }), { status: "corrupt" });
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), { status: "corrupt" });
  assert.deepEqual(host.call({ kind: "export", planId: plan.id, experimentId }), { status: "corrupt" });
  assert.deepEqual(host.call(completeRequest(plan, 2, experimentId, attemptId)), { status: "corrupt" });
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), "{");

  const newer = JSON.stringify({ schemaVersion: EXPERIMENT_SCHEMA_VERSION + 1 });
  fs.writeFileSync(host.experimentFile(plan.id), newer);
  assert.deepEqual(host.call({ kind: "list", planId: plan.id }), { status: "incompatible" });
  assert.deepEqual(host.call({ kind: "export", planId: plan.id, experimentId }), { status: "incompatible" });
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), newer);

  const tampered = JSON.parse(original);
  tampered.experiments[0].attempts[0].confidenceBefore = 40;
  const tamperedText = JSON.stringify(tampered);
  fs.writeFileSync(host.experimentFile(plan.id), tamperedText);
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), { status: "corrupt" });
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), tamperedText);

  const tamperedSnapshots: (() => void)[] = [
    () => {
      const record = JSON.parse(original);
      record.experiments[0].attempts[0].taskContext.objective = "x".repeat(PLAN_LIMITS.objective + 1);
      fs.writeFileSync(host.experimentFile(plan.id), JSON.stringify(record));
    },
    () => {
      const record = JSON.parse(original);
      record.experiments[0].attempts[0].taskContext.evidenceRequirements = "x".repeat(PLAN_LIMITS.evidence + 1);
      fs.writeFileSync(host.experimentFile(plan.id), JSON.stringify(record));
    },
    () => {
      const record = JSON.parse(original);
      record.experiments[0].attempts[0].taskContext.extra = "not allowed";
      fs.writeFileSync(host.experimentFile(plan.id), JSON.stringify(record));
    },
    () => {
      const record = JSON.parse(original);
      delete record.experiments[0].attempts[0].taskContext;
      fs.writeFileSync(host.experimentFile(plan.id), JSON.stringify(record));
    },
    () => {
      const record = JSON.parse(original);
      record.schemaVersion = LEGACY_EXPERIMENT_SCHEMA_VERSION;
      fs.writeFileSync(host.experimentFile(plan.id), JSON.stringify(record));
    },
    () => {
      const record = JSON.parse(original);
      record.experiments[0].attempts[0].independentEvidence = null;
      fs.writeFileSync(host.experimentFile(plan.id), JSON.stringify(record));
    },
  ];
  for (const makeTampered of tamperedSnapshots) {
    makeTampered();
    const beforeRead = fs.readFileSync(host.experimentFile(plan.id), "utf8");
    assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), { status: "corrupt" },
      "invalid or oversize task snapshots are rejected as corrupt");
    assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), beforeRead);
  }

  const mismatched = JSON.parse(original);
  mismatched.pathId = "other-path";
  fs.writeFileSync(host.experimentFile(plan.id), JSON.stringify(mismatched));
  assert.deepEqual(host.call({ kind: "list", planId: plan.id }), { status: "stale" });
  assert.deepEqual(host.call(createRequest(plan, mismatched.revision, "Old unit")), { status: "stale" });
  fs.writeFileSync(host.experimentFile(plan.id), original);

  const planFile = host.planFile(plan.id);
  const originalPlan = fs.readFileSync(planFile, "utf8");
  fs.writeFileSync(planFile, "{");
  assert.deepEqual(host.call({ kind: "list", planId: plan.id }), { status: "corrupt" });
  assert.deepEqual(host.call({ kind: "export", planId: plan.id, experimentId }), { status: "corrupt" });
  assert.equal(fs.readFileSync(planFile, "utf8"), "{");
  fs.writeFileSync(planFile, JSON.stringify({ schemaVersion: 2 }));
  assert.deepEqual(host.call({ kind: "list", planId: plan.id }), { status: "incompatible" });
  fs.writeFileSync(planFile, originalPlan);

  assert.deepEqual(host.call({ kind: "get", planId: "00000000-0000-4000-8000-000000000000", experimentId }), { status: "not_found" });
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId: "00000000-0000-4000-8000-000000000000" }), { status: "not_found" });
});

test("rechecks plan revision and current unit before writes; supports explicit discard with revision conflicts", (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const created = expectExperiment(host.call(createRequest(plan, 0, "Revalidation")));
  const experimentId = created.experiment.id;
  const file = host.experimentFile(plan.id);
  const afterCreate = fs.readFileSync(file, "utf8");

  // Stale or wrong revisions never write.
  assert.deepEqual(host.call(beginRequest(plan, 0, experimentId)), { status: "conflict" });
  assert.deepEqual(host.call(beginRequest(plan, 1, experimentId, { planRevision: 2 })), { status: "conflict" });
  assert.equal(fs.readFileSync(file, "utf8"), afterCreate);

  const begun = expectExperiment(host.call(beginRequest(plan, 1, experimentId)));
  const pendingId = begun.experiment.attempts[0]!.id;
  const afterBegin = fs.readFileSync(file, "utf8");
  const externalEvidence = { provenance: "environment", attribution: "Synthetic runner", observation: "Four of six matched." };
  assert.deepEqual(host.call(completeRequest(plan, 1, experimentId, pendingId, { independentEvidence: externalEvidence })), { status: "conflict" });
  assert.deepEqual(host.call(completeRequest(plan, 2, experimentId, pendingId, { planRevision: 2, independentEvidence: externalEvidence })), { status: "conflict" });
  assert.equal(fs.readFileSync(file, "utf8"), afterBegin);

  // Learning Path deletion or unavailability blocks new writes but preserves the journal.
  host.removeNode();
  assert.deepEqual(host.call(completeRequest(plan, 2, experimentId, pendingId, { independentEvidence: externalEvidence })), { status: "stale" });
  assert.deepEqual(host.call({ kind: "discard", planId: plan.id, planRevision: plan.revision, revision: 2, experimentId, attemptId: pendingId }), { status: "stale" });
  assert.equal(fs.readFileSync(file, "utf8"), afterBegin);
  host.restorePath();
  fs.rmSync(host.recordPath);
  assert.deepEqual(host.call(completeRequest(plan, 2, experimentId, pendingId)), { status: "stale" });
  assert.equal(fs.readFileSync(file, "utf8"), afterBegin);
  host.restorePath();
  fs.writeFileSync(host.recordPath, "{");
  assert.deepEqual(host.call(completeRequest(plan, 2, experimentId, pendingId)), { status: "provider_unavailable" });
  assert.equal(fs.readFileSync(file, "utf8"), afterBegin);
  host.restorePath();

  // Plan editing changes the expected plan revision.
  const updatedPlan = host.planCall({ kind: "update", id: plan.id, revision: plan.revision, fields: { ...fields, reflection: "Edited" } });
  assert.equal(updatedPlan.status, "plan");
  if (updatedPlan.status !== "plan") return;
  assert.deepEqual(host.call(completeRequest(plan, 2, experimentId, pendingId)), { status: "conflict" });

  const discarded = expectExperiment(host.call({
    kind: "discard", planId: plan.id, planRevision: updatedPlan.plan.revision, revision: 2, experimentId, attemptId: pendingId,
  }));
  assert.equal(discarded.revision, 3);
  assert.deepEqual(discarded.experiment.attempts, []);
  assert.deepEqual(host.call({
    kind: "discard", planId: plan.id, planRevision: updatedPlan.plan.revision, revision: 2, experimentId, attemptId: pendingId,
  }), { status: "conflict" });

  const second = expectExperiment(host.call(beginRequest(updatedPlan.plan, 3, experimentId, { phase: "after", method: "drill", confidence: 90 })));
  const secondAttempt = second.experiment.attempts[0]!;
  const completed = expectExperiment(host.call(completeRequest(updatedPlan.plan, 4, experimentId, secondAttempt.id, {
    performanceEvidence: "One checked attempt.", errorCategories: [], feedback: [], reflection: "ok",
  })));
  assert.equal(completed.revision, 5);
  assert.deepEqual(host.call({
    kind: "discard", planId: plan.id, planRevision: updatedPlan.plan.revision, revision: 5, experimentId, attemptId: secondAttempt.id,
  }), { status: "conflict" });
  assert.deepEqual(host.call(completeRequest(updatedPlan.plan, 5, experimentId, secondAttempt.id)), { status: "conflict" });
  assert.equal(expectList(host.call({ kind: "list", planId: plan.id })).revision, 5);
});

test("comparison slices completed attempts by unit, method and provenance with transparent counts only", async (t) => {
  const host = setup(t);
  const plan1 = host.createPlan(unit, { method: "retrieval" });
  const plan2 = host.createPlan(unit2, { method: "drill" });
  const exp1 = expectExperiment(host.call(createRequest(plan1, 0, "Does retrieval reduce missed steps?")));
  await sleep();
  const before1 = await createCompleted(host, plan1, 1, exp1.experiment.id, {
    phase: "before", method: "retrieval", confidence: 50,
  }, {
    performanceEvidence: "Baseline checked set.", errorCategories: ["Step missed"],
    feedback: [{ provenance: "human", attribution: "Peer", text: "Check the second line." }],
    reflection: "Baseline reflection.",
  });
  await sleep();
  const after1 = await createCompleted(host, plan1, before1.revision, exp1.experiment.id, {
    phase: "after", method: "drill", confidence: 90,
  }, {
    performanceEvidence: "Follow-up checked set.", errorCategories: ["step missed", "Sign error"],
    feedback: [
      { provenance: "ai", attribution: "AI note", text: "Try a simpler layout." },
      { provenance: "environment", attribution: "Answer key", text: "One mismatch." },
    ],
    reflection: "After reflection.",
  });
  const exp2 = expectExperiment(host.call(createRequest(plan2, 0, "Does direct practice help?")));
  await sleep();
  const before2 = await createCompleted(host, plan2, 1, exp2.experiment.id, {
    phase: "before", method: "retrieval", confidence: 30,
  }, {
    performanceEvidence: "Second unit baseline.", errorCategories: ["Step missed"],
    feedback: [{ provenance: "audience", attribution: "New learner", text: "Needed an example." }],
    reflection: "Second baseline reflection.",
  });
  await sleep();
  const after2 = await createCompleted(host, plan2, before2.revision, exp2.experiment.id, {
    phase: "after", method: "other", confidence: 70,
  }, {
    performanceEvidence: "Second unit follow-up.", errorCategories: [], feedback: [], reflection: "Second after reflection.",
  });
  // A pending attempt must not enter completed-attempt comparisons.
  const pendingExp = expectExperiment(host.call(createRequest(plan1, after1.revision, "Pending excluded?")));
  const pendingBegin = expectExperiment(host.call(beginRequest(plan1, pendingExp.revision, pendingExp.experiment.id, {
    phase: "after", method: "retrieval", confidence: 100,
  })));
  assert.equal(pendingBegin.experiment.attempts[0]?.status, "pending");
  const plan2Latest = after2.revision;
  assert.ok(plan2Latest > 0);

  const all = expectComparison(host.call({ kind: "compare", filters: filters() }));
  assert.equal(all.truncated, false);
  assert.equal(all.categoriesTruncated, false);
  assert.deepEqual(all.issues, { corrupt: 0, incompatible: 0, unavailable: 0, stale: 0 });
  assert.equal(all.comparison.experimentCount, 2);
  assert.equal(all.comparison.attemptCount, 4);
  assert.deepEqual(all.comparison.phases, { before: 2, after: 2 });
  assert.deepEqual(all.comparison.errorCategories, [
    { category: "step missed", before: 2, after: 1 },
    { category: "sign error", before: 0, after: 1 },
  ]);
  assert.deepEqual(all.comparison.confidence.before.counts, [
    { value: 0, attempts: 0 }, { value: 30, attempts: 1 }, { value: 50, attempts: 1 },
    { value: 70, attempts: 0 }, { value: 90, attempts: 0 }, { value: 100, attempts: 0 },
  ]);
  assert.equal(all.comparison.confidence.before.latest?.value, 30, "latest before rating belongs to the later-started before attempt");
  assert.equal(all.comparison.confidence.after.latest?.value, 70);
  assert.deepEqual(all.comparison.confidence.after.counts, [
    { value: 0, attempts: 0 }, { value: 30, attempts: 0 }, { value: 50, attempts: 0 },
    { value: 70, attempts: 1 }, { value: 90, attempts: 1 }, { value: 100, attempts: 0 },
  ]);
  assert.equal(all.comparison.feedback.attemptsWithFeedback, 3);
  assert.deepEqual(all.comparison.feedback.counts, { ai: 1, environment: 1, human: 1, audience: 1 });
  assert.deepEqual(all.comparison.independentEvidence, {
    before: { recorded: 0, notRecorded: 2 }, after: { recorded: 0, notRecorded: 2 }, items: [], itemsTruncated: false,
  });
  assert.deepEqual(all.facets.methods, [
    { method: "retrieval", attemptCount: 2 }, { method: "drill", attemptCount: 1 }, { method: "other", attemptCount: 1 },
  ]);
  assert.deepEqual(all.facets.provenances, [
    { provenance: "ai", attemptCount: 1 }, { provenance: "human", attemptCount: 1 },
    { provenance: "environment", attemptCount: 1 }, { provenance: "audience", attemptCount: 1 },
  ]);
  assert.deepEqual(all.facets.units, [
    { pathId: unit.pathId, nodeId: unit2.nodeId, unitTitle: plan2.unitTitle, attemptCount: 2 },
    { pathId: unit.pathId, nodeId: unit.nodeId, unitTitle: plan1.unitTitle, attemptCount: 2 },
  ].sort((left, right) => left.unitTitle.localeCompare(right.unitTitle)));

  const byUnit = expectComparison(host.call({
    kind: "compare", filters: filters({ unit: { pathId: unit.pathId, nodeId: unit.nodeId } }),
  }));
  assert.equal(byUnit.comparison.experimentCount, 1);
  assert.equal(byUnit.comparison.attemptCount, 2);
  assert.deepEqual(byUnit.comparison.phases, { before: 1, after: 1 });
  assert.deepEqual(byUnit.facets, all.facets, "facets describe all scanned records, not the current filter");
  assert.deepEqual(byUnit.comparison.errorCategories, [
    { category: "step missed", before: 1, after: 1 }, { category: "sign error", before: 0, after: 1 },
  ]);

  const byMethod = expectComparison(host.call({ kind: "compare", filters: filters({ method: "drill" }) }));
  assert.equal(byMethod.comparison.experimentCount, 1);
  assert.equal(byMethod.comparison.attemptCount, 1);
  assert.deepEqual(byMethod.comparison.phases, { before: 0, after: 1 });
  assert.equal(byMethod.comparison.confidence.after.latest?.value, 90);
  assert.deepEqual(byMethod.comparison.feedback.counts, { ai: 1, environment: 1, human: 0, audience: 0 });

  const byProvenance = expectComparison(host.call({ kind: "compare", filters: filters({ provenance: "ai" }) }));
  assert.equal(byProvenance.comparison.attemptCount, 1);
  assert.equal(byProvenance.comparison.experimentCount, 1);
  assert.equal(byProvenance.comparison.phases.after, 1);
  assert.deepEqual(byProvenance.comparison.feedback.counts, { ai: 1, environment: 1, human: 0, audience: 0 });
  assert.equal(byProvenance.comparison.feedback.attemptsWithFeedback, 1);

  const combined = expectComparison(host.call({
    kind: "compare", filters: filters({ method: "other", provenance: "human" }),
  }));
  assert.equal(combined.comparison.attemptCount, 0);
  assert.equal(combined.comparison.experimentCount, 0);
  assert.deepEqual(combined.comparison.errorCategories, []);
  assert.equal(combined.comparison.confidence.before.latest, null);
  assert.equal(combined.comparison.confidence.after.latest, null);
  assert.equal(combined.comparison.feedback.attemptsWithFeedback, 0);
  assert.deepEqual(combined.comparison.feedback.counts, { ai: 0, environment: 0, human: 0, audience: 0 });

  // Export one experiment deterministically, including its complete record but not other plans.
  const saved = expectExperiment(host.call({ kind: "get", planId: plan1.id, experimentId: exp1.experiment.id }));
  const exported = expectExport(host.call({ kind: "export", planId: plan1.id, experimentId: exp1.experiment.id }));
  assert.equal(exported.filename, `ultrathinking-experiment-${exp1.experiment.id}.json`);
  assert.equal(exported.mediaType, "application/json");
  assert.equal(exported.bytes, Buffer.byteLength(exported.content, "utf8"));
  assert.ok(exported.bytes <= MAX_EXPERIMENT_EXPORT_BYTES);
  const data = JSON.parse(exported.content);
  assert.equal(data.format, "ultrathinking.experiment-export");
  assert.equal(data.formatVersion, 3);
  assert.equal(EXPERIMENT_EXPORT_VERSION, 3);
  assert.equal(EXPERIMENT_SCHEMA_VERSION, 3);
  assert.deepEqual(data.source, {
    plugin: "learnharness-ultrathinking", recordSchemaVersion: 3,
    planId: plan1.id, pathId: unit.pathId, nodeId: unit.nodeId, unitTitle: plan1.unitTitle,
  });
  assert.deepEqual(data.experiment, saved.experiment);
  assert.equal(data.comparison.experimentCount, 1);
  assert.equal(data.comparison.attemptCount, 2);
  assert.deepEqual(data.comparison.phases, { before: 1, after: 1 });
  assert.deepEqual(data.comparison.errorCategories, [
    { category: "step missed", before: 1, after: 1 }, { category: "sign error", before: 0, after: 1 },
  ]);
  assert.deepEqual(data.comparison.feedback.counts, { ai: 1, environment: 1, human: 1, audience: 0 });
  assert.deepEqual(data.comparison.independentEvidence, {
    before: { recorded: 0, notRecorded: 1 }, after: { recorded: 0, notRecorded: 1 }, items: [], itemsTruncated: false,
  });
  assert.equal(expectExport(host.call({ kind: "export", planId: plan1.id, experimentId: exp1.experiment.id })).content, exported.content);
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), rawFixture);

  host.restart();
  fs.rmSync(host.providerData, { recursive: true, force: true });
  assert.equal(expectExport(host.call({ kind: "export", planId: plan1.id, experimentId: exp1.experiment.id })).content, exported.content);
  assert.equal(expectComparison(host.call({ kind: "compare", filters: filters() })).comparison.attemptCount, 4);
});

test("comparison bounds the error-category table and reports truncation", async (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const experimentId = expectExperiment(host.call(createRequest(plan, 0, "Many categories"))).experiment.id;
  let revision = 1;
  for (let index = 0; index < 7; index += 1) {
    const begun = expectExperiment(host.call(beginRequest(plan, revision, experimentId, { phase: "before" })));
    revision = begun.revision;
    const attemptId = begun.experiment.attempts[0]!.id;
    const categories = Array.from({ length: 6 }, (_, position) => `category ${String.fromCharCode(65 + index)}${position}`);
    const completed = expectExperiment(host.call(completeRequest(plan, revision, experimentId, attemptId, {
      performanceEvidence: `Attempt ${index + 1}`, errorCategories: categories, feedback: [], reflection: "More categories.",
    })));
    revision = completed.revision;
  }
  const result = expectComparison(host.call({ kind: "compare", filters: filters() }));
  assert.equal(result.comparison.attemptCount, 7);
  assert.equal(result.comparison.errorCategories.length, 40);
  assert.equal(result.categoriesTruncated, true);
  assert.equal(result.comparison.errorCategories.every(({ before, after }) => before + after === 1), true);
});

test("comparison reports corrupt, newer and stale journals and bounds the plan scan", async (t) => {
  const host = setup(t);
  const good = host.createPlan();
  const corrupt = host.createPlan();
  const newer = host.createPlan();
  const stale = host.createPlan();
  const createdGood = expectExperiment(host.call(createRequest(good, 0, "Good experiment")));
  await createCompleted(host, good, 1, createdGood.experiment.id, {}, {
    performanceEvidence: "Good attempt", errorCategories: [], feedback: [], reflection: "Good reflection",
  });
  fs.mkdirSync(path.dirname(host.experimentFile(corrupt.id)), { recursive: true });
  fs.writeFileSync(host.experimentFile(corrupt.id), "{");
  fs.writeFileSync(host.experimentFile(newer.id), JSON.stringify({ schemaVersion: EXPERIMENT_SCHEMA_VERSION + 1 }));
  const createdStale = expectExperiment(host.call(createRequest(stale, 0, "Stale experiment")));
  const staleRecord = JSON.parse(fs.readFileSync(host.experimentFile(stale.id), "utf8"));
  staleRecord.pathId = "other-path";
  fs.writeFileSync(host.experimentFile(stale.id), JSON.stringify(staleRecord));
  assert.ok(createdStale.experiment.id);

  const result = expectComparison(host.call({ kind: "compare", filters: filters() }));
  assert.equal(result.comparison.attemptCount, 1);
  assert.deepEqual(result.issues, { corrupt: 1, incompatible: 1, unavailable: 0, stale: 1 });
  const corruptBytes = fs.readFileSync(host.experimentFile(corrupt.id), "utf8");
  const newerBytes = fs.readFileSync(host.experimentFile(newer.id), "utf8");
  assert.equal(corruptBytes, "{");
  assert.equal(JSON.parse(newerBytes).schemaVersion, EXPERIMENT_SCHEMA_VERSION + 1);

  // More than the bounded scan limit yields truncation rather than reading every plan.
  for (let index = 0; index < 25; index += 1) host.createPlan();
  const bounded = expectComparison(host.call({ kind: "compare", filters: filters() }));
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.comparison.attemptCount <= 1);
});

test("attempt task snapshots survive plan edits, restart, offline reads and exports", (t) => {
  const host = setup(t);
  const planA = host.createPlan(unit, {
    objective: "Attempt task A: solve six recall items",
    evidence: "Check all six against answer key A",
  });
  const created = expectExperiment(host.call(createRequest(planA, 0, "Does the method help this task?")));
  const experimentId = created.experiment.id;
  const begunA = expectExperiment(host.call(beginRequest(planA, 1, experimentId)));
  const pendingA = begunA.experiment.attempts[0]!;
  assert.equal(pendingA.status, "pending");
  assert.deepEqual(pendingA.taskContext, {
    objective: "Attempt task A: solve six recall items",
    evidenceRequirements: "Check all six against answer key A",
  });

  // Plan B replaces the task while attempt A is still pending; its snapshot must stay A.
  const planBResult = host.planCall({ kind: "update", id: planA.id, revision: planA.revision, fields: {
    ...fields,
    objective: "Attempt task B: teach a new example",
    evidence: "Record what the new learner could do unaided",
  } });
  assert.equal(planBResult.status, "plan");
  if (planBResult.status !== "plan") return;
  const planB = planBResult.plan;
  const pendingAfterEdit = expectExperiment(host.call({ kind: "get", planId: planA.id, experimentId }));
  assert.deepEqual(pendingAfterEdit.experiment.attempts[0]!.taskContext, pendingA.taskContext);
  const completedA = expectExperiment(host.call(completeRequest(planB, begunA.revision, experimentId, pendingA.id, {
    performanceEvidence: "Attempt under task A: four of six matched.",
    errorCategories: ["Step missed"], feedback: [], reflection: "Completed after the plan changed.",
  })));
  const completedAAttempt = completedA.experiment.attempts[0] as CompletedExperimentAttempt;
  assert.equal(completedAAttempt.planRevision, planA.revision);
  assert.deepEqual(completedAAttempt.taskContext, pendingA.taskContext);

  // A new attempt under plan B captures B, separately from attempt A.
  const begunB = expectExperiment(host.call(beginRequest(planB, completedA.revision, experimentId, {
    phase: "after", method: "drill", confidence: 90,
  })));
  const pendingB = begunB.experiment.attempts[0]!;
  assert.equal(pendingB.status, "pending");
  assert.deepEqual(pendingB.taskContext, {
    objective: "Attempt task B: teach a new example",
    evidenceRequirements: "Record what the new learner could do unaided",
  });
  const completedB = expectExperiment(host.call(completeRequest(planB, begunB.revision, experimentId, pendingB.id, {
    performanceEvidence: "Attempt under task B: the new learner succeeded once.",
    errorCategories: [], feedback: [], reflection: "Task B observation.",
  })));

  // Editing the plan again after both attempts must not rewrite either snapshot.
  const planCResult = host.planCall({ kind: "update", id: planA.id, revision: planB.revision, fields: {
    ...fields, objective: "Attempt task C: unrelated follow-up", evidence: "Unrelated check C",
  } });
  assert.equal(planCResult.status, "plan");
  if (planCResult.status !== "plan") return;
  const planC = planCResult.plan;
  assert.equal(planC.revision, 3);
  const expectedExperiment = completedB.experiment;
  const expectedContexts = [
    { objective: "Attempt task B: teach a new example", evidenceRequirements: "Record what the new learner could do unaided" },
    { objective: "Attempt task A: solve six recall items", evidenceRequirements: "Check all six against answer key A" },
  ];

  host.restart();
  assert.deepEqual(host.call({ kind: "get", planId: planA.id, experimentId }), {
    status: "experiment", revision: completedB.revision, experiment: expectedExperiment,
  });
  fs.rmSync(host.providerData, { recursive: true, force: true });
  const exported = expectExport(host.call({ kind: "export", planId: planA.id, experimentId }));
  const data = JSON.parse(exported.content);
  assert.deepEqual(data.experiment, expectedExperiment);
  assert.deepEqual(data.experiment.attempts.map((attempt: CompletedExperimentAttempt) => attempt.taskContext), expectedContexts);
  assert.equal(exported.content.includes("Attempt task C"), false);
  assert.equal(exported.content.includes("Unrelated check C"), false);
  assert.equal(host.call(beginRequest(planC, completedB.revision, experimentId)).status, "provider_unavailable");
});

test("legacy v1 journals remain readable, explicit, and unbackfilled until an explicit write upgrades them", (t) => {
  const host = setup(t);
  const plan = host.createPlan(unit, {
    objective: "Legacy task objective before snapshots",
    evidence: "Legacy evidence requirement",
  });
  const created = expectExperiment(host.call(createRequest(plan, 0, "Legacy pending experiment")));
  const experimentId = created.experiment.id;
  const begun = expectExperiment(host.call(beginRequest(plan, 1, experimentId)));
  const legacyAttemptId = begun.experiment.attempts[0]!.id;
  const legacyFile = JSON.parse(fs.readFileSync(host.experimentFile(plan.id), "utf8"));
  legacyFile.schemaVersion = LEGACY_EXPERIMENT_SCHEMA_VERSION;
  delete legacyFile.experiments[0].attempts[0].taskContext;
  const legacyText = `${JSON.stringify(legacyFile, null, 2)}\n`;
  fs.writeFileSync(host.experimentFile(plan.id), legacyText);

  // Reading and exporting a legacy journal must not rewrite it or fill in plan context.
  assert.equal(expectList(host.call({ kind: "list", planId: plan.id })).revision, 2);
  const readPending = expectExperiment(host.call({ kind: "get", planId: plan.id, experimentId }));
  assert.equal((readPending.experiment.attempts[0] as PendingExperimentAttempt).taskContext, null);
  const exported = expectExport(host.call({ kind: "export", planId: plan.id, experimentId }));
  const exportedData = JSON.parse(exported.content);
  assert.equal(exportedData.formatVersion, 3);
  assert.equal(exportedData.source.recordSchemaVersion, 3);
  assert.equal(exportedData.experiment.attempts[0].taskContext, null);
  assert.equal("independentEvidence" in exportedData.experiment.attempts[0], false,
    "pending attempts do not have independent performance evidence");
  assert.equal(exported.content.includes("Legacy task objective before snapshots"), false);
  assert.equal(exported.content.includes("Legacy evidence requirement"), false);
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), legacyText);

  // Completing the old pending attempt keeps null instead of using the now-current plan.
  const updatedResult = host.planCall({ kind: "update", id: plan.id, revision: plan.revision, fields: {
    ...fields, objective: "Current task after plan edit", evidence: "Current evidence requirement",
  } });
  assert.equal(updatedResult.status, "plan");
  if (updatedResult.status !== "plan") return;
  const updatedPlan = updatedResult.plan;
  const completedLegacy = expectExperiment(host.call(completeRequest(updatedPlan, begun.revision, experimentId, legacyAttemptId, {
    performanceEvidence: "Legacy attempt completed.", errorCategories: [], feedback: [], reflection: "Legacy reflection.",
  })));
  const legacyCompleted = completedLegacy.experiment.attempts[0] as CompletedExperimentAttempt;
  assert.equal(legacyCompleted.taskContext, null);
  assert.equal(legacyCompleted.independentEvidence, null);
  const upgradedFile = JSON.parse(fs.readFileSync(host.experimentFile(plan.id), "utf8"));
  assert.equal(upgradedFile.schemaVersion, EXPERIMENT_SCHEMA_VERSION);
  assert.equal(upgradedFile.experiments[0].attempts[0].taskContext, null);
  assert.equal(upgradedFile.experiments[0].attempts[0].independentEvidence, null);

  // A newly begun attempt does capture the current plan context.
  const newBegin = expectExperiment(host.call(beginRequest(updatedPlan, completedLegacy.revision, experimentId, {
    phase: "after", method: "drill", confidence: 90,
  })));
  assert.deepEqual(newBegin.experiment.attempts[0]!.taskContext, {
    objective: "Current task after plan edit", evidenceRequirements: "Current evidence requirement",
  });
  assert.equal("independentEvidence" in newBegin.experiment.attempts[0]!, false);
  const newFile = JSON.parse(fs.readFileSync(host.experimentFile(plan.id), "utf8"));
  assert.equal(newFile.schemaVersion, EXPERIMENT_SCHEMA_VERSION);
  assert.equal(newFile.experiments[0].attempts[0].taskContext.objective, "Current task after plan edit");
  assert.equal(newFile.experiments[0].attempts[0].independentEvidence, undefined,
    "pending attempts do not accept or store independent evidence");
  assert.equal(newFile.experiments[0].attempts[1].taskContext, null);
  assert.equal(newFile.experiments[0].attempts[1].independentEvidence, null);

  host.restart();
  const afterRestart = expectExperiment(host.call({ kind: "get", planId: plan.id, experimentId }));
  assert.equal((afterRestart.experiment.attempts[0] as PendingExperimentAttempt).taskContext?.objective,
    "Current task after plan edit");
  assert.equal((afterRestart.experiment.attempts[1] as CompletedExperimentAttempt).taskContext, null);
});

test("independent external-source evidence compares with confidence and survives export/offline restart", async (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const created = expectExperiment(host.call(createRequest(plan, 0, "Does retrieval reduce missed steps?")));
  const experimentId = created.experiment.id;

  const begunBefore = expectExperiment(host.call(beginRequest(plan, created.revision, experimentId, {
    phase: "before", method: "retrieval", confidence: 50,
  })));
  const beforePending = begunBefore.experiment.attempts[0]!;
  assert.equal("independentEvidence" in beforePending, false,
    "starting an attempt stores confidence and task context before any independent evidence");
  const beforeExternal = { provenance: "environment", attribution: "Synthetic answer key", observation: "Four of six answers matched." };
  await sleep();
  const completedBefore = expectExperiment(host.call(completeRequest(plan, begunBefore.revision, experimentId, beforePending.id, {
    performanceEvidence: "I recalled four of six answers correctly.", errorCategories: ["Step missed"],
    independentEvidence: beforeExternal,
    feedback: [{ provenance: "ai", attribution: "AI helper", text: "Show the intermediate step." }],
    reflection: "I should check the intermediate step.",
  })));
  const beforeRecord = completedBefore.experiment.attempts[0] as CompletedExperimentAttempt;
  assert.equal(beforeRecord.confidenceBefore, 50);
  assert.deepEqual(beforeRecord.independentEvidence, beforeExternal);
  assert.equal(beforeRecord.performanceEvidence, "I recalled four of six answers correctly.");
  assert.equal(beforeRecord.feedback[0]?.text, "Show the intermediate step.");

  await sleep();
  const begunAfter = expectExperiment(host.call(beginRequest(plan, completedBefore.revision, experimentId, {
    phase: "after", method: "drill", confidence: 90,
  })));
  const afterPending = begunAfter.experiment.attempts[0]!;
  await sleep();
  const afterExternal = { provenance: "human", attribution: "Study partner", observation: "Solved five of six unaided." };
  const completedAfter = expectExperiment(host.call(completeRequest(plan, begunAfter.revision, experimentId, afterPending.id, {
    performanceEvidence: "I solved five new problems.", errorCategories: [], independentEvidence: afterExternal,
    feedback: [{ provenance: "human", attribution: "Study partner", text: "Clearer steps this time." }],
    reflection: "The method seemed to help.",
  })));

  await sleep();
  const begunAbsent = expectExperiment(host.call(beginRequest(plan, completedAfter.revision, experimentId, {
    phase: "after", method: "drill", confidence: 70,
  })));
  const absentPending = begunAbsent.experiment.attempts[0]!;
  await sleep();
  const completedAbsent = expectExperiment(host.call(completeRequest(plan, begunAbsent.revision, experimentId, absentPending.id, {
    performanceEvidence: "I tried another problem.", errorCategories: [], independentEvidence: null, feedback: [],
    reflection: "No external check yet.",
  })));
  const stored = completedAbsent.experiment;
  assert.deepEqual(stored.attempts.map((attempt) => attempt.status === "completed" ? attempt.independentEvidence : undefined),
    [null, afterExternal, beforeExternal]);

  const all = expectComparison(host.call({ kind: "compare", filters: filters() }));
  assert.equal(all.comparison.attemptCount, 3);
  assert.deepEqual(all.comparison.independentEvidence.before, { recorded: 1, notRecorded: 0 });
  assert.deepEqual(all.comparison.independentEvidence.after, { recorded: 1, notRecorded: 1 });
  assert.equal(all.comparison.independentEvidence.itemsTruncated, false);
  assert.deepEqual(all.comparison.independentEvidence.items.map(({ phase, method, confidenceBefore, provenance, attribution, observation }) =>
    ({ phase, method, confidenceBefore, provenance, attribution, observation })), [
    { phase: "after", method: "drill", confidenceBefore: 90, provenance: "human",
      attribution: "Study partner", observation: "Solved five of six unaided." },
    { phase: "before", method: "retrieval", confidenceBefore: 50, provenance: "environment",
      attribution: "Synthetic answer key", observation: "Four of six answers matched." },
  ]);
  const drill = expectComparison(host.call({ kind: "compare", filters: filters({ method: "drill" }) }));
  assert.equal(drill.comparison.attemptCount, 2);
  assert.deepEqual(drill.comparison.independentEvidence.before, { recorded: 0, notRecorded: 0 });
  assert.deepEqual(drill.comparison.independentEvidence.after, { recorded: 1, notRecorded: 1 });
  assert.equal(drill.comparison.independentEvidence.items.length, 1);
  assert.equal(drill.comparison.independentEvidence.items[0]?.provenance, "human");

  const savedBytes = fs.readFileSync(host.experimentFile(plan.id), "utf8");
  const persisted = JSON.parse(savedBytes);
  assert.equal(persisted.schemaVersion, 3);
  assert.deepEqual(persisted.experiments[0].attempts[1].independentEvidence, afterExternal);
  assert.equal(persisted.experiments[0].attempts[0].independentEvidence, null);
  host.restart();
  fs.rmSync(host.providerData, { recursive: true, force: true });
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), {
    status: "experiment", revision: completedAbsent.revision, experiment: stored,
  });
  const exported = expectExport(host.call({ kind: "export", planId: plan.id, experimentId }));
  const data = JSON.parse(exported.content);
  assert.equal(data.formatVersion, 3);
  assert.equal(data.source.recordSchemaVersion, 3);
  assert.deepEqual(data.experiment, stored);
  assert.deepEqual(data.experiment.attempts.map((attempt: CompletedExperimentAttempt) => attempt.independentEvidence),
    [null, afterExternal, beforeExternal]);
  assert.deepEqual(data.comparison.independentEvidence.before, { recorded: 1, notRecorded: 0 });
  assert.deepEqual(data.comparison.independentEvidence.after, { recorded: 1, notRecorded: 1 });
  assert.equal(data.comparison.independentEvidence.items.length, 2);
  assert.equal(data.comparison.independentEvidence.items[0].observation, "Solved five of six unaided.");
  assert.equal(host.call(beginRequest(plan, completedAbsent.revision, experimentId, {
    phase: "before", method: "drill", confidence: 30,
  })).status, "provider_unavailable");
  assert.equal(fs.readFileSync(host.experimentFile(plan.id), "utf8"), savedBytes);
});

test("rejects malformed independent evidence and mixed legacy keys without rewriting", (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const created = expectExperiment(host.call(createRequest(plan, 0, "Tamper independent evidence")));
  const experimentId = created.experiment.id;
  const begun = expectExperiment(host.call(beginRequest(plan, created.revision, experimentId)));
  const attemptId = begun.experiment.attempts[0]!.id;
  expectExperiment(host.call(completeRequest(plan, begun.revision, experimentId, attemptId, {
    performanceEvidence: "Learner report.", errorCategories: [],
    independentEvidence: { provenance: "human", attribution: "Peer observer", observation: "Four of six matched." },
    feedback: [], reflection: "Reflection.",
  })));
  const file = host.experimentFile(plan.id);
  const original = fs.readFileSync(file, "utf8");
  type TamperRecord = { schemaVersion: number; experiments: { attempts: Record<string, unknown>[] }[] };
  function writeTampered(mutator: (record: TamperRecord) => void): void {
    const record = JSON.parse(original) as TamperRecord;
    mutator(record);
    fs.writeFileSync(file, JSON.stringify(record));
  }
  const mutations: ((record: TamperRecord) => void)[] = [
    (record) => { delete record.experiments[0]!.attempts[0]!.independentEvidence; },
    (record) => {
      record.experiments[0]!.attempts[0]!.independentEvidence = { provenance: "ai", attribution: "AI note", observation: "Good." };
    },
    (record) => {
      record.experiments[0]!.attempts[0]!.independentEvidence = { provenance: "human", attribution: " ", observation: "Good." };
    },
    (record) => {
      record.experiments[0]!.attempts[0]!.independentEvidence = {
        provenance: "human", attribution: "Peer", observation: "x".repeat(1201),
      };
    },
    (record) => {
      record.experiments[0]!.attempts[0]!.independentEvidence = {
        provenance: "human", attribution: "Peer", observation: "Good.", extra: true,
      };
    },
    (record) => { record.schemaVersion = PREVIOUS_EXPERIMENT_SCHEMA_VERSION; },
  ];
  for (const mutate of mutations) {
    writeTampered(mutate);
    const malformedBytes = fs.readFileSync(file, "utf8");
    assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), { status: "corrupt" });
    assert.deepEqual(host.call({ kind: "export", planId: plan.id, experimentId }), { status: "corrupt" });
    assert.equal(fs.readFileSync(file, "utf8"), malformedBytes);
  }
});

test("legacy v2 journals expose independent evidence as null and upgrade only on an explicit write", async (t) => {
  const host = setup(t);
  const plan = host.createPlan();
  const created = expectExperiment(host.call(createRequest(plan, 0, "Legacy v2 independent evidence")));
  const experimentId = created.experiment.id;
  const begunFirst = expectExperiment(host.call(beginRequest(plan, created.revision, experimentId, {
    phase: "before", method: "retrieval", confidence: 50,
  })));
  const firstAttempt = begunFirst.experiment.attempts[0]!;
  const completedFirst = expectExperiment(host.call(completeRequest(plan, begunFirst.revision, experimentId, firstAttempt.id, {
    performanceEvidence: "First attempt complete.", errorCategories: [],
    independentEvidence: { provenance: "environment", attribution: "Legacy answer key", observation: "Five of six matched." },
    feedback: [], reflection: "First reflection.",
  })));
  const begunSecond = expectExperiment(host.call(beginRequest(plan, completedFirst.revision, experimentId, {
    phase: "after", method: "drill", confidence: 90,
  })));
  const secondPending = begunSecond.experiment.attempts[0]!;
  const file = host.experimentFile(plan.id);
  const legacy = JSON.parse(fs.readFileSync(file, "utf8"));
  legacy.schemaVersion = PREVIOUS_EXPERIMENT_SCHEMA_VERSION;
  const legacyCompletedRaw = legacy.experiments[0].attempts.find((entry: { status: string }) => entry.status === "completed");
  assert.ok(legacyCompletedRaw);
  delete legacyCompletedRaw.independentEvidence;
  const legacyText = `${JSON.stringify(legacy, null, 2)}\n`;
  fs.writeFileSync(file, legacyText);

  const read = expectExperiment(host.call({ kind: "get", planId: plan.id, experimentId }));
  const readCompleted = read.experiment.attempts.find(({ status }) => status === "completed") as CompletedExperimentAttempt;
  const readPending = read.experiment.attempts.find(({ status }) => status === "pending") as PendingExperimentAttempt;
  assert.equal(readCompleted.independentEvidence, null, "legacy v2 attempts never fabricate independent evidence");
  assert.deepEqual(readCompleted.taskContext, firstAttempt.taskContext);
  assert.equal("independentEvidence" in readPending, false);
  const exported = expectExport(host.call({ kind: "export", planId: plan.id, experimentId }));
  const exportedData = JSON.parse(exported.content);
  assert.equal(exportedData.formatVersion, 3);
  assert.equal(exportedData.source.recordSchemaVersion, 3);
  assert.equal(exportedData.experiment.attempts.find((entry: { status: string }) => entry.status === "completed").independentEvidence, null);
  assert.equal(exported.content.includes("Legacy answer key"), false);
  assert.equal(exported.content.includes("Five of six matched."), false);
  assert.equal(fs.readFileSync(file, "utf8"), legacyText);

  await sleep();
  const newEvidence = { provenance: "audience", attribution: "New learner", observation: "Completed with one hint." };
  const completedSecond = expectExperiment(host.call(completeRequest(plan, begunSecond.revision, experimentId, secondPending.id, {
    performanceEvidence: "After attempt complete.", errorCategories: [], independentEvidence: newEvidence, feedback: [],
    reflection: "After reflection.",
  })));
  const upgraded = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(upgraded.schemaVersion, 3);
  const upgradedFirst = upgraded.experiments[0].attempts.find((entry: { id: string }) => entry.id === firstAttempt.id);
  const upgradedSecond = upgraded.experiments[0].attempts.find((entry: { id: string }) => entry.id === secondPending.id);
  assert.equal(upgradedFirst.independentEvidence, null);
  assert.deepEqual(upgradedFirst.taskContext, firstAttempt.taskContext);
  assert.deepEqual(upgradedSecond.independentEvidence, newEvidence);
  const newCompleted = completedSecond.experiment.attempts.find(({ id }) => id === secondPending.id) as CompletedExperimentAttempt;
  const oldCompleted = completedSecond.experiment.attempts.find(({ id }) => id === firstAttempt.id) as CompletedExperimentAttempt;
  assert.deepEqual(newCompleted.independentEvidence, newEvidence);
  assert.equal(oldCompleted.independentEvidence, null);
  host.restart();
  assert.deepEqual(host.call({ kind: "get", planId: plan.id, experimentId }), {
    status: "experiment", revision: completedSecond.revision, experiment: completedSecond.experiment,
  });
});

test("comparison bounds independent evidence excerpts at 24 while keeping full before/after counts", () => {
  const base = Date.parse("2026-02-01T00:00:00.000Z");
  const sources: ExperimentRecordSource[] = Array.from({ length: 30 }, (_, index) => {
    const phase = index % 2 === 0 ? "before" as const : "after" as const;
    const provenance = (["human", "environment", "audience"] as const)[index % 3]!;
    return {
      planId: `plan-${index}`, pathId: "path-velora-beads", nodeId: "n-velora-holistic", unitTitle: "Test unit",
      experiment: {
        id: `experiment-${index}`, question: `Question ${index}`, createdAt: new Date(base + index * 1000).toISOString(),
        attempts: [{
          id: `attempt-${index}`, status: "completed", phase, method: "drill",
          confidenceBefore: CONFIDENCE_STOPS[index % CONFIDENCE_STOPS.length]!, startedAt: new Date(base + index * 1000).toISOString(),
          completedAt: new Date(base + index * 1000 + 1).toISOString(), planRevision: 1,
          taskContext: { objective: "Objective", evidenceRequirements: "" }, performanceEvidence: `Learner note ${index}`,
          errorCategories: [], independentEvidence: index < 26
            ? { provenance, attribution: `Source ${index}`, observation: `Observation ${index}` }
            : null,
          feedback: [], reflection: "Reflection",
        }],
      },
    };
  });
  const result = compareExperimentSources(sources, EMPTY_EXPERIMENT_FILTERS);
  assert.equal(result.comparison.attemptCount, 30);
  assert.deepEqual(result.comparison.independentEvidence.before, { recorded: 13, notRecorded: 2 });
  assert.deepEqual(result.comparison.independentEvidence.after, { recorded: 13, notRecorded: 2 });
  assert.equal(result.comparison.independentEvidence.items.length, EXPERIMENT_COMPARE_EVIDENCE_LIMIT);
  assert.equal(result.comparison.independentEvidence.itemsTruncated, true);
  assert.deepEqual(result.comparison.independentEvidence.items.map(({ attemptId }) => attemptId),
    Array.from({ length: EXPERIMENT_COMPARE_EVIDENCE_LIMIT }, (_, offset) => `attempt-${25 - offset}`));
  assert.equal(result.comparison.independentEvidence.items[0]?.observation, "Observation 25");
  assert.equal(result.comparison.independentEvidence.items[EXPERIMENT_COMPARE_EVIDENCE_LIMIT - 1]?.observation, "Observation 2");
});
