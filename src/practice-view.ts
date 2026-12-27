import type { PluginFrontendContext, PluginView } from "learnharness-plugin-api";
import { artifactPanel } from "./artifact-view.ts";
import { attemptPanel } from "./attempt-view.ts";
import { BROWSER_VIEW } from "./browser.ts";
import { createDirectDrafts, mountDirectPractice } from "./direct-practice-view.ts";
import { mountExperiments } from "./experiment-view.ts";
import { appendDictatedText, createFieldDictation, type FieldDictation } from "./field-dictation.ts";
import { attachKeyboardTraversal, captureFocus, restoreFocus } from "./keyboard.ts";
import { createSplitPane } from "./layout.ts";
import { ATTEMPT_STATES, FEEDBACK_SOURCES, PLAN_LIMITS, PLAN_METHODS, PLAN_PAGE_SIZE, PRACTICE_OPERATION, planStatusText, readPlanFields } from "./practice.ts";
import type { PlanFields, PlanRequest, PlanResult, PracticePlan } from "./practice.ts";
import type { PlanHandoff } from "./plan-handoff.ts";
import { sessionPanel } from "./session-view.ts";

const labels = {
  retrieval: "Retrieval", drill: "Drill", direct_practice: "Direct practice", other: "Other",
  not_started: "Not started", in_progress: "In progress", completed: "Completed",
  none: "None", self: "Self", human: "Human", environment: "Environment", audience: "Audience", ai: "AI",
} satisfies Record<PlanFields["method"] | PlanFields["attemptStatus"] | PlanFields["feedbackSource"], string>;

function element<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(document: Document, text: string, onClick: () => void): HTMLButtonElement {
  const control = element(document, "button", text);
  control.type = "button";
  control.addEventListener("click", onClick);
  return control;
}

export function planEditor(
  document: Document,
  options: {
    initial: PlanFields;
    submitLabel: string;
    live: () => boolean;
    save: (fields: PlanFields) => Promise<PlanResult>;
    saved: (plan: PracticePlan) => void;
    cancel?: () => void;
    dictation?: FieldDictation;
  },
): HTMLFormElement {
  const form = element(document, "form");
  const fields = element(document, "fieldset");
  fields.append(element(document, "legend", "Practice plan"));
  const message = element(document, "p");
  message.setAttribute("role", "status");
  let saving = false;

  function label<T extends HTMLElement>(name: string, control: T): T {
    const wrapper = element(document, "label", name);
    wrapper.append(control);
    fields.append(wrapper);
    return control;
  }
  function text(name: string, initial: string, limit: number, required = false): HTMLTextAreaElement {
    const control = element(document, "textarea");
    control.rows = 3;
    control.maxLength = limit;
    control.value = initial;
    control.required = required;
    label(name, control);
    options.dictation?.bind(control, (transcript) => {
      if (!options.live() || control.disabled) return;
      const next = appendDictatedText(control.value, transcript, limit);
      if (next !== control.value) control.value = next;
    });
    return control;
  }
  function select<T extends keyof typeof labels>(name: string, values: readonly T[], initial: T): HTMLSelectElement {
    const control = element(document, "select");
    for (const value of values) {
      const entry = element(document, "option", labels[value]);
      entry.value = value;
      entry.selected = value === initial;
      control.append(entry);
    }
    return label(name, control);
  }

  const objective = text("Practice objective", options.initial.objective, PLAN_LIMITS.objective, true);
  const method = select("Practice method", PLAN_METHODS, options.initial.method);
  const attemptStatus = select("Attempt status", ATTEMPT_STATES, options.initial.attemptStatus);
  const evidence = text("Evidence requirements (optional)", options.initial.evidence, PLAN_LIMITS.evidence);
  const feedbackSource = select("Feedback source", FEEDBACK_SOURCES, options.initial.feedbackSource);
  const reflection = text("Learner reflection (optional)", options.initial.reflection, PLAN_LIMITS.reflection);
  const submit = element(document, "button", options.submitLabel);
  submit.type = "submit";
  fields.append(submit);
  const cancel = options.cancel;
  if (cancel) fields.append(button(document, "Cancel", () => { if (options.live() && !saving) cancel(); }));
  form.append(fields, message);
  let preparing = false;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!options.live() || saving || preparing) return;
    const submitNow = () => {
      if (!options.live() || saving) return;
      const draft = readPlanFields({
        objective: objective.value, method: method.value, attemptStatus: attemptStatus.value,
        evidence: evidence.value, feedbackSource: feedbackSource.value, reflection: reflection.value,
      });
      if (!draft) { message.textContent = planStatusText.invalid; return; }
      void save(draft);
    };
    if (options.dictation?.available) {
      preparing = true;
      void options.dictation.finish().then(() => { preparing = false; submitNow(); }, () => { preparing = false; });
    } else submitNow();
  });

  async function save(draft: PlanFields): Promise<void> {
    saving = true;
    fields.disabled = true;
    message.textContent = "Saving practice plan…";
    try {
      const result = await options.save(draft);
      if (!options.live()) return;
      if (result.status === "plan") {
        message.textContent = "Practice plan saved.";
        options.saved(result.plan);
      } else {
        message.textContent = planStatusText[result.status === "list" ? "unavailable" : result.status];
      }
    } catch {
      if (options.live()) message.textContent = planStatusText.unavailable;
    } finally {
      saving = false;
      if (options.live()) fields.disabled = false;
    }
  }
  return form;
}

function renderSavedPlanSummary(host: HTMLElement, document: Document, plan: PracticePlan | null): void {
  host.replaceChildren();
  if (!plan) {
    host.append(element(document, "p", "Choose a saved practice plan on the left to read its static summary here."));
    return;
  }
  host.append(
    element(document, "h3", plan.unitTitle),
    element(document, "p", `Learning Path reference: ${plan.pathId} / ${plan.nodeId}`),
    element(document, "p", `Practice objective: ${plan.objective}`),
    element(document, "p", `Practice method: ${labels[plan.method]} · Attempt status: ${labels[plan.attemptStatus]}`),
    element(document, "p", plan.evidence.trim() ? `Evidence requirements: ${plan.evidence}` : "Evidence requirements: None recorded."),
    element(document, "p", `Feedback source: ${labels[plan.feedbackSource]}`),
    element(document, "p", plan.reflection.trim() ? `Learner reflection: ${plan.reflection}` : "Learner reflection: None recorded."),
    element(document, "p", `Record revision: ${plan.revision} · Updated ${plan.updatedAt}`),
  );
}

export function mountPracticePlans(ctx: PluginFrontendContext, handoff?: PlanHandoff): PluginView["mount"] {
  const directDrafts = createDirectDrafts();
  return (container, signal) => {
    let disposeDirect: (() => void) | undefined;
    let disposeExperiments: (() => void) | undefined;
    const document = container.ownerDocument;
    const body = element(document, "section");
    body.className = "ultrathinking-browser";
    body.setAttribute("aria-label", "Saved practice plans");
    const dictation = createFieldDictation(ctx, { root: body, signal });
    const detachKeyboard = attachKeyboardTraversal(body);
    const header = element(document, "header");
    header.append(
      element(document, "h2", "Saved practice plans"),
      element(document, "p", "Ultrathinking saves these records independently of Learning Path. Attempt status is your own record, not a curriculum progression update."),
    );
    const paneGrid = element(document, "div");
    paneGrid.className = "ultrathinking-pane-grid";
    body.append(header, paneGrid);

    const planPane = createSplitPane(document, {
      tag: "section", label: "Practice plan workspace", className: "ultrathinking-plan-workspace",
    });
    paneGrid.append(planPane.root);
    const controls = planPane.controls;
    const details = planPane.details;
    details.setAttribute("aria-label", "Saved practice plan details");

    const toolbar = element(document, "div");
    const status = element(document, "p");
    status.setAttribute("role", "status");
    const list = element(document, "section");
    list.setAttribute("aria-label", "Practice plan list");
    const formHost = element(document, "section");
    formHost.setAttribute("aria-label", "Selected practice plan editor");
    controls.append(toolbar, status, list, formHost);
    const summaryHost = element(document, "section");
    summaryHost.setAttribute("aria-label", "Selected practice plan summary");
    details.append(summaryHost);
    renderSavedPlanSummary(summaryHost, document, null);
    container.append(body);

    const planRoots: HTMLElement[] = [];
    const initialPlanId = handoff?.take() ?? null;
    let disposed = false;
    let revision = 0;
    const live = () => !disposed && !signal.aborted && !ctx.signal.aborted;
    const call = (input: PlanRequest) => ctx.call<PlanResult>(PRACTICE_OPERATION, input);
    toolbar.append(
      button(document, "Browse Learning Paths", () => { if (live()) ctx.app.openView(BROWSER_VIEW); }),
      button(document, "Reload plans", () => { if (live()) void loadList(0); }),
    );
    if (dictation.available) {
      const dictateHost = element(document, "span");
      dictateHost.className = "ultrathinking-dictation";
      toolbar.append(dictateHost);
      dictation.mount(dictateHost);
    }

    function clearPlanPanels(): void {
      disposeDirect?.();
      disposeExperiments?.();
      disposeDirect = undefined;
      disposeExperiments = undefined;
      for (const root of planRoots.splice(0)) root.remove();
      formHost.replaceChildren();
      renderSavedPlanSummary(summaryHost, document, null);
    }

    async function request(input: PlanRequest): Promise<PlanResult | null> {
      if (!live()) return null;
      const current = ++revision;
      status.textContent = "Reading saved practice plans…";
      try {
        const result = await call(input);
        return live() && current === revision ? result : null;
      } catch {
        if (live() && current === revision) status.textContent = planStatusText.unavailable;
        return null;
      }
    }

    async function loadList(offset: number, selectPlanId: string | null = null): Promise<void> {
      const focus = captureFocus(body);
      list.replaceChildren();
      clearPlanPanels();
      const result = await request({ kind: "list", offset });
      if (!result || !live()) return;
      if (result.status !== "list") {
        status.textContent = planStatusText[result.status === "plan" ? "unavailable" : result.status];
        restoreFocus(body, focus, toolbar.querySelector<HTMLElement>("button"));
        return;
      }
      status.textContent = result.total === 0 ? "No plans yet. Choose a unit under Browse Learning Paths to make one." : "";
      if (result.total === 0) {
        restoreFocus(body, focus, toolbar.querySelector<HTMLElement>("button"));
        if (selectPlanId && live()) await loadPlan(selectPlanId);
        return;
      }
      const items = element(document, "ul");
      let firstRow: HTMLButtonElement | undefined;
      for (const entry of result.entries) {
        const item = element(document, "li");
        if (entry.status === "plan") {
          const row = entry.summary;
          const summary = (plan: typeof row) => `${plan.objective} — ${plan.unitTitle} (${labels[plan.attemptStatus]})`;
          const open = button(document, summary(row), () => { if (live() && list.contains(open)) void loadPlan(row.id, open); });
          firstRow ??= open;
          item.append(open);
        } else {
          item.textContent = `${entry.id}: ${planStatusText[entry.status]}`;
        }
        items.append(item);
      }
      list.append(items);
      if (offset > 0 || result.total > PLAN_PAGE_SIZE) {
        const pager = element(document, "div");
        const older = button(document, "Previous plan page", () => { if (live() && list.contains(pager)) void loadList(offset - PLAN_PAGE_SIZE); });
        const newer = button(document, "Next plan page", () => { if (live() && list.contains(pager)) void loadList(offset + PLAN_PAGE_SIZE); });
        older.disabled = offset === 0;
        newer.disabled = offset + PLAN_PAGE_SIZE >= result.total;
        pager.append(older, newer, element(document, "span", `Page ${offset / PLAN_PAGE_SIZE + 1} · ${result.total} total`));
        list.append(pager);
      }
      restoreFocus(body, focus, firstRow ?? toolbar.querySelector<HTMLElement>("button"));
      if (selectPlanId && live() && list.contains(items)) await loadPlan(selectPlanId);
    }

    async function loadPlan(id: string, open?: HTMLButtonElement): Promise<void> {
      const focus = captureFocus(body);
      clearPlanPanels();
      const result = await request({ kind: "get", id });
      if (!result || !live()) return;
      if (result.status !== "plan") {
        status.textContent = planStatusText[result.status === "list" ? "unavailable" : result.status];
        restoreFocus(body, focus, toolbar.querySelector<HTMLElement>("button"));
        return;
      }
      status.textContent = "Practice plan loaded.";
      const plan = result.plan;
      let currentPlan = plan;
      renderSavedPlanSummary(summaryHost, document, plan);
      const form = planEditor(document, {
        initial: plan,
        submitLabel: "Save changes",
        dictation,
        live: () => live() && formHost.contains(form),
        save: (fields) => call({ kind: "update", id, revision: currentPlan.revision, fields }),
        saved(saved) {
          currentPlan = saved;
          renderSavedPlanSummary(summaryHost, document, saved);
          if (open) open.textContent = `${saved.objective} — ${saved.unitTitle} (${labels[saved.attemptStatus]})`;
        },
      });
      formHost.append(form);

      let attemptRoot!: HTMLElement;
      attemptRoot = attemptPanel(ctx, document, { plan: () => currentPlan, dictation, live: () => live() && paneGrid.contains(attemptRoot) });
      paneGrid.append(attemptRoot);
      planRoots.push(attemptRoot);

      let sessionRoot!: HTMLElement;
      sessionRoot = sessionPanel(ctx, document, id, () => live() && paneGrid.contains(sessionRoot));
      paneGrid.append(sessionRoot);
      planRoots.push(sessionRoot);

      let artifactRoot!: HTMLElement;
      artifactRoot = artifactPanel(ctx, document, { plan: () => currentPlan, dictation, live: () => live() && paneGrid.contains(artifactRoot) });
      paneGrid.append(artifactRoot);
      planRoots.push(artifactRoot);

      if (ctx.ui) {
        disposeDirect = mountDirectPractice(ctx, paneGrid, { planId: id, signal, drafts: directDrafts, dictation });
        disposeExperiments = mountExperiments(ctx, paneGrid, { planId: id, signal, dictation });
      }
      restoreFocus(body, focus, form.querySelector<HTMLElement>("textarea, input, select, button"));
    }

    void loadList(0, initialPlanId);
    return () => {
      disposed = true;
      detachKeyboard();
      dictation.dispose();
      disposeDirect?.();
      disposeExperiments?.();
      for (const root of planRoots.splice(0)) root.remove();
      body.remove();
    };
  };
}
