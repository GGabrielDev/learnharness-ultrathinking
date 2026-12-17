import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { PluginBackendContext, PluginInferenceRequest } from "learnharness-plugin-api";
import { ARTIFACT_LIMITS, ARTIFACT_OPERATION, ARTIFACT_SCHEMA_VERSION, CRITIQUE_RUBRIC, MANUAL_SOURCES, MAX_ARTIFACTS_PER_PLAN } from "../src/artifacts.ts";
import type { ArtifactResult } from "../src/artifacts.ts";
import { activate } from "../src/backend.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanResult } from "../src/practice.ts";

const fixture = fs.readFileSync(new URL("./fixtures/velora/path-velora-beads.json", import.meta.url), "utf8");
const unit = { pathId: "path-velora-beads", moduleId: "module-velora-operations", nodeId: "n-velora-holistic" };
const fields = { objective: "A private objective", method: "direct_practice", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "" };
const model = { provider: "fake-provider", id: "fake-model" };
const work = { title: "Transfer example", text: "  <script>not executable</script>\n", evidence: "A private evidence note" };
const completion = (stopReason = "stop", text = "Try another input.") => ({ role: "assistant", stopReason, content: [{ type: "text", text }] });
function withoutNode() {
  const edited = JSON.parse(fixture);
  edited.path.modules[0].nodes = edited.path.modules[0].nodes.filter((node: { id: string }) => node.id !== unit.nodeId)
    .map((node: Record<string, unknown>) => ({ ...node, interleavesNodeIds: [] }));
  return JSON.stringify(edited);
}

function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-artifact-"));
  const dataDirectory = path.join(root, "ultrathinking", "data");
  const providerData = path.join(root, "learning-path", "data");
  const provider = path.join(providerData, "paths", `${unit.pathId}.json`);
  fs.mkdirSync(path.dirname(provider), { recursive: true });
  fs.writeFileSync(provider, fixture);
  const operations = new Map<string, (input: unknown) => unknown>();
  const calls: PluginInferenceRequest[] = [];
  const sdk: {
    catalogs: number; configured: typeof model | null;
    catalog: () => Promise<unknown>; complete: () => Promise<unknown>;
  } = {
    catalogs: 0, configured: model,
    catalog: async () => ({ defaults: sdk.configured ? { model: sdk.configured } : null }),
    complete: async () => completion(),
  };
  const ctx = {
    directory: path.join(root, "ultrathinking", "dist"), dataDirectory, signal: new AbortController().signal,
    handle(name: string, handler: (input: unknown) => unknown) {
      assert.ok(!operations.has(name), `Duplicate handler: ${name}`);
      operations.set(name, handler);
      return () => operations.delete(name);
    },
    inference: {
      async catalog() { sdk.catalogs++; return sdk.catalog(); },
      async complete(request: PluginInferenceRequest) { calls.push(request); return sdk.complete(); },
      stream: () => assert.fail("Unexpected SDK stream"),
    },
    get learning() { return assert.fail("Unexpected native host access"); },
    get workers() { return assert.fail("Unexpected workers"); },
    get agents() { return assert.fail("Unexpected agents"); },
  } as unknown as PluginBackendContext;
  let dispose = activate(ctx);
  t.after(() => { dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  const planCall = (input: unknown) => operations.get(PRACTICE_OPERATION)!(input) as PlanResult;
  const saved = planCall({ kind: "create", unit, fields });
  assert.equal(saved.status, "plan");
  const plan = saved.plan;
  const call = (input: unknown) => operations.get(ARTIFACT_OPERATION)!(input) as Promise<ArtifactResult>;
  const submit = { kind: "submit", planId: plan.id, revision: plan.revision, ...work };
  return {
    call, calls, sdk, submit, plan, planCall, dataDirectory, providerData, provider,
    folder: path.join(dataDirectory, "artifacts", plan.id), feedback: path.join(dataDirectory, "artifact-feedback", plan.id),
    dispose: () => dispose(), restart() { dispose(); dispose = activate(ctx); },
    async capture() {
      const saved = await call(submit);
      assert.equal(saved.status, "artifact");
      const key = { planId: plan.id, id: saved.artifact.id };
      return { saved, key, critique: { kind: "critique", ...key, model, rubricId: CRITIQUE_RUBRIC.id } };
    },
  };
}

test("artifact submission and manually attributed feedback persist separately on a saved plan", async (t) => {
  const host = setup(t);
  const { plan, call, submit } = host;
  assert.deepEqual(await call({ kind: "list", planId: plan.id }), { status: "list", entries: [] });
  for (const bad of [{ title: " " }, { evidence: "\n" }, { text: "x".repeat(ARTIFACT_LIMITS.text + 1) }, { planId: "../other" }, { status: "ai" }]) {
    assert.deepEqual(await call({ ...submit, ...bad }), { status: "invalid" });
  }
  assert.deepEqual(await call({ ...submit, revision: 2 }), { status: "conflict" });
  assert.deepEqual(await call({ ...submit, planId: "00000000-0000-4000-8000-000000000000" }), { status: "not_found" });
  assert.equal(fs.existsSync(host.folder), false);
  assert.equal(fs.readFileSync(host.provider, "utf8"), fixture);
  const { saved, key } = await host.capture();
  const artifactFile = path.join(host.folder, `${key.id}.json`);
  const feedbackFile = path.join(host.feedback, `${key.id}.json`);
  const originalArtifact = fs.readFileSync(artifactFile, "utf8");
  assert.deepEqual(saved.feedback, { status: "ready", entries: [] });
  assert.equal(saved.artifact.text, work.text);
  assert.equal(saved.artifact.evidence, work.evidence);
  assert.equal(saved.artifact.pathId, unit.pathId);
  assert.equal(saved.artifact.nodeId, unit.nodeId);
  assert.equal(saved.artifact.planRevision, plan.revision);
  assert.equal(fs.existsSync(feedbackFile), false);
  const manual = { kind: "manual", ...key, provenance: "human", attribution: "Practice partner", text: "Show the other case.", interpretation: "I'll try the other case." };
  for (const bad of [{ provenance: "ai" }, { interpretation: "\t" }, { attribution: " " }, { model }, { text: "x".repeat(ARTIFACT_LIMITS.feedback + 1) }]) {
    assert.deepEqual(await call({ ...manual, ...bad }), { status: "invalid" });
  }
  assert.equal(fs.existsSync(feedbackFile), false);
  for (const provenance of MANUAL_SOURCES) assert.equal((await call({ ...manual, provenance })).status, "artifact");
  assert.deepEqual(await call(manual), { status: "conflict" });
  assert.equal(fs.readFileSync(artifactFile, "utf8"), originalArtifact);
  assert.doesNotMatch(fs.readFileSync(feedbackFile, "utf8"), /private evidence|not executable/);
  assert.deepEqual(await call({ kind: "list", planId: plan.id }), {
    status: "list", entries: [{ status: "artifact", summary: { id: key.id, title: work.title, createdAt: saved.artifact.createdAt } }],
  });
  host.restart();
  const reopened = await call({ kind: "get", ...key });
  assert.equal(reopened.status, "artifact");
  assert.equal(reopened.feedback.status, "ready");
  assert.deepEqual(reopened.feedback.entries.map(({ provenance, text, interpretation }) => ({ provenance, text, interpretation })),
    MANUAL_SOURCES.map((provenance) => ({ provenance, text: manual.text, interpretation: manual.interpretation })));
  assert.deepEqual(host.planCall({ kind: "get", id: plan.id }), { status: "plan", plan });
  assert.equal(fs.readFileSync(host.provider, "utf8"), fixture);
  assert.equal(host.sdk.catalogs, 0);
  assert.deepEqual(host.calls, []);
});

test("reports not_found for an absent artifact on a valid plan across lookup and feedback requests", async (t) => {
  const host = setup(t);
  await host.capture();
  const absent = { planId: host.plan.id, id: "00000000-0000-4000-8000-000000000000" };
  assert.deepEqual(await host.call({ kind: "get", ...absent }), { status: "not_found" });
  assert.deepEqual(await host.call({ kind: "manual", ...absent, provenance: "human", attribution: "Practice partner",
    text: "Show the other case.", interpretation: "I'll try the other case." }), { status: "not_found" });
  assert.deepEqual(await host.call({ kind: "model", ...absent }), { status: "not_found" });
  assert.deepEqual(await host.call({ kind: "critique", ...absent, model, rubricId: CRITIQUE_RUBRIC.id }), { status: "not_found" });
  assert.deepEqual(await host.call({ kind: "interpret", ...absent, interpretation: "I will verify this independently." }), { status: "not_found" });
  assert.equal(host.sdk.catalogs, 0);
  assert.deepEqual(host.calls, []);
});

test("rejects new submissions and criticism for a removed node or deleted path without writes or inference", async (t) => {
  for (const kind of ["node", "path"] as const) {
    const host = setup(t);
    const { key } = await host.capture();
    const artifactFile = path.join(host.folder, `${key.id}.json`);
    const originalArtifact = fs.readFileSync(artifactFile, "utf8");
    const feedbackFile = path.join(host.feedback, `${key.id}.json`);
    let rewritten: string | undefined;
    if (kind === "node") {
      rewritten = withoutNode();
      assert.ok(!rewritten.includes(unit.nodeId));
      fs.writeFileSync(host.provider, rewritten);
    } else fs.unlinkSync(host.provider);
    assert.deepEqual(await host.call({ ...host.submit, title: "Second artifact" }), { status: "stale" });
    assert.deepEqual(fs.readdirSync(host.folder), [`${key.id}.json`]);
    assert.equal(fs.readFileSync(artifactFile, "utf8"), originalArtifact);
    assert.equal(fs.existsSync(feedbackFile), false);
    assert.deepEqual(await host.call({ kind: "critique", ...key, model, rubricId: CRITIQUE_RUBRIC.id }), { status: "stale" });
    assert.equal(host.calls.length, 0);
    assert.equal(host.sdk.catalogs, 0);
    assert.equal(fs.existsSync(feedbackFile), false);
    if (rewritten !== undefined) assert.equal(fs.readFileSync(host.provider, "utf8"), rewritten);
    else assert.equal(fs.existsSync(host.provider), false);
    const listed = await host.call({ kind: "list", planId: host.plan.id });
    assert.equal(listed.status, "list");
    assert.equal(listed.entries.length, 1);
    const read = await host.call({ kind: "get", ...key });
    assert.equal(read.status, "artifact");
    const manual = await host.call({ kind: "manual", ...key, provenance: "human", attribution: "Practice partner",
      text: "Show the other case.", interpretation: "I'll try the other case." });
    assert.equal(manual.status, "artifact");
    assert.equal(fs.readFileSync(artifactFile, "utf8"), originalArtifact);
  }
});

test("rejects new submissions and criticism when the provider is unavailable or corrupt without writes or inference", async (t) => {
  const host = setup(t);
  const { key } = await host.capture();
  const artifactFile = path.join(host.folder, `${key.id}.json`);
  const originalArtifact = fs.readFileSync(artifactFile, "utf8");
  const feedbackFile = path.join(host.feedback, `${key.id}.json`);
  const newer = JSON.stringify({ ...JSON.parse(fixture), schemaVersion: 2 });
  const states = [
    { title: "unavailable", apply: () => fs.rmSync(host.providerData, { recursive: true }),
      verify: () => assert.equal(fs.existsSync(host.providerData), false) },
    { title: "corrupt JSON", apply: () => {
        fs.mkdirSync(path.dirname(host.provider), { recursive: true });
        fs.writeFileSync(host.provider, "{");
      }, verify: () => assert.equal(fs.readFileSync(host.provider, "utf8"), "{") },
    { title: "newer schema", apply: () => fs.writeFileSync(host.provider, newer),
      verify: () => assert.equal(fs.readFileSync(host.provider, "utf8"), newer) },
  ];
  for (const state of states) {
    state.apply();
    assert.deepEqual(await host.call({ ...host.submit, title: `Rejected ${state.title}` }), { status: "provider_unavailable" });
    assert.deepEqual(await host.call({ kind: "critique", ...key, model, rubricId: CRITIQUE_RUBRIC.id }), { status: "provider_unavailable" });
    assert.equal(host.calls.length, 0);
    assert.equal(host.sdk.catalogs, 0);
    assert.deepEqual(fs.readdirSync(host.folder), [`${key.id}.json`]);
    assert.equal(fs.existsSync(feedbackFile), false);
    assert.equal(fs.readFileSync(artifactFile, "utf8"), originalArtifact);
    state.verify();
  }
});

test("preserves saved artifact reads, listing, manual feedback, interpretation, and model check when Learning Path is unavailable", async (t) => {
  const host = setup(t);
  const prior = await host.capture();
  assert.equal((await host.call(prior.critique)).status, "artifact");
  const fresh = await host.capture();
  const priorFile = path.join(host.folder, `${prior.key.id}.json`);
  const freshFile = path.join(host.folder, `${fresh.key.id}.json`);
  const priorArtifact = fs.readFileSync(priorFile, "utf8");
  const freshArtifact = fs.readFileSync(freshFile, "utf8");
  const callsBefore = host.calls.length;
  fs.rmSync(host.providerData, { recursive: true });
  assert.deepEqual(await host.call(host.submit), { status: "provider_unavailable" });
  assert.deepEqual(await host.call(fresh.critique), { status: "provider_unavailable" });
  assert.equal(host.calls.length, callsBefore);
  assert.deepEqual(fs.readdirSync(host.folder).sort(), [prior.key.id, fresh.key.id].sort().map((id) => `${id}.json`));
  const listed = await host.call({ kind: "list", planId: host.plan.id });
  assert.equal(listed.status, "list");
  assert.equal(listed.entries.length, 2);
  const read = await host.call({ kind: "get", ...prior.key });
  assert.equal(read.status, "artifact");
  assert.equal(read.feedback.status, "ready");
  assert.equal(read.feedback.entries[0]?.provenance, "ai");
  assert.equal(read.feedback.entries[0]?.interpretation, null);
  const manual = await host.call({ kind: "manual", ...fresh.key, provenance: "environment", attribution: "Test runner",
    text: "All checks passed", interpretation: "Try the edge case." });
  assert.equal(manual.status, "artifact");
  const interpret = { kind: "interpret", ...prior.key, interpretation: "I will check this myself." };
  const interpreted = await host.call(interpret);
  assert.equal(interpreted.status, "artifact");
  assert.equal(interpreted.feedback.status, "ready");
  assert.equal(interpreted.feedback.entries.find((item) => item.provenance === "ai")?.interpretation, interpret.interpretation);
  assert.deepEqual(await host.call({ kind: "model", ...fresh.key }), { status: "model", model });
  assert.equal(host.calls.length, callsBefore);
  assert.equal(fs.readFileSync(priorFile, "utf8"), priorArtifact);
  assert.equal(fs.readFileSync(freshFile, "utf8"), freshArtifact);
  assert.equal(fs.existsSync(host.providerData), false);
  host.restart();
  assert.deepEqual(await host.call({ kind: "get", ...prior.key }), interpreted);
  assert.deepEqual(await host.call({ kind: "get", ...fresh.key }), manual);
  assert.equal(fs.existsSync(host.providerData), false);
});

test("re-reads the reference after an awaited catalog lookup and blocks paid critique when it changes", async (t) => {
  for (const change of ["stale", "unavailable"] as const) {
    const host = setup(t);
    const { key, critique } = await host.capture();
    let started!: () => void;
    let release!: () => void;
    const catalogStarted = new Promise<void>((resolve) => { started = resolve; });
    const resume = new Promise<void>((resolve) => { release = resolve; });
    host.sdk.catalog = async () => {
      started();
      await resume;
      return { defaults: { model } };
    };
    const pending = host.call(critique);
    await catalogStarted;
    let expected: string | undefined;
    if (change === "stale") {
      expected = withoutNode();
      fs.writeFileSync(host.provider, expected);
    } else fs.rmSync(host.providerData, { recursive: true });
    release();
    assert.deepEqual(await pending, { status: change === "stale" ? "stale" : "provider_unavailable" });
    assert.equal(host.calls.length, 0);
    assert.equal(fs.existsSync(path.join(host.feedback, `${key.id}.json`)), false);
    assert.deepEqual(fs.readdirSync(host.folder), [`${key.id}.json`]);
    if (expected !== undefined) assert.equal(fs.readFileSync(host.provider, "utf8"), expected);
    else assert.equal(fs.existsSync(host.providerData), false);
  }
});

test("normalizes an async critique failure to unavailable without inference or feedback writes", async (t) => {
  const host = setup(t);
  const { key, critique } = await host.capture();
  host.sdk.catalog = async () => {
    fs.writeFileSync(path.join(host.dataDirectory, "artifact-feedback"), "not a directory");
    return { defaults: { model } };
  };
  assert.deepEqual(await host.call(critique), { status: "unavailable" });
  assert.equal(host.calls.length, 0);
  assert.equal(fs.readFileSync(path.join(host.dataDirectory, "artifact-feedback"), "utf8"), "not a directory");
  assert.deepEqual(fs.readdirSync(host.folder), [`${key.id}.json`]);
});

test("lists corrupt, mismatched, and incompatible artifact rows alongside valid entries without changing files", async (t) => {
  const host = setup(t);
  const { saved, key } = await host.capture();
  const corruptId = randomUUID();
  const wrongPathId = randomUUID();
  const wrongNodeId = randomUUID();
  const incompatibleId = randomUUID();
  const records = [
    [corruptId, "{"],
    [wrongPathId, JSON.stringify({ ...saved.artifact, id: wrongPathId, pathId: "path-other" })],
    [wrongNodeId, JSON.stringify({ ...saved.artifact, id: wrongNodeId, nodeId: "n-other" })],
    [incompatibleId, JSON.stringify({ ...saved.artifact, id: incompatibleId, schemaVersion: ARTIFACT_SCHEMA_VERSION + 1 })],
  ] as const;
  for (const [id, raw] of records) fs.writeFileSync(path.join(host.folder, `${id}.json`), raw);
  const listed = await host.call({ kind: "list", planId: key.planId });
  assert.equal(listed.status, "list");
  assert.equal(listed.entries.length, 5);
  assert.ok(listed.entries.some((entry) => entry.status === "artifact" && entry.summary.id === key.id));
  for (const id of [corruptId, wrongPathId, wrongNodeId]) {
    assert.ok(listed.entries.some((entry) => entry.status === "corrupt" && entry.id === id));
  }
  assert.ok(listed.entries.some((entry) => entry.status === "incompatible" && entry.id === incompatibleId));
  for (const [id, raw] of records) assert.equal(fs.readFileSync(path.join(host.folder, `${id}.json`), "utf8"), raw);
});

test("AI critique uses only the declared rubric and artifact, requires terminal success and persists a separate interpretation step", async (t) => {
  const host = setup(t);
  const { key, critique } = await host.capture();
  const read = { kind: "get", ...key };
  const interpret = { kind: "interpret", ...key, interpretation: "I will test this independently." };
  assert.deepEqual(await host.call(interpret), { status: "conflict" });
  assert.deepEqual(await host.call({ ...critique, rubricId: "not-the-rubric" }), { status: "invalid" });
  assert.deepEqual(await host.call({ kind: "model", ...key }), { status: "model", model });
  assert.equal(host.calls.length, 0);
  for (const configured of [null, { ...model, id: "changed" }]) {
    host.sdk.configured = configured;
    assert.deepEqual(await host.call(critique), { status: "model_unavailable" });
  }
  assert.equal(host.calls.length, 0);
  host.sdk.configured = model;
  const file = path.join(host.feedback, `${key.id}.json`);
  const failures = [completion("error"), completion("aborted"), completion("length"), completion("toolUse"), completion("stop", "\t"),
    completion("stop", "x".repeat(ARTIFACT_LIMITS.feedback + 1)), { ...completion(), content: [{ type: "toolCall" }] }];
  for (const response of failures) {
    host.sdk.complete = async () => response;
    assert.deepEqual(await host.call(critique), { status: "critique_failed" });
    assert.equal(fs.existsSync(file), false);
  }
  host.sdk.complete = async () => { throw new Error("Private provider error"); };
  assert.deepEqual(await host.call(critique), { status: "critique_failed" });
  assert.equal(fs.existsSync(file), false);
  host.sdk.complete = async () => ({ ...completion(), content: [{ type: "thinking", thinking: "not feedback" }, ...completion().content] });
  const result = await host.call(critique);
  assert.equal(result.status, "artifact");
  assert.equal(result.feedback.status, "ready");
  assert.equal(result.feedback.entries.length, 1);
  assert.deepEqual(result.feedback.entries[0], { provenance: "ai", text: "Try another input.", interpretation: null,
    rubric: CRITIQUE_RUBRIC, model, createdAt: result.feedback.entries[0]?.createdAt });
  const request = host.calls.at(-1)!;
  assert.deepEqual(request.model, model);
  assert.equal(request.purpose, "user");
  assert.ok(request.signal && request.options?.maxTokens && request.options.timeoutMs);
  assert.equal(request.options.maxRetries, 0);
  assert.equal(request.context.tools, undefined);
  assert.ok(request.context.systemPrompt?.includes(CRITIQUE_RUBRIC.text));
  assert.deepEqual(request.context.messages.map(({ role, content }) => ({ role, content })), [{ role: "user", content: work.text }]);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /not feedback/);
  assert.deepEqual(await host.call(critique), { status: "conflict" });
  assert.equal(host.calls.length, failures.length + 2);
  host.restart();
  assert.deepEqual(await host.call(read), result);
  assert.deepEqual(await host.call({ ...interpret, interpretation: " " }), { status: "invalid" });
  const interpreted = await host.call(interpret);
  assert.equal(interpreted.status, "artifact");
  assert.equal(interpreted.feedback.status, "ready");
  assert.equal(interpreted.feedback.entries[0]?.interpretation, interpret.interpretation);
  assert.deepEqual(await host.call(interpret), { status: "conflict" });
  host.restart();
  assert.deepEqual(await host.call(read), interpreted);
  assert.equal(fs.readFileSync(host.provider, "utf8"), fixture);
  assert.deepEqual(host.planCall({ kind: "get", id: key.planId }), { status: "plan", plan: host.plan });
});

test("blocks duplicate in-flight critique, merges manual feedback, and does not persist after deactivation", async (t) => {
  const host = setup(t);
  const start = async () => {
    const { key, critique } = await host.capture();
    let finish!: (result: unknown) => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const reply = new Promise<unknown>((resolve) => { finish = resolve; });
    host.sdk.complete = () => { started(); return reply; };
    const pending = host.call(critique);
    await ready;
    return { key, critique, pending, finish };
  };
  const active = await start();
  assert.deepEqual(await host.call(active.critique), { status: "busy" });
  assert.equal(host.calls.length, 1);
  assert.equal((await host.call({ kind: "manual", ...active.key, provenance: "audience", attribution: "Test audience",
    text: "Too fast", interpretation: "Pause after the example" })).status, "artifact");
  active.finish(completion());
  const merged = await active.pending;
  assert.equal(merged.status, "artifact");
  assert.equal(merged.feedback.status, "ready");
  assert.deepEqual(merged.feedback.entries.map(({ provenance }) => provenance), ["audience", "ai"]);
  const cancelled = await start();
  host.dispose();
  assert.equal(host.calls.at(-1)?.signal?.aborted, true);
  cancelled.finish(completion());
  assert.deepEqual(await cancelled.pending, { status: "critique_failed" });
  assert.ok(!fs.existsSync(path.join(host.feedback, `${cancelled.key.id}.json`)));
});

test("rejects invalid record identity, newer or corrupt files, and stays within the artifact cap", async (t) => {
  const host = setup(t);
  const { saved, key, critique } = await host.capture();
  const read = { kind: "get", ...key };
  const artifactFile = path.join(host.folder, `${key.id}.json`);
  for (const [raw, status] of [["{", "corrupt"], ['{"schemaVersion":2}', "incompatible"], [JSON.stringify({ ...saved.artifact, nodeId: "wrong-unit" }), "corrupt"]] as const) {
    fs.writeFileSync(artifactFile, raw);
    assert.deepEqual(await host.call(read), { status });
    assert.deepEqual(await host.call(critique), { status });
    assert.equal(fs.readFileSync(artifactFile, "utf8"), raw);
  }
  fs.writeFileSync(artifactFile, JSON.stringify(saved.artifact));
  fs.mkdirSync(host.feedback, { recursive: true });
  const feedbackFile = path.join(host.feedback, `${key.id}.json`);
  for (const [raw, status] of [["{", "corrupt"], ['{"schemaVersion":2}', "incompatible"]] as const) {
    fs.writeFileSync(feedbackFile, raw);
    assert.deepEqual(await host.call(read), { ...saved, feedback: { status } });
    assert.deepEqual(await host.call(critique), { status });
    assert.equal(fs.readFileSync(feedbackFile, "utf8"), raw);
  }
  assert.equal(host.sdk.catalogs, 0);
  assert.equal(host.calls.length, 0);
  for (let i = 1; i < MAX_ARTIFACTS_PER_PLAN; i++) assert.equal((await host.call(host.submit)).status, "artifact");
  assert.deepEqual(await host.call(host.submit), { status: "limit" });
  const list = await host.call({ kind: "list", planId: key.planId });
  assert.equal(list.status, "list");
  assert.equal(list.entries.length, MAX_ARTIFACTS_PER_PLAN);
});
