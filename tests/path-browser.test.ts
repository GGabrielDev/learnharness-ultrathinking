import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { BROWSER_OPERATION, PAGE_SIZE } from "../src/browser.ts";
import type { BrowserNode, BrowserRequest, BrowserResult } from "../src/browser.ts";
import { mountPathBrowser } from "../src/path-browser.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanRequest, PlanResult, PracticePlan } from "../src/practice.ts";
import { assertPanes } from "./pane-assertions.ts";

const list = (...ids: string[]): BrowserResult => ({ status: "list", page: { items: ids.map((id) => ({ id, title: id })), total: ids.length } });
const nodeData: BrowserNode = {
  title: "Velora unit", goal: "Explain a transfer", type: "concept", progression: "in_progress",
  sourceAnchor: { reference: "Velora test fixture", section: "1.2" },
  errors: { items: [{ category: "procedural_slip", summary: "Open watchpoint" }], total: 13 },
  pivots: { items: [{ proposalType: "bridge", title: "Review totals", rationale: "Try a transfer" }], total: 1 },
  sessions: { items: [{ chatId: "session-1", kind: "teaching", label: "Velora lesson", createdAt: "2026-01-15T10:00:00.000Z" }], total: 1 },
};
const node: BrowserResult = { status: "node", node: nodeData };
const multipleNode: BrowserResult = {
  status: "node",
  node: {
    ...nodeData,
    sessions: {
      total: 2,
      items: [
        { chatId: "session-a", kind: "teaching", label: "Teaching A", createdAt: "2026-01-15T10:00:00.000Z" },
        { chatId: "session-b", kind: "practice", label: "Practice B", createdAt: "2026-01-16T10:00:00.000Z" },
      ],
    },
  },
};

function setup(load: (input: BrowserRequest) => Promise<BrowserResult>, practice?: (request: PlanRequest) => Promise<PlanResult>) {
  const { document, Event } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const signal = new AbortController();
  const navigation: string[] = [];
  const calls: BrowserRequest[] = [];
  const ctx = {
    signal: new AbortController().signal,
    app: { openSession: (id: string) => navigation.push(`session:${id}`), openView: (id: string) => navigation.push(`view:${id}`) },
    call(operation: string, input: BrowserRequest | PlanRequest) {
      if (operation === PRACTICE_OPERATION && practice) return practice(input as PlanRequest);
      assert.equal(operation, BROWSER_OPERATION);
      calls.push(input as BrowserRequest);
      return load(input as BrowserRequest);
    },
  } as unknown as PluginFrontendContext;
  const unmount = mountPathBrowser(ctx)(container, signal.signal) as () => void;
  return {
    unmount, signal, calls, navigation, container, Event,
    submit(form: HTMLFormElement) { form.dispatchEvent(new Event("submit", { cancelable: true }) as unknown as globalThis.Event); },
    text: () => container.textContent ?? "",
    choose(index: number, id: string) {
      const field = container.querySelectorAll("select")[index];
      assert.ok(field);
      const option = Array.from(field.options).find((candidate) => candidate.value === id);
      assert.ok(option, `missing choice ${id}`);
      option.selected = true;
      field.dispatchEvent(new Event("change") as unknown as globalThis.Event);
    },
    click(name: string) {
      const button = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === name);
      assert.ok(button);
      assert.ok(!button.disabled);
      button.click();
    },
  };
}

function normal(input: BrowserRequest): BrowserResult {
  switch (input.kind) {
    case "paths": return list("path-a", "path-b");
    case "modules": return list(`module-${input.pathId}`);
    case "nodes": return list(`node-${input.pathId}`);
    case "node": return node;
  }
}

const tick = () => Promise.resolve();

test("browses a unit with bounded context and opens only explicitly selected native sessions", async () => {
  const view = setup(async (input) => normal(input));
  assert.match(view.text(), /Reading Learning Path/);
  await tick();
  view.choose(0, "path-a"); await tick();
  view.choose(1, "module-path-a"); await tick();
  view.choose(2, "node-path-a"); await tick();
  assert.deepEqual(view.calls.map(({ kind }) => kind), ["paths", "modules", "nodes", "node"]);
  for (const text of ["Velora unit", "Source anchor: Velora test fixture · Section 1.2", "Progression: in progress", "Open watchpoint", "Showing 1 of 13", "Review totals", "Velora lesson (teaching, added 2026-01-15)"]) {
    assert.ok(view.text().includes(text), `missing visible context: ${text}`);
  }
  assertPanes(view.container);
  const controls = view.container.querySelector<HTMLElement>('[data-ultrathinking-pane="controls"]')!;
  const details = view.container.querySelector<HTMLElement>('[data-ultrathinking-pane="details"]')!;
  assert.match(details.textContent ?? "", /Velora unit/);
  assert.match(details.textContent ?? "", /Review totals/);
  assert.match(details.textContent ?? "", /Velora lesson \(teaching, added 2026-01-15\)/);
  assert.match(details.textContent ?? "", /Linked sessions may have been removed from LearnHarness/);
  assert.doesNotMatch(controls.textContent ?? "", /teaching, added 2026-01-15|Linked sessions may have been removed/);
  assert.ok(details.querySelector('[data-session-id="session-1"]'));
  const open = controls.querySelector<HTMLButtonElement>('button[aria-label="Open session: Velora lesson"]');
  assert.ok(open, "the linked session action stays in the interaction pane");
  assert.equal(open.closest('[data-ultrathinking-pane="details"]'), null);
  assert.equal(open.closest('[data-session-id="session-1"]')?.closest('[data-ultrathinking-pane="controls"]') !== null, true);
  assert.deepEqual(view.navigation, []);
  view.click("Open session");
  view.click("Check connection");
  assert.deepEqual(view.navigation, ["session:session-1", "view:diagnostics"]);
  view.unmount();
  assert.equal(view.text(), "");
});

test("keeps the latest selection when an older request resolves and handles a deleted unit", async () => {
  let resolveA!: (value: BrowserResult) => void;
  const pendingA = new Promise<BrowserResult>((resolve) => { resolveA = resolve; });
  const view = setup(async (input) => {
    if (input.kind === "modules" && input.pathId === "path-a") return pendingA;
    if (input.kind === "node") return { status: "stale" };
    return normal(input);
  });
  await tick();
  view.choose(0, "path-a");
  view.choose(0, "path-b");
  await tick();
  resolveA(list("old-module"));
  await tick(); await tick();
  assert.doesNotMatch(view.text(), /old-module/);
  view.choose(1, "module-path-b"); await tick();
  view.choose(2, "node-path-b"); await tick();
  assert.match(view.text(), /selection is no longer available/);
  assert.doesNotMatch(view.text(), /Velora unit/);
});

test("handles backend errors, empty lists and disappearance without retaining stale details", async () => {
  let check = 0;
  const view = setup(async () => {
    switch (++check) {
      case 1: throw new Error("internal backend details");
      case 2: return list();
      default: return { status: "missing" };
    }
  });
  await tick();
  assert.match(view.text(), /Could not load this view/);
  assert.doesNotMatch(view.text(), /internal backend details/);
  view.click("Reload paths"); await tick();
  assert.match(view.text(), /No saved paths/);
  view.click("Reload paths"); await tick();
  assert.match(view.text(), /No readable Learning Path store/);
  assert.doesNotMatch(view.text(), /Choose a learning path/);
});

test("navigates past the first page and ignores a response after abort", async () => {
  let resolve!: (value: BrowserResult) => void;
  const pending = new Promise<BrowserResult>((done) => { resolve = done; });
  const view = setup(async (input) => {
    if (input.kind === "paths" && input.offset === 0) return { status: "list", page: { items: [{ id: "first", title: "first" }], total: PAGE_SIZE + 1 } };
    return pending;
  });
  await tick();
  view.click("Next learning path page");
  assert.deepEqual(view.calls.at(-1), { kind: "paths", offset: PAGE_SIZE });
  view.signal.abort();
  resolve(list("late result"));
  await tick(); await tick();
  assert.doesNotMatch(view.text(), /late result/);
  view.unmount();
});

test("creates only from selected unit and drops a late save result when the selection changes", async () => {
  const calls: PlanRequest[] = [];
  let resolve!: (result: PlanResult) => void;
  const pending = new Promise<PlanResult>((done) => { resolve = done; });
  const view = setup(async (input) => normal(input), (input) => { calls.push(input); return pending; });
  await tick();
  view.choose(0, "path-a"); await tick();
  view.choose(1, "module-path-a"); await tick();
  view.choose(2, "node-path-a"); await tick();
  view.click("Create practice plan");
  let form = view.container.querySelector("form")!;
  view.submit(form);
  assert.match(view.text(), /Check the practice plan fields/);
  assert.equal(calls.length, 0);
  view.click("Cancel");
  assert.equal(view.container.querySelector("form"), null);
  view.click("Create practice plan");
  form = view.container.querySelector("form")!;
  form.querySelector("textarea")!.value = "Describe the transfer from memory";
  view.submit(form);
  view.submit(form);
  assert.deepEqual(calls, [{ kind: "create", unit: { pathId: "path-a", moduleId: "module-path-a", nodeId: "node-path-a" }, fields: {
    objective: "Describe the transfer from memory", method: "retrieval", attemptStatus: "not_started",
    evidence: "", feedbackSource: "none", reflection: "",
  } }]);
  view.choose(0, "path-b"); await tick();
  resolve({ status: "stale" });
  await tick(); await tick();
  assert.equal(view.container.querySelector("form"), null);
  assert.doesNotMatch(view.text(), /no longer available|Practice plan saved/);
  view.submit(form);
  assert.equal(calls.length, 1);
  view.click("Saved practice plans");
  assert.deepEqual(view.navigation, ["view:practice-plans"]);
  view.unmount();
});

test("puts multiple linked-session metadata in details and correlated labeled open actions in controls", async () => {
  const view = setup(async (input) => input.kind === "node" ? multipleNode : normal(input));
  await tick();
  view.choose(0, "path-a"); await tick();
  view.choose(1, "module-path-a"); await tick();
  view.choose(2, "node-path-a"); await tick();
  assertPanes(view.container);
  const controls = view.container.querySelector<HTMLElement>('[data-ultrathinking-pane="controls"]')!;
  const details = view.container.querySelector<HTMLElement>('[data-ultrathinking-pane="details"]')!;
  const sessions = [
    ["session-a", "Teaching A", "teaching, added 2026-01-15"],
    ["session-b", "Practice B", "practice, added 2026-01-16"],
  ] as const;
  for (const [id, label, metadata] of sessions) {
    const detailItem = details.querySelector<HTMLElement>(`[data-session-id="${id}"]`);
    const actionItem = controls.querySelector<HTMLElement>(`[data-session-id="${id}"]`);
    assert.equal(detailItem?.textContent, `${label} (${metadata})`);
    assert.ok(actionItem, `session ${id} appears in the action list`);
    const open = actionItem.querySelector<HTMLButtonElement>(`button[aria-label="Open session: ${label}"]`);
    assert.ok(open, `the open control identifies ${label}`);
    assert.equal(open.closest('[data-ultrathinking-pane="details"]'), null);
  }
  assert.doesNotMatch(controls.textContent ?? "", /teaching, added|practice, added|Linked sessions may have been removed/);
  assert.match(details.textContent ?? "", /Linked sessions may have been removed from LearnHarness/);
  controls.querySelector<HTMLButtonElement>('button[aria-label="Open session: Practice B"]')!.click();
  assert.deepEqual(view.navigation, ["session:session-b"]);
  view.choose(0, "path-b"); await tick();
  assert.equal(controls.querySelector('[data-session-id]'), null);
  assert.equal(details.querySelector('[data-session-id]'), null);
  assert.doesNotMatch(details.textContent ?? "", /Teaching A|Practice B|Linked sessions/);
  view.unmount();
});


function keyEvent(Event: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean }) => Event, key: string) {
  const event = new Event("keydown", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "key", { value: key, configurable: true });
  Object.defineProperty(event, "altKey", { value: false, configurable: true });
  Object.defineProperty(event, "ctrlKey", { value: false, configurable: true });
  Object.defineProperty(event, "metaKey", { value: false, configurable: true });
  Object.defineProperty(event, "shiftKey", { value: false, configurable: true });
  return event;
}

test("arrow traversal moves through the browse toolbar and local Escape cancels the create-plan panel", async () => {
  const view = setup(async (input) => normal(input));
  await tick();
  const buttons = [...view.container.querySelectorAll("button")];
  const reload = buttons.find((button) => button.textContent === "Reload paths")!;
  const check = buttons.find((button) => button.textContent === "Check connection")!;
  const focused: string[] = [];
  for (const button of [reload, check]) button.focus = () => { focused.push(button.textContent ?? ""); };
  const down = keyEvent(view.Event, "ArrowDown");
  reload.dispatchEvent(down);
  assert.equal(down.defaultPrevented, true);
  assert.deepEqual(focused, ["Check connection"]);

  view.choose(0, "path-a"); await tick();
  view.choose(1, "module-path-a"); await tick();
  view.choose(2, "node-path-a"); await tick();
  view.click("Create practice plan");
  const create = [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Create practice plan")!;
  create.focus = () => { focused.push("Create practice plan"); };
  const form = view.container.querySelector("form")!;
  const textarea = form.querySelector("textarea")!;
  const escape = keyEvent(view.Event, "Escape");
  textarea.dispatchEvent(escape);
  assert.equal(escape.defaultPrevented, true);
  assert.equal(view.container.querySelector("form"), null);
  assert.deepEqual(focused.at(-1), "Create practice plan");
  view.unmount();
});


test("create-plan form focuses its first field for a focused trigger and preserves external focus otherwise", async () => {
  const view = setup(async (input) => normal(input));
  await tick();
  view.choose(0, "path-a"); await tick();
  view.choose(1, "module-path-a"); await tick();
  view.choose(2, "node-path-a"); await tick();
  const document = view.container.ownerDocument;
  let activeElement: HTMLElement | null = null;
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => activeElement });
  const focusCalls: string[] = [];
  const create = document.createElement.bind(document);
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const node = create(tag, options);
    if (typeof node.focus === "function") {
      const focus = node.focus.bind(node);
      node.focus = (...args: unknown[]) => {
        focusCalls.push(tag);
        (focus as (...values: unknown[]) => void)(...args);
      };
    }
    return node;
  }) as typeof document.createElement;
  const createButton = [...view.container.querySelectorAll("button")].find((node) => node.textContent === "Create practice plan")!;
  try {
    activeElement = createButton as unknown as HTMLElement;
    createButton.click();
    assert.equal(focusCalls.includes("textarea"), true, "a focused Create trigger moves into the plan form");
    const cancel = [...view.container.querySelectorAll("button")].find((node) => node.textContent === "Cancel")!;
    cancel.click();
    const external = document.createElement("button") as unknown as HTMLElement;
    external.textContent = "External control";
    view.container.append(external as unknown as Node);
    activeElement = external;
    focusCalls.length = 0;
    createButton.click();
    assert.equal(focusCalls.includes("textarea"), false, "an unrelated focused control is not replaced by the form");
    assert.equal(activeElement, external);
  } finally { view.unmount(); }
});

test("async path list replacement does not reclaim focus moved outside the view", async () => {
  let resolveNext!: (result: BrowserResult) => void;
  const next = new Promise<BrowserResult>((resolve) => { resolveNext = resolve; });
  const many = Array.from({ length: PAGE_SIZE + 1 }, (_, index) => ({ id: `path-${index}`, title: `path-${index}` }));
  const view = setup(async (input) => {
    if (input.kind === "paths" && input.offset === 0) return { status: "list", page: { items: many, total: many.length } };
    if (input.kind === "paths" && input.offset === PAGE_SIZE) return next;
    return normal(input);
  });
  await tick();
  const document = view.container.ownerDocument;
  let activeElement: HTMLElement | null = null;
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => activeElement });
  const focusCalls: string[] = [];
  const originalCreate = document.createElement.bind(document);
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const node = originalCreate(tag, options);
    if (typeof node.focus === "function") {
      const focus = node.focus.bind(node);
      node.focus = (...args: unknown[]) => {
        focusCalls.push(tag);
        (focus as (...values: unknown[]) => void)(...args);
      };
    }
    return node;
  }) as typeof document.createElement;
  const nextButton = [...view.container.querySelectorAll("button")].find((button) => button.textContent === "Next learning path page");
  assert.ok(nextButton);
  activeElement = nextButton as unknown as HTMLElement;
  nextButton.click();
  const external = document.createElement("button") as unknown as HTMLElement;
  external.textContent = "External control";
  view.container.append(external as unknown as Node);
  activeElement = external;
  resolveNext({ status: "list", page: { items: many, total: many.length } });
  await tick(); await tick();
  assert.equal(activeElement, external, "late path list does not steal outside focus");
  assert.equal(focusCalls.includes("select"), false, "replacement select is not focused after focus moved outside");
  view.unmount();
});


const savedPlan: PracticePlan = {
  id: "f0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, revision: 1,
  pathId: "path-a", nodeId: "node-path-a", unitTitle: "path-a", objective: "Describe the transfer from memory",
  method: "retrieval", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "",
  createdAt: "2026-01-15T10:00:00.000Z", updatedAt: "2026-01-15T10:00:00.000Z",
};

async function openCreatePlanPending() {
  let release!: (result: PlanResult) => void;
  const view = setup(async (input) => normal(input), () => new Promise<PlanResult>((resolve) => { release = resolve; }));
  await tick();
  view.choose(0, "path-a"); await tick();
  view.choose(1, "module-path-a"); await tick();
  view.choose(2, "node-path-a"); await tick();
  const document = view.container.ownerDocument;
  let activeElement: HTMLElement | null = null;
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => activeElement });
  const focusCalls: string[] = [];
  const originalCreate = document.createElement.bind(document);
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const node = originalCreate(tag, options);
    if (typeof node.focus === "function") {
      const focus = node.focus.bind(node);
      node.focus = (...args: unknown[]) => {
        focusCalls.push(tag);
        (focus as (...values: unknown[]) => void)(...args);
      };
    }
    return node;
  }) as typeof document.createElement;
  view.click("Create practice plan");
  const form = view.container.querySelector("form")!;
  const textarea = form.querySelector("textarea") as unknown as HTMLElement & { value: string };
  textarea.value = "Describe the transfer from memory";
  activeElement = textarea;
  view.submit(form);
  return { view, document, release: () => release({ status: "plan", plan: savedPlan }), focusCalls, external: () => {
    const external = document.createElement("button") as unknown as HTMLElement;
    external.textContent = "External control";
    view.container.append(external as unknown as Node);
    return external;
  }, setActive: (node: HTMLElement | null) => { activeElement = node; } };
}

test("create-plan save does not steal focus moved outside the create panel", async () => {
  const run = await openCreatePlanPending();
  try {
    const external = run.external();
    run.setActive(external);
    run.focusCalls.length = 0;
    run.release();
    await tick(); await tick();
    assert.match(run.view.text(), /Practice plan saved/);
    assert.deepEqual(run.focusCalls.filter((tag) => tag === "button"), [], "no saved-state button is focused when focus moved outside");
    assert.equal(run.document.activeElement, external);
  } finally { run.view.unmount(); }
});

test("create-plan save focuses the saved-state action when the form still owns focus", async () => {
  const run = await openCreatePlanPending();
  try {
    run.focusCalls.length = 0;
    run.release();
    await tick(); await tick();
    assert.match(run.view.text(), /Practice plan saved/);
    assert.ok(run.focusCalls.includes("button"), "the saved-state View saved practice plans button receives focus");
  } finally { run.view.unmount(); }
});
