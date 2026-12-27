import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanRequest, PlanResult, PracticePlan } from "../src/practice.ts";
import { mountPracticePlans } from "../src/practice-view.ts";
import { sessionPanel } from "../src/session-view.ts";
import { SESSION_OPERATION, SESSION_PAGE_SIZE } from "../src/sessions.ts";
import type { SessionRequest, SessionResult, SessionRow } from "../src/sessions.ts";
import { assertPanes } from "./pane-assertions.ts";

const plan: PracticePlan = {
  id: "f0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, revision: 1,
  pathId: "unavailable-path", nodeId: "unavailable-node", unitTitle: "Transfer counters",
  objective: "Describe a transfer", method: "retrieval", attemptStatus: "not_started",
  evidence: "One example", feedbackSource: "self", reflection: "",
  createdAt: "2026-01-15T10:00:00.000Z", updatedAt: "2026-01-15T10:00:00.000Z",
};
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function setupSessionPanel(
  call: (request: SessionRequest) => Promise<SessionResult>,
  navigated: string[] = [],
) {
  const { document } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const context = {
    signal: new AbortController().signal,
    app: { openSession(id: string) { navigated.push(id); } },
    call(operation: string, input: SessionRequest) {
      assert.equal(operation, SESSION_OPERATION);
      return call(input);
    },
  } as unknown as PluginFrontendContext;
  const panel = sessionPanel(context, document, plan.id, () => true);
  container.append(panel);
  const controls = panel.querySelector<HTMLElement>('[data-ultrathinking-pane="controls"]')!;
  const details = panel.querySelector<HTMLElement>('[data-ultrathinking-pane="details"]')!;
  const clickText = async (text: string) => {
    const control = [...controls.querySelectorAll("button")].find((button) => button.textContent === text);
    assert.ok(control, text);
    control.click();
    await tick();
  };
  const clickLabel = async (label: string) => {
    const control = controls.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    assert.ok(control, label);
    control.click();
    await tick();
  };
  return { container, panel, controls, details, navigated, clickText, clickLabel };
}

test("lists and edits saved plans using only practice RPCs; accepts new revisions and ignores late results after unmount", async () => {
  const { document, Event } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const calls: PlanRequest[] = [];
  let current = plan;
  let release!: (result: PlanResult) => void;
  const pending = new Promise<PlanResult>((resolve) => { release = resolve; });
  const context = {
    signal: new AbortController().signal,
    async call(operation: string, request: PlanRequest): Promise<PlanResult> {
      assert.equal(operation, PRACTICE_OPERATION);
      calls.push(request);
      switch (request.kind) {
        case "list": return { status: "list", total: 1, entries: [{ status: "plan", summary: plan }] };
        case "get": return { status: "plan", plan: current };
        case "update":
          assert.equal(request.revision, current.revision);
          if (request.revision === 2) return pending;
          current = { ...current, ...request.fields, revision: current.revision + 1 };
          return { status: "plan", plan: current };
        default: assert.fail("Unexpected request");
      }
    },
  } as unknown as PluginFrontendContext;
  const unmount = mountPracticePlans(context)(container, new AbortController().signal) as () => void;
  await tick();
  const row = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(plan.objective));
  assert.ok(row);
  row.click(); await tick();
  assert.match(container.textContent ?? "", /unavailable-path \/ unavailable-node/);
  assertPanes(container);
  const summary = container.querySelector<HTMLElement>('[data-ultrathinking-pane="details"]')!;
  assert.match(summary.textContent ?? "", /Learner reflection: None recorded/);
  const form = container.querySelector("form")!;
  form.querySelector("textarea")!.value = "Describe two transfers";
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }) as unknown as globalThis.Event);
  submit(); await tick();
  assert.match(container.textContent ?? "", /Practice plan saved/);
  assert.match(row.textContent ?? "", /Describe two transfers/);
  submit(); await tick();
  assert.deepEqual(calls.map((call) => call.kind), ["list", "get", "update", "update"]);
  unmount();
  release({ status: "conflict" }); await tick();
  assert.equal(container.textContent, "");
  submit();
  assert.equal(calls.length, 4);
});


test("saved plans discover explicitly and open only revalidated sessions; offline links can be forgotten", async () => {
  const { document } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const calls: SessionRequest[] = [];
  const navigated: string[] = [];
  const session = { chatId: "teach-1", kind: "teaching" as const, label: "Lesson", availability: "available" as const };
  let remembered = false;
  let offline = false;
  let gone = false;
  let delay = false;
  let resolveOpen!: (result: SessionResult) => void;
  const pending = new Promise<SessionResult>((resolve) => { resolveOpen = resolve; });
  const context = {
    signal: new AbortController().signal,
    app: { openSession(id: string) { navigated.push(id); } },
    async call(operation: string, input: PlanRequest | SessionRequest): Promise<PlanResult | SessionResult> {
      if (operation === PRACTICE_OPERATION) {
        return input.kind === "list" ? { status: "list", total: 1, entries: [{ status: "plan", summary: plan }] }
          : { status: "plan", plan };
      }
      assert.equal(operation, SESSION_OPERATION);
      const request = input as SessionRequest;
      assert.equal(request.planId, plan.id);
      calls.push(request);
      if (request.kind === "list") return { status: "list", discovery: offline ? "provider_unavailable" : "ready", total: remembered || offline ? 0 : 1,
        candidates: remembered || offline ? [] : [session], remembered: remembered ? [{ ...session, rememberedAt: plan.createdAt,
          availability: offline ? "unverified" : gone ? "missing" : "available" }] : [] };
      assert.equal(request.chatId, session.chatId);
      if (request.kind === "remember") { remembered = true; return { status: "saved" }; }
      if (request.kind === "forget") { remembered = false; return { status: "removed" }; }
      return delay ? pending : gone ? { status: "missing" } : { status: "open", chatId: session.chatId };
    },
  } as unknown as PluginFrontendContext;
  const unmount = mountPracticePlans(context)(container, new AbortController().signal) as () => void;
  const find = (text: string) => [...container.querySelectorAll("button")].find((button) => button.textContent === text);
  const click = async (text: string) => { const control = find(text); assert.ok(control, text); control.click(); await tick(); };
  await tick();
  await click("Describe a transfer — Transfer counters (Not started)");
  assert.deepEqual(calls, []);
  assertPanes(container);
  const sessionRoot = container.querySelector<HTMLElement>(".ultrathinking-sessions")!;
  const sessionControls = sessionRoot.querySelector<HTMLElement>('[data-ultrathinking-pane="controls"]')!;
  const sessionDetails = sessionRoot.querySelector<HTMLElement>('[data-ultrathinking-pane="details"]')!;
  await click("Find linked sessions");
  assert.match(container.textContent ?? "", /Lesson \(Teaching\) — Available/);
  assert.match(sessionDetails.textContent ?? "", /Lesson \(Teaching\) — Available/);
  assert.doesNotMatch(sessionControls.textContent ?? "", /Lesson \(Teaching\) — Available/);
  assert.ok(sessionControls.querySelector('button[aria-label="Open session: Lesson"]'));
  assert.ok(sessionControls.querySelector('button[aria-label="Remember for this plan: Lesson"]'));
  await click("Remember for this plan");
  assert.match(container.textContent ?? "", /Session remembered for this plan/);
  assert.match(sessionDetails.textContent ?? "", /Remembered for this plan on 2026-01-15/);
  assert.ok(sessionControls.querySelector('button[aria-label="Forget association: Lesson"]'));
  assert.equal(sessionControls.querySelector('button[aria-label="Remember for this plan: Lesson"]'), null);
  assert.deepEqual(navigated, []);
  await click("Open session");
  assert.deepEqual(navigated, [session.chatId]);
  gone = true;
  await click("Open session");
  assert.deepEqual(navigated, [session.chatId]);
  assert.match(container.textContent ?? "", /This session was not found/);
  assert.match(sessionDetails.textContent ?? "", /Lesson \(Teaching\) — Not found in LearnHarness/);
  assert.equal(find("Open session"), undefined);
  offline = true;
  await click("Refresh linked sessions");
  assert.match(container.textContent ?? "", /Cannot read Learning Path right now/);
  assert.match(sessionDetails.textContent ?? "", /Lesson \(Teaching\) — Could not verify this link/);
  assert.ok(sessionDetails.textContent?.includes("Cannot read Learning Path right now"));
  assert.equal(sessionControls.querySelector('button[aria-label^="Open session:"]'), null);
  assert.ok(sessionControls.querySelector('button[aria-label="Forget association: Lesson"]'));
  await click("Forget association");
  assert.match(container.textContent ?? "", /The native session is unchanged/);
  assert.match(container.textContent ?? "", /No remembered sessions/);
  gone = offline = false;
  await click("Refresh linked sessions");
  delay = true;
  await click("Open session");
  unmount();
  resolveOpen({ status: "open", chatId: session.chatId });
  await tick();
  assert.deepEqual(navigated, [session.chatId], "a late open response cannot navigate from a closed panel");
  assert.equal(container.textContent, "");
});

test("saved-plan session metadata stays in details with correlated labeled actions through remember and forget", async () => {
  const rememberedAt = "2026-01-15T10:00:00.000Z";
  const lessonA = { chatId: "teach-a", kind: "teaching" as const, label: "Lesson A", availability: "available" as const };
  const practiceB = { chatId: "practice-b", kind: "practice" as const, label: "Practice B", availability: "available" as const };
  const oldLessonC = { chatId: "teach-c", kind: "teaching" as const, label: "Old lesson C", availability: "kind_changed" as const };
  let remembered: SessionRow[] = [{ ...lessonA, rememberedAt }];
  let candidates: SessionRow[] = [practiceB, oldLessonC];
  const requests: SessionRequest[] = [];
  const navigated: string[] = [];
  const ui = setupSessionPanel(async (request) => {
    requests.push(request);
    if (request.kind === "list") return { status: "list", discovery: "ready", remembered, candidates, total: candidates.length };
    if (request.kind === "open") return { status: "open", chatId: request.chatId };
    if (request.kind === "remember") {
      const found = candidates.find((row) => row.chatId === request.chatId);
      assert.ok(found);
      remembered = [...remembered, { ...found, rememberedAt: "2026-01-16T10:00:00.000Z" }];
      candidates = candidates.filter((row) => row.chatId !== request.chatId);
      return { status: "saved" };
    }
    const found = remembered.find((row) => row.chatId === request.chatId);
    assert.ok(found);
    remembered = remembered.filter((row) => row.chatId !== request.chatId);
    candidates = [{ ...lessonA }, ...candidates];
    return { status: "removed" };
  }, navigated);
  await ui.clickText("Find linked sessions");
  assertPanes(ui.panel);
  assert.match(ui.details.textContent ?? "", /Lesson A \(Teaching\) — Available\. Remembered for this plan on 2026-01-15\./);
  assert.match(ui.details.textContent ?? "", /Practice B \(Practice\) — Available\./);
  assert.match(ui.details.textContent ?? "", /Old lesson C \(Teaching\) — Session type no longer matches\./);
  assert.match(ui.details.textContent ?? "", /Remembered for this plan \(1\)/);
  assert.match(ui.details.textContent ?? "", /Other Learning Path links \(2\)/);
  assert.doesNotMatch(ui.controls.textContent ?? "", /Available|Session type no longer matches|Remembered for this plan on|Remembered for this plan \(1\)/);
  assert.equal(ui.details.querySelector('[data-session-id="teach-a"]')?.textContent, "Lesson A (Teaching) — Available. Remembered for this plan on 2026-01-15.");
  assert.ok(ui.controls.querySelector('[data-session-id="teach-a"] button[aria-label="Open session: Lesson A"]'));
  assert.ok(ui.controls.querySelector('[data-session-id="teach-a"] button[aria-label="Forget association: Lesson A"]'));
  assert.ok(ui.controls.querySelector('[data-session-id="practice-b"] button[aria-label="Open session: Practice B"]'));
  assert.ok(ui.controls.querySelector('[data-session-id="practice-b"] button[aria-label="Remember for this plan: Practice B"]'));
  assert.equal(ui.controls.querySelector('[data-session-id="teach-c"]'), null, "unavailable sessions keep no control on the left");
  await ui.clickLabel("Open session: Practice B");
  assert.deepEqual(navigated, ["practice-b"]);
  await ui.clickLabel("Remember for this plan: Practice B");
  assert.match(ui.details.textContent ?? "", /Practice B \(Practice\) — Available\. Remembered for this plan on 2026-01-16\./);
  assert.ok(ui.controls.querySelector('button[aria-label="Forget association: Practice B"]'));
  assert.equal(ui.controls.querySelector('button[aria-label="Remember for this plan: Practice B"]'), null);
  await ui.clickLabel("Forget association: Lesson A");
  assert.doesNotMatch(ui.details.textContent ?? "", /Lesson A \(Teaching\) — Available\. Remembered/);
  assert.match(ui.details.textContent ?? "", /Lesson A \(Teaching\) — Available\./);
  assert.ok(ui.controls.querySelector('button[aria-label="Remember for this plan: Lesson A"]'));
  assert.equal(ui.controls.querySelector('button[aria-label="Forget association: Lesson A"]'), null);
  assert.deepEqual(requests.filter((request) => request.kind === "open"), [{ kind: "open", planId: plan.id, chatId: "practice-b" }]);
  assert.deepEqual(requests.filter((request) => request.kind === "remember"), [{ kind: "remember", planId: plan.id, chatId: "practice-b" }]);
  assert.deepEqual(requests.filter((request) => request.kind === "forget"), [{ kind: "forget", planId: plan.id, chatId: "teach-a" }]);
  assertPanes(ui.panel);
});

test("session pagination and failures clear old metadata/actions on both sides before showing the next page", async () => {
  const pageOne: SessionRow[] = Array.from({ length: SESSION_PAGE_SIZE }, (_, index) => ({
    chatId: `session-${index + 1}`,
    kind: index % 2 === 0 ? "teaching" : "practice",
    label: `Linked lesson ${index + 1}`,
    availability: "available",
  }));
  const lastSession: SessionRow = { chatId: "session-26", kind: "practice", label: "Linked lesson 26", availability: "available" };
  const requests: SessionRequest[] = [];
  let mode: "ok" | "pending" | "fail" = "ok";
  const pendingPage = deferred<SessionResult>();
  const ui = setupSessionPanel(async (request) => {
    requests.push(request);
    if (request.kind !== "list") return { status: "open", chatId: request.chatId };
    if (mode === "fail") return { status: "unavailable" };
    if (request.offset === SESSION_PAGE_SIZE) {
      if (mode === "pending") return pendingPage.promise;
      return { status: "list", discovery: "ready", remembered: [], candidates: [lastSession], total: 26 };
    }
    return { status: "list", discovery: "ready", remembered: [], candidates: pageOne, total: 26 };
  });
  await ui.clickText("Find linked sessions");
  assertPanes(ui.panel);
  assert.match(ui.details.textContent ?? "", /Linked lesson 1 \(Teaching\) — Available\./);
  assert.match(ui.details.textContent ?? "", /Other Learning Path links \(26\)/);
  assert.match(ui.details.textContent ?? "", /Showing 1–25 of 26 other links\./);
  assert.equal(ui.details.querySelectorAll('[data-session-id]').length, 25);
  assert.ok(ui.controls.querySelector('button[aria-label="Open session: Linked lesson 1"]'));
  assert.ok(ui.controls.querySelector('button[aria-label="Remember for this plan: Linked lesson 1"]'));
  const previous = [...ui.controls.querySelectorAll("button")].find((button) => button.textContent === "Previous session page") as HTMLButtonElement;
  const next = [...ui.controls.querySelectorAll("button")].find((button) => button.textContent === "Next session page") as HTMLButtonElement;
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, false);
  assert.doesNotMatch(ui.controls.textContent ?? "", /Available|Showing 1–25|other links/);

  mode = "pending";
  next.click();
  await tick();
  assert.deepEqual(requests.at(-1), { kind: "list", planId: plan.id, offset: SESSION_PAGE_SIZE });
  assert.equal(ui.details.querySelectorAll('[data-session-id]').length, 0);
  assert.equal(ui.controls.querySelectorAll("button").length, 1, "only the refresh control remains during a pending page load");
  assert.doesNotMatch(ui.details.textContent ?? "", /Linked lesson 1/);
  assert.doesNotMatch(ui.controls.textContent ?? "", /Linked lesson 1|Open session|Remember for this plan/);
  assert.match(ui.container.textContent ?? "", /Checking linked sessions…/);
  pendingPage.resolve({ status: "list", discovery: "ready", remembered: [], candidates: [lastSession], total: 26 });
  await tick();
  await tick();
  assert.match(ui.details.textContent ?? "", /Linked lesson 26 \(Practice\) — Available\./);
  assert.match(ui.details.textContent ?? "", /Showing 26 of 26 other links\./);
  assert.equal(ui.details.querySelectorAll('[data-session-id]').length, 1);
  assert.equal(ui.details.querySelector('[data-session-id="session-1"]'), null);
  assert.ok(ui.controls.querySelector('button[aria-label="Open session: Linked lesson 26"]'));
  assert.ok(ui.controls.querySelector('button[aria-label="Remember for this plan: Linked lesson 26"]'));
  const pagePrevious = [...ui.controls.querySelectorAll("button")].find((button) => button.textContent === "Previous session page") as HTMLButtonElement;
  const pageNext = [...ui.controls.querySelectorAll("button")].find((button) => button.textContent === "Next session page") as HTMLButtonElement;
  assert.equal(pagePrevious.disabled, false);
  assert.equal(pageNext.disabled, true);
  assertPanes(ui.panel);

  mode = "fail";
  pagePrevious.click();
  await tick();
  assert.deepEqual(requests.at(-1), { kind: "list", planId: plan.id, offset: 0 });
  assert.equal(ui.details.querySelectorAll('[data-session-id]').length, 0);
  assert.equal(ui.controls.querySelectorAll("button").length, 1, "failure clears old action controls");
  assert.doesNotMatch(ui.details.textContent ?? "", /Linked lesson 26/);
  assert.doesNotMatch(ui.controls.textContent ?? "", /Linked lesson 26|Open session|Remember for this plan/);
  assert.match(ui.container.textContent ?? "", /Could not access session associations\. Try again\./);

  mode = "ok";
  await ui.clickText("Refresh linked sessions");
  assert.match(ui.details.textContent ?? "", /Linked lesson 1 \(Teaching\) — Available\./);
  assert.ok(ui.controls.querySelector('button[aria-label="Open session: Linked lesson 1"]'));
  assertPanes(ui.panel);
});

test("async plan list and plan loads do not reclaim focus moved outside the view", async () => {
  const { document } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  let listCalls = 0;
  let pendingListResolve!: (result: PlanResult) => void;
  let pendingPlanResolve!: (result: PlanResult) => void;
  const context = {
    signal: new AbortController().signal,
    app: { openView() {}, openSession() {} },
    call(operation: string, input: PlanRequest): Promise<PlanResult> {
      assert.equal(operation, PRACTICE_OPERATION);
      if (input.kind === "list") {
        listCalls++;
        if (listCalls === 1) return Promise.resolve({ status: "list", total: 1, entries: [{ status: "plan", summary: plan }] });
        return new Promise<PlanResult>((resolve) => { pendingListResolve = resolve; });
      }
      if (input.kind === "get") return new Promise<PlanResult>((resolve) => { pendingPlanResolve = resolve; });
      assert.fail("Unexpected request");
    },
  } as unknown as PluginFrontendContext;
  const unmount = mountPracticePlans(context)(container, new AbortController().signal) as () => void;
  try {
    await tick();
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

    const external = document.createElement("button") as unknown as HTMLElement;
    external.textContent = "External control";
    container.append(external as unknown as Node);
    activeElement = external;
    const row = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(plan.objective));
    assert.ok(row);
    // Start a pending plan load while the row owns focus, then move focus outside.
    activeElement = row as unknown as HTMLElement;
    row.click();
    activeElement = external;
    pendingPlanResolve({ status: "plan", plan });
    await tick(); await tick();
    assert.equal(activeElement, external, "late plan load does not steal outside focus");
    assert.deepEqual(focusCalls, [], "no form control is focused after external focus moved");

    const reload = [...container.querySelectorAll("button")].find((button) => button.textContent === "Reload plans");
    assert.ok(reload);
    activeElement = reload as unknown as HTMLElement;
    reload.click();
    activeElement = external;
    pendingListResolve({ status: "list", total: 1, entries: [{ status: "plan", summary: plan }] });
    await tick(); await tick();
    assert.equal(activeElement, external, "late list load does not steal outside focus");
    assert.deepEqual(focusCalls, [], "no list control is focused after external focus moved");
  } finally {
    unmount();
  }
});
