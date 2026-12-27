import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { ARTIFACT_OPERATION, CRITIQUE_RUBRIC, artifactStatusText } from "../src/artifacts.ts";
import type { Artifact, ArtifactRequest, ArtifactResult } from "../src/artifacts.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanRequest, PracticePlan } from "../src/practice.ts";
import { mountPracticePlans } from "../src/practice-view.ts";
import { assertPanes } from "./pane-assertions.ts";

const now = "2026-01-15T10:00:00.000Z";
const plan: PracticePlan = { id: "f0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, revision: 2,
  pathId: "path", nodeId: "unit", unitTitle: "Synthetic unit", objective: "Produce one example", method: "direct_practice",
  attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "", createdAt: now, updatedAt: now };
const artifact: Artifact = { schemaVersion: 1, id: "a0c5196b-d169-4969-a57f-e283fb62f213", planId: plan.id,
  planRevision: plan.revision, pathId: plan.pathId, nodeId: plan.nodeId, createdAt: now, title: "Sample artifact",
  text: "  <script>not markup</script>\n", evidence: "I tested one input." };
const key = { planId: plan.id, id: artifact.id };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const model = { provider: "fake-provider", id: "fake-model" };
type Detail = Extract<ArtifactResult, { status: "artifact" }>;

async function setup(response: (request: ArtifactRequest) => ArtifactResult | Promise<ArtifactResult>) {
  const calls: ArtifactRequest[] = [];
  const focusEvents: { text: string; fieldset: boolean; disabled: boolean }[] = [];
  const { document, Event } = parseHTML("<main></main>");
  const createElement = document.createElement.bind(document);
  document.createElement = ((tagName: string, options?: ElementCreationOptions) => {
    const node = createElement(tagName, options);
    if (tagName === "button") {
      const focus = node.focus.bind(node);
      node.focus = () => {
        const fieldset = node.closest("fieldset");
        focusEvents.push({ text: node.textContent ?? "", fieldset: fieldset !== null, disabled: fieldset?.disabled ?? false });
        focus.call(node);
      };
    }
    return node;
  }) as typeof document.createElement;
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const context = {
    signal: new AbortController().signal,
    async call(operation: string, input: PlanRequest | ArtifactRequest) {
      if (operation === ARTIFACT_OPERATION) {
        const request = input as ArtifactRequest;
        calls.push(request);
        return response(request);
      }
      assert.equal(operation, PRACTICE_OPERATION);
      assert.ok(input.kind === "list" || input.kind === "get");
      return input.kind === "list" ? { status: "list", total: 1, entries: [{ status: "plan", summary: plan }] } : { status: "plan", plan };
    },
  } as unknown as PluginFrontendContext;
  const unmount = mountPracticePlans(context)(container, new AbortController().signal) as () => void;
  const findButton = (text: string) => [...container.querySelectorAll("button")].find((node) => node.textContent?.startsWith(text));
  const click = async (text: string) => { const button = findButton(text); assert.ok(button, text); button.click(); await tick(); };
  await tick();
  await click(plan.objective);
  const panel = container.querySelector<HTMLElement>('[aria-label="Artifacts and feedback"]')!;
  assert.ok(panel);
  return { panel, document, click, findButton, calls, focusEvents, unmount,
    form(legend: string) {
      const form = [...panel.querySelectorAll("form")].find((item) => item.querySelector("legend")?.textContent === legend);
      assert.ok(form, legend);
      return form;
    },
    submit(form: HTMLFormElement) { form.dispatchEvent(new Event("submit", { cancelable: true }) as unknown as globalThis.Event); },
  };
}

test("saved-plan UI separates artifact evidence, manually attributed feedback, and explicitly requested AI critique", async () => {
  let detail: Detail = { status: "artifact", artifact, feedback: { status: "ready", entries: [] } };
  const human = { provenance: "human" as const, attribution: "Peer reviewer", text: "Show a second input.", interpretation: "I will add one.", createdAt: now };
  const ai = { provenance: "ai" as const, model, rubric: CRITIQUE_RUBRIC, text: "Try an edge case.", interpretation: null, createdAt: now };
  const ui = await setup((request) => {
    switch (request.kind) {
      case "list": return { status: "list", entries: [{ status: "artifact", summary: { id: artifact.id, title: artifact.title, createdAt: now } }] };
      case "submit": case "get": return detail;
      case "manual":
        detail = { ...detail, feedback: { status: "ready", entries: [human] } };
        return detail;
      case "model": return { status: "model", model };
      case "critique":
        detail = { ...detail, feedback: { status: "ready", entries: [human, ai] } };
        return detail;
      case "interpret":
        detail = { ...detail, feedback: { status: "ready", entries: [human, { ...ai, interpretation: request.interpretation }] } };
        return detail;
    }
  });
  try {
    assert.deepEqual(ui.calls, []);
    assert.match(ui.panel.textContent ?? "", /Neither AI critique nor recorded feedback verifies performance or mastery/);
    assertPanes(ui.panel);
    await ui.click("New text artifact");
    const submission = ui.form("Submission");
    const [title, text, evidence] = submission.querySelectorAll("textarea");
    assert.ok(title && text && evidence);
    title.value = artifact.title;
    text.value = artifact.text;
    ui.submit(submission);
    assert.deepEqual(ui.calls, []);
    evidence.value = artifact.evidence;
    ui.submit(submission); ui.submit(submission); await tick();
    assert.deepEqual(ui.calls, [{ kind: "submit", planId: plan.id, revision: plan.revision, title: artifact.title, text: artifact.text, evidence: artifact.evidence }]);
    assert.equal(ui.panel.querySelector("pre")?.textContent, artifact.text);
    assert.equal(ui.panel.querySelector("script"), null);
    assertPanes(ui.panel);
    assert.match(ui.panel.textContent ?? "", /Learner-reported evidence.*I tested one input/);
    assert.ok(ui.panel.textContent?.includes(CRITIQUE_RUBRIC.text));
    assert.equal(ui.findButton("Request AI critique"), undefined);

    const manual = ui.form("Record non-AI feedback");
    const select = manual.querySelector("select")!;
    assert.deepEqual([...select.querySelectorAll("option")].map(({ value }) => value), ["", "human", "environment", "audience"]);
    [...select.querySelectorAll("option")].find(({ value }) => value === "human")!.selected = true;
    const [attribution, feedback, reflection] = manual.querySelectorAll("textarea");
    assert.ok(attribution && feedback && reflection);
    attribution.value = human.attribution;
    feedback.value = human.text;
    ui.submit(manual);
    assert.equal(ui.calls.length, 1);
    reflection.value = human.interpretation;
    ui.submit(manual); await tick();
    assert.deepEqual(ui.calls[1], { kind: "manual", ...key, provenance: "human", attribution: human.attribution,
      text: human.text, interpretation: human.interpretation });
    assert.match(ui.panel.textContent ?? "", /Human feedback \(learner-recorded\).*Peer reviewer/);

    await ui.click("Check configured model");
    assert.deepEqual(ui.calls[2], { kind: "model", ...key });
    assert.ok(ui.panel.textContent?.includes(CRITIQUE_RUBRIC.text));
    assert.match(ui.panel.textContent ?? "", /may incur cost/);
    await ui.click("Request AI critique with fake-provider / fake-model");
    assert.deepEqual(ui.calls[3], { kind: "critique", ...key, model, rubricId: CRITIQUE_RUBRIC.id });
    assert.match(ui.panel.textContent ?? "", /AI critique — not performance evidence.*Try an edge case.*Review pending/);
    const interpretation = ui.form("Interpret AI critique");
    ui.submit(interpretation); await tick();
    assert.equal(ui.calls.length, 4);
    interpretation.querySelector("textarea")!.value = "I will check that claim myself.";
    ui.submit(interpretation); await tick();
    assert.deepEqual(ui.calls[4], { kind: "interpret", ...key, interpretation: "I will check that claim myself." });
    await ui.click("View saved artifacts");
    await ui.click(artifact.title);
    assert.match(ui.panel.textContent ?? "", /Learner interpretation: I will check that claim myself/);
    assert.doesNotMatch(ui.panel.textContent ?? "", /Review pending/);
    assertPanes(ui.panel);
    assert.deepEqual(ui.calls.map(({ kind }) => kind), ["submit", "manual", "model", "critique", "interpret", "list", "get"]);
  } finally { ui.unmount(); }
});

test("restores focus to newly rendered artifact action controls only after the busy fieldset is re-enabled", async () => {
  const ui = await setup((request) => {
    switch (request.kind) {
      case "submit": return { status: "artifact", artifact, feedback: { status: "ready", entries: [] } };
      case "model": return { status: "model", model };
      case "critique": return { status: "model_unavailable" };
      default: assert.fail(request.kind);
    }
  });
  function assertFocusedEnabled(label: string) {
    const event = ui.focusEvents.find((item) => item.text.startsWith(label));
    assert.ok(event, `No focus recorded for ${label}`);
    assert.equal(event.fieldset, true, `${label} should be inside a fieldset`);
    assert.equal(event.disabled, false, `${label} focused while its fieldset was disabled`);
  }
  try {
    await ui.click("New text artifact");
    const form = ui.form("Submission");
    for (const field of form.querySelectorAll("textarea")) field.value = "Synthetic text";
    ui.submit(form); await tick();
    await ui.click("Check configured model");
    assertFocusedEnabled("Request AI critique with fake-provider / fake-model");
    await ui.click("Request AI critique with fake-provider / fake-model");
    assertFocusedEnabled("Check configured model");
    const probeFieldset = ui.document.createElement("fieldset");
    probeFieldset.disabled = true;
    const probe = ui.document.createElement("button");
    probe.textContent = "Disabled probe";
    probeFieldset.append(probe);
    ui.panel.append(probeFieldset);
    probe.focus();
    assert.throws(() => assertFocusedEnabled("Disabled probe"), /focused while its fieldset was disabled/);
  } finally { ui.unmount(); }
});

test("shows actionable status text when the Learning Path reference is stale or unavailable", async () => {
  for (const status of ["stale", "provider_unavailable"] as const) {
    const ui = await setup((request) => {
      if (request.kind === "submit") return { status };
      assert.fail(request.kind);
    });
    try {
      await ui.click("New text artifact");
      const form = ui.form("Submission");
      for (const field of form.querySelectorAll("textarea")) field.value = "Synthetic text";
      ui.submit(form); await tick();
      assert.equal(ui.panel.querySelector('[role="status"]')?.textContent, artifactStatusText[status]);
      assert.match(ui.panel.textContent ?? "", status === "stale" ? /no longer exists.*Create a plan/ : /unavailable or unreadable.*try again/);
    } finally { ui.unmount(); }
  }
});

test("a failed critique can be retried explicitly, and a late response cannot render into a closed plan", async () => {
  let release!: (result: ArtifactResult) => void;
  const pending = new Promise<ArtifactResult>((resolve) => { release = resolve; });
  let requests = 0;
  const ui = await setup((request) => {
    if (request.kind === "submit") return { status: "artifact", artifact, feedback: { status: "ready", entries: [] } };
    if (request.kind === "model") return { status: "model", model };
    assert.equal(request.kind, "critique");
    return ++requests === 1 ? { status: "critique_failed" } : pending;
  });
  await ui.click("New text artifact");
  const form = ui.form("Submission");
  for (const field of form.querySelectorAll("textarea")) field.value = "Synthetic text";
  ui.submit(form); await tick();
  await ui.click("Check configured model");
  await ui.click("Request AI critique");
  assert.match(ui.panel.textContent ?? "", /No AI feedback was saved/);
  assert.equal(ui.panel.querySelectorAll("form").length, 1);
  const request = ui.findButton("Request AI critique")!;
  request.click(); request.click();
  assert.equal(requests, 2);
  ui.unmount();
  release({ status: "artifact", artifact: { ...artifact, title: "Late result" }, feedback: { status: "ready", entries: [] } });
  await tick();
  assert.doesNotMatch(ui.panel.textContent ?? "", /Late result/);
});

test("async artifact list, read, and model responses do not steal focus from another control", async () => {
  let listRequests = 0;
  let resolveList!: (result: ArtifactResult) => void;
  let resolveModel!: (result: ArtifactResult) => void;
  const ui = await setup((request) => {
    if (request.kind === "list") {
      listRequests++;
      if (listRequests === 1) return new Promise<ArtifactResult>((resolve) => { resolveList = resolve; });
      return { status: "list", entries: [{ status: "artifact", summary: { id: artifact.id, title: artifact.title, createdAt: now } }] };
    }
    if (request.kind === "get") return { status: "artifact", artifact, feedback: { status: "ready", entries: [] } };
    if (request.kind === "model") return new Promise<ArtifactResult>((resolve) => { resolveModel = resolve; });
    assert.fail(request.kind);
  });
  try {
    const document = ui.document;
    let activeElement: HTMLElement | null = null;
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => activeElement });
    const headingFocus: string[] = [];
    const originalCreate = document.createElement.bind(document);
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
      const node = originalCreate(tag, options);
      if (tag === "h4" && typeof node.focus === "function") {
        const focus = node.focus.bind(node);
        node.focus = () => { headingFocus.push(node.textContent ?? ""); (focus as () => void)(); };
      }
      return node;
    }) as typeof document.createElement;
    const external = document.createElement("button") as unknown as HTMLElement;
    external.textContent = "External control";
    document.body.append(external as unknown as Node);
    activeElement = external;

    const viewSaved = ui.findButton("View saved artifacts");
    assert.ok(viewSaved);
    viewSaved.click();
    activeElement = external;
    resolveList({ status: "list", entries: [{ status: "artifact", summary: { id: artifact.id, title: artifact.title, createdAt: now } }] });
    await tick(); await tick();
    assert.equal(activeElement, external, "list response does not direct focus");
    assert.deepEqual(headingFocus, [], "renderList does not focus its heading while focus is elsewhere");

    const entry = ui.findButton(artifact.title);
    assert.ok(entry);
    activeElement = external;
    entry.click();
    await tick(); await tick();
    assert.equal(activeElement, external, "artifact read does not direct focus");
    assert.deepEqual(headingFocus, [], "artifact heading is not focused while focus is elsewhere");

    const check = ui.findButton("Check configured model");
    assert.ok(check);
    const buttonFocusBefore = ui.focusEvents.length;
    activeElement = external;
    check.click();
    activeElement = external;
    resolveModel({ status: "model", model });
    await tick(); await tick();
    assert.equal(activeElement, external, "model response does not direct focus");
    assert.equal(ui.focusEvents.length, buttonFocusBefore, "new critique action is not focused while focus is elsewhere");
  } finally {
    ui.unmount();
  }
});


test("artifact list restores owned trigger focus and preserves within-panel focus moves", async () => {
  const second = { ...artifact, id: "b0c5196b-d169-4969-a57f-e283fb62f213", title: "Second artifact" };
  let releaseGet!: (result: ArtifactResult) => void;
  const ui = await setup((request) => {
    if (request.kind === "list") {
      return { status: "list", entries: [
        { status: "artifact", summary: { id: artifact.id, title: artifact.title, createdAt: now } },
        { status: "artifact", summary: { id: second.id, title: second.title, createdAt: now } },
      ] };
    }
    if (request.kind === "get") return new Promise<ArtifactResult>((resolve) => { releaseGet = resolve; });
    assert.fail(request.kind);
  });
  try {
    const document = ui.document;
    let activeElement: HTMLElement | null = null;
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => activeElement });
    const headingFocus: string[] = [];
    const originalCreate = document.createElement.bind(document);
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
      const node = originalCreate(tag, options);
      if (tag === "h4" && typeof node.focus === "function") {
        const focus = node.focus.bind(node);
        node.focus = () => { headingFocus.push(node.textContent ?? ""); (focus as () => void)(); };
      }
      return node;
    }) as typeof document.createElement;

    const viewSaved = ui.findButton("View saved artifacts")!;
    activeElement = viewSaved as unknown as HTMLElement;
    ui.focusEvents.length = 0;
    viewSaved.click();
    await tick(); await tick();
    assert.ok(ui.focusEvents.some((event) => event.text === "View saved artifacts"), "owned list response restores trigger focus");

    const firstRow = ui.findButton(artifact.title)!;
    const secondRow = ui.findButton(second.title)!;
    activeElement = firstRow as unknown as HTMLElement;
    ui.focusEvents.length = 0;
    firstRow.click();
    activeElement = secondRow as unknown as HTMLElement;
    releaseGet({ status: "artifact", artifact, feedback: { status: "ready", entries: [] } });
    await tick(); await tick();
    assert.deepEqual(headingFocus, [], "response does not replace moved within-panel focus with a heading");
    assert.equal(ui.focusEvents.length, 0, "no button focus is stolen while focus moved to another row");
    assert.equal(activeElement, secondRow, "moved within-panel focus remains the learner's focus");
  } finally {
    ui.unmount();
  }
});
