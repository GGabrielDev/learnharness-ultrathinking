import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { ATTEMPT_OPERATION } from "../src/attempt.ts";
import type { AttemptRequest, AttemptResult, PracticeAttempt } from "../src/attempt.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanRequest, PracticePlan } from "../src/practice.ts";
import { mountPracticePlans } from "../src/practice-view.ts";
import { assertPanes } from "./pane-assertions.ts";

const plan: PracticePlan = {
  id: "f0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, revision: 2,
  pathId: "synthetic-path", nodeId: "synthetic-unit", unitTitle: "Synthetic unit", objective: "Produce one example",
  method: "retrieval", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "",
  createdAt: "2026-01-15T10:00:00.000Z", updatedAt: "2026-01-15T10:00:00.000Z",
};
const pending: PracticeAttempt = {
  id: "a0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, planId: plan.id, planRevision: plan.revision,
  pathId: plan.pathId, nodeId: plan.nodeId, sourceAnchor: { reference: "Synthetic reference" }, format: "free_recall",
  prompts: ["Write what you remember."], state: "pending", createdAt: plan.createdAt,
};
const completed: PracticeAttempt = {
  ...pending, state: "submitted", answers: ["One answer"], evidence: "A written example",
  feedback: "Self-check: verify the assumptions.", submittedAt: plan.createdAt,
};
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

async function setup(callAttempt: (request: AttemptRequest) => Promise<AttemptResult> | AttemptResult) {
  const { document, Event } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const ctx = {
    signal: new AbortController().signal,
    async call(operation: string, request: PlanRequest | AttemptRequest) {
      if (operation === ATTEMPT_OPERATION) return callAttempt(request as AttemptRequest);
      assert.equal(operation, PRACTICE_OPERATION);
      if (request.kind === "list") return { status: "list", total: 1, entries: [{ status: "plan", summary: plan }] };
      assert.deepEqual(request, { kind: "get", id: plan.id });
      return { status: "plan", plan };
    },
  } as unknown as PluginFrontendContext;
  const focusCalls: HTMLElement[] = [];
  const createElement = document.createElement.bind(document);
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const node = createElement(tag, options);
    if (typeof node.focus === "function") {
      const focus = node.focus.bind(node);
      node.focus = (...args: unknown[]) => {
        focusCalls.push(node as unknown as HTMLElement);
        (focus as (...values: unknown[]) => void)(...args);
      };
    }
    return node;
  }) as typeof document.createElement;
  const unmount = mountPracticePlans(ctx)(container, new AbortController().signal) as () => void;
  const button = (text: string) => {
    const found = [...container.querySelectorAll("button")].find((node) => node.textContent?.includes(text));
    assert.ok(found, `Button not found: ${text}`);
    return found;
  };
  await tick();
  button(plan.objective).click(); await tick();
  const panel = container.querySelector<HTMLElement>('[aria-label="Retrieval and drills"]')!;
  return { panel, button, unmount, document, container, focusCalls, submit: (form: HTMLFormElement) => form.dispatchEvent(new Event("submit", { cancelable: true }) as unknown as globalThis.Event) };
}

test("saved-plan UI generates only on click, requires an answer and evidence, then reopens the stored result", async () => {
  const calls: AttemptRequest[] = [];
  const { panel, button, submit, unmount } = await setup((request) => {
    calls.push(request);
    switch (request.kind) {
      case "generate": return { status: "attempt", attempt: pending };
      case "submit": case "get": return { status: "attempt", attempt: completed };
      case "list": return { status: "list", entries: [{ status: "attempt", summary: completed }] };
    }
  });
  try {
    assert.equal(calls.length, 0);
    assert.match(panel.textContent ?? "", /local templates, not AI/);
    button("Generate prompts").click(); await tick();
    assert.deepEqual(calls, [{ kind: "generate", planId: plan.id, revision: plan.revision, format: "free_recall", count: 1 }]);
    assert.match(panel.textContent ?? "", /Write what you remember/);
    assert.doesNotMatch(panel.textContent ?? "", /Template feedback|verify the assumptions/);
    assertPanes(panel);
    const form = panel.querySelector("form")!;
    const [answer, evidence] = form.querySelectorAll("textarea");
    assert.ok(answer && evidence);
    answer.value = "One answer";
    submit(form); await tick();
    assert.equal(calls.length, 1);
    assert.match(panel.textContent ?? "", /short evidence note/);
    evidence.value = "A written example";
    submit(form); submit(form); await tick();
    assert.deepEqual(calls[1], { kind: "submit", planId: plan.id, id: pending.id, answers: completed.answers, evidence: completed.evidence });
    assert.equal(calls.length, 2);
    assert.match(panel.textContent ?? "", /A written example.*verify the assumptions/);
    assertPanes(panel);
    button("View saved attempts").click(); await tick();
    button("Free recall · submitted").click(); await tick();
    assert.deepEqual(calls.map((request) => request.kind), ["generate", "submit", "list", "get"]);
    assert.match(panel.textContent ?? "", /One answer/);
    assertPanes(panel);
  } finally { unmount(); }
});

test("attempt panel ignores a late result after unmount", async () => {
  let release!: (result: AttemptResult) => void;
  const later = new Promise<AttemptResult>((resolve) => { release = resolve; });
  let calls = 0;
  const { panel, button, unmount } = await setup(() => { calls++; return later; });
  const generate = button("Generate prompts");
  generate.click(); generate.click();
  assert.equal(calls, 1);
  unmount();
  release({ status: "attempt", attempt: pending }); await tick();
  assert.equal(panel.querySelector("form"), null);
  generate.click();
  assert.equal(calls, 1);
});


test("generated-attempt focus moves to the first answer only while the panel owns focus and never steals it later", async () => {
  let releaseAttempt!: (result: AttemptResult) => void;
  const view = await setup((request) => {
    if (request.kind === "generate") return new Promise<AttemptResult>((resolve) => { releaseAttempt = resolve; });
    if (request.kind === "list") return { status: "list", entries: [] };
    return { status: "attempt", attempt: completed };
  });
  let activeElement: HTMLElement | null = view.button("Generate prompts") as unknown as HTMLElement;
  Object.defineProperty(view.document, "activeElement", { configurable: true, get: () => activeElement });
  const external = view.document.createElement("button") as unknown as HTMLElement;
  external.textContent = "External control";
  view.container.append(external as unknown as Node);
  try {
    const generate = view.button("Generate prompts");
    view.focusCalls.length = 0;
    generate.click();
    activeElement = external;
    releaseAttempt({ status: "attempt", attempt: pending });
    await tick(); await tick();
    assert.equal(activeElement, external, "a late result does not steal focus from another control");
    assert.equal(view.focusCalls.some((node) => node.tagName === "TEXTAREA"), false, "answers are not focused outside panel ownership");

    activeElement = generate;
    view.focusCalls.length = 0;
    generate.click();
    releaseAttempt({ status: "attempt", attempt: pending });
    await tick(); await tick();
    assert.equal(view.focusCalls.some((node) => node.tagName === "TEXTAREA"), true, "the focused Generate trigger moves to the first answer");
  } finally { view.unmount(); }
});


test("attempt list and failure responses restore focus only while the panel owns it", async () => {
  let releaseList!: (result: AttemptResult) => void;
  let releaseGenerate!: (result: AttemptResult) => void;
  const view = await setup((request) => {
    if (request.kind === "list") return new Promise<AttemptResult>((resolve) => { releaseList = resolve; });
    if (request.kind === "generate") return new Promise<AttemptResult>((resolve) => { releaseGenerate = resolve; });
    return { status: "attempt", attempt: completed };
  });
  try {
    const { document } = view;
    let activeElement: HTMLElement | null = null;
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => activeElement });
    const external = document.createElement("button") as unknown as HTMLElement;
    external.textContent = "External control";
    view.container.append(external as unknown as Node);
    const history = view.button("View saved attempts") as unknown as HTMLElement;

    activeElement = history;
    view.focusCalls.length = 0;
    history.click();
    releaseList({ status: "list", entries: [{ status: "attempt", summary: completed }] });
    await tick(); await tick();
    assert.ok(view.focusCalls.includes(history), "owned list response restores focus to the surviving trigger");

    view.focusCalls.length = 0;
    activeElement = history;
    history.click();
    activeElement = external;
    releaseList({ status: "list", entries: [] });
    await tick(); await tick();
    assert.equal(view.focusCalls.length, 0, "list response does not steal focus moved outside the panel");

    const generate = view.button("Generate prompts") as unknown as HTMLElement;
    view.focusCalls.length = 0;
    activeElement = generate;
    generate.click();
    releaseGenerate({ status: "unavailable" });
    await tick(); await tick();
    assert.ok(view.focusCalls.includes(generate), "owned failure restores focus to the surviving trigger");

    view.focusCalls.length = 0;
    activeElement = generate;
    generate.click();
    activeElement = external;
    releaseGenerate({ status: "unavailable" });
    await tick(); await tick();
    assert.equal(view.focusCalls.length, 0, "failure response does not steal focus moved outside the panel");
  } finally { view.unmount(); }
});
