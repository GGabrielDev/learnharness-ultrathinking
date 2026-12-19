import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { activate } from "../src/backend.ts";
import { EXCERPT_LIMITS, EXCERPT_OPERATION, EXCERPT_PROVENANCE, EXCERPT_SCHEMA_VERSION, MAX_EXCERPTS_PER_SESSION } from "../src/excerpts.ts";
import type { ExcerptResult } from "../src/excerpts.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanFields, PlanResult, PracticePlan } from "../src/practice.ts";
import { SESSION_PLAN_CANDIDATE_LIMIT, SESSION_PLAN_OPERATION } from "../src/session-companion.ts";
import type { SessionPlansResult } from "../src/session-companion.ts";
import { SESSION_OPERATION } from "../src/sessions.ts";
import type { SessionResult } from "../src/sessions.ts";

const fixtureRaw = fs.readFileSync(new URL("./fixtures/velora/path-velora-beads.json", import.meta.url), "utf8");
const parsedFixture = JSON.parse(fixtureRaw);
const unit = { pathId: "path-velora-beads", moduleId: "module-velora-operations", nodeId: "n-velora-holistic" };
const fields: PlanFields = {
  objective: "Explain one transfer", method: "retrieval", attemptStatus: "not_started",
  evidence: "One written example", feedbackSource: "none", reflection: "",
};
const link = (chatId: string, kind: "teaching" | "practice" = "teaching") => ({
  chatId, kind, label: chatId, createdAt: parsedFixture.path.updatedAt,
});

function resolved(result: SessionPlansResult): Extract<SessionPlansResult, { status: "resolved" }> {
  assert.equal(result.status, "resolved");
  if (result.status !== "resolved") throw new Error("unexpected invalid result");
  return result;
}

function setup(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ultrathinking-companion-"));
  const dataDirectory = path.join(root, "ultrathinking", "data");
  const providerData = path.join(root, "learning-path", "data");
  const recordPath = path.join(providerData, "paths", `${unit.pathId}.json`);
  fs.mkdirSync(path.dirname(recordPath), { recursive: true });
  fs.writeFileSync(recordPath, fixtureRaw);
  const operations = new Map<string, (input?: unknown) => unknown>();
  const controller = new AbortController();
  let native: unknown[] = [];
  let hostThrows = false;
  let reads = 0;
  const ctx = {
    directory: path.join(root, "ultrathinking", "dist"), dataDirectory, signal: controller.signal,
    handle(name: string, handler: (input?: unknown) => unknown) {
      assert.ok(!operations.has(name), `Duplicate handler: ${name}`);
      operations.set(name, handler);
      return () => operations.delete(name);
    },
    learning: {
      listSessions() {
        reads += 1;
        if (hostThrows) throw new Error("host summaries unavailable");
        return native;
      },
      getSession() { return assert.fail("transcript reads are not allowed"); },
    },
    get inference() { return assert.fail("inference must not be used"); },
    get agents() { return assert.fail("agents must not be used"); },
    get workers() { return assert.fail("workers must not be used"); },
  } as unknown as PluginBackendContext;
  let dispose = activate(ctx);
  t.after(() => { dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  const planCall = (input: unknown) => operations.get(PRACTICE_OPERATION)!(input) as PlanResult;
  const sessionCall = (input: unknown) => operations.get(SESSION_OPERATION)!(input) as SessionResult;
  return {
    controller, dataDirectory, providerData, recordPath, planCall, sessionCall,
    resolve: (input: unknown) => operations.get(SESSION_PLAN_OPERATION)?.(input) as SessionPlansResult,
    excerpt: (input: unknown) => operations.get(EXCERPT_OPERATION)?.(input) as ExcerptResult,
    restart() { dispose(); dispose = activate(ctx); },
    dispose: () => dispose(),
    raw: () => fs.readFileSync(recordPath, "utf8"),
    reads: () => reads,
    putFixture(edit?: (record: typeof parsedFixture) => void) {
      const record = JSON.parse(fixtureRaw);
      if (edit) edit(record);
      const text = JSON.stringify(record);
      fs.mkdirSync(path.dirname(recordPath), { recursive: true });
      fs.writeFileSync(recordPath, text);
      return text;
    },
    setNative(value: unknown[]) { native = value; },
    setHostThrows(value: boolean) { hostThrows = value; },
    createPlan(overrides: Partial<PlanFields> = {}): PracticePlan {
      const result = planCall({ kind: "create", unit, fields: { ...fields, ...overrides } });
      assert.equal(result.status, "plan");
      if (result.status !== "plan") throw new Error("plan creation failed");
      return result.plan;
    },
    remember(planId: string, chatId: string) {
      assert.deepEqual(sessionCall({ kind: "remember", planId, chatId }), { status: "saved" });
    },
    planFile: (planId: string) => path.join(dataDirectory, "plans", `${planId}.json`),
    sessionFile: (planId: string) => path.join(dataDirectory, "sessions", `${planId}.json`),
    excerptFolder: (sessionId: string) => path.join(dataDirectory, "excerpts", sessionId),
  };
}

const validExcerpt = (sessionId: string, planId: string | null, overrides: Record<string, unknown> = {}) => ({
  kind: "create", planId, sessionId, sessionKind: "teaching",
  source: { kind: "message", messageId: "message-1" },
  selector: { start: 4, end: 20, prefix: "pre ", suffix: " post" },
  text: "Selected tutor text", intent: "retrieval_seed", label: "Seed", note: "Try this later",
  ...overrides,
});

test("resolves multiple linked saved plans with context, bounded scan and explicit link states", (t) => {
  const host = setup(t);
  const fixtureText = host.putFixture((record) => {
    record.path.modules[0].nodes[0].childSessions = [link("chat-a"), link("chat-b", "practice"), link("chat-missing")];
  });
  host.setNative([
    { id: "chat-a", kind: "teach", title: "ignored host title" },
    { id: "chat-b", kind: "practice" },
    { id: "chat-unlinked", kind: "teach" },
  ]);
  const planA = host.createPlan({ objective: "Plan A objective", evidence: "Plan A evidence" });
  const planB = host.createPlan({ objective: "Plan B objective", method: "drill", evidence: "" });
  host.remember(planA.id, "chat-a");
  const readsBefore = host.reads();
  const result = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(result.state, "linked");
  assert.equal(result.sessionState, "current");
  assert.equal(result.providerState, "ready");
  assert.equal(result.candidates.length, 2);
  assert.equal(result.total, 2);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.issues, { corrupt: 0, incompatible: 0, unavailable: 0 });
  const a = result.candidates.find((candidate) => candidate.planId === planA.id)!;
  const b = result.candidates.find((candidate) => candidate.planId === planB.id)!;
  assert.equal(a.availability, "verified");
  assert.equal(a.linkSource, "both");
  assert.equal(a.plan?.objective, "Plan A objective");
  assert.equal(a.plan?.method, "retrieval");
  assert.equal(a.plan?.evidence, "Plan A evidence");
  assert.equal(a.plan?.unitTitle, parsedFixture.path.modules[0].nodes[0].title);
  assert.equal(a.plan?.revision, 1);
  assert.equal(a.unitState, "current");
  assert.deepEqual(a.sourceAnchor, parsedFixture.path.modules[0].nodes[0].sourceAnchor);
  assert.equal(b.availability, "verified");
  assert.equal(b.linkSource, "provider");
  assert.equal(b.plan?.objective, "Plan B objective");
  assert.doesNotMatch(JSON.stringify(result), /ignored host title|host-private/);

  const practiceResult = resolved(host.resolve({ kind: "resolve", chatId: "chat-b", sessionKind: "practice" }));
  assert.equal(practiceResult.state, "linked");
  assert.equal(practiceResult.candidates.length, 2);
  assert.ok(practiceResult.candidates.every((candidate) => candidate.availability === "verified"));

  const unlinked = resolved(host.resolve({ kind: "resolve", chatId: "chat-unlinked", sessionKind: "teaching" }));
  assert.equal(unlinked.state, "unlinked");
  assert.equal(unlinked.sessionState, "current");
  assert.deepEqual(unlinked.candidates, []);

  const missing = resolved(host.resolve({ kind: "resolve", chatId: "chat-missing", sessionKind: "teaching" }));
  assert.equal(missing.state, "missing");
  assert.equal(missing.sessionState, "missing");
  assert.equal(missing.candidates.length, 2);
  assert.ok(missing.candidates.every((candidate) => candidate.availability === "session_missing"));

  const kindChanged = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "practice" }));
  assert.equal(kindChanged.state, "kind_changed");
  assert.equal(kindChanged.sessionState, "kind_changed");
  assert.ok(kindChanged.candidates.every((candidate) => candidate.availability === "kind_changed"));

  assert.equal(host.resolve({ kind: "resolve", chatId: "../bad", sessionKind: "teaching" }).status, "invalid");
  assert.equal(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "other" }).status, "invalid");
  assert.equal(host.resolve(null).status, "invalid");
  assert.equal(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching", extra: true }).status, "invalid");
  assert.ok(host.reads() > readsBefore);
  assert.equal(host.raw(), fixtureText);
  assert.ok(!fs.existsSync(host.excerptFolder("chat-a")));
});

test("distinguishes unverified, provider-unavailable and host-unavailable links without transcript reads", (t) => {
  const host = setup(t);
  host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  host.setNative([{ id: "chat-a", kind: "teach" }, { id: "chat-b", kind: "teach" }]);
  const plan = host.createPlan();
  host.remember(plan.id, "chat-a");

  host.setHostThrows(true);
  const hostDown = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(hostDown.state, "unverified");
  assert.equal(hostDown.sessionState, "host_unavailable");
  assert.equal(hostDown.candidates.length, 1);
  assert.equal(hostDown.candidates[0]?.availability, "unverified");
  assert.equal(hostDown.candidates[0]?.unitState, "current");

  host.setHostThrows(false);
  fs.rmSync(host.providerData, { recursive: true, force: true });
  const providerDown = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(providerDown.state, "provider_unavailable");
  assert.equal(providerDown.providerState, "provider_unavailable");
  assert.equal(providerDown.candidates.length, 1);
  assert.equal(providerDown.candidates[0]?.availability, "unverified");
  assert.equal(providerDown.candidates[0]?.linkSource, "remembered");
  assert.equal(providerDown.candidates[0]?.unitState, "provider_unavailable");
  assert.equal(providerDown.candidates[0]?.sourceAnchor, null);

  const noRemembered = resolved(host.resolve({ kind: "resolve", chatId: "chat-b", sessionKind: "teaching" }));
  assert.equal(noRemembered.state, "provider_unavailable");
  assert.deepEqual(noRemembered.candidates, []);
  assert.ok(!fs.existsSync(host.providerData));
});

test("reports stale, unlinked, corrupt and incompatible saved links without changing files", (t) => {
  const host = setup(t);
  host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  const plan = host.createPlan();
  host.remember(plan.id, "chat-a");

  // Unit exists but its Learning Path link no longer names this session.
  host.putFixture();
  const unlinked = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(unlinked.state, "stale");
  assert.equal(unlinked.candidates[0]?.availability, "unlinked");
  assert.equal(unlinked.candidates[0]?.linkSource, "remembered");
  assert.equal(unlinked.candidates[0]?.unitState, "current");

  // The referenced unit itself was deleted.
  host.putFixture((record) => {
    record.path.modules[0].nodes = record.path.modules[0].nodes.filter((node: { id: string }) => node.id !== unit.nodeId);
    for (const node of record.path.modules[0].nodes) node.interleavesNodeIds = [];
  });
  const stale = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(stale.state, "stale");
  assert.equal(stale.candidates[0]?.availability, "stale");
  assert.equal(stale.candidates[0]?.unitState, "stale");
  assert.equal(stale.candidates[0]?.sourceAnchor, null);

  // Corrupt and newer saved plan records are surfaced and left untouched.
  host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  const planFile = host.planFile(plan.id);
  fs.writeFileSync(planFile, "{");
  const corrupt = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(corrupt.state, "corrupt");
  assert.equal(corrupt.candidates[0]?.availability, "plan_corrupt");
  assert.equal(corrupt.candidates[0]?.plan, null);
  assert.equal(corrupt.issues.corrupt, 1);
  assert.equal(fs.readFileSync(planFile, "utf8"), "{");

  const newer = JSON.stringify({ ...JSON.parse(JSON.stringify(plan)), schemaVersion: 2 });
  fs.writeFileSync(planFile, newer);
  const incompatible = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(incompatible.state, "incompatible");
  assert.equal(incompatible.candidates[0]?.availability, "plan_incompatible");
  assert.equal(incompatible.issues.incompatible, 1);
  assert.equal(fs.readFileSync(planFile, "utf8"), newer);
  fs.writeFileSync(planFile, `${JSON.stringify(plan, null, 2)}\n`);

  // Corrupt remembered associations do not hide a verified Learning Path link.
  const sessionFile = host.sessionFile(plan.id);
  const sessionBefore = fs.readFileSync(sessionFile, "utf8");
  fs.writeFileSync(sessionFile, "{");
  const linkCorrupt = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(linkCorrupt.state, "linked");
  assert.equal(linkCorrupt.candidates[0]?.availability, "verified");
  assert.equal(linkCorrupt.candidates[0]?.linkSource, "provider");
  assert.equal(linkCorrupt.issues.corrupt, 1);
  assert.equal(fs.readFileSync(sessionFile, "utf8"), "{");
  fs.writeFileSync(sessionFile, sessionBefore);

  // Corrupt session file with no provider link reports corrupt instead of unlinked.
  host.putFixture();
  fs.writeFileSync(sessionFile, "{");
  const onlyCorrupt = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(onlyCorrupt.state, "corrupt");
  assert.deepEqual(onlyCorrupt.candidates, []);
  assert.equal(onlyCorrupt.issues.corrupt, 1);
  assert.equal(fs.readFileSync(sessionFile, "utf8"), "{");
  fs.writeFileSync(sessionFile, sessionBefore);

  // Unreadable store directory is reported as unavailable.
  const plansDirectory = path.join(host.dataDirectory, "plans");
  fs.rmSync(plansDirectory, { recursive: true, force: true });
  fs.writeFileSync(plansDirectory, "not a directory");
  const unavailable = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(unavailable.state, "unavailable");
  assert.equal(unavailable.issues.unavailable, 1);
  assert.equal(fs.readFileSync(plansDirectory, "utf8"), "not a directory");
});

test("bounds candidate scanning when many saved plans share a linked unit", (t) => {
  const host = setup(t);
  host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  for (let index = 0; index <= SESSION_PLAN_CANDIDATE_LIMIT; index += 1) {
    host.createPlan({ objective: `Bounded plan ${index}` });
  }
  const result = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(result.state, "linked");
  assert.equal(result.candidates.length, SESSION_PLAN_CANDIDATE_LIMIT);
  assert.equal(result.truncated, true);
  assert.ok(result.total <= SESSION_PLAN_CANDIDATE_LIMIT);
});

test("persists explicit tutor excerpts with provenance, validates input and survives restart", (t) => {
  const host = setup(t);
  const fixtureText = host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  const plan = host.createPlan();
  host.remember(plan.id, "chat-a");
  assert.deepEqual(host.excerpt({ kind: "list", sessionId: "chat-a" }), { status: "list", entries: [], total: 0 });

  const invalid: unknown[] = [
    null, [], { kind: "list", sessionId: "../bad" }, { kind: "list", sessionId: "chat-a", extra: 1 },
    validExcerpt("chat-a", plan.id, { planId: "../bad" }),
    validExcerpt("chat-a", plan.id, { text: " " }),
    validExcerpt("chat-a", plan.id, { text: "x".repeat(EXCERPT_LIMITS.text + 1) }),
    validExcerpt("chat-a", plan.id, { text: "bad \uD800 surrogate" }),
    validExcerpt("chat-a", plan.id, { intent: "human" }),
    validExcerpt("chat-a", plan.id, { label: " padded " }),
    validExcerpt("chat-a", plan.id, { label: "x".repeat(EXCERPT_LIMITS.label + 1) }),
    validExcerpt("chat-a", plan.id, { note: "x".repeat(EXCERPT_LIMITS.note + 1) }),
    validExcerpt("chat-a", plan.id, { provenance: "ai" }),
    validExcerpt("chat-a", plan.id, { source: { kind: "message", messageId: "bad\nid" } }),
    validExcerpt("chat-a", plan.id, { selector: { start: 5, end: 5, prefix: "", suffix: "" } }),
    validExcerpt("chat-a", plan.id, { selector: { start: 1, end: 5, prefix: "x".repeat(EXCERPT_LIMITS.selectorContext + 1), suffix: "" } }),
    validExcerpt("chat-a", plan.id, { sessionKind: "unknown" }),
    validExcerpt("chat-a", plan.id, { sessionId: "bad/session" }),
  ];
  for (const request of invalid) assert.deepEqual(host.excerpt(request), { status: "invalid" }, JSON.stringify(request));
  assert.equal(fs.existsSync(path.join(host.dataDirectory, "excerpts")), false);

  const readsBefore = host.reads();
  const saved = host.excerpt(validExcerpt("chat-a", plan.id));
  assert.equal(saved.status, "excerpt");
  if (saved.status !== "excerpt") throw new Error("excerpt not saved");
  const excerpt = saved.excerpt;
  assert.equal(excerpt.schemaVersion, EXCERPT_SCHEMA_VERSION);
  assert.equal(excerpt.provenance, EXCERPT_PROVENANCE);
  assert.equal(excerpt.planId, plan.id);
  assert.equal(excerpt.sessionId, "chat-a");
  assert.equal(excerpt.sessionKind, "teaching");
  assert.deepEqual(excerpt.source, { kind: "message", messageId: "message-1" });
  assert.deepEqual(excerpt.selector, { start: 4, end: 20, prefix: "pre ", suffix: " post" });
  assert.equal(excerpt.text, "Selected tutor text");
  assert.equal(excerpt.intent, "retrieval_seed");
  assert.equal(excerpt.label, "Seed");
  assert.equal(excerpt.note, "Try this later");
  assert.ok(Number.isFinite(Date.parse(excerpt.createdAt)));
  assert.equal(host.reads(), readsBefore + 1, "saving rechecks the live native session summary");
  const file = path.join(host.excerptFolder("chat-a"), `${excerpt.id}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), excerpt);
  assert.deepEqual(fs.readdirSync(host.excerptFolder("chat-a")), [`${excerpt.id}.json`]);

  const readsBeforeNoPlan = host.reads();
  const noPlan = host.excerpt(validExcerpt("chat-a", null, {
    text: "Another excerpt", intent: "session_observation", source: { kind: "message", messageId: "message-2" },
    selector: { start: 0, end: 15, prefix: "", suffix: " next" }, label: "", note: "",
  }));
  assert.equal(noPlan.status, "excerpt");
  if (noPlan.status !== "excerpt") throw new Error("no-plan excerpt not saved");
  assert.equal(noPlan.excerpt.planId, null);
  assert.equal(noPlan.excerpt.intent, "session_observation");
  assert.equal(host.reads(), readsBeforeNoPlan + 1, "no-plan saves also recheck the native session");

  host.restart();
  const listed = host.excerpt({ kind: "list", sessionId: "chat-a" });
  assert.equal(listed.status, "list");
  if (listed.status !== "list") throw new Error("unexpected list failure");
  assert.equal(listed.total, 2);
  assert.ok(listed.entries.some((entry) => entry.status === "excerpt" && entry.excerpt.id === excerpt.id));
  assert.ok(listed.entries.some((entry) => entry.status === "excerpt" && entry.excerpt.id === noPlan.excerpt.id));
  assert.equal(host.raw(), fixtureText);
  assert.match(fs.readFileSync(path.join(host.dataDirectory, "plans", `${plan.id}.json`), "utf8"), /Explain one transfer/);
});

test("excerpt listing surfaces corrupt and newer records and enforces the per-session cap", (t) => {
  const host = setup(t);
  host.putFixture();
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  const first = host.excerpt(validExcerpt("chat-a", null));
  const second = host.excerpt(validExcerpt("chat-a", null, { source: { kind: "message", messageId: "message-2" } }));
  assert.equal(first.status, "excerpt");
  assert.equal(second.status, "excerpt");
  const folder = host.excerptFolder("chat-a");
  const corruptId = randomUUID();
  const newerId = randomUUID();
  fs.writeFileSync(path.join(folder, `${corruptId}.json`), "{");
  fs.writeFileSync(path.join(folder, `${newerId}.json`), '{"schemaVersion":2}');
  fs.writeFileSync(path.join(folder, "not-an-excerpt.txt"), "ignored");
  const listed = host.excerpt({ kind: "list", sessionId: "chat-a" });
  assert.equal(listed.status, "list");
  if (listed.status !== "list") throw new Error("unexpected list failure");
  assert.equal(listed.total, 4);
  assert.ok(listed.entries.some((entry) => entry.status === "corrupt" && entry.id === corruptId));
  assert.ok(listed.entries.some((entry) => entry.status === "incompatible" && entry.id === newerId));
  assert.equal(fs.readFileSync(path.join(folder, `${corruptId}.json`), "utf8"), "{");
  assert.equal(fs.readFileSync(path.join(folder, `${newerId}.json`), "utf8"), '{"schemaVersion":2}');

  for (let index = listed.total; index < MAX_EXCERPTS_PER_SESSION; index += 1) {
    assert.equal(host.excerpt(validExcerpt("chat-a", null, {
      source: { kind: "message", messageId: `message-${index}` }, text: `Excerpt ${index}`,
    })).status, "excerpt");
  }
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", null)), { status: "limit" });
  const full = host.excerpt({ kind: "list", sessionId: "chat-a" });
  assert.equal(full.status, "list");
  if (full.status === "list") assert.equal(full.entries.length, MAX_EXCERPTS_PER_SESSION);

  const root = path.join(host.dataDirectory, "excerpts");
  const backup = path.join(host.dataDirectory, "excerpts-backup");
  fs.renameSync(root, backup);
  fs.writeFileSync(root, "not a directory");
  assert.deepEqual(host.excerpt({ kind: "list", sessionId: "chat-a" }), { status: "unavailable" });
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", null)), { status: "unavailable" });
  assert.equal(fs.readFileSync(root, "utf8"), "not a directory");
});

test("excerpt saves require current verifiable plan links and refuse invalid, stale or unverified links without writing", (t) => {
  const host = setup(t);
  host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  const remembered = host.createPlan({ objective: "Remembered plan" });
  const providerOnly = host.createPlan({ objective: "Provider-only plan" });
  host.remember(remembered.id, "chat-a");

  assert.deepEqual(host.excerpt(validExcerpt("chat-a", randomUUID())), { status: "plan_not_found" });
  host.setNative([{ id: "chat-a", kind: "teach" }, { id: "chat-other", kind: "teach" }]);
  assert.deepEqual(host.excerpt(validExcerpt("chat-other", remembered.id)), { status: "plan_unlinked" });
  host.setNative([{ id: "chat-a", kind: "practice" }]);
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id, { sessionKind: "practice" })), { status: "kind_changed" });
  host.setNative([{ id: "chat-a", kind: "teach" }]);

  // Remembered associations are not accepted when Learning Path cannot verify the path/node.
  fs.rmSync(host.providerData, { recursive: true, force: true });
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "provider_unavailable" });
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", providerOnly.id)), { status: "provider_unavailable" });
  assert.equal(fs.existsSync(host.excerptFolder("chat-a")), false, "unverified plan saves do not write excerpts");

  // Corrupt remembered associations are distinguished from unlinked.
  const sessionFile = host.sessionFile(remembered.id);
  const sessionBytes = fs.readFileSync(sessionFile, "utf8");
  fs.writeFileSync(sessionFile, "{");
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "links_corrupt" });
  assert.equal(fs.readFileSync(sessionFile, "utf8"), "{");
  fs.writeFileSync(sessionFile, JSON.stringify({ schemaVersion: 2 }));
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "links_incompatible" });
  fs.writeFileSync(sessionFile, sessionBytes);

  // Restore the provider, then delete the unit: stale link is refused.
  host.putFixture();
  host.putFixture((record) => {
    record.path.modules[0].nodes = record.path.modules[0].nodes.filter((node: { id: string }) => node.id !== unit.nodeId);
    for (const node of record.path.modules[0].nodes) node.interleavesNodeIds = [];
  });
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "plan_stale" });
  fs.rmSync(host.recordPath);
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "plan_stale" });

  // Corrupt and newer plan records are refused without writes.
  host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  const planFile = host.planFile(remembered.id);
  fs.writeFileSync(planFile, "{");
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "plan_corrupt" });
  assert.equal(fs.readFileSync(planFile, "utf8"), "{");
  fs.writeFileSync(planFile, JSON.stringify({ schemaVersion: 2 }));
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "plan_incompatible" });
  assert.equal(fs.readFileSync(planFile, "utf8"), JSON.stringify({ schemaVersion: 2 }));
  fs.writeFileSync(planFile, `${JSON.stringify(remembered, null, 2)}\n`);

  // Corrupt and newer Learning Path path records are unverifiable without writes.
  fs.writeFileSync(host.recordPath, "{");
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "provider_unavailable" });
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), "{");
  fs.writeFileSync(host.recordPath, JSON.stringify({ schemaVersion: 2 }));
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", remembered.id)), { status: "provider_unavailable" });
  assert.equal(fs.readFileSync(host.recordPath, "utf8"), JSON.stringify({ schemaVersion: 2 }));
  assert.equal(fs.existsSync(host.excerptFolder("chat-a")), false, "rejected plan saves wrote nothing");

  // A current provider path/node and native session accept the explicit plan choice.
  host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  const accepted = host.excerpt(validExcerpt("chat-a", remembered.id));
  assert.equal(accepted.status, "excerpt");
  assert.equal(accepted.status === "excerpt" ? accepted.excerpt.planId : null, remembered.id);
  const files = fs.readdirSync(host.excerptFolder("chat-a"));
  assert.equal(files.length, 1, "only the verified save wrote an excerpt");
});

test("excerpt saves recheck the live native session after panel resolution and reject without writing", (t) => {
  const host = setup(t);
  const fixtureText = host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  const plan = host.createPlan();
  host.remember(plan.id, "chat-a");

  const resolvedBefore = resolved(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }));
  assert.equal(resolvedBefore.state, "linked");
  assert.equal(resolvedBefore.candidates[0]?.availability, "verified");

  // The native session disappears after the panel snapshot: linked and no-plan saves reject.
  host.setNative([]);
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", plan.id)), { status: "session_missing" });
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", null)), { status: "session_missing" });
  assert.equal(fs.existsSync(host.excerptFolder("chat-a")), false, "missing-session saves write nothing");

  // The native session changes kind after the panel snapshot.
  host.setNative([{ id: "chat-a", kind: "practice" }]);
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", plan.id)), { status: "session_kind_changed" });
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", null)), { status: "session_kind_changed" });
  assert.equal(fs.existsSync(host.excerptFolder("chat-a")), false, "changed-kind saves write nothing");

  // Host summary reads can fail independently of Learning Path.
  host.setHostThrows(true);
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", plan.id)), { status: "session_unavailable" });
  assert.deepEqual(host.excerpt(validExcerpt("chat-a", null)), { status: "session_unavailable" });
  assert.equal(fs.existsSync(host.excerptFolder("chat-a")), false, "unavailable-host saves write nothing");

  // After both native session and plan links revalidate, linked and explicit no-plan saves succeed.
  host.setHostThrows(false);
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  const linked = host.excerpt(validExcerpt("chat-a", plan.id));
  assert.equal(linked.status, "excerpt");
  const noPlan = host.excerpt(validExcerpt("chat-a", null, {
    source: { kind: "message", messageId: "message-2" }, text: "No-plan excerpt", intent: "session_observation", label: "", note: "",
  }));
  assert.equal(noPlan.status, "excerpt");
  if (noPlan.status === "excerpt") {
    assert.equal(noPlan.excerpt.planId, null);
    assert.equal(noPlan.excerpt.sessionKind, "teaching");
  }
  assert.equal(fs.readdirSync(host.excerptFolder("chat-a")).length, 2, "only revalidated saves wrote excerpts");
  assert.equal(host.raw(), fixtureText);
});

test("companion operations are read-only against Learning Path and stop after activation abort", (t) => {
  const host = setup(t);
  const fixtureText = host.putFixture((record) => { record.path.modules[0].nodes[0].childSessions = [link("chat-a")]; });
  host.setNative([{ id: "chat-a", kind: "teach" }]);
  const plan = host.createPlan();
  host.remember(plan.id, "chat-a");
  const created = host.excerpt(validExcerpt("chat-a", plan.id));
  assert.equal(created.status, "excerpt");
  assert.equal(host.raw(), fixtureText);
  const before = fs.readdirSync(host.excerptFolder("chat-a")).length;
  host.controller.abort();
  assert.throws(() => host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }), /no longer active/);
  assert.throws(() => host.excerpt({ kind: "list", sessionId: "chat-a" }), /no longer active/);
  assert.throws(() => host.excerpt(validExcerpt("chat-a", plan.id)), /no longer active/);
  assert.equal(fs.readdirSync(host.excerptFolder("chat-a")).length, before);
  host.dispose();
  assert.equal(host.resolve({ kind: "resolve", chatId: "chat-a", sessionKind: "teaching" }), undefined);
  assert.equal(host.excerpt({ kind: "list", sessionId: "chat-a" }), undefined);
  assert.equal(host.raw(), fixtureText);
});
