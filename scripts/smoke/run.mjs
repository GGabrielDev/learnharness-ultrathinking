#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ARTIFACT_OPERATION, CRITIQUE_RUBRIC } from "../../src/artifacts.ts";
import { ATTEMPT_OPERATION } from "../../src/attempt.ts";
import { activate } from "../../src/backend.ts";
import { BROWSER_OPERATION } from "../../src/browser.ts";
import { DIAGNOSTICS_OPERATION } from "../../src/diagnostics.ts";
import { DIRECT_OPERATION, newTask } from "../../src/direct-practice.ts";
import {
  EMPTY_EXPERIMENT_FILTERS, EXPERIMENT_EXPORT_VERSION, EXPERIMENT_OPERATION, EXPERIMENT_SCHEMA_VERSION,
} from "../../src/experiments.ts";
import { EXCERPT_OPERATION, EXCERPT_PROVENANCE } from "../../src/excerpts.ts";
import { PRACTICE_OPERATION } from "../../src/practice.ts";
import { SESSION_PLAN_OPERATION } from "../../src/session-companion.ts";
import { SESSION_OPERATION } from "../../src/sessions.ts";

const argv = process.argv.slice(2);
if (argv.includes("--real-url")) {
  const { runReal } = await import("./real.mjs");
  process.exit(await runReal(argv.filter((value) => value !== "--real-url")));
} else if (!argv.includes("--fixture-only")) {
  console.error("smoke: pass --fixture-only for the deterministic fixture mode.");
  process.exit(2);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-smoke-"));
let dispose;
let controller;
try {
const pluginDirectory = path.join(temp, "plugins", "ultrathinking", "dist");
const learningData = path.join(temp, "plugins", "learning-path", "data");
const pluginData = path.join(temp, "plugins", "ultrathinking", "data");
const fixture = JSON.parse(fs.readFileSync(new URL("../../tests/fixtures/velora/path-velora-beads.json", import.meta.url), "utf8"));
const pathId = fixture.path.id;
const moduleId = fixture.path.modules[0].id;
const node = fixture.path.modules[0].nodes[0];
node.progression = "in_progress";
node.errors = [{ id: "smoke-error", category: "misconception", summary: "Synthetic watchpoint", resolved: false, createdAt: fixture.path.updatedAt }];
node.pivotSuggestions = [{ id: "smoke-pivot", status: "pending", proposalType: "bridge", title: "Synthetic pivot", rationale: "Synthetic rationale", createdAt: fixture.path.updatedAt }];
node.childSessions = [{ chatId: "smoke-chat", kind: "teaching", label: "Synthetic chat", createdAt: fixture.path.updatedAt }];
const paths = path.join(learningData, "paths");
fs.mkdirSync(paths, { recursive: true });
const pathFile = path.join(paths, `${pathId}.json`);
const pathBytes = JSON.stringify({ schemaVersion: 1, revision: 1, path: fixture.path });
fs.writeFileSync(pathFile, pathBytes);
const operations = new Map();
controller = new AbortController();
let nativeSessions = [{ id: "smoke-chat", kind: "teach" }];
const context = { directory: pluginDirectory, dataDirectory: pluginData, signal: controller.signal,
  learning: { listSessions: () => nativeSessions },
  get inference() { assert.fail("Fixture smoke must not access inference"); },
  handle(name, handler) { operations.set(name, handler); return () => operations.delete(name); },
};
const call = (name, input) => operations.get(name)(input);
const fields = { objective: "Synthetic objective", method: "retrieval", attemptStatus: "not_started", evidence: "Synthetic evidence", feedbackSource: "self", reflection: "" };
  fs.mkdirSync(pluginDirectory, { recursive: true });
  dispose = activate(context);
  const diagnostics = call(DIAGNOSTICS_OPERATION);
  assert.deepEqual(diagnostics.capabilities, ["paths", "structure", "workspace", "errors", "pivots"]);
  assert.equal(diagnostics.pathCount, 1);
  assert.equal(call(BROWSER_OPERATION, { kind: "paths", offset: 0 }).status, "list");
  const detail = call(BROWSER_OPERATION, { kind: "node", pathId, moduleId, nodeId: node.id });
  assert.equal(detail.status, "node"); assert.equal(detail.node.progression, "in_progress");
  assert.equal(detail.node.errors.items[0].summary, "Synthetic watchpoint"); assert.equal(detail.node.pivots.items[0].title, "Synthetic pivot"); assert.equal(detail.node.sessions.items[0].chatId, "smoke-chat");
  const created = call(PRACTICE_OPERATION, { kind: "create", unit: { pathId, moduleId, nodeId: node.id }, fields });
  assert.equal(created.status, "plan");
  const updatedFields = { ...fields, attemptStatus: "completed", reflection: "Edited" };
  const updated = call(PRACTICE_OPERATION, { kind: "update", id: created.plan.id, revision: 1, fields: updatedFields });
  assert.equal(updated.status, "plan"); assert.equal(call(PRACTICE_OPERATION, { kind: "update", id: created.plan.id, revision: 1, fields: updatedFields }).status, "conflict");
  dispose(); dispose = activate(context); assert.equal(call(PRACTICE_OPERATION, { kind: "get", id: created.plan.id }).status, "plan");
  const planId = created.plan.id;
  const sessionList = { kind: "list", planId, offset: 0 };
  const sessionOpen = { kind: "open", planId, chatId: "smoke-chat" };
  const found = call(SESSION_OPERATION, sessionList);
  assert.equal(found.status, "list");
  assert.equal(found.candidates[0]?.availability, "available");
  assert.deepEqual(call(SESSION_OPERATION, sessionOpen), { status: "open", chatId: "smoke-chat" });
  assert.deepEqual(call(SESSION_OPERATION, { ...sessionOpen, kind: "remember" }), { status: "saved" });
  const resolved = call(SESSION_PLAN_OPERATION, { kind: "resolve", chatId: "smoke-chat", sessionKind: "teaching" });
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.state, "linked");
  assert.equal(resolved.candidates.length, 1);
  assert.equal(resolved.candidates[0].availability, "verified");
  assert.equal(resolved.candidates[0].linkSource, "both");
  assert.equal(resolved.candidates[0].plan.objective, fields.objective);
  assert.deepEqual(resolved.candidates[0].sourceAnchor, node.sourceAnchor);
  const excerptDraft = { kind: "create", planId, sessionId: "smoke-chat", sessionKind: "teaching",
    source: { kind: "message", messageId: "smoke-message-1" },
    selector: { start: 0, end: 23, prefix: "Before ", suffix: " after" },
    text: "Selected tutor excerpt", intent: "session_observation", label: "Synthetic excerpt", note: "Try this later" };
  assert.deepEqual(call(EXCERPT_OPERATION, { ...excerptDraft, provenance: "human" }), { status: "invalid" });
  const excerpt = call(EXCERPT_OPERATION, excerptDraft);
  assert.equal(excerpt.status, "excerpt");
  assert.equal(excerpt.excerpt.provenance, EXCERPT_PROVENANCE);
  assert.equal(excerpt.excerpt.planId, planId);
  assert.equal(excerpt.excerpt.intent, "session_observation");
  assert.ok(fs.existsSync(path.join(pluginData, "excerpts", "smoke-chat", `${excerpt.excerpt.id}.json`)));
  const excerptList = call(EXCERPT_OPERATION, { kind: "list", sessionId: "smoke-chat" });
  assert.equal(excerptList.status, "list");
  assert.equal(excerptList.total, 1);
  const direct = (input) => call(DIRECT_OPERATION, { planId, ...input });
  const checklist = { kind: "checklist", task: newTask("audience"), revision: 0, planRevision: updated.plan.revision,
    session: { chatId: "smoke-chat", sessionKind: "teaching" } };
  assert.deepEqual(direct(checklist), { status: "saved" });
  dispose(); dispose = activate(context);
  const active = direct({ kind: "list" });
  assert.deepEqual(active.active, checklist.task);
  assert.doesNotMatch(JSON.stringify(active), /rubric|debrief|hint|Velora/);
  const feedback = ["human", "environment", "audience"].map((provenance) => ({
    provenance, attribution: `Synthetic ${provenance}`, text: "Try a second example.",
  }));
  const report = { ...checklist, kind: "submit", revision: active.revision,
    task: { ...active.active, checklist: active.active.checklist.map((item) => ({ ...item, checked: true })) },
    evidence: { account: "I demonstrated a new case.", observedErrors: "Missed a step.", constraints: "Five minutes.", feedback } };
  assert.deepEqual(direct({ ...report, evidence: { ...report.evidence, account: "" } }), { status: "invalid" });
  const submitted = direct(report);
  assert.equal(submitted.status, "attempt");
  assert.equal(submitted.attempt.origin, "learner_reported");
  assert.deepEqual(submitted.attempt.feedback, feedback);
  assert.ok(submitted.attempt.review.debrief);
  const directFile = path.join(pluginData, "direct-practice", `${planId}.json`);
  const directBytes = fs.readFileSync(directFile, "utf8");
  assert.equal(JSON.parse(directBytes).nodeId, node.id);
  assert.equal(JSON.parse(directBytes).pathId, pathId);
  assert.equal(fs.readFileSync(pathFile, "utf8"), pathBytes);
  fs.rmSync(pathFile);
  assert.deepEqual(direct({ ...report, revision: 2 }), { status: "stale" });
  assert.ok(!fs.existsSync(pathFile));
  fs.writeFileSync(pathFile, pathBytes);
  nativeSessions = [];
  assert.deepEqual(direct({ ...report, revision: 2 }), { status: "session_missing" });
  assert.deepEqual(call(SESSION_OPERATION, sessionOpen), { status: "missing" });
  const missingSession = call(SESSION_PLAN_OPERATION, { kind: "resolve", chatId: "smoke-chat", sessionKind: "teaching" });
  assert.equal(missingSession.status, "resolved");
  assert.equal(missingSession.state, "missing");
  assert.equal(missingSession.candidates[0].availability, "session_missing");
  assert.deepEqual(call(EXCERPT_OPERATION, { ...excerptDraft,
    source: { kind: "message", messageId: "smoke-message-missing" }, text: "Missing session excerpt", intent: "retrieval_seed",
    selector: { start: 4, end: 24, prefix: "", suffix: " end" }, label: "", note: "" }), { status: "session_missing" });
  assert.equal(call(EXCERPT_OPERATION, { kind: "list", sessionId: "smoke-chat" }).total, 1);
  const pending = call(ATTEMPT_OPERATION, { kind: "generate", planId, revision: updated.plan.revision, format: "free_recall", count: 2 });
  assert.equal(pending.status, "attempt");
  assert.equal(pending.attempt.state, "pending");
  assert.equal(pending.attempt.nodeId, node.id);
  assert.deepEqual(pending.attempt.sourceAnchor, node.sourceAnchor);
  assert.equal(pending.attempt.prompts.length, 2);
  assert.ok(!("feedback" in pending.attempt));
  const attemptKey = { planId, id: pending.attempt.id };
  assert.equal(call(ATTEMPT_OPERATION, { kind: "submit", ...attemptKey, answers: ["Only one answer"], evidence: "Partial" }).status, "invalid");
  assert.deepEqual(call(ATTEMPT_OPERATION, { kind: "get", ...attemptKey }), pending);
  const artifactDraft = { kind: "submit", planId, revision: updated.plan.revision,
    title: "Synthetic report", text: "  Example of using a counter\n", evidence: "I wrote one example." };
  assert.deepEqual(await call(ARTIFACT_OPERATION, { ...artifactDraft, evidence: " " }), { status: "invalid" });
  const artifact = await call(ARTIFACT_OPERATION, artifactDraft);
  assert.equal(artifact.status, "artifact");
  assert.equal(artifact.artifact.nodeId, node.id);
  assert.equal(artifact.artifact.text, artifactDraft.text);
  assert.deepEqual(artifact.feedback, { status: "ready", entries: [] });
  const artifactKey = { planId, id: artifact.artifact.id };
  assert.equal(fs.readFileSync(pathFile, "utf8"), pathBytes);
  assert.deepEqual(call(PRACTICE_OPERATION, { kind: "get", id: planId }), updated);
  const experimentCall = (input) => call(EXPERIMENT_OPERATION, input);
  const planFileBeforeExperiments = fs.readFileSync(path.join(pluginData, "plans", `${planId}.json`), "utf8");
  assert.deepEqual(experimentCall({ kind: "list", planId }), { status: "list", revision: 0, experiments: [] });
  assert.deepEqual(experimentCall({ kind: "create", planId, planRevision: updated.plan.revision, revision: 0, question: " " }), { status: "invalid" });
  const experimentCreated = experimentCall({ kind: "create", planId, planRevision: updated.plan.revision, revision: 0,
    question: "Does retrieval reduce missed steps?" });
  assert.equal(experimentCreated.status, "experiment");
  const experimentId = experimentCreated.experiment.id;
  const experimentBegin = experimentCall({ kind: "begin", planId, planRevision: updated.plan.revision, revision: 1,
    experimentId, phase: "before", method: "retrieval", confidence: 70 });
  assert.equal(experimentBegin.status, "experiment");
  const experimentAttemptId = experimentBegin.experiment.attempts[0].id;
  assert.equal(experimentBegin.experiment.attempts[0].confidenceBefore, 70);
  const experimentTaskContext = { objective: updated.plan.objective, evidenceRequirements: updated.plan.evidence };
  assert.deepEqual(experimentBegin.experiment.attempts[0].taskContext, experimentTaskContext);
  assert.equal("independentEvidence" in experimentBegin.experiment.attempts[0], false);
  const experimentBeforeExternal = { provenance: "environment", attribution: "Synthetic answer key", observation: "Four of six answers matched." };
  const experimentFile = path.join(pluginData, "experiments", `${planId}.json`);
  const experimentPendingBytes = fs.readFileSync(experimentFile, "utf8");
  assert.equal(JSON.parse(experimentPendingBytes).schemaVersion, EXPERIMENT_SCHEMA_VERSION);
  assert.equal(JSON.parse(experimentPendingBytes).pathId, pathId);
  assert.equal(JSON.parse(experimentPendingBytes).nodeId, node.id);
  assert.deepEqual(JSON.parse(experimentPendingBytes).experiments[0].attempts[0].taskContext, experimentTaskContext);
  assert.doesNotMatch(experimentPendingBytes, /performanceEvidence|errorCategories|independentEvidence|reflection/);
  assert.deepEqual(experimentCall({ kind: "begin", planId, planRevision: updated.plan.revision, revision: 2,
    experimentId, phase: "after", method: "drill", confidence: 90 }), { status: "conflict" });
  assert.deepEqual(experimentCall({ kind: "complete", planId, planRevision: updated.plan.revision, revision: 2,
    experimentId, attemptId: experimentAttemptId, performanceEvidence: "Synthetic account.",
    errorCategories: [], independentEvidence: { provenance: "ai", attribution: "Synthetic AI", observation: "Try again." },
    feedback: [], reflection: "Synthetic reflection." }), { status: "invalid" });
  assert.equal(fs.readFileSync(experimentFile, "utf8"), experimentPendingBytes,
    "AI provenance cannot be stored as independent performance evidence");
  const experimentFeedback = [
    { provenance: "human", attribution: "Synthetic peer", text: "The second explanation was clearer." },
    { provenance: "environment", attribution: "Synthetic answer key", text: "One answer did not match." },
    { provenance: "audience", attribution: "Synthetic learner", text: "Needed a worked example." },
    { provenance: "ai", attribution: "Synthetic AI note", text: "Show the intermediate step." },
  ];
  const experimentCompleted = experimentCall({ kind: "complete", planId, planRevision: updated.plan.revision, revision: 2,
    experimentId, attemptId: experimentAttemptId, performanceEvidence: "Checked six answers against the answer key.",
    errorCategories: ["Step missed"], independentEvidence: experimentBeforeExternal,
    feedback: experimentFeedback, reflection: "The same step was missed." });
  assert.equal(experimentCompleted.status, "experiment");
  assert.equal(experimentCompleted.experiment.attempts[0].confidenceBefore, 70);
  assert.deepEqual(experimentCompleted.experiment.attempts[0].taskContext, experimentTaskContext);
  assert.deepEqual(experimentCompleted.experiment.attempts[0].independentEvidence, experimentBeforeExternal);
  assert.deepEqual(experimentCompleted.experiment.attempts[0].feedback.map(({ provenance }) => provenance),
    ["human", "environment", "audience", "ai"]);
  const experimentBeginAfter = experimentCall({ kind: "begin", planId, planRevision: updated.plan.revision, revision: 3,
    experimentId, phase: "after", method: "drill", confidence: 90 });
  assert.equal(experimentBeginAfter.status, "experiment");
  const experimentAfterExternal = { provenance: "human", attribution: "Synthetic observer", observation: "Solved five problems unaided." };
  const completedAfter = experimentCall({ kind: "complete", planId, planRevision: updated.plan.revision, revision: 4,
    experimentId, attemptId: experimentBeginAfter.experiment.attempts[0].id, performanceEvidence: "Solved five new problems.",
    errorCategories: ["step missed", "Sign error"], independentEvidence: experimentAfterExternal,
    feedback: [{ provenance: "ai", attribution: "Synthetic AI note", text: "Try a worked example." }],
    reflection: "The intervention seemed easier on new problems." });
  assert.equal(completedAfter.status, "experiment");
  assert.deepEqual(completedAfter.experiment.attempts.map(({ status, phase }) => [status, phase]),
    [["completed", "after"], ["completed", "before"]]);
  assert.deepEqual(completedAfter.experiment.attempts.map(({ taskContext }) => taskContext),
    [experimentTaskContext, experimentTaskContext]);
  assert.deepEqual(completedAfter.experiment.attempts.map(({ independentEvidence }) => independentEvidence),
    [experimentAfterExternal, experimentBeforeExternal]);
  const experimentBytes = fs.readFileSync(experimentFile, "utf8");
  assert.equal(fs.readFileSync(pathFile, "utf8"), pathBytes);
  assert.equal(fs.readFileSync(path.join(pluginData, "plans", `${planId}.json`), "utf8"), planFileBeforeExperiments);
  const experimentComparison = experimentCall({ kind: "compare", filters: EMPTY_EXPERIMENT_FILTERS });
  assert.equal(experimentComparison.status, "comparison");
  assert.equal(experimentComparison.comparison.attemptCount, 2);
  assert.deepEqual(experimentComparison.comparison.phases, { before: 1, after: 1 });
  assert.deepEqual(experimentComparison.comparison.errorCategories,
    [{ category: "step missed", before: 1, after: 1 }, { category: "sign error", before: 0, after: 1 }]);
  assert.equal(experimentComparison.comparison.confidence.before.latest.value, 70);
  assert.equal(experimentComparison.comparison.confidence.after.latest.value, 90);
  assert.deepEqual(experimentComparison.comparison.feedback.counts, { ai: 2, environment: 1, human: 1, audience: 1 });
  assert.deepEqual(experimentComparison.comparison.independentEvidence.before, { recorded: 1, notRecorded: 0 });
  assert.deepEqual(experimentComparison.comparison.independentEvidence.after, { recorded: 1, notRecorded: 0 });
  assert.equal(experimentComparison.comparison.independentEvidence.itemsTruncated, false);
  assert.deepEqual(experimentComparison.comparison.independentEvidence.items.map(({ phase, confidenceBefore, provenance, observation }) =>
    ({ phase, confidenceBefore, provenance, observation })), [
    { phase: "after", confidenceBefore: 90, provenance: "human", observation: "Solved five problems unaided." },
    { phase: "before", confidenceBefore: 70, provenance: "environment", observation: "Four of six answers matched." },
  ]);
  const experimentSliced = experimentCall({ kind: "compare", filters: { method: "drill", provenance: "ai", unit: null } });
  assert.equal(experimentSliced.comparison.attemptCount, 1);
  assert.deepEqual(experimentSliced.comparison.phases, { before: 0, after: 1 });
  assert.deepEqual(experimentSliced.comparison.independentEvidence.before, { recorded: 0, notRecorded: 0 });
  assert.deepEqual(experimentSliced.comparison.independentEvidence.after, { recorded: 1, notRecorded: 0 });
  assert.equal(experimentSliced.comparison.independentEvidence.items.length, 1);
  const experimentExport = experimentCall({ kind: "export", planId, experimentId });
  assert.equal(experimentExport.status, "export");
  assert.equal(experimentExport.bytes, Buffer.byteLength(experimentExport.content, "utf8"));
  const exportedExperiment = JSON.parse(experimentExport.content);
  assert.equal(exportedExperiment.format, "ultrathinking.experiment-export");
  assert.equal(exportedExperiment.formatVersion, EXPERIMENT_EXPORT_VERSION);
  assert.equal(exportedExperiment.source.recordSchemaVersion, EXPERIMENT_SCHEMA_VERSION);
  assert.equal(exportedExperiment.experiment.attempts.length, 2);
  assert.deepEqual(exportedExperiment.experiment.attempts.map(({ taskContext }) => taskContext),
    [experimentTaskContext, experimentTaskContext]);
  assert.deepEqual(exportedExperiment.experiment.attempts.map(({ independentEvidence }) => independentEvidence),
    [experimentAfterExternal, experimentBeforeExternal]);
  assert.equal(exportedExperiment.comparison.attemptCount, 2);
  assert.deepEqual(exportedExperiment.comparison.independentEvidence.before, { recorded: 1, notRecorded: 0 });
  assert.deepEqual(exportedExperiment.comparison.independentEvidence.after, { recorded: 1, notRecorded: 0 });
  assert.equal(exportedExperiment.comparison.independentEvidence.items.length, 2);
  dispose(); dispose = activate(context);
  const replayedExperiment = experimentCall({ kind: "get", planId, experimentId });
  assert.equal(replayedExperiment.status, "experiment");
  assert.equal(replayedExperiment.experiment.attempts.length, 2);
  fs.rmSync(learningData, { recursive: true, force: true }); dispose(); dispose = activate(context);
  nativeSessions = [{ id: "smoke-chat", kind: "teach" }];
  assert.equal(direct({ kind: "list" }).entries.length, 1);
  assert.deepEqual(direct({ kind: "get", id: submitted.attempt.id }), submitted);
  assert.deepEqual(direct({ ...checklist, revision: 2 }), { status: "provider_unavailable" });
  assert.equal(fs.readFileSync(directFile, "utf8"), directBytes);
  assert.equal(experimentCall({ kind: "list", planId }).status, "list");
  assert.deepEqual(experimentCall({ kind: "get", planId, experimentId }), replayedExperiment);
  assert.equal(experimentCall({ kind: "export", planId, experimentId }).content, experimentExport.content);
  assert.equal(experimentCall({ kind: "compare", filters: EMPTY_EXPERIMENT_FILTERS }).comparison.attemptCount, 2);
  assert.equal(experimentCall({ kind: "create", planId, planRevision: updated.plan.revision, revision: 5, question: "Offline test" }).status,
    "provider_unavailable");
  assert.equal(experimentCall({ kind: "begin", planId, planRevision: updated.plan.revision, revision: 5,
    experimentId, phase: "before", method: "retrieval", confidence: 50 }).status, "provider_unavailable");
  assert.equal(fs.readFileSync(experimentFile, "utf8"), experimentBytes);
  const offlineCompanion = call(SESSION_PLAN_OPERATION, { kind: "resolve", chatId: "smoke-chat", sessionKind: "teaching" });
  assert.equal(offlineCompanion.status, "resolved");
  assert.equal(offlineCompanion.state, "provider_unavailable");
  assert.equal(offlineCompanion.candidates[0].availability, "unverified");
  assert.equal(offlineCompanion.candidates[0].sourceAnchor, null);
  assert.deepEqual(call(EXCERPT_OPERATION, { ...excerptDraft,
    source: { kind: "message", messageId: "smoke-message-2" }, text: "Offline tutor excerpt", intent: "retrieval_seed",
    selector: { start: 4, end: 24, prefix: "", suffix: " end" }, label: "", note: "" }), { status: "provider_unavailable" });
  assert.equal(call(EXCERPT_OPERATION, { kind: "list", sessionId: "smoke-chat" }).total, 1);
  const offlineExcerpt = call(EXCERPT_OPERATION, { ...excerptDraft, planId: null,
    source: { kind: "message", messageId: "smoke-message-2" }, text: "Offline tutor excerpt", intent: "retrieval_seed",
    selector: { start: 4, end: 24, prefix: "", suffix: " end" }, label: "", note: "" });
  assert.equal(offlineExcerpt.status, "excerpt");
  assert.equal(offlineExcerpt.excerpt.planId, null);
  assert.equal(offlineExcerpt.excerpt.intent, "retrieval_seed");
  const offlineSessions = call(SESSION_OPERATION, sessionList);
  assert.equal(offlineSessions.status, "list");
  assert.equal(offlineSessions.discovery, "provider_unavailable");
  assert.equal(offlineSessions.remembered[0]?.chatId, "smoke-chat");
  assert.equal(offlineSessions.remembered[0]?.availability, "unverified");
  assert.deepEqual(call(SESSION_OPERATION, sessionOpen), { status: "provider_unavailable" });
  const offlineArtifactList = await call(ARTIFACT_OPERATION, { kind: "list", planId });
  assert.equal(offlineArtifactList.status, "list");
  assert.equal(offlineArtifactList.entries.length, 1);
  assert.deepEqual(await call(ARTIFACT_OPERATION, { kind: "get", ...artifactKey }), artifact);
  assert.deepEqual(await call(ARTIFACT_OPERATION, artifactDraft), { status: "provider_unavailable" });
  assert.deepEqual(await call(ARTIFACT_OPERATION, { kind: "critique", ...artifactKey, model: { provider: "fixture", id: "fixture" }, rubricId: CRITIQUE_RUBRIC.id }), { status: "provider_unavailable" });
  assert.equal(fs.readdirSync(path.join(pluginData, "artifacts", planId)).length, 1);
  assert.ok(!fs.existsSync(learningData));
  const offline = call(PRACTICE_OPERATION, { kind: "get", id: created.plan.id }); assert.equal(offline.status, "plan");
  const offlineUpdated = call(PRACTICE_OPERATION, { kind: "update", id: created.plan.id, revision: offline.plan.revision, fields: { ...updatedFields, reflection: "Edited offline" } });
  assert.equal(offlineUpdated.status, "plan");
  assert.deepEqual(call(ATTEMPT_OPERATION, { kind: "get", ...attemptKey }), pending);
  const answers = ["First explanation", "Second explanation"];
  const evidence = "Two written explanations";
  const completed = call(ATTEMPT_OPERATION, { kind: "submit", ...attemptKey, answers, evidence });
  assert.equal(completed.status, "attempt");
  assert.equal(completed.attempt.state, "submitted");
  assert.deepEqual(completed.attempt.answers, answers);
  assert.equal(completed.attempt.evidence, evidence);
  assert.match(completed.attempt.feedback, /^Self-check:/);
  assert.deepEqual(await call(ARTIFACT_OPERATION, { kind: "get", ...artifactKey }), artifact);
  const manual = { kind: "manual", ...artifactKey, provenance: "environment", attribution: "Test runner",
    text: "One synthetic check passed", interpretation: "Try more cases." };
  assert.deepEqual(await call(ARTIFACT_OPERATION, { ...manual, provenance: "ai" }), { status: "invalid" });
  const reviewed = await call(ARTIFACT_OPERATION, manual);
  assert.equal(reviewed.status, "artifact");
  assert.deepEqual(reviewed.artifact, artifact.artifact);
  assert.equal(reviewed.feedback.entries[0]?.provenance, "environment");
  assert.equal(reviewed.feedback.entries[0]?.interpretation, manual.interpretation);
  dispose(); dispose = activate(context);
  assert.deepEqual(call(ATTEMPT_OPERATION, { kind: "get", ...attemptKey }), completed);
  assert.deepEqual(await call(ARTIFACT_OPERATION, { kind: "get", ...artifactKey }), reviewed);
  assert.deepEqual(call(PRACTICE_OPERATION, { kind: "get", id: planId }), offlineUpdated);
  const excerptFolder = path.join(pluginData, "excerpts", "smoke-chat");
  const listedExcerpts = call(EXCERPT_OPERATION, { kind: "list", sessionId: "smoke-chat" });
  assert.equal(listedExcerpts.status, "list");
  assert.equal(listedExcerpts.total, 2);
  const firstExcerptFile = path.join(excerptFolder, `${excerpt.excerpt.id}.json`);
  fs.writeFileSync(firstExcerptFile, "{");
  fs.writeFileSync(path.join(excerptFolder, `${offlineExcerpt.excerpt.id}.json`), JSON.stringify({ schemaVersion: 2 }));
  const corruptExcerpts = call(EXCERPT_OPERATION, { kind: "list", sessionId: "smoke-chat" });
  assert.equal(corruptExcerpts.status, "list");
  assert.ok(corruptExcerpts.entries.some((entry) => entry.status === "corrupt" && entry.id === excerpt.excerpt.id));
  assert.ok(corruptExcerpts.entries.some((entry) => entry.status === "incompatible" && entry.id === offlineExcerpt.excerpt.id));
  assert.equal(fs.readFileSync(firstExcerptFile, "utf8"), "{");
  const planFile = path.join(pluginData, "plans", `${created.plan.id}.json`);
  fs.writeFileSync(planFile, "{"); assert.equal(call(PRACTICE_OPERATION, { kind: "get", id: created.plan.id }).status, "corrupt");
  fs.writeFileSync(planFile, JSON.stringify({ schemaVersion: 2 })); assert.equal(call(PRACTICE_OPERATION, { kind: "get", id: created.plan.id }).status, "incompatible");
  console.log(JSON.stringify({ mode: "fixture", status: "passed", checks: ["m0-diagnostics", "m1-browser-projection", "m2-practice-create-update-restart-offline-corrupt-newer", "m3-retrieval-submission-gate-feedback-offline-restart", "m4-session-discovery-revalidation-offline-restart", "m5-artifact-revalidation-separate-evidence-feedback-offline-restart", "m5.5-session-plan-resolution-explicit-tutor-excerpts-offline-restart-corrupt-newer", "m6-direct-checklist-transfer-feedback-revalidation-offline-restart", "m7-experiment-confidence-before-feedback-comparison-export-offline-restart"] }, null, 2));
} finally {
  try { controller?.abort(); } finally {
    try { dispose?.(); } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
}
