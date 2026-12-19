import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrontendDouble } from "./frontend-double.ts";
import { mountExperiments } from "../src/experiment-view.ts";
import {
  EMPTY_EXPERIMENT_FILTERS, EXPERIMENT_OPERATION, buildExperimentExport, compareExperimentSources,
  readExperimentRequest, summarizeExperiment,
} from "../src/experiments.ts";
import type {
  CompletedExperimentAttempt, Experiment, ExperimentFeedback, ExperimentIndependentEvidence, ExperimentRecordSource,
  ExperimentRequest, ExperimentResult, ExperimentTaskContext,
} from "../src/experiments.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanRequest, PracticePlan } from "../src/practice.ts";
import { mountPracticePlans } from "../src/practice-view.ts";
import { assertPanes } from "./pane-assertions.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function flush(): Promise<void> { for (let index = 0; index < 5; index += 1) await tick(); }

const baseTime = "2026-01-15T10:00:00.000Z";
const plan: PracticePlan = {
  schemaVersion: 1, id: "f0c5196b-d169-4969-a57f-e283fb62f213", revision: 1,
  pathId: "path-velora-beads", nodeId: "n-velora-holistic", unitTitle: "Velora unit",
  objective: "Compare practice methods", method: "retrieval", attemptStatus: "in_progress",
  evidence: "Try checked problems", feedbackSource: "none", reflection: "",
  createdAt: baseTime, updatedAt: baseTime,
};
const otherUnit = { pathId: "path-velora-beads", nodeId: "n-bridge" };
const otherUnitTitle = "Other unit";
const planTaskContext: ExperimentTaskContext = { objective: plan.objective, evidenceRequirements: plan.evidence };
const ts = (offset: number) => new Date(Date.parse(baseTime) + offset).toISOString();
const eid = (n: number) => `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const aid = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function completed(
  id: string, phase: "before" | "after", method: "retrieval" | "drill" | "direct_practice" | "other",
  confidenceBefore: 0 | 30 | 50 | 70 | 90 | 100, startedAt: string, completedAt: string,
  options: {
    errors?: string[]; feedback?: ExperimentFeedback[]; evidence?: string; reflection?: string;
    taskContext?: ExperimentTaskContext | null; independentEvidence?: ExperimentIndependentEvidence | null;
  } = {},
): CompletedExperimentAttempt {
  return {
    id, status: "completed", phase, method, confidenceBefore, startedAt, completedAt, planRevision: plan.revision,
    taskContext: options.taskContext === undefined ? planTaskContext : options.taskContext,
    performanceEvidence: options.evidence ?? "Learner checked a set of problems.", errorCategories: options.errors ?? [],
    independentEvidence: options.independentEvidence === undefined ? null : options.independentEvidence,
    feedback: options.feedback ?? [], reflection: options.reflection ?? "Reflection on the attempt.",
  };
}

function pending(
  id: string, startedAt: string, confidenceBefore: 0 | 30 | 50 | 70 | 90 | 100,
  taskContext: ExperimentTaskContext | null = planTaskContext,
): Experiment["attempts"][number] {
  return {
    id, status: "pending", phase: "before", method: "retrieval", confidenceBefore, startedAt,
    planRevision: plan.revision, taskContext,
  };
}

function seededSources(): { experiments: Experiment[]; revision: number; extraSources: ExperimentRecordSource[]; otherExperiment: Experiment } {
  const currentExperiment: Experiment = {
    id: eid(1), question: "Does retrieval reduce missed steps?", createdAt: ts(0),
    attempts: [
      completed(aid(2), "after", "drill", 90, ts(3), ts(4), {
        errors: ["step missed", "Sign error"],
        feedback: [
          { provenance: "ai", attribution: "AI note", text: "Try a simpler layout." },
          { provenance: "environment", attribution: "Answer key", text: "One mismatch." },
        ],
        evidence: "Follow-up checked set.", reflection: "After reflection.",
        independentEvidence: { provenance: "human", attribution: "Peer observer", observation: "Solved the follow-up unaided." },
      }),
      completed(aid(1), "before", "retrieval", 50, ts(1), ts(2), {
        errors: ["Step missed"],
        feedback: [{ provenance: "human", attribution: "Peer", text: "Check the second line." }],
        evidence: "Baseline checked set.", reflection: "Baseline reflection.",
        independentEvidence: { provenance: "environment", attribution: "Answer key", observation: "Three of six matched." },
      }),
    ],
  };
  const otherExperiment: Experiment = {
    id: eid(2), question: "Does direct practice help?", createdAt: ts(10),
    attempts: [
      completed(aid(4), "after", "other", 70, ts(13), ts(14), {
        evidence: "Other unit follow-up.", reflection: "Other after.",
      }),
      completed(aid(3), "before", "retrieval", 30, ts(11), ts(12), {
        errors: ["Step missed"],
        feedback: [{ provenance: "audience", attribution: "New learner", text: "Needed an example." }],
        evidence: "Other unit baseline.", reflection: "Other before.",
      }),
    ],
  };
  return {
    experiments: [currentExperiment], revision: 1,
    extraSources: [{
      planId: "d0c5196b-d169-4969-a57f-e283fb62f214", pathId: otherUnit.pathId, nodeId: otherUnit.nodeId,
      unitTitle: otherUnitTitle, experiment: otherExperiment,
    }],
    otherExperiment,
  };
}

type MockOptions = { seed?: ReturnType<typeof seededSources> | null };

function setupMock(options: MockOptions = {}) {
  const host = createFrontendDouble();
  const seed = options.seed ?? null;
  let experiments: Experiment[] = seed ? structuredClone(seed.experiments) : [];
  let extraSources: ExperimentRecordSource[] = seed ? structuredClone(seed.extraSources) : [];
  let revision = seed ? seed.revision : 0;
  let clock = 1000;
  let sequence = 100;
  const nextId = () => `c0c00000-0000-4000-8000-${(sequence++).toString(16).padStart(12, "0")}`;
  const nextTimestamp = () => ts(clock++);
  const experimentCalls: ExperimentRequest[] = [];
  const planCalls: PlanRequest[] = [];
  const gates = new Map<string, Promise<void>[]>();
  const failures = new Map<string, ExperimentResult>();
  function holdNext(kind: string): () => void {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => { release = resolve; });
    const queue = gates.get(kind) ?? [];
    queue.push(promise);
    gates.set(kind, queue);
    return release;
  }
  function failNext(kind: string, result: ExperimentResult): void { failures.set(kind, result); }
  function experimentResult(experiment: Experiment): ExperimentResult {
    return { status: "experiment", revision, experiment: structuredClone(experiment) };
  }
  function sources(): ExperimentRecordSource[] {
    return [
      ...experiments.map((experiment) => ({
        planId: plan.id, pathId: plan.pathId, nodeId: plan.nodeId, unitTitle: plan.unitTitle, experiment,
      })),
      ...extraSources,
    ];
  }
  host.setCall(async (operation, input) => {
    if (operation === PRACTICE_OPERATION) {
      const request = input as PlanRequest;
      planCalls.push(request);
      if (request.kind === "list") {
        return { status: "list", total: 1, entries: [{ status: "plan", summary: {
          id: plan.id, objective: plan.objective, unitTitle: plan.unitTitle, attemptStatus: plan.attemptStatus,
        } }] };
      }
      if (request.kind === "get") return { status: "plan", plan };
      assert.fail(`Unexpected practice request ${request.kind}`);
    }
    assert.equal(operation, EXPERIMENT_OPERATION);
    const request = readExperimentRequest(input);
    assert.ok(request, `UI sent invalid experiment request: ${JSON.stringify(input)?.slice(0, 200)}`);
    experimentCalls.push(request);
    let result: ExperimentResult;
    const failure = failures.get(request.kind);
    if (failure) {
      failures.delete(request.kind);
      result = failure;
    } else if (request.kind === "compare") {
      const computed = compareExperimentSources(sources(), request.filters);
      result = {
        status: "comparison", comparison: computed.comparison, facets: computed.facets,
        truncated: false, categoriesTruncated: computed.categoriesTruncated,
        issues: { corrupt: 0, incompatible: 0, unavailable: 0, stale: 0 },
      };
    } else if (request.planId !== plan.id) {
      result = { status: "not_found" };
    } else if (request.kind === "list") {
      result = { status: "list", revision, experiments: experiments.map(summarizeExperiment) };
    } else if (request.kind === "get") {
      const experiment = experiments.find(({ id }) => id === request.experimentId);
      if (experiment) result = experimentResult(experiment);
      else result = { status: "not_found" };
    } else if (request.kind === "export") {
      const experiment = experiments.find(({ id }) => id === request.experimentId);
      if (experiment) {
        const content = `${JSON.stringify(buildExperimentExport({
          planId: plan.id, pathId: plan.pathId, nodeId: plan.nodeId, unitTitle: plan.unitTitle, experiment,
        }), null, 2)}\n`;
        result = {
          status: "export", filename: `ultrathinking-experiment-${experiment.id}.json`, mediaType: "application/json",
          content, bytes: Buffer.byteLength(content, "utf8"),
        };
      } else result = { status: "not_found" };
    } else if (request.planRevision !== plan.revision || request.revision !== revision) {
      result = { status: "conflict" };
    } else if (request.kind === "create") {
      const experiment: Experiment = { id: nextId(), question: request.question, createdAt: nextTimestamp(), attempts: [] };
      experiments = [experiment, ...experiments];
      revision += 1;
      result = experimentResult(experiment);
    } else if (request.kind === "begin") {
      const index = experiments.findIndex(({ id }) => id === request.experimentId);
      const target = experiments[index];
      if (target) {
        if (target.attempts.some(({ status }) => status === "pending")) result = { status: "conflict" };
        else {
          const updated: Experiment = {
            ...target,
            attempts: [{
              id: nextId(), status: "pending", phase: request.phase, method: request.method,
              confidenceBefore: request.confidence, startedAt: nextTimestamp(), planRevision: request.planRevision,
              taskContext: { objective: plan.objective, evidenceRequirements: plan.evidence },
            }, ...target.attempts],
          };
          experiments[index] = updated;
          revision += 1;
          result = experimentResult(updated);
        }
      } else result = { status: "not_found" };
    } else if (request.kind === "complete") {
      const experimentIndex = experiments.findIndex(({ id }) => id === request.experimentId);
      const experiment = experiments[experimentIndex];
      const attempt = experiment?.attempts.find(({ id }) => id === request.attemptId);
      if (experiment && attempt) {
        if (attempt.status === "pending") {
          const finished: CompletedExperimentAttempt = {
            id: attempt.id, status: "completed", phase: attempt.phase, method: attempt.method,
            confidenceBefore: attempt.confidenceBefore, startedAt: attempt.startedAt,
            planRevision: attempt.planRevision, taskContext: attempt.taskContext ? { ...attempt.taskContext } : null,
            completedAt: nextTimestamp(), performanceEvidence: request.performanceEvidence, errorCategories: request.errorCategories,
            independentEvidence: request.independentEvidence ? { ...request.independentEvidence } : null,
            feedback: request.feedback, reflection: request.reflection,
          };
          const updated: Experiment = {
            ...experiment, attempts: experiment.attempts.map((item) => item.id === attempt.id ? finished : item),
          };
          experiments[experimentIndex] = updated;
          revision += 1;
          result = experimentResult(updated);
        } else result = { status: "conflict" };
      } else result = { status: "not_found" };
    } else {
      const experimentIndex = experiments.findIndex(({ id }) => id === request.experimentId);
      const experiment = experiments[experimentIndex];
      const attempt = experiment?.attempts.find(({ id }) => id === request.attemptId);
      if (experiment && attempt) {
        if (attempt.status === "pending") {
          const updated: Experiment = { ...experiment, attempts: experiment.attempts.filter(({ id }) => id !== attempt.id) };
          experiments[experimentIndex] = updated;
          revision += 1;
          result = experimentResult(updated);
        } else result = { status: "conflict" };
      } else result = { status: "not_found" };
    }
    const queue = gates.get(request.kind);
    if (queue?.length) await queue.shift();
    return result;
  });
  return {
    host, experimentCalls, planCalls, holdNext, failNext,
    state: () => ({ revision, experiments, extraSources }),
    setExtraSources(value: ExperimentRecordSource[]) { extraSources = value; },
    prependExperiment(experiment: Experiment): void {
      experiments = [experiment, ...experiments];
      revision += 1;
    },
  };
}

function buttons(root: HTMLElement): HTMLButtonElement[] {
  return [...root.querySelectorAll("button")] as unknown as HTMLButtonElement[];
}
function findButton(root: HTMLElement, text: string): HTMLButtonElement | undefined {
  return buttons(root).find((button) => button.textContent === text);
}
function requireButton(root: HTMLElement, text: string): HTMLButtonElement {
  const found = findButton(root, text);
  assert.ok(found, `button not found: ${text}; present: ${buttons(root).map((button) => button.textContent).join(" | ")}`);
  return found;
}
function field<T extends HTMLElement>(root: HTMLElement, label: string): T {
  const found = root.querySelector<T>(`[aria-label="${label}"]`);
  assert.ok(found, `field not found: ${label}`);
  return found;
}
function typeInto(host: ReturnType<typeof createFrontendDouble>, root: HTMLElement, label: string, value: string): void {
  const target = field<HTMLInputElement | HTMLTextAreaElement>(root, label);
  target.value = value;
  target.dispatchEvent(new host.Event("input") as unknown as globalThis.Event);
}
function changeSelect(host: ReturnType<typeof createFrontendDouble>, root: HTMLElement, label: string, value: string): void {
  const target = field<HTMLSelectElement>(root, label);
  const option = [...target.querySelectorAll("option")].find((entry) => entry.value === value);
  assert.ok(option, `option not found for ${label}: ${value}`);
  for (const entry of [...target.querySelectorAll("option")]) {
    if (entry !== option) entry.selected = false;
  }
  option.selected = true;
  target.dispatchEvent(new host.Event("change") as unknown as globalThis.Event);
}
function observeReadout(root: HTMLElement, label: string): HTMLElement {
  const found = root.querySelector(`[aria-label="${label}"]`);
  assert.ok(found, `confidence readout not found: ${label}`);
  return found as HTMLElement;
}

test("saved-plan UI loads experiments lazily, captures confidence before completion, and exports/disposes cleanly", async () => {
  const mock = setupMock();
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountPracticePlans(host.ctx)(container, controller.signal) as () => void;
  await flush();
  requireButton(container, "Compare practice methods — Velora unit (In progress)").click();
  await flush();
  const section = container.querySelector<HTMLElement>('[aria-label="Experiments and method comparison"]');
  assert.ok(section);
  assert.match(section.textContent ?? "", /nothing here changes Learning Path progression or declares mastery/);
  assert.equal(mock.experimentCalls.length, 0, "opening a saved plan must not load experiments until requested");
  assert.equal(findButton(section, "Load experiments")?.textContent, "Load experiments");

  requireButton(section, "Load experiments").click();
  await flush();
  assert.deepEqual(mock.experimentCalls.map(({ kind }) => kind), ["list", "compare"]);
  assert.match(section.textContent ?? "", /No experiments saved for this plan yet/);
  assert.equal(findButton(section, "Create experiment")?.disabled, true, "create is disabled until a question is entered");

  typeInto(host, section, "Experiment question", "Does retrieval reduce missed steps?");
  assert.equal(findButton(section, "Create experiment")?.disabled, false);
  requireButton(section, "Create experiment").click();
  await flush();
  const create = mock.experimentCalls.find(({ kind }) => kind === "create");
  assert.deepEqual(create, {
    kind: "create", planId: plan.id, planRevision: plan.revision, revision: 0,
    question: "Does retrieval reduce missed steps?",
  });
  assert.equal(requireButton(section, "Start attempt (save confidence)").disabled, false,
    "the displayed confidence rating is ready to capture on Start attempt");
  assert.match(section.textContent ?? "", /Start attempt captures the displayed confidence before evidence or feedback/);
  assert.equal(field<HTMLSelectElement>(section, "Confidence before checking feedback").value, "50");

  changeSelect(host, section, "Confidence before checking feedback", "70");
  assert.equal(findButton(section, "Start attempt (save confidence)")?.disabled, false);
  findButton(section, "Start attempt (save confidence)")!.click();
  await flush();
  const begin = mock.experimentCalls.find(({ kind }) => kind === "begin");
  assert.ok(begin?.kind === "begin");
  assert.deepEqual(Object.keys(begin).sort(), ["confidence", "experimentId", "kind", "method", "phase", "planId", "planRevision", "revision"].sort());
  assert.equal(begin.phase, "before");
  assert.equal(begin.method, "retrieval");
  assert.equal(begin.confidence, 70);
  assert.match(section.textContent ?? "", /Pre-feedback confidence \(captured before any evidence or feedback\)/);
  assert.equal(observeReadout(section, "Pre-feedback confidence for pending Before intervention attempt").textContent, "70%");
  assert.match(section.textContent ?? "", /Task context at attempt start/);
  assert.match(section.textContent ?? "", /Captured from the practice plan when this attempt started/);
  assert.match(section.textContent ?? "", /Objective at attempt start:/);
  assert.match(section.textContent ?? "", /Evidence requirements at attempt start:/);
  assert.match(section.textContent ?? "", /Compare practice methods/);
  assert.match(section.textContent ?? "", /Try checked problems/);
  const completeButton = requireButton(section, "Save completed attempt");
  assert.equal(completeButton.disabled, true);
  typeInto(host, section, "Performance evidence (learner-reported)", "Checked six answers against the answer key; four matched.");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, true, "reflection is required too");
  typeInto(host, section, "Error categories", "Step missed, Sign error");
  typeInto(host, section, "Learner reflection", "I still miss the same step when I skip the check.");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, false);
  assert.deepEqual([...field<HTMLSelectElement>(section, "Independent evidence source").options].map((option) => option.value),
    ["none", "human", "environment", "audience"], "AI feedback is never selectable as independent performance evidence");
  typeInto(host, section, "Independent evidence source attribution", "Synthetic answer key");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, true,
    "independent evidence needs a selected external source, not an attribution alone");
  changeSelect(host, section, "Independent evidence source", "environment");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, true,
    "independent evidence needs an observation or result");
  typeInto(host, section, "Independent evidence observation or result", "Four of six answers matched.");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, false);
  requireButton(section, "Feedback by provenance (optional)").click();
  await flush();
  assert.match(section.textContent ?? "", /AI feedback · learner-recorded · not performance evidence/);
  typeInto(host, section, "Human feedback source", "Study partner");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, true, "partial feedback pairs cannot be saved");
  typeInto(host, section, "Human feedback", "The second explanation was clearer.");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, false);
  typeInto(host, section, "Human feedback source", "");
  assert.equal(findButton(section, "Save completed attempt")?.disabled, true);
  typeInto(host, section, "Human feedback source", "Study partner");
  typeInto(host, section, "AI feedback source", "AI critique note");
  typeInto(host, section, "AI feedback", "Show the intermediate step.");
  requireButton(section, "Save completed attempt").click();
  await flush();
  const complete = mock.experimentCalls.find(({ kind }) => kind === "complete");
  assert.ok(complete?.kind === "complete");
  assert.deepEqual(Object.keys(complete).sort(), [
    "attemptId", "errorCategories", "experimentId", "feedback", "independentEvidence", "kind", "performanceEvidence", "planId", "planRevision", "reflection", "revision",
  ].sort());
  assert.equal(complete.performanceEvidence, "Checked six answers against the answer key; four matched.");
  assert.deepEqual(complete.errorCategories, ["Step missed", "Sign error"]);
  assert.deepEqual(complete.independentEvidence, {
    provenance: "environment", attribution: "Synthetic answer key", observation: "Four of six answers matched.",
  }, "the independent evidence travels separately from learner narrative and feedback");
  assert.equal(complete.reflection, "I still miss the same step when I skip the check.");
  assert.deepEqual(complete.feedback, [
    { provenance: "ai", attribution: "AI critique note", text: "Show the intermediate step." },
    { provenance: "human", attribution: "Study partner", text: "The second explanation was clearer." },
  ]);
  assert.deepEqual(mock.experimentCalls.filter(({ kind }) => kind === "begin" || kind === "complete").map(({ kind }) => kind), ["begin", "complete"]);
  assert.match(section.textContent ?? "", /Attempt history \(1 completed\)/);
  const historyToggle = buttons(section).find((button) => button.textContent?.startsWith("Before intervention · Retrieval"));
  assert.ok(historyToggle);
  historyToggle.click();
  await flush();
  assert.match(section.textContent ?? "", /Learner-reported performance evidence · unverified/);
  assert.match(section.textContent ?? "", /AI feedback · learner-recorded · not performance evidence/);
  assert.match(section.textContent ?? "", /Human feedback · learner-recorded/);
  assert.match(section.textContent ?? "", /Step missed/);
  assert.match(section.textContent ?? "", /Checked six answers against the answer key/);
  assert.match(section.textContent ?? "", /Environment source · learner-recorded · unverified/);
  assert.match(section.textContent ?? "", /Source attribution \(learner-recorded\): Synthetic answer key/);
  assert.match(section.textContent ?? "", /Four of six answers matched\./);
  assert.equal(observeReadout(section, "Stored pre-feedback confidence for Before intervention attempt").textContent, "70%");
  assert.match(section.textContent ?? "", /Task context at attempt start/);
  assert.match(section.textContent ?? "", /Objective at attempt start:/);
  assert.match(section.textContent ?? "", /Evidence requirements at attempt start:/);
  assert.match(section.textContent ?? "", /Compare practice methods/);
  assert.match(section.textContent ?? "", /Try checked problems/);
  assert.ok(host.ui.calls.some(({ method }) => method === "mountConfidencePicker"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountConfidenceReadout"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountSegmentedControl"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountSelect"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountBadge"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountDisclosure"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountInput"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountTextarea"));
  assert.ok(host.ui.calls.some(({ method }) => method === "mountMarkdown"));

  // A second, after-intervention attempt then an explicitly discarded pending attempt.
  changeSelect(host, section, "Attempt phase", "after");
  changeSelect(host, section, "Practice method for attempt", "drill");
  changeSelect(host, section, "Confidence before checking feedback", "90");
  findButton(section, "Start attempt (save confidence)")!.click();
  await flush();
  assert.equal(mock.experimentCalls.at(-2)?.kind, "begin");
  const secondBegin = mock.experimentCalls.filter(({ kind }) => kind === "begin")[1];
  assert.ok(secondBegin?.kind === "begin");
  assert.equal(secondBegin.phase, "after");
  assert.equal(secondBegin.method, "drill");
  assert.equal(secondBegin.confidence, 90);
  typeInto(host, section, "Performance evidence (learner-reported)", "Solved five new problems unaided.");
  typeInto(host, section, "Learner reflection", "A different method seemed to help on new problems.");
  changeSelect(host, section, "Independent evidence source", "human");
  typeInto(host, section, "Independent evidence source attribution", "Study partner");
  typeInto(host, section, "Independent evidence observation or result", "Solved five problems unaided.");
  requireButton(section, "Save completed attempt").click();
  await flush();
  const secondComplete = mock.experimentCalls.filter(({ kind }) => kind === "complete")[1];
  assert.ok(secondComplete?.kind === "complete");
  assert.deepEqual(secondComplete.errorCategories, []);
  assert.deepEqual(secondComplete.feedback, []);
  assert.deepEqual(secondComplete.independentEvidence, {
    provenance: "human", attribution: "Study partner", observation: "Solved five problems unaided.",
  });
  assert.match(section.textContent ?? "", /Attempt history \(2 completed\)/);
  assert.equal(observeReadout(section, "Latest pre-feedback confidence for After intervention attempts").textContent, "90%");
  assert.match(section.textContent ?? "", /Matching completed attempts: 2 across 1 experiment\(s\)/);
  assert.match(section.textContent ?? "", /Independent performance evidence alongside confidence/);
  assert.equal((section.textContent ?? "").match(/Independent performance evidence: 1 recorded · 0 not recorded/g)?.length, 2);
  const afterEvidenceToggle = requireButton(section, "After intervention · Drill · confidence 90% · Human source");
  afterEvidenceToggle.click();
  await flush();
  assert.match(section.textContent ?? "", /Human source · learner-recorded · unverified/);
  assert.match(section.textContent ?? "", /Source attribution \(learner-recorded\): Study partner/);
  assert.match(section.textContent ?? "", /Solved five problems unaided\./);

  changeSelect(host, section, "Attempt phase", "before");
  changeSelect(host, section, "Confidence before checking feedback", "30");
  findButton(section, "Start attempt (save confidence)")!.click();
  await flush();
  requireButton(section, "Discard unfinished attempt").click();
  await flush();
  assert.ok(mock.experimentCalls.some(({ kind }) => kind === "discard"));
  assert.match(section.textContent ?? "", /Unfinished attempt discarded/);
  assert.equal(findButton(section, "Discard unfinished attempt"), undefined);
  assert.doesNotMatch(section.textContent ?? "", /Finish pending attempt/);
  assert.match(section.textContent ?? "", /Attempt history \(2 completed\)/);

  // Export is a read-only snapshot with bounded metadata.
  requireButton(section, "Export this experiment (JSON)").click();
  await flush();
  const exportRequest = mock.experimentCalls.find(({ kind }) => kind === "export");
  assert.ok(exportRequest?.kind === "export");
  const exportArea = field<HTMLElement>(section, "Experiment export JSON");
  assert.equal(exportArea.tagName, "PRE");
  assert.equal(exportArea.closest('[data-ultrathinking-pane="details"]') !== null, true, "export snapshot belongs in the static details pane");
  const exported = JSON.parse(exportArea.textContent ?? "") as {
    format: string; formatVersion: number; source: { recordSchemaVersion: number };
    experiment: Experiment; comparison: {
      attemptCount: number;
      independentEvidence: {
        before: { recorded: number; notRecorded: number };
        after: { recorded: number; notRecorded: number };
        items: { provenance: string; observation: string }[];
        itemsTruncated: boolean;
      };
    };
  };
  assert.equal(exported.format, "ultrathinking.experiment-export");
  assert.equal(exported.formatVersion, 3);
  assert.equal(exported.source.recordSchemaVersion, 3);
  assert.equal(exported.experiment.question, "Does retrieval reduce missed steps?");
  assert.deepEqual(exported.experiment.attempts.map(({ taskContext }) => taskContext),
    [planTaskContext, planTaskContext]);
  assert.deepEqual(exported.experiment.attempts.map((attempt) =>
    attempt.status === "completed" ? attempt.independentEvidence : undefined), [
    { provenance: "human", attribution: "Study partner", observation: "Solved five problems unaided." },
    { provenance: "environment", attribution: "Synthetic answer key", observation: "Four of six answers matched." },
  ]);
  assert.equal(exported.comparison.attemptCount, 2);
  assert.deepEqual(exported.comparison.independentEvidence.before, { recorded: 1, notRecorded: 0 });
  assert.deepEqual(exported.comparison.independentEvidence.after, { recorded: 1, notRecorded: 0 });
  assert.equal(exported.comparison.independentEvidence.items.length, 2);
  assert.equal(exported.comparison.independentEvidence.items[0]?.provenance, "human");
  assert.equal(exported.comparison.independentEvidence.itemsTruncated, false);
  assert.match(section.textContent ?? "", /File: ultrathinking-experiment-.*\.json/);

  // Metric explanation popover, then unmount must dispose every host widget/popover and subscription.
  requireButton(section, "How comparison counts work").click();
  await flush();
  const popover = host.document.querySelector(".host-popover");
  assert.ok(popover);
  assert.match(popover.textContent ?? "", /No average or score is calculated/i);
  assert.match(popover.textContent ?? "", /does not declare a universal winner or mastery/i);
  assert.ok(host.ui.calls.some(({ method }) => method === "openPopover"));
  assertPanes(section);
  controller.abort();
  unmount();
  await flush();
  assert.equal(container.textContent, "");
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("comparison filters slice by method, provenance and unit; late async results cannot overwrite newer filters", async () => {
  const seed = seededSources();
  const mock = setupMock({ seed });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  const initialCompare = mock.experimentCalls.find(({ kind }) => kind === "compare");
  assert.ok(initialCompare?.kind === "compare");
  assert.deepEqual(initialCompare.filters, EMPTY_EXPERIMENT_FILTERS);
  assert.match(container.textContent ?? "", /Matching completed attempts: 4 across 2 experiment\(s\)/);
  assert.match(container.textContent ?? "", /Does retrieval reduce missed steps\?/);
  assert.equal(observeReadout(container, "Latest pre-feedback confidence for Before intervention attempts").textContent, "30%");
  assert.equal(observeReadout(container, "Latest pre-feedback confidence for After intervention attempts").textContent, "70%");
  assert.match(container.textContent ?? "", /Performance evidence is recorded separately/);
  assert.equal((container.textContent ?? "").match(/Independent performance evidence: 1 recorded · 1 not recorded/g)?.length, 2);
  requireButton(container, "After intervention · Drill · confidence 90% · Human source").click();
  await flush();
  assert.match(container.textContent ?? "", /Human source · learner-recorded · unverified/);
  assert.match(container.textContent ?? "", /Source attribution \(learner-recorded\): Peer observer/);
  assert.match(container.textContent ?? "", /Solved the follow-up unaided\./);

  changeSelect(host, container, "Comparison practice method filter", "drill");
  await flush();
  const byMethod = mock.experimentCalls.filter(({ kind }) => kind === "compare").at(-1);
  assert.ok(byMethod?.kind === "compare");
  assert.deepEqual(byMethod.filters, { ...EMPTY_EXPERIMENT_FILTERS, method: "drill" });
  assert.match(container.textContent ?? "", /Matching completed attempts: 1 across 1 experiment\(s\)/);
  assert.match(container.textContent ?? "", /Matching completed attempts: 1 across 1 experiment\(s\)/);
  assert.match(container.textContent ?? "", /Independent performance evidence: 1 recorded · 0 not recorded/);
  assert.match(container.textContent ?? "", /Independent performance evidence: 0 recorded · 0 not recorded/);
  assert.equal(observeReadout(container, "Latest pre-feedback confidence for After intervention attempts").textContent, "90%");
  assert.equal(findButton(container, "Latest pre-feedback confidence for Before intervention attempts"), undefined);

  changeSelect(host, container, "Comparison feedback provenance filter", "ai");
  await flush();
  const byProvenance = mock.experimentCalls.filter(({ kind }) => kind === "compare").at(-1);
  assert.ok(byProvenance?.kind === "compare");
  assert.deepEqual(byProvenance.filters, { ...EMPTY_EXPERIMENT_FILTERS, method: "drill", provenance: "ai" });
  assert.match(container.textContent ?? "", /Matching completed attempts: 1 across 1 experiment\(s\)/);

  changeSelect(host, container, "Comparison practice method filter", "all");
  changeSelect(host, container, "Comparison feedback provenance filter", "all");
  await flush();
  const otherUnitKey = `${otherUnit.pathId}|${otherUnit.nodeId}`;
  changeSelect(host, container, "Comparison target unit filter", otherUnitKey);
  await flush();
  const byUnit = mock.experimentCalls.filter(({ kind }) => kind === "compare").at(-1);
  assert.ok(byUnit?.kind === "compare");
  assert.deepEqual(byUnit.filters, { ...EMPTY_EXPERIMENT_FILTERS, unit: otherUnit });
  assert.match(container.textContent ?? "", /Matching completed attempts: 2 across 1 experiment\(s\)/);
  assert.match(container.textContent ?? "", /Other unit/);
  assert.equal((container.textContent ?? "").match(/Independent performance evidence: 0 recorded · 1 not recorded/g)?.length, 2);
  assert.match(container.textContent ?? "", /No independent performance evidence recorded in matching attempts\. Legacy records are never backfilled\./);

  // Delayed drill result must be ignored after a newer direct_practice filter request settles first.
  changeSelect(host, container, "Comparison target unit filter", "all");
  await flush();
  const releaseDelayed = mock.holdNext("compare");
  changeSelect(host, container, "Comparison practice method filter", "drill");
  await tick();
  changeSelect(host, container, "Comparison practice method filter", "direct_practice");
  await flush();
  assert.match(container.textContent ?? "", /No completed attempts match these filters/);
  assert.match(container.textContent ?? "", /Matching completed attempts: 0 across 0 experiment\(s\)/);
  releaseDelayed();
  await flush();
  assert.match(container.textContent ?? "", /Matching completed attempts: 0 across 0 experiment\(s\)/,
    "a late response for an older filter cannot replace the newer comparison");
  const lastCompare = mock.experimentCalls.filter(({ kind }) => kind === "compare").at(-1);
  assert.ok(lastCompare?.kind === "compare");
  assert.deepEqual(lastCompare.filters, { ...EMPTY_EXPERIMENT_FILTERS, method: "direct_practice" });

  controller.abort();
  unmount();
  await flush();
  assert.equal(container.textContent, "");
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("comparison rerenders replace controls without accumulating stale filter hosts", async () => {
  const mock = setupMock({ seed: seededSources() });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  const controlsHost = container.querySelector<HTMLElement>('[aria-label="Experiment comparison controls"]');
  const resultsHost = container.querySelector<HTMLElement>('[aria-label="Experiment comparison results"]');
  assert.ok(controlsHost);
  assert.ok(resultsHost);
  const explanationButtons = () => [...controlsHost.querySelectorAll("button")]
    .filter((button) => button.textContent === "How comparison counts work");
  const filterLabels = () => [...controlsHost.querySelectorAll("p")]
    .map((label) => label.textContent)
    .filter((text): text is string => text === "Practice method slice" || text === "Feedback provenance slice" || text === "Target unit slice");
  const assertComparisonControls = () => {
    assert.equal(explanationButtons().length, 1, "one comparison explanation control");
    for (const label of ["Comparison practice method filter", "Comparison feedback provenance filter", "Comparison target unit filter"]) {
      assert.equal(controlsHost.querySelectorAll(`[aria-label="${label}"]`).length, 1, `one ${label}`);
    }
    assert.deepEqual(filterLabels(), ["Practice method slice", "Feedback provenance slice", "Target unit slice"]);
    assert.equal(controlsHost.children.length, 3, "only explanation, filters and evidence controls remain");
  };
  assertComparisonControls();
  const initialHow = explanationButtons()[0];
  assert.ok(initialHow);
  const initialRecord = host.ui.calls.find(({ element }) => element === initialHow);
  assert.ok(initialRecord);

  changeSelect(host, container, "Comparison practice method filter", "drill");
  await flush();
  assertComparisonControls();
  assert.equal(controlsHost.contains(initialHow), false);
  assert.equal(initialRecord.disposed, true);
  assert.equal(field<HTMLSelectElement>(controlsHost, "Comparison practice method filter").value, "drill");
  assert.match(resultsHost.textContent ?? "", /Matching completed attempts: 1 across 1 experiment\(s\)/);

  changeSelect(host, container, "Comparison feedback provenance filter", "ai");
  await flush();
  assertComparisonControls();
  assert.equal(field<HTMLSelectElement>(controlsHost, "Comparison feedback provenance filter").value, "ai");
  assert.match(resultsHost.textContent ?? "", /Matching completed attempts: 1 across 1 experiment\(s\)/);

  controller.abort();
  unmount();
  await flush();
  assert.equal(container.textContent, "");
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("resync retains an unsaved completion draft, rejected saves keep it, and a late result after unmount is ignored", async () => {
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(9), question: "Resync test", createdAt: ts(0), attempts: [pending(aid(9), ts(1), 50)],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  assert.equal(observeReadout(container, "Pre-feedback confidence for pending Before intervention attempt").textContent, "50%");
  typeInto(host, container, "Performance evidence (learner-reported)", "Draft evidence survives resync.");
  typeInto(host, container, "Learner reflection", "Draft reflection survives resync.");
  changeSelect(host, container, "Independent evidence source", "audience");
  typeInto(host, container, "Independent evidence source attribution", "Draft observer");
  typeInto(host, container, "Independent evidence observation or result", "Draft external result.");
  const callsBeforeResync = mock.experimentCalls.length;
  host.resync();
  await flush();
  assert.ok(mock.experimentCalls.length > callsBeforeResync, "resync reloads authoritative state");
  assert.equal(field<HTMLTextAreaElement>(container, "Performance evidence (learner-reported)").value, "Draft evidence survives resync.");
  assert.equal(field<HTMLTextAreaElement>(container, "Learner reflection").value, "Draft reflection survives resync.");
  assert.equal(field<HTMLSelectElement>(container, "Independent evidence source").value, "audience");
  assert.equal(field<HTMLInputElement>(container, "Independent evidence source attribution").value, "Draft observer");
  assert.equal(field<HTMLTextAreaElement>(container, "Independent evidence observation or result").value, "Draft external result.");
  assert.equal(mock.experimentCalls.some(({ kind }) => kind === "begin" || kind === "complete"), false);

  mock.failNext("complete", { status: "provider_unavailable" });
  requireButton(container, "Save completed attempt").click();
  await flush();
  assert.match(container.textContent ?? "", /Learning Path is unavailable or unreadable/);
  assert.equal(field<HTMLTextAreaElement>(container, "Performance evidence (learner-reported)").value, "Draft evidence survives resync.");
  assert.match(container.textContent ?? "", /Finish pending attempt/);

  const releaseLate = mock.holdNext("complete");
  requireButton(container, "Save completed attempt").click();
  await tick();
  controller.abort();
  unmount();
  releaseLate();
  await flush();
  assert.equal(container.textContent, "");
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
  assert.equal(host.resyncSubscriptions(), 0);
});

test("resync during an in-flight load queues one authoritative reload and coalesces hints", async () => {
  const mock = setupMock();
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  const release = mock.holdNext("list");
  requireButton(container, "Load experiments").click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, 1);
  mock.prependExperiment({ id: eid(20), question: "Authoritative after load resync", createdAt: ts(20), attempts: [] });
  host.resync();
  host.resync();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, 1,
    "queued invalidation does not start an overlapping load");
  release();
  await flush();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, 2,
    "multiple resync hints coalesce into one follow-up authoritative reload");
  assert.match(container.textContent ?? "", /Authoritative after load resync/);
  assert.doesNotMatch(container.textContent ?? "", /No experiments saved for this plan yet/);
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "get").length, 1);
  controller.abort();
  unmount();
  await flush();
  assert.equal(container.textContent, "");
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("queued resync reload is canceled when the view unmounts during the active request", async () => {
  const mock = setupMock();
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  const release = mock.holdNext("list");
  requireButton(container, "Load experiments").click();
  await tick();
  mock.prependExperiment({ id: eid(21), question: "Must not reload after teardown", createdAt: ts(20), attempts: [] });
  host.resync();
  host.resync();
  await tick();
  controller.abort();
  unmount();
  await flush();
  release();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, 1,
    "an aborted active load must not run its queued follow-up");
  assert.equal(container.textContent, "");
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("resync during a delayed failed save queues a reload, keeps the draft, and allows a retry", async () => {
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(9), question: "Queued save failure", createdAt: ts(0), attempts: [pending(aid(9), ts(1), 50)],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  typeInto(host, container, "Performance evidence (learner-reported)", "Draft evidence survives a queued resync.");
  typeInto(host, container, "Learner reflection", "Draft reflection survives a queued resync.");
  mock.failNext("complete", { status: "provider_unavailable" });
  const release = mock.holdNext("complete");
  requireButton(container, "Save completed attempt").click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "complete").length, 1);
  mock.prependExperiment({ id: eid(22), question: "Authoritative after save resync", createdAt: ts(20), attempts: [] });
  host.resync();
  host.resync();
  await tick();
  release();
  await flush();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "complete").length, 1,
    "the queued refresh never repeats the failed save");
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, 2);
  assert.match(container.textContent ?? "", /Authoritative after save resync/);
  assert.equal(field<HTMLTextAreaElement>(container, "Performance evidence (learner-reported)").value,
    "Draft evidence survives a queued resync.");
  assert.equal(field<HTMLTextAreaElement>(container, "Learner reflection").value,
    "Draft reflection survives a queued resync.");
  assert.match(container.textContent ?? "", /Finish pending attempt/);

  requireButton(container, "Save completed attempt").click();
  await flush();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "complete").length, 2);
  assert.match(container.textContent ?? "", /Attempt history \(1 completed\)/);
  assert.doesNotMatch(container.textContent ?? "", /Finish pending attempt/);
  controller.abort();
  unmount();
  await flush();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("resync during an in-flight successful save queues one reload without repeating the write", async () => {
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(9), question: "Queued save success", createdAt: ts(0), attempts: [],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  const release = mock.holdNext("begin");
  requireButton(container, "Start attempt (save confidence)").click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "begin").length, 1);
  mock.prependExperiment({ id: eid(23), question: "Authoritative after begin resync", createdAt: ts(20), attempts: [] });
  host.resync();
  host.resync();
  await tick();
  release();
  await flush();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "begin").length, 1,
    "the queued refresh never repeats the successful save");
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, 2);
  assert.match(container.textContent ?? "", /Authoritative after begin resync/);
  assert.match(container.textContent ?? "", /Finish pending attempt/);
  assert.equal(observeReadout(container, "Pre-feedback confidence for pending Before intervention attempt").textContent, "50%");
  controller.abort();
  unmount();
  await flush();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("legacy attempts without task context are explicit and not backfilled from the current plan", async () => {
  const legacy = completed(aid(7), "before", "retrieval", 50, ts(1), ts(2), {
    taskContext: null, evidence: "Legacy evidence.", reflection: "Legacy reflection.",
  });
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(7), question: "Legacy experiment", createdAt: ts(0), attempts: [legacy],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  const historyToggle = buttons(container).find((button) => button.textContent?.startsWith("Before intervention · Retrieval"));
  assert.ok(historyToggle);
  historyToggle.click();
  await flush();
  assert.match(container.textContent ?? "", /Task context was not recorded for this legacy attempt/);
  assert.match(container.textContent ?? "", /current practice plan is not substituted/);
  assert.match(container.textContent ?? "", /No independent performance evidence was recorded for this attempt\. Absence is not a success or failure; legacy records are never backfilled\./);
  assert.doesNotMatch(container.textContent ?? "", /Compare practice methods/);
  assert.doesNotMatch(container.textContent ?? "", /Try checked problems/);
  assert.match(container.textContent ?? "", /Legacy evidence/);
  controller.abort();
  unmount();
  await flush();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("resync blocks attempt and creation mutations through list and detail reload phases", async () => {
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(1), question: "Reload race target", createdAt: ts(0), attempts: [],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  typeInto(host, container, "Experiment question", "Draft stays during reload");
  const startButton = requireButton(container, "Start attempt (save confidence)");
  assert.equal(startButton.disabled, false);
  assert.equal(requireButton(container, "Create experiment").disabled, false);
  const listCallsBefore = mock.experimentCalls.filter(({ kind }) => kind === "list").length;
  const getCallsBefore = mock.experimentCalls.filter(({ kind }) => kind === "get").length;
  const releaseList = mock.holdNext("list");
  const releaseDetail = mock.holdNext("get");
  host.resync();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, listCallsBefore + 1);
  assert.equal(startButton.disabled, true, "existing Start attempt is disabled as soon as the authoritative reload starts");
  const lockedCreate = requireButton(container, "Create experiment");
  assert.equal(lockedCreate.disabled, true, "creation is disabled while the list request is in flight");
  lockedCreate.click();
  startButton.click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "create").length, 0);
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "begin").length, 0);

  releaseList();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "get").length, getCallsBefore + 1);
  assert.equal(findButton(container, "Start attempt (save confidence)"), undefined,
    "the detail fetch replaces the earlier detail controls with its loading state");
  assert.equal(requireButton(container, "Create experiment").disabled, true,
    "creation remains blocked until the detail fetch settles");
  requireButton(container, "Create experiment").click();
  startButton.click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "create").length, 0);
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "begin").length, 0);

  releaseDetail();
  await flush();
  assert.equal(requireButton(container, "Start attempt (save confidence)").disabled, false);
  assert.equal(requireButton(container, "Create experiment").disabled, false);
  assert.equal(field<HTMLInputElement>(container, "Experiment question").value, "Draft stays during reload");
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "create").length, 0);
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "begin").length, 0);

  requireButton(container, "Start attempt (save confidence)").click();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "begin").length, 1);
  assert.match(container.textContent ?? "", /Finish pending attempt/);
  assert.equal(observeReadout(container, "Pre-feedback confidence for pending Before intervention attempt").textContent, "50%");
  host.resync();
  await flush();
  assert.match(container.textContent ?? "", /Finish pending attempt/,
    "a later authoritative reload preserves the acknowledged pending attempt");
  assert.equal(observeReadout(container, "Pre-feedback confidence for pending Before intervention attempt").textContent, "50%");

  controller.abort();
  unmount();
  await flush();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("explicit reload blocks creation through detail loading, then creates with the current revision", async () => {
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(1), question: "Existing experiment", createdAt: ts(0), attempts: [],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  const question = "Create safely after reload";
  typeInto(host, container, "Experiment question", question);
  const previousCreate = requireButton(container, "Create experiment");
  assert.equal(previousCreate.disabled, false);
  const listCallsBefore = mock.experimentCalls.filter(({ kind }) => kind === "list").length;
  const getCallsBefore = mock.experimentCalls.filter(({ kind }) => kind === "get").length;
  const releaseList = mock.holdNext("list");
  const releaseDetail = mock.holdNext("get");
  requireButton(container, "Reload experiments").click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, listCallsBefore + 1);
  const blockedCreate = requireButton(container, "Create experiment");
  assert.equal(previousCreate.disabled, true, "the earlier create control is disabled immediately");
  assert.equal(blockedCreate.disabled, true);
  previousCreate.click();
  blockedCreate.click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "create").length, 0);

  releaseList();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "get").length, getCallsBefore + 1);
  const detailBlockedCreate = requireButton(container, "Create experiment");
  assert.equal(detailBlockedCreate.disabled, true, "creation stays disabled during the detail fetch");
  detailBlockedCreate.click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "create").length, 0);

  releaseDetail();
  await flush();
  const readyCreate = requireButton(container, "Create experiment");
  assert.equal(readyCreate.disabled, false);
  assert.equal(field<HTMLInputElement>(container, "Experiment question").value, question);
  const revision = mock.state().revision;
  readyCreate.click();
  await flush();
  const creates = mock.experimentCalls.filter(({ kind }) => kind === "create");
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0], {
    kind: "create", planId: plan.id, planRevision: plan.revision, revision, question,
  });
  assert.match(container.textContent ?? "", /Create safely after reload/);
  assert.match(container.textContent ?? "", /Selected — Create safely after reload/);
  await flush();
  assert.match(container.textContent ?? "", /Selected — Create safely after reload/,
    "the acknowledged creation remains selected and is not replaced by an older reload response");

  controller.abort();
  unmount();
  await flush();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("resync during a detail fetch waits and reloads authoritative state after it settles", async () => {
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(1), question: "Existing detail", createdAt: ts(0), attempts: [],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  const listCallsBefore = mock.experimentCalls.filter(({ kind }) => kind === "list").length;
  const getCallsBefore = mock.experimentCalls.filter(({ kind }) => kind === "get").length;
  const releaseList = mock.holdNext("list");
  const releaseDetail = mock.holdNext("get");
  host.resync();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, listCallsBefore + 1);
  mock.prependExperiment({ id: eid(2), question: "Authoritative while detail reloads", createdAt: ts(30), attempts: [] });
  releaseList();
  await flush();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "get").length, getCallsBefore + 1);

  host.resync();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "list").length, listCallsBefore + 1,
    "a resync during the detail fetch waits rather than starting an overlapping reload");
  releaseDetail();
  await flush();
  await flush();
  assert.ok(mock.experimentCalls.filter(({ kind }) => kind === "list").length >= listCallsBefore + 2);
  assert.ok(mock.experimentCalls.filter(({ kind }) => kind === "get").length >= getCallsBefore + 2);
  assert.match(container.textContent ?? "", /Authoritative while detail reloads/);
  assert.equal(requireButton(container, "Start attempt (save confidence)").disabled, false);

  controller.abort();
  unmount();
  await flush();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("reload blocks completion and discard fields through both phases without losing drafts", async () => {
  const mock = setupMock({
    seed: { revision: 1, extraSources: [], otherExperiment: undefined as unknown as Experiment, experiments: [{
      id: eid(1), question: "Pending reload form", createdAt: ts(0), attempts: [pending(aid(1), ts(1), 50)],
    }] },
  });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  typeInto(host, container, "Performance evidence (learner-reported)", "Draft evidence during a reload.");
  typeInto(host, container, "Learner reflection", "Draft reflection during a reload.");
  changeSelect(host, container, "Independent evidence source", "human");
  typeInto(host, container, "Independent evidence source attribution", "Draft observer");
  typeInto(host, container, "Independent evidence observation or result", "Draft external result.");
  const completeButton = requireButton(container, "Save completed attempt");
  const discardButton = requireButton(container, "Discard unfinished attempt");
  assert.equal(completeButton.disabled, false);
  assert.equal(discardButton.disabled, false);
  const releaseList = mock.holdNext("list");
  const releaseDetail = mock.holdNext("get");
  host.resync();
  await tick();
  assert.equal(completeButton.disabled, true, "completion is disabled while the list reload is in flight");
  assert.equal(discardButton.disabled, true, "discarding is disabled while the list reload is in flight");
  assert.equal(field<HTMLTextAreaElement>(container, "Performance evidence (learner-reported)").disabled, true);
  assert.equal(field<HTMLTextAreaElement>(container, "Learner reflection").disabled, true);
  assert.equal(field<HTMLSelectElement>(container, "Independent evidence source").disabled, true);
  assert.equal(field<HTMLInputElement>(container, "Independent evidence source attribution").disabled, true);
  assert.equal(field<HTMLTextAreaElement>(container, "Independent evidence observation or result").disabled, true);
  completeButton.click();
  discardButton.click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "complete").length, 0);
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "discard").length, 0);

  releaseList();
  await flush();
  assert.equal(findButton(container, "Save completed attempt"), undefined);
  assert.equal(findButton(container, "Discard unfinished attempt"), undefined);
  completeButton.click();
  discardButton.click();
  await tick();
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "complete").length, 0);
  assert.equal(mock.experimentCalls.filter(({ kind }) => kind === "discard").length, 0);

  releaseDetail();
  await flush();
  assert.equal(field<HTMLTextAreaElement>(container, "Performance evidence (learner-reported)").value, "Draft evidence during a reload.");
  assert.equal(field<HTMLTextAreaElement>(container, "Learner reflection").value, "Draft reflection during a reload.");
  assert.deepEqual(
    [field<HTMLSelectElement>(container, "Independent evidence source").value,
      field<HTMLInputElement>(container, "Independent evidence source attribution").value,
      field<HTMLTextAreaElement>(container, "Independent evidence observation or result").value],
    ["human", "Draft observer", "Draft external result."]);
  const readyComplete = requireButton(container, "Save completed attempt");
  assert.equal(readyComplete.disabled, false);
  assert.equal(requireButton(container, "Discard unfinished attempt").disabled, false);
  readyComplete.click();
  await flush();
  const completedCalls = mock.experimentCalls.filter(({ kind }) => kind === "complete");
  assert.equal(completedCalls.length, 1);
  const completedCall = completedCalls[0];
  assert.ok(completedCall?.kind === "complete");
  assert.deepEqual(completedCall.independentEvidence, {
    provenance: "human", attribution: "Draft observer", observation: "Draft external result.",
  });
  assert.match(container.textContent ?? "", /Attempt history \(1 completed\)/);
  assert.doesNotMatch(container.textContent ?? "", /Finish pending attempt/);

  controller.abort();
  unmount();
  await flush();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});

test("comparison shows bounded independent-evidence observations with full before/after counts", async () => {
  const evidenceSources = ["human", "environment", "audience"] as const;
  const manyAttempts = Array.from({ length: 25 }, (_, index) => {
    const provenance = evidenceSources[index % 3] ?? "human";
    return completed(aid(index + 1), index % 2 ? "after" : "before", "drill", 50, ts(index + 1), ts(index + 2), {
      independentEvidence: { provenance, attribution: `Observer ${index + 1}`, observation: `Observation ${index + 1}` },
    });
  });
  const seed = seededSources();
  seed.experiments = [{ id: eid(50), question: "Bounded observations", createdAt: ts(0), attempts: manyAttempts }];
  seed.extraSources = [];
  seed.revision = 1;
  const mock = setupMock({ seed });
  const { host } = mock;
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountExperiments(host.ctx, container, { planId: plan.id, signal: controller.signal });
  requireButton(container, "Load experiments").click();
  await flush();
  assert.equal((container.textContent ?? "").match(/Independent performance evidence: 13 recorded · 0 not recorded/g)?.length, 1);
  assert.equal((container.textContent ?? "").match(/Independent performance evidence: 12 recorded · 0 not recorded/g)?.length, 1);
  const evidenceButtons = buttons(container).filter((button) =>
    /· confidence 50% · (Human|Environment|Audience) source$/.test(button.textContent ?? ""));
  assert.equal(evidenceButtons.length, 24, "only the latest 24 observations are mounted");
  assert.match(container.textContent ?? "", /Only the latest 24 recorded independent-evidence observations are shown; recorded counts cover all matching attempts\./);
  const firstEvidence = evidenceButtons[0];
  assert.ok(firstEvidence);
  assert.match(firstEvidence.textContent ?? "", /Human source$/);
  firstEvidence.click();
  await flush();
  assert.match(container.textContent ?? "", /Source attribution \(learner-recorded\): Observer 25/);
  assert.match(container.textContent ?? "", /Observation 25/);
  controller.abort();
  unmount();
  await flush();
  assert.equal(container.textContent, "");
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every(({ disposed }) => disposed));
});
