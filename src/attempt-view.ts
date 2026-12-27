import type { PluginFrontendContext } from "learnharness-plugin-api";
import { ATTEMPT_LIMITS, ATTEMPT_OPERATION, PRACTICE_FORMATS, attemptStatusText } from "./attempt.ts";
import type { AttemptRequest, AttemptResult, PracticeAttempt, PracticeFormat } from "./attempt.ts";
import { afterDictation, bindDictatedField, type FieldDictation } from "./field-dictation.ts";
import { captureFocus, focusClaimable, restoreFocusOrFallback } from "./keyboard.ts";
import { createSplitPane } from "./layout.ts";
import type { PracticePlan } from "./practice.ts";

export function attemptPanel(ctx: PluginFrontendContext, document: Document,
  options: { plan: () => PracticePlan; live: () => boolean; dictation?: FieldDictation }): HTMLElement {
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text: string, action: () => void): HTMLButtonElement {
    const node = element("button", text);
    node.type = "button";
    node.addEventListener("click", () => { if (options.live() && !busy && panel.contains(node)) action(); });
    return node;
  }
  function label(text: string, control: HTMLElement): HTMLLabelElement {
    const node = element("label", text);
    node.append(control);
    return node;
  }
  function option(value: string, title: string): HTMLOptionElement {
    const node = element("option", title);
    node.value = value;
    return node;
  }
  function textarea(max: number): HTMLTextAreaElement {
    const field = element("textarea");
    field.required = true;
    field.maxLength = max;
    field.rows = 3;
    return field;
  }

  function renderAttemptDetails(attempt: PracticeAttempt): HTMLHeadingElement {
    details.replaceChildren();
    const heading = element("h4", PRACTICE_FORMATS[attempt.format]);
    heading.tabIndex = -1;
    details.append(heading);
    if (attempt.format !== "transfer" || attempt.state === "submitted") {
      const { reference, chapter, section, pages } = attempt.sourceAnchor;
      details.append(element("p", `Source anchor: ${[reference, chapter && `Chapter ${chapter}`, section && `Section ${section}`, pages && `Pages ${pages}`].filter(Boolean).join(" · ")}`));
    }
    if (attempt.state === "submitted") {
      const completed = element("ol");
      attempt.prompts.forEach((prompt, index) => {
        const item = element("li");
        item.append(element("p", prompt), element("p", attempt.answers[index]));
        completed.append(item);
      });
      details.append(completed, element("h4", "Learner-reported evidence"), element("p", attempt.evidence),
        element("h4", "Template feedback (self-check, not a grade)"), element("p", attempt.feedback));
      return heading;
    }
    details.append(element("p", "Answer every prompt in the interactive pane to reveal self-check guidance. Answers are not saved until you submit."));
    return heading;
  }

  function renderAttemptForm(attempt: PracticeAttempt): HTMLTextAreaElement | null {
    const form = element("form");
    const fields = element("fieldset");
    const answers = attempt.prompts.map((prompt, index) => {
      const field = textarea(ATTEMPT_LIMITS.answer);
      fields.append(label(`${index + 1}. ${prompt}`, field));
      bindDictatedField(options.dictation, field, {
        live: options.live,
        disabled: () => field.disabled,
        limit: ATTEMPT_LIMITS.answer,
        read: () => field.value,
        write: (next) => { field.value = next; },
      });
      return field;
    });
    const evidence = textarea(ATTEMPT_LIMITS.evidence);
    fields.append(label("Completion evidence — what did you produce or check?", evidence));
    bindDictatedField(options.dictation, evidence, {
      live: options.live,
      disabled: () => evidence.disabled,
      limit: ATTEMPT_LIMITS.evidence,
      read: () => evidence.value,
      write: (next) => { evidence.value = next; },
    });
    const submit = element("button", "Submit attempt and show self-check");
    submit.type = "submit";
    fields.append(submit);
    form.append(fields);
    let submitting = false;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!options.live() || busy || submitting || !formHost.contains(form)) return;
      const finishAndSubmit = () => {
        if (!options.live() || busy || !formHost.contains(form)) { submitting = false; return; }
        if (answers.some((answer) => !answer.value.trim()) || !evidence.value.trim()) {
          status.textContent = attemptStatusText.invalid;
          submitting = false;
          return;
        }
        submitting = true;
        void request({ kind: "submit", planId: attempt.planId, id: attempt.id, answers: answers.map(({ value }) => value), evidence: evidence.value }, "Saving attempt…").finally(() => { submitting = false; });
      };
      submitting = true;
      afterDictation(options.dictation, finishAndSubmit, () => { submitting = false; });
    });
    formHost.replaceChildren(form);
    return answers[0] ?? null;
  }

  let busy = false;
  const pane = createSplitPane(document, {
    tag: "section", label: "Retrieval and drills", className: "ultrathinking-attempt",
  });
  const panel = pane.root;
  const controls = pane.controls;
  const details = pane.details;
  const menu = element("fieldset");
  const format = element("select");
  for (const [key, value] of Object.entries(PRACTICE_FORMATS)) {
    const entry = option(key, value);
    entry.selected = key === "free_recall";
    format.append(entry);
  }
  const count = element("select");
  for (let n = 1; n <= ATTEMPT_LIMITS.items; n++) {
    const entry = option(String(n), n === 1 ? "1 prompt" : `${n} prompts`);
    entry.selected = n === (options.plan().method === "drill" ? ATTEMPT_LIMITS.items : 1);
    count.append(entry);
  }
  const status = element("p");
  status.setAttribute("role", "status");
  const historyHost = element("div");
  const formHost = element("div");
  const generate = button("Generate prompts", () => {
    const plan = options.plan();
    void request({ kind: "generate", planId: plan.id, revision: plan.revision,
      format: format.value as PracticeFormat, count: Number(count.value) }, "Generating prompts…");
  });
  const history = button("View saved attempts", () => {
    void request({ kind: "list", planId: options.plan().id }, "Reading saved attempts…");
  });
  menu.append(element("legend", "Retrieval and drills"), label("Practice format", format), label("Set size", count), generate, history);
  controls.append(element("p", "Prompts and self-check guides use local templates, not AI. Nothing is generated until you choose Generate prompts."), menu, status, historyHost, formHost);
  details.append(element("p", "Generate prompts or choose a saved attempt to read its details here."));

  async function request(input: AttemptRequest, waiting: string): Promise<void> {
    if (!options.live() || busy) return;
    const focus = captureFocus(panel);
    busy = true;
    menu.disabled = true;
    const fieldsets = [...formHost.querySelectorAll("fieldset")];
    for (const field of fieldsets) field.disabled = true;
    status.textContent = waiting;
    let focusOwned = false;
    let focusTarget: HTMLElement | null = null;
    let focusFallback: HTMLElement | null = null;
    try {
      const result = await ctx.call<AttemptResult>(ATTEMPT_OPERATION, input);
      if (!options.live()) return;
      focusOwned = focusClaimable(panel, focus);
      if (result.status === "attempt") {
        formHost.replaceChildren();
        historyHost.replaceChildren();
        const heading = renderAttemptDetails(result.attempt);
        const firstAnswer = result.attempt.state === "pending" ? renderAttemptForm(result.attempt) : null;
        focusTarget = firstAnswer;
        focusFallback = heading;
        status.textContent = input.kind === "submit" ? "Attempt and evidence saved." : "Attempt loaded.";
      } else if (result.status === "list") {
        formHost.replaceChildren();
        renderList(result.entries, input.planId);
        focusFallback = historyHost.querySelector<HTMLElement>("button") ?? menu.querySelector<HTMLElement>("button");
        status.textContent = result.entries.length ? "Saved attempts loaded." : "No saved attempts yet.";
      } else {
        focusFallback = menu.querySelector<HTMLElement>("button");
        status.textContent = attemptStatusText[result.status];
      }
    } catch {
      if (options.live()) {
        focusOwned = focusClaimable(panel, focus);
        focusFallback = menu.querySelector<HTMLElement>("button");
        status.textContent = attemptStatusText.unavailable;
      }
    } finally {
      busy = false;
      if (options.live()) {
        menu.disabled = false;
        for (const field of fieldsets) field.disabled = false;
        if (focusOwned) {
          if (focusTarget) focusTarget.focus({ preventScroll: true });
          else restoreFocusOrFallback(panel, focus, focusFallback);
        }
      }
    }
  }

  function renderList(entries: Extract<AttemptResult, { status: "list" }>["entries"], planId: string): void {
    details.replaceChildren(element("p", "Choose a saved attempt in the interactive pane to read its answers, evidence, and self-check."));
    historyHost.replaceChildren();
    if (!entries.length) return;
    const list = element("ul");
    for (const entry of entries) {
      const item = element("li");
      if (entry.status === "attempt") {
        const { id, format, state, createdAt } = entry.summary;
        item.append(button(`${PRACTICE_FORMATS[format]} · ${state} · ${createdAt.slice(0, 16).replace("T", " ")} UTC`, () => {
          void request({ kind: "get", planId, id }, "Reading attempt…");
        }));
      } else item.textContent = `${entry.id}: ${attemptStatusText[entry.status]}`;
      list.append(item);
    }
    historyHost.append(list);
  }
  return panel;
}
