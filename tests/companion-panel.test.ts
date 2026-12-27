import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  PluginFrontendContext, PluginSelection, PluginSidePanelContext, PluginSurfaceTarget, PluginView,
} from "learnharness-plugin-api";
import {
  COMPANION_ACTION_ID, COMPANION_PANEL_ID, COMPANION_SELECTION_ACTION_ID, COMPANION_TOP_BAR_ID,
  registerCompanionFrontend, selectionDisabledReason,
} from "../src/companion-panel.ts";
import { EXCERPT_INTENTS, EXCERPT_LIMITS, EXCERPT_OPERATION, EXCERPT_PROVENANCE } from "../src/excerpts.ts";
import type { ExcerptRecord, ExcerptRequest, ExcerptResult } from "../src/excerpts.ts";
import { activate } from "../src/main.ts";
import { createPlanHandoff } from "../src/plan-handoff.ts";
import { PRACTICE_OPERATION, PRACTICE_VIEW } from "../src/practice.ts";
import type { PlanRequest, PlanResult, PracticePlan } from "../src/practice.ts";
import { mountPracticePlans } from "../src/practice-view.ts";
import { SESSION_PLAN_CANDIDATE_LIMIT, SESSION_PLAN_OPERATION } from "../src/session-companion.ts";
import type { SessionPlanCandidate, SessionPlansResult } from "../src/session-companion.ts";
import { createFrontendDouble, surfaceTarget, type FrontendDouble } from "./frontend-double.ts";

const now = "2026-01-15T10:00:00.000Z";
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const SESSION_KINDS = ["teaching", "practice"] as const;

function planSummary(objective: string, overrides: Partial<NonNullable<SessionPlanCandidate["plan"]>> = {}) {
  return {
    objective, method: "retrieval" as const, attemptStatus: "not_started" as const,
    evidence: "One written example", unitTitle: "Velora unit", revision: 1, updatedAt: now, ...overrides,
  };
}

function candidate(planId: string, overrides: Partial<SessionPlanCandidate> = {}): SessionPlanCandidate {
  return {
    planId, availability: "verified", linkSource: "both", plan: planSummary("Explain one transfer"),
    sourceAnchor: { reference: "Velora reference", chapter: "2", section: "1.2" }, unitState: "current",
    ...overrides,
  };
}

function resolvedResult(candidates: SessionPlanCandidate[], overrides: Partial<Extract<SessionPlansResult, { status: "resolved" }>> = {}): SessionPlansResult {
  return {
    status: "resolved", state: "linked", sessionState: "current", providerState: "ready",
    candidates, total: candidates.length, truncated: false, issues: { corrupt: 0, incompatible: 0, unavailable: 0 }, ...overrides,
  };
}

function fullPlan(planId: string, objective: string, overrides: Partial<PracticePlan> = {}): PracticePlan {
  return {
    id: planId, schemaVersion: 1, revision: 1, pathId: "path-velora-beads", nodeId: "n-velora-holistic",
    unitTitle: "Velora unit", objective, method: "retrieval", attemptStatus: "not_started",
    evidence: "One written example", feedbackSource: "none", reflection: "", createdAt: now, updatedAt: now, ...overrides,
  };
}

function makeSelection(overrides: Partial<Pick<PluginSelection, "text" | "sessionId" | "kind" | "source" | "selector" | "surfaceTarget">> = {}, signal?: AbortSignal): PluginSelection {
  const text = overrides.text ?? "A selected tutor explanation\nwith two lines";
  const start = overrides.selector?.start ?? 12;
  const end = overrides.selector?.end ?? start + text.length;
  return {
    text,
    source: overrides.source ?? { kind: "message", messageId: "message-1" },
    selector: overrides.selector ?? { start, end, prefix: "before ", suffix: " after" },
    sessionId: overrides.sessionId ?? "chat-1",
    kind: overrides.kind ?? "practice",
    surfaceTarget: overrides.surfaceTarget ?? surfaceTarget(),
    signal: signal ?? new AbortController().signal,
  };
}

function mountPanel(double: FrontendDouble, options: { signal: AbortController; sessionId?: string; kind?: "teaching" | "practice" }) {
  const panel = double.panels.get(COMPANION_PANEL_ID);
  assert.ok(panel, "side panel registered");
  const container = double.document.createElement("div") as unknown as HTMLElement;
  double.document.body.append(container as unknown as Node);
  const sessionId = options.sessionId ?? "chat-1";
  const kind = options.kind ?? "teaching";
  const full = {
    surface: "session", sessionId, kind,
    surfaceTarget: surfaceTarget(),
    view: { title: "STALE SNAPSHOT TITLE", sessionId, kind },
    signal: options.signal.signal,
  } as unknown as PluginSidePanelContext;
  const cleanup = panel.mount(container, full);
  assert.equal(typeof cleanup, "function");
  return { container, unmount: cleanup as () => void };
}

function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label);
  assert.ok(found, `button not found: ${label}`);
  return found as unknown as HTMLButtonElement;
}
function maybeButton(container: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((node) => node.textContent === label) as unknown as HTMLButtonElement | undefined;
}
function findSelect(container: HTMLElement, label: string): HTMLSelectElement {
  const found = Array.from(container.querySelectorAll("select")).find((node) => node.getAttribute("aria-label") === label);
  assert.ok(found, `select not found: ${label}`);
  return found as unknown as HTMLSelectElement;
}
function findInput(container: HTMLElement, label: string): HTMLInputElement {
  const found = Array.from(container.querySelectorAll("input")).find((node) => node.getAttribute("aria-label") === label);
  assert.ok(found, `input not found: ${label}`);
  return found as unknown as HTMLInputElement;
}
function findTextarea(container: HTMLElement, label: string): HTMLTextAreaElement {
  const found = Array.from(container.querySelectorAll("textarea")).find((node) => node.getAttribute("aria-label") === label);
  assert.ok(found, `textarea not found: ${label}`);
  return found as unknown as HTMLTextAreaElement;
}
function change(double: FrontendDouble, field: HTMLSelectElement, value: string) {
  const option = Array.from(field.options).find((item) => item.value === value);
  assert.ok(option, `select option not found: ${value}`);
  option.selected = true;
  field.dispatchEvent(new double.Event("change"));
}
function typeInto(double: FrontendDouble, field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  field.value = value;
  field.dispatchEvent(new double.Event("input"));
}

test("registers public SDK contributions, icon-only session placement, keyboard-capable action and disposes all", async () => {
  const double = createFrontendDouble();
  const unactivate = activate(double.ctx);
  const panel = double.panels.get(COMPANION_PANEL_ID);
  assert.ok(panel);
  assert.equal(panel.title, "Ultrathinking");
  assert.equal(double.opens.length, 0, "registration alone does not open the panel");
  assert.deepEqual(double.placements.filter((placement) => placement.location === "top-bar"), [{
    id: COMPANION_TOP_BAR_ID, actionId: COMPANION_ACTION_ID, location: "top-bar",
    sessions: [...SESSION_KINDS], iconOnly: true,
  }]);
  const action = double.actions.get(COMPANION_ACTION_ID);
  assert.ok(action);
  assert.equal(action.name, "Open Ultrathinking companion");
  assert.deepEqual(action.shortcut, { scope: { sessions: [...SESSION_KINDS] }, defaultBinding: "alt+shift+u" });

  const target = surfaceTarget();
  await action.run({ placement: "top-bar", surface: "session", sessionId: "chat-1", kind: "teaching", surfaceTarget: target, view: {} } as never);
  assert.equal(double.opens.length, 1);
  assert.equal(double.opens[0]?.target, target, "exact captured surfaceTarget reaches panel.open");
  await action.run({ placement: "keyboard", surface: "session", sessionId: "chat-1", kind: "practice", surfaceTarget: target, view: {} } as never);
  assert.equal(double.opens.length, 2, "keyboard placement opens the session panel");
  await action.run({ placement: "top-bar", surface: "plugin-view", pluginId: "learnharness-ultrathinking", viewId: "paths" } as never);
  await action.run({ placement: "keyboard", surface: "app", pathname: "/" } as never);
  assert.equal(double.opens.length, 2, "other surfaces do not open the session companion");

  const selectionAction = double.selectionActions.get(COMPANION_SELECTION_ACTION_ID);
  assert.ok(selectionAction);
  assert.equal(selectionAction.name, "Save tutor excerpt");
  assert.ok(selectionAction.ariaLabel);
  const valid = makeSelection();
  assert.equal(selectionAction.disabledLabel?.(valid), null);
  assert.equal(selectionAction.visible?.(valid), true);
  const tooLong = makeSelection({ text: "x".repeat(EXCERPT_LIMITS.text + 1) });
  assert.match(selectionAction.disabledLabel?.(tooLong) ?? "", /Selection is too long/);
  assert.match(selectionDisabledReason(makeSelection({ sessionId: "../bad" })) ?? "", /Session identity/);
  const blank = makeSelection({ text: "   " });
  assert.equal(selectionAction.visible?.(blank), false);
  assert.match(selectionAction.disabledLabel?.(blank) ?? "", /No tutor text/);
  await selectionAction.run(valid);
  assert.equal(double.opens.length, 3);
  assert.equal(double.opens[2]?.target, valid.surfaceTarget, "selection action opens its exact page target");
  await selectionAction.run(tooLong);
  assert.equal(double.opens.length, 3, "oversize selection is not captured");
  const aborted = new AbortController();
  aborted.abort();
  await selectionAction.run(makeSelection({}, aborted.signal));
  assert.equal(double.opens.length, 3, "aborted selection does not open a capture");

  unactivate();
  assert.deepEqual(double.disposed, double.registrations.toReversed());
  assert.ok(double.disposed.includes(COMPANION_PANEL_ID));
  assert.ok(double.disposed.includes(COMPANION_SELECTION_ACTION_ID));
  assert.ok(double.disposed.includes(COMPANION_TOP_BAR_ID));
  assert.ok(double.disposed.includes(COMPANION_ACTION_ID));
});

test("mounts the side panel, reloads on resync, ignores stale async responses and cleans up per mount", async () => {
  const double = createFrontendDouble();
  const handoff = createPlanHandoff();
  const unregister = registerCompanionFrontend(double.ctx, handoff);
  const planId = "f0c5196b-d169-4969-a57f-e283fb62f213";
  let planCalls = 0;
  let excerptCalls = 0;
  let releaseFirstPlan!: (value: SessionPlansResult) => void;
  let releaseFirstExcerpt!: (value: ExcerptResult) => void;
  let releaseSecondPlan!: (value: SessionPlansResult) => void;
  let releaseSecondExcerpt!: (value: ExcerptResult) => void;
  const firstPlan = new Promise<SessionPlansResult>((resolve) => { releaseFirstPlan = resolve; });
  const firstExcerpt = new Promise<ExcerptResult>((resolve) => { releaseFirstExcerpt = resolve; });
  const secondPlan = new Promise<SessionPlansResult>((resolve) => { releaseSecondPlan = resolve; });
  const secondExcerpt = new Promise<ExcerptResult>((resolve) => { releaseSecondExcerpt = resolve; });
  const settledPlan = resolvedResult([candidate(planId, { plan: planSummary("Updated objective", { evidence: "Updated evidence" }) })]);
  const settledExcerpt: ExcerptResult = { status: "list", entries: [], total: 0 };
  double.setCall((operation, input) => {
    if (operation === SESSION_PLAN_OPERATION) {
      assert.deepEqual(input, { kind: "resolve", chatId: "chat-1", sessionKind: "teaching" });
      planCalls += 1;
      if (planCalls === 1) return firstPlan;
      if (planCalls === 2) return secondPlan;
      return settledPlan;
    }
    assert.equal(operation, EXCERPT_OPERATION);
    assert.deepEqual(input, { kind: "list", sessionId: "chat-1" });
    excerptCalls += 1;
    if (excerptCalls === 1) return firstExcerpt;
    if (excerptCalls === 2) return secondExcerpt;
    return settledExcerpt;
  });
  const controller = new AbortController();
  const { container, unmount } = mountPanel(double, { signal: controller });
  assert.match(container.textContent ?? "", /Loading linked practice plans/);
  assert.equal(planCalls, 1);
  assert.equal(excerptCalls, 1);
  await tick();

  // Resync is an activation subscription owned by this mount; a newer response supersedes the older one.
  double.resync();
  assert.equal(planCalls, 2);
  assert.equal(excerptCalls, 2);
  releaseSecondPlan(settledPlan);
  releaseSecondExcerpt(settledExcerpt);
  await tick();
  assert.match(container.textContent ?? "", /Updated objective/);
  const stale = resolvedResult([candidate(planId, { plan: planSummary("Stale objective") })]);
  releaseFirstPlan(stale);
  releaseFirstExcerpt(settledExcerpt);
  await tick();
  assert.match(container.textContent ?? "", /Updated objective/);
  assert.doesNotMatch(container.textContent ?? "", /Stale objective|STALE SNAPSHOT TITLE/);
  for (const text of [
    "Objective: Updated objective", "Practice method: Retrieval", "Unit: Velora unit",
    "Source anchor: Velora reference · Chapter 2 · Section 1.2", "Evidence requirements: Updated evidence",
  ]) assert.ok(container.textContent?.includes(text), `missing ${text}`);
  const badge = Array.from(container.querySelectorAll(".host-badge")).map((node) => node.textContent);
  assert.ok(badge.includes("Linked and verified"));
  assert.ok(container.querySelectorAll("button").length >= 1);
  assert.ok(double.ui.calls.length > 0);
  assert.ok(double.ui.calls.every((record) => record.signal === controller.signal), "host widgets receive the mount signal");

  // Live host events are invalidation hints only; payload fields are never rendered.
  const callsBeforeHint = double.calls.length;
  double.emitEvent({ type: "turn-settled", chatId: "chat-1", objective: "Injected turn payload" });
  assert.equal(double.calls.length, callsBeforeHint, "unrelated event does not refetch");
  double.emitEvent({ type: "chats-changed", objective: "Injected chat payload" });
  assert.equal(double.calls.length, callsBeforeHint + 2);
  await tick();
  assert.doesNotMatch(container.textContent ?? "", /Injected/);

  // One-click jump arms the exact selected plan and calls openView with only the plugin view ID.
  findButton(container, "Open saved practice plan").click();
  assert.equal(handoff.peek(), planId);
  assert.deepEqual(double.openedViews, [PRACTICE_VIEW]);
  assert.equal(handoff.take(), planId);
  assert.equal(handoff.take(), null);

  const callsAtUnmount = double.calls.length;
  unmount();
  assert.equal(container.textContent, "");
  assert.equal(double.resyncSubscriptions(), 0, "onResync subscription removed on mount cleanup");
  assert.equal(double.appEventSubscriptions(), 0, "onAppEvent subscription removed on mount cleanup");
  assert.equal(double.resyncUnsubscribed(), 1);
  assert.equal(double.appEventUnsubscribed(), 1);
  assert.ok(double.ui.calls.every((record) => record.disposed || record.signal !== controller.signal), "widgets disposed or released on unmount");
  double.resync();
  double.emitEvent({ type: "chats-changed" });
  assert.equal(double.calls.length, callsAtUnmount, "unmounted panel does not refetch on activation hints");

  // Signal abort also tears down the mount and its subscriptions.
  const abortController = new AbortController();
  const second = mountPanel(double, { signal: abortController });
  await tick();
  assert.ok(double.resyncSubscriptions() > 0);
  abortController.abort();
  assert.equal(second.container.textContent, "");
  assert.equal(double.resyncSubscriptions(), 0);
  assert.equal(double.appEventSubscriptions(), 0);
  unregister();
});

test("requires explicit choice among multiple linked plans and hands the selected plan to Saved practice plans", async () => {
  const double = createFrontendDouble();
  const handoff = createPlanHandoff();
  registerCompanionFrontend(double.ctx, handoff);
  const planA = "a0c5196b-d169-4969-a57f-e283fb62f213";
  const planB = "b0c5196b-d169-4969-a57f-e283fb62f213";
  double.setCall((operation, input) => {
    if (operation === SESSION_PLAN_OPERATION) {
      return resolvedResult([
        candidate(planA, { plan: planSummary("Plan A objective") }),
        candidate(planB, { plan: planSummary("Plan B objective", { evidence: "Plan B evidence" }) }),
      ]);
    }
    assert.equal(operation, EXCERPT_OPERATION);
    assert.deepEqual(input, { kind: "list", sessionId: "chat-1" });
    return { status: "list", entries: [], total: 0 };
  });
  const controller = new AbortController();
  const { container, unmount } = mountPanel(double, { signal: controller });
  await tick();
  assert.match(container.textContent ?? "", /Choose one of 2 linked saved plans/);
  assert.equal(maybeButton(container, "Open saved practice plan"), undefined, "ambiguous plans are not silently chosen");
  assert.doesNotMatch(container.textContent ?? "", /Objective:/);
  const select = findSelect(container, "Linked saved practice plan");
  assert.equal(select.value, "");
  assert.deepEqual(Array.from(select.options).map((option) => option.value), ["", planA, planB]);
  change(double, select, planB);
  assert.match(container.textContent ?? "", /Objective: Plan B objective/);
  assert.match(container.textContent ?? "", /Evidence requirements: Plan B evidence/);
  findButton(container, "Open saved practice plan").click();
  assert.equal(handoff.peek(), planB);
  assert.deepEqual(double.openedViews, [PRACTICE_VIEW]);

  // The destination consumes the handoff once and opens the exact selected saved plan.
  const planCalls: PlanRequest[] = [];
  const practiceCallback = (request: PlanRequest): PlanResult => {
    planCalls.push(request);
    if (request.kind === "list") {
      return { status: "list", total: 2, entries: [
        { status: "plan", summary: fullPlan(planA, "Plan A objective") },
        { status: "plan", summary: fullPlan(planB, "Plan B objective") },
      ] };
    }
    assert.deepEqual(request, { kind: "get", id: planB });
    return { status: "plan", plan: fullPlan(planB, "Plan B objective", { evidence: "Plan B evidence" }) };
  };
  double.setCall((operation, input) => {
    assert.equal(operation, PRACTICE_OPERATION);
    return practiceCallback(input as PlanRequest);
  });
  const destination = double.document.createElement("div") as unknown as HTMLElement;
  double.document.body.append(destination as unknown as Node);
  const destinationSignal = new AbortController();
  const unmountDestination = mountPracticePlans(double.ctx, handoff)(destination, destinationSignal.signal) as () => void;
  assert.equal(handoff.peek(), null, "destination consumes handoff synchronously at mount");
  await tick();
  assert.deepEqual(planCalls, [{ kind: "list", offset: 0 }, { kind: "get", id: planB }]);
  assert.match(destination.textContent ?? "", /Plan B objective — Velora unit/);
  const form = destination.querySelector("form");
  assert.ok(form, "selected plan editor loaded");
  assert.equal(form.querySelector("textarea")?.value, "Plan B objective");
  unmountDestination();
  const callsBeforeSecondMount = planCalls.length;
  const secondDestination = double.document.createElement("div") as unknown as HTMLElement;
  double.document.body.append(secondDestination as unknown as Node);
  const unmountSecond = mountPracticePlans(double.ctx, handoff)(secondDestination, new AbortController().signal) as () => void;
  await tick();
  assert.equal(planCalls.length, callsBeforeSecondMount + 1, "subsequent mount only lists plans");
  assert.equal(planCalls.at(-1)?.kind, "list");
  unmountSecond();
  unmount();
  assert.equal(controller.signal.aborted, false);
});

test("shows distinct unlinked, missing, corrupt, stale, unverified and provider-unavailable states", async () => {
  const cases: Array<{ title: string; result: SessionPlansResult; expected: string[]; forbidden?: string[]; hasJump: boolean }> = [
    {
      title: "unlinked",
      result: resolvedResult([], { state: "unlinked" }),
      expected: ["No saved practice plan is linked to this session."],
      hasJump: false,
    },
    {
      title: "missing",
      result: resolvedResult([candidate("a0c5196b-d169-4969-a57f-e283fb62f213", { availability: "session_missing" })], {
        state: "missing", sessionState: "missing",
      }),
      expected: ["This session was not found in LearnHarness's saved session summaries.", "Session not found in LearnHarness"],
      hasJump: true,
    },
    {
      title: "corrupt",
      result: resolvedResult([{
        planId: "a0c5196b-d169-4969-a57f-e283fb62f213", availability: "plan_corrupt", linkSource: "remembered",
        plan: null, sourceAnchor: null, unitState: "unknown",
      }], { state: "corrupt", issues: { corrupt: 1, incompatible: 0, unavailable: 0 } }),
      expected: ["A saved record linked to this session is invalid and was not changed.", "Saved plan record is invalid", "Some saved records could not be checked"],
      forbidden: ["Objective:"],
      hasJump: false,
    },
    {
      title: "stale",
      result: resolvedResult([candidate("a0c5196b-d169-4969-a57f-e283fb62f213", { availability: "stale", unitState: "stale", sourceAnchor: null })], {
        state: "stale",
      }),
      expected: ["The linked plan's Learning Path unit is stale or no longer linked.", "Unit is stale in Learning Path", "Source anchor unavailable: the unit is no longer in Learning Path."],
      hasJump: true,
    },
    {
      title: "unverified",
      result: resolvedResult([candidate("a0c5196b-d169-4969-a57f-e283fb62f213", { availability: "unverified" })], {
        state: "unverified", sessionState: "host_unavailable",
      }),
      expected: ["The session link could not be verified", "Link not verified"],
      hasJump: true,
    },
    {
      title: "provider unavailable",
      result: resolvedResult([candidate("a0c5196b-d169-4969-a57f-e283fb62f213", {
        availability: "unverified", unitState: "provider_unavailable", sourceAnchor: null,
      })], { state: "provider_unavailable", providerState: "provider_unavailable" }),
      expected: ["Learning Path is unavailable. Remembered plan links are shown", "Source anchor unavailable: Learning Path is unavailable."],
      hasJump: true,
    },
    {
      title: "incompatible",
      result: resolvedResult([{
        planId: "a0c5196b-d169-4969-a57f-e283fb62f213", availability: "plan_incompatible", linkSource: "remembered",
        plan: null, sourceAnchor: null, unitState: "unknown",
      }], { state: "incompatible", issues: { corrupt: 0, incompatible: 1, unavailable: 0 } }),
      expected: ["uses a newer schema and was not changed", "Saved plan record uses a newer schema"],
      hasJump: false,
    },
    {
      title: "truncated results",
      result: resolvedResult([candidate("a0c5196b-d169-4969-a57f-e283fb62f213")], { truncated: true }),
      expected: ["Results are truncated; additional linked plans may exist."],
      forbidden: ["Only a bounded set of 100 saved plans was checked", "100 saved plans", "was checked"],
      hasJump: true,
    },
  ];
  for (const scenario of cases) {
    const double = createFrontendDouble();
    registerCompanionFrontend(double.ctx, createPlanHandoff());
    double.setCall((operation, input) => {
      if (operation === SESSION_PLAN_OPERATION) return scenario.result;
      assert.equal(operation, EXCERPT_OPERATION);
      assert.deepEqual(input, { kind: "list", sessionId: "chat-1" });
      return { status: "list", entries: [], total: 0 };
    });
    const controller = new AbortController();
    const { container, unmount } = mountPanel(double, { signal: controller });
    await tick();
    for (const expected of scenario.expected) {
      assert.ok(container.textContent?.includes(expected), `${scenario.title}: missing "${expected}" in ${container.textContent}`);
    }
    for (const forbidden of scenario.forbidden ?? []) {
      assert.ok(!container.textContent?.includes(forbidden), `${scenario.title}: unexpected "${forbidden}"`);
    }
    assert.equal(maybeButton(container, "Open saved practice plan") !== undefined, scenario.hasJump, `${scenario.title}: jump button`);
    unmount();
    assert.equal(double.resyncSubscriptions(), 0);
  }
});

test("candidate-limit early stop reports truncation without claiming 100 saved plans were checked", async () => {
  const double = createFrontendDouble();
  registerCompanionFrontend(double.ctx, createPlanHandoff());
  const planId = (index: number) =>
    `a0c5196b-d169-4969-a57f-${(index + 1).toString(16).padStart(12, "0")}`;
  const candidates = Array.from({ length: SESSION_PLAN_CANDIDATE_LIMIT }, (_, index) =>
    candidate(planId(index), { plan: planSummary(`Plan ${index + 1} objective`) }),
  );
  const result = resolvedResult(candidates, { truncated: true, total: SESSION_PLAN_CANDIDATE_LIMIT });
  double.setCall((operation, input) => {
    if (operation === SESSION_PLAN_OPERATION) return result;
    assert.equal(operation, EXCERPT_OPERATION);
    assert.deepEqual(input, { kind: "list", sessionId: "chat-1" });
    return { status: "list", entries: [], total: 0 };
  });
  const controller = new AbortController();
  const { container, unmount } = mountPanel(double, { signal: controller });
  await tick();
  const text = container.textContent ?? "";
  assert.ok(text.includes("Results are truncated; additional linked plans may exist."), `missing truncation message in ${text}`);
  assert.doesNotMatch(text, /100 saved plans|\b100\b|was checked/i, "truncation text must not claim 100 plans were checked");
  assert.ok(text.includes(`Choose one of ${SESSION_PLAN_CANDIDATE_LIMIT} linked saved plans to see its context.`));
  unmount();
  assert.equal(double.resyncSubscriptions(), 0);
});

test("selection capture requires explicit intent, provenance acknowledgement and plan choice; drafts survive remounts and saved excerpts recover", async () => {
  const double = createFrontendDouble();
  const handoff = createPlanHandoff();
  registerCompanionFrontend(double.ctx, handoff);
  const planA = "a0c5196b-d169-4969-a57f-e283fb62f213";
  const planB = "b0c5196b-d169-4969-a57f-e283fb62f213";
  const resolveResponse = resolvedResult([
    candidate(planA, { plan: planSummary("Plan A objective") }),
    candidate(planB, { plan: planSummary("Plan B objective", { evidence: "Plan B evidence" }) }),
  ]);
  let saved: ExcerptRecord[] = [];
  const creates: ExcerptRequest[] = [];
  double.setCall((operation, input) => {
    if (operation === SESSION_PLAN_OPERATION) return resolveResponse;
    assert.equal(operation, EXCERPT_OPERATION);
    const request = input as ExcerptRequest;
    if (request.kind === "list") {
      return { status: "list", total: saved.length, entries: saved.map((excerpt) => ({ status: "excerpt" as const, excerpt })) };
    }
    assert.equal(request.kind, "create");
    creates.push(request);
    const record: ExcerptRecord = {
      schemaVersion: 1, id: "e0c5196b-d169-4969-a57f-e283fb62f213", planId: request.planId,
      sessionId: request.sessionId, sessionKind: request.sessionKind, source: request.source,
      selector: request.selector, text: request.text, intent: request.intent,
      label: request.label, note: request.note, provenance: EXCERPT_PROVENANCE, createdAt: now,
    };
    saved = [record];
    return { status: "excerpt", excerpt: record };
  });
  const action = double.selectionActions.get(COMPANION_SELECTION_ACTION_ID)!;
  const selection = makeSelection({ text: "Selected tutor explanation\nwith newline", sessionId: "chat-1", kind: "practice" });
  const selectionSignal = new AbortController();
  const selectionWithSignal = makeSelection({ ...selection, selector: selection.selector }, selectionSignal.signal);
  assert.equal(selectionDisabledReason(selectionWithSignal), null);
  await action.run(selectionWithSignal);
  assert.equal(double.opens.length, 1);
  assert.equal(double.opens[0]?.target, selectionWithSignal.surfaceTarget);
  assert.equal(double.calls.length, 0, "capturing selection waits for explicit save");

  const controller = new AbortController();
  const first = mountPanel(double, { signal: controller, sessionId: "chat-1", kind: "practice" });
  await tick();
  assert.deepEqual(double.calls.map(({ operation, input }) => ({ operation, input })).slice(0, 2), [
    { operation: SESSION_PLAN_OPERATION, input: { kind: "resolve", chatId: "chat-1", sessionKind: "practice" } },
    { operation: EXCERPT_OPERATION, input: { kind: "list", sessionId: "chat-1" } },
  ]);
  assert.ok(first.container.textContent?.includes("Tutor text (AI)"));
  assert.ok(first.container.textContent?.includes("not human feedback and not verified performance evidence"));
  assert.ok(first.container.textContent?.includes("Saving rechecks that this native session still exists with this type and records its session ID and type."));
  const preview = first.container.querySelector('blockquote[aria-label="Selected tutor text"]');
  assert.equal(preview?.textContent, selectionWithSignal.text);
  assert.ok(first.container.textContent?.includes("practice session chat-1"));
  assert.ok(first.container.textContent?.includes(`message message-1`));
  assert.ok(first.container.textContent?.includes(`offsets ${selectionWithSignal.selector.start}–${selectionWithSignal.selector.end}`));

  const saveButton = findButton(first.container, "Save tutor excerpt");
  assert.equal(saveButton.disabled, true, "capture starts disabled");
  const intent = findSelect(first.container, "Learner intent");
  assert.equal(intent.value, "");
  assert.deepEqual(Array.from(intent.options).map((option) => option.value), ["", ...EXCERPT_INTENTS]);
  change(double, intent, "retrieval_seed");
  typeInto(double, findInput(first.container, "Excerpt label"), "  My seed  ");
  typeInto(double, findTextarea(first.container, "Learner note"), "  Use in next recall  ");
  const acknowledgement = findInput(first.container, "I understand this is AI/tutor text, not human feedback or verified performance evidence.");
  acknowledgement.checked = true;
  acknowledgement.dispatchEvent(new double.Event("change"));
  const planSelect = findSelect(first.container, "Linked saved plan for excerpt");
  assert.equal(planSelect.value, "", "ambiguous plan link requires an explicit choice");
  assert.deepEqual(Array.from(planSelect.options).map((option) => option.value), ["", planA, planB, "none"]);
  assert.equal(findButton(first.container, "Save tutor excerpt").disabled, true, "save stays disabled until plan or no-plan is chosen");
  typeInto(double, findInput(first.container, "Excerpt label"), "x".repeat(EXCERPT_LIMITS.label + 1));
  change(double, planSelect, planB);
  // Label over the limit keeps the draft but disables saving; shorten it again.
  assert.equal(findButton(first.container, "Save tutor excerpt").disabled, true, "overlong label disables save");
  typeInto(double, findInput(first.container, "Excerpt label"), "  My seed  ");
  assert.equal(findButton(first.container, "Save tutor excerpt").disabled, false);
  assert.equal(creates.length, 0, "no excerpt is saved before explicit save");

  // Unsaved text survives unmount/remount (and remount reloads authoritative state).
  const callsBeforeUnmount = double.calls.length;
  first.unmount();
  assert.equal(first.container.textContent, "");
  assert.equal(double.resyncSubscriptions(), 0);
  assert.equal(double.appEventSubscriptions(), 0);
  await action.run(selectionWithSignal);
  assert.equal(double.opens.length, 2);
  const secondController = new AbortController();
  const second = mountPanel(double, { signal: secondController, sessionId: "chat-1", kind: "practice" });
  await tick();
  assert.equal(double.calls.length, callsBeforeUnmount + 2, "remount reloads authoritative state");
  assert.equal(findSelect(second.container, "Learner intent").value, "retrieval_seed");
  assert.equal(findInput(second.container, "Excerpt label").value, "  My seed  ");
  assert.equal(findTextarea(second.container, "Learner note").value, "  Use in next recall  ");
  assert.equal(findInput(second.container, "I understand this is AI/tutor text, not human feedback or verified performance evidence.").checked, true);
  assert.equal(findSelect(second.container, "Linked saved plan for excerpt").value, planB);
  assert.equal(findButton(second.container, "Save tutor excerpt").disabled, false);

  findButton(second.container, "Save tutor excerpt").click();
  await tick();
  await tick();
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0], {
    kind: "create", planId: planB, sessionId: "chat-1", sessionKind: "practice",
    source: { kind: "message", messageId: "message-1" },
    selector: { start: selectionWithSignal.selector.start, end: selectionWithSignal.selector.end, prefix: "before ", suffix: " after" },
    text: selectionWithSignal.text, intent: "retrieval_seed", label: "My seed", note: "Use in next recall",
  });
  assert.equal(maybeButton(second.container, "Save tutor excerpt"), undefined, "draft is consumed after a successful save");
  assert.match(second.container.textContent ?? "", /Tutor excerpt saved\./);
  assert.ok(second.container.textContent?.includes("Saved tutor excerpts (1)"));
  assert.ok(second.container.textContent?.includes("Tutor text (AI) — not human feedback or verified evidence"));
  assert.ok(second.container.textContent?.includes("Retrieval or drill seed"));
  assert.ok(second.container.textContent?.includes(`Linked saved plan: Plan B objective (${planB})`));
  assert.ok(second.container.textContent?.includes("Learner note: Use in next recall"));
  const markdownCalls = double.ui.calls.filter((record) => record.method === "mountMarkdown");
  assert.ok(markdownCalls.some((record) => (record.props as { text?: string }).text === selectionWithSignal.text));

  // Saved excerpt disclosure and source details popover remain scoped to the mount.
  const disclosure = findButton(second.container, "Saved tutor excerpts (1)");
  disclosure.click();
  assert.ok(!second.container.textContent?.includes("Retrieval or drill seed"), "collapsed disclosure unmounts its content");
  findButton(second.container, "Saved tutor excerpts (1)").click();
  assert.ok(second.container.textContent?.includes("Retrieval or drill seed"));
  const sourceDetails = findButton(second.container, "Source details");
  sourceDetails.click();
  const popover = double.document.querySelector(".host-popover");
  assert.ok(popover);
  const popoverText = popover.textContent ?? "";
  for (const line of [
    "Provenance: tutor transcript text (AI-generated)", "Session: practice · chat-1",
    "Source message: message-1", "Selector: UTF-16", "schema v1", `Plan link: ${planB}`,
  ]) assert.ok(popoverText.includes(line), `popover missing ${line}: ${popoverText}`);
  sourceDetails.click();
  assert.equal(double.document.querySelector(".host-popover"), null, "second open toggles the popover closed");
  sourceDetails.click();
  assert.ok(double.document.querySelector(".host-popover"));
  second.unmount();
  assert.equal(double.document.querySelector(".host-popover"), null, "unmount disposes popover content");
  assert.equal(double.resyncSubscriptions(), 0);

  // The saved excerpt remains visible/recoverable on a fresh mount; no unsaved draft returns.
  const thirdController = new AbortController();
  const third = mountPanel(double, { signal: thirdController, sessionId: "chat-1", kind: "practice" });
  await tick();
  assert.ok(third.container.textContent?.includes("Saved tutor excerpts (1)"));
  assert.ok(third.container.textContent?.includes("Retrieval or drill seed"));
  assert.equal(maybeButton(third.container, "Save tutor excerpt"), undefined);
  third.unmount();
});

test("captures an explicit no-plan excerpt and preserves drafts when the mount aborts or fails", async () => {
  const double = createFrontendDouble();
  registerCompanionFrontend(double.ctx, createPlanHandoff());
  const creates: ExcerptRequest[] = [];
  let saved: ExcerptRecord[] = [];
  double.setCall((operation, input) => {
    if (operation === SESSION_PLAN_OPERATION) return resolvedResult([], { state: "unlinked" });
    assert.equal(operation, EXCERPT_OPERATION);
    const request = input as ExcerptRequest;
    if (request.kind === "list") {
      return { status: "list", total: saved.length, entries: saved.map((excerpt) => ({ status: "excerpt" as const, excerpt })) };
    }
    creates.push(request);
    const record: ExcerptRecord = {
      schemaVersion: 1, id: "e0c5196b-d169-4969-a57f-e283fb62f213", planId: request.planId,
      sessionId: request.sessionId, sessionKind: request.sessionKind, source: request.source, selector: request.selector,
      text: request.text, intent: request.intent, label: request.label, note: request.note,
      provenance: EXCERPT_PROVENANCE, createdAt: now,
    };
    saved = [record];
    return { status: "excerpt", excerpt: record };
  });
  const action = double.selectionActions.get(COMPANION_SELECTION_ACTION_ID)!;
  const selection = makeSelection({ messageId: "message-9" } as never);
  await action.run(selection);
  const controller = new AbortController();
  const first = mountPanel(double, { signal: controller, sessionId: "chat-1", kind: "practice" });
  await tick();
  assert.ok(first.container.textContent?.includes("No linked saved plan will be attached."));
  assert.ok(first.container.textContent?.includes("Saving still rechecks the native session and records its ID and type."));
  assert.ok(first.container.textContent?.includes("No saved practice plan is linked to this session."));
  assert.equal(Array.from(first.container.querySelectorAll('select[aria-label="Linked saved plan for excerpt"]')).length, 0,
    "no plan selector is shown when no plan is linkable; no plan is explicit");
  change(double, findSelect(first.container, "Learner intent"), "feedback_note");
  const ack = findInput(first.container, "I understand this is AI/tutor text, not human feedback or verified performance evidence.");
  ack.checked = true;
  ack.dispatchEvent(new double.Event("change"));
  assert.equal(findButton(first.container, "Save tutor excerpt").disabled, false);
  typeInto(double, findInput(first.container, "Excerpt label"), "  Unsaved caption  ");
  // Aborting the mount preserves unsaved input for the same selection on a later mount.
  controller.abort();
  assert.equal(first.container.textContent, "");
  assert.equal(double.resyncSubscriptions(), 0);
  await action.run(selection);
  const resumedController = new AbortController();
  const resumed = mountPanel(double, { signal: resumedController, sessionId: "chat-1", kind: "practice" });
  await tick();
  assert.equal(findInput(resumed.container, "Excerpt label").value, "  Unsaved caption  ");
  assert.equal(findSelect(resumed.container, "Learner intent").value, "feedback_note");
  findButton(resumed.container, "Save tutor excerpt").click();
  await tick();
  await tick();
  assert.equal(creates.length, 1);
  const created = creates[0]!;
  assert.equal(created.kind, "create");
  if (created.kind === "create") {
    assert.equal(created.planId, null);
    assert.equal(created.intent, "feedback_note");
    assert.equal(created.label, "Unsaved caption");
  }
  assert.match(resumed.container.textContent ?? "", /Tutor excerpt saved\./);
  assert.ok(resumed.container.textContent?.includes("No linked plan (session observation)."));
  resumed.unmount();

  // Non-session panel contexts stay inert and route to the saved-plans list explicitly.
  const homeDouble = createFrontendDouble();
  registerCompanionFrontend(homeDouble.ctx, createPlanHandoff());
  const homeContainer = homeDouble.document.createElement("div") as unknown as HTMLElement;
  homeDouble.document.body.append(homeContainer as unknown as Node);
  const homePanel = homeDouble.panels.get(COMPANION_PANEL_ID)!;
  const homeSignal = new AbortController();
  const unmountHome = homePanel.mount(homeContainer, {
    surface: "home", surfaceTarget: surfaceTarget(), signal: homeSignal.signal,
  } as PluginSidePanelContext) as () => void;
  assert.match(homeContainer.textContent ?? "", /Open a saved teaching or practice session/);
  findButton(homeContainer, "Open saved practice plans").click();
  assert.deepEqual(homeDouble.openedViews, [PRACTICE_VIEW]);
  assert.equal(homeDouble.calls.length, 0);
  unmountHome();
  const draftContainer = homeDouble.document.createElement("div") as unknown as HTMLElement;
  homeDouble.document.body.append(draftContainer as unknown as Node);
  const draftSignal = new AbortController();
  const unmountDraft = homePanel.mount(draftContainer, {
    surface: "draft", kind: "teaching", surfaceTarget: surfaceTarget(), signal: draftSignal.signal,
  } as PluginSidePanelContext) as () => void;
  assert.match(draftContainer.textContent ?? "", /This new session is not saved yet/);
  assert.equal(maybeButton(draftContainer, "Open saved practice plans"), undefined);
  assert.equal(homeDouble.calls.length, 0);
  unmountDraft();
  assert.equal(homeDouble.resyncSubscriptions(), 0);
});

// Keep type-only imports used for compile-time assertions of test helpers.
const _view: PluginView | undefined = undefined;
const _ctx: PluginFrontendContext | undefined = undefined;
const _target: PluginSurfaceTarget | undefined = undefined;
void [_view, _ctx, _target];
