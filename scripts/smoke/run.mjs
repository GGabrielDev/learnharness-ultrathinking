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
import { PRACTICE_OPERATION } from "../../src/practice.ts";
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
  nativeSessions = [];
  assert.deepEqual(call(SESSION_OPERATION, sessionOpen), { status: "missing" });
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
  fs.rmSync(learningData, { recursive: true, force: true }); dispose(); dispose = activate(context);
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
  const planFile = path.join(pluginData, "plans", `${created.plan.id}.json`);
  fs.writeFileSync(planFile, "{"); assert.equal(call(PRACTICE_OPERATION, { kind: "get", id: created.plan.id }).status, "corrupt");
  fs.writeFileSync(planFile, JSON.stringify({ schemaVersion: 2 })); assert.equal(call(PRACTICE_OPERATION, { kind: "get", id: created.plan.id }).status, "incompatible");
  console.log(JSON.stringify({ mode: "fixture", status: "passed", checks: ["m0-diagnostics", "m1-browser-projection", "m2-practice-create-update-restart-offline-corrupt-newer", "m3-retrieval-submission-gate-feedback-offline-restart", "m4-session-discovery-revalidation-offline-restart", "m5-artifact-revalidation-separate-evidence-feedback-offline-restart"] }, null, 2));
} finally {
  try { controller?.abort(); } finally {
    try { dispose?.(); } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
}
