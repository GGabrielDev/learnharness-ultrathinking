import type { PluginFrontendContext } from "learnharness-plugin-api";
import { ARTIFACT_LIMITS, ARTIFACT_OPERATION, artifactStatusText, CRITIQUE_RUBRIC, MANUAL_SOURCES, PROVENANCE_LABELS, readArtifactRequest } from "./artifacts.ts";
import type { ArtifactKey, ArtifactRequest, ArtifactResult } from "./artifacts.ts";
import { afterDictation, bindDictatedField, type FieldDictation } from "./field-dictation.ts";
import { captureFocus, focusClaimable, hasOutsideFocus, restoreFocusOrFallback } from "./keyboard.ts";
import { createSplitPane } from "./layout.ts";
import type { PracticePlan } from "./practice.ts";

const savedMessages: Partial<Record<ArtifactRequest["kind"], string>> = {
  submit: "Artifact and evidence saved.",
  manual: "Manually recorded feedback and interpretation saved.",
  critique: "AI critique saved. Read it and add your interpretation.",
  interpret: "Your interpretation was saved.",
};

export function artifactPanel(ctx: PluginFrontendContext, document: Document,
  options: { plan: () => PracticePlan; live: () => boolean; dictation?: FieldDictation }): HTMLElement {
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(text: string, action: () => void): HTMLButtonElement {
    const node = el("button", text);
    node.type = "button";
    node.addEventListener("click", () => { if (options.live() && !busy && panel.contains(node)) action(); });
    return node;
  }
  function label(parent: HTMLElement, text: string, control: HTMLElement): void {
    const node = el("label", text);
    node.append(control);
    parent.append(node);
  }
  function textField(fields: HTMLElement, title: string, limit: number, rows = 2): HTMLTextAreaElement {
    const input = el("textarea");
    input.maxLength = limit;
    input.required = true;
    input.rows = rows;
    label(fields, `${title} (${limit.toLocaleString()} characters max)`, input);
    bindDictatedField(options.dictation, input, {
      live: options.live,
      disabled: () => input.disabled,
      limit,
      read: () => input.value,
      write: (next) => { input.value = next; },
    });
    return input;
  }
  function form(parent: HTMLElement, legend: string, submitLabel: string,
    build: (fields: HTMLFieldSetElement) => () => void): void {
    const node = el("form");
    const fields = el("fieldset");
    fields.append(el("legend", legend));
    const submit = build(fields);
    const submitButton = el("button", submitLabel);
    submitButton.type = "submit";
    fields.append(submitButton);
    node.append(fields);
    let submitting = false;
    node.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!options.live() || busy || submitting || !panel.contains(node)) return;
      submitting = true;
      const run = () => {
        if (!options.live() || busy || !panel.contains(node)) { submitting = false; return; }
        submitting = true;
        try { submit(); } finally { submitting = false; }
      };
      afterDictation(options.dictation, run, () => { submitting = false; });
    });
    parent.append(node);
  }
  function outputHeading(text: string): HTMLHeadingElement {
    const title = el("h4", text);
    title.tabIndex = -1;
    detailsBody.replaceChildren(title);
    return title;
  }
  function controlHeading(text: string, focusAllowed = true): void {
    const title = el("h4", text);
    title.tabIndex = -1;
    formHost.prepend(title);
    if (focusAllowed) title.focus();
  }

  let busy = false;
  const pane = createSplitPane(document, {
    tag: "section", label: "Artifacts and feedback", className: "ultrathinking-artifact",
  });
  const panel = pane.root;
  const controls = pane.controls;
  const details = pane.details;
  const actions = el("fieldset");
  const status = el("p");
  status.setAttribute("role", "status");
  const listHost = el("div");
  const formHost = el("div");
  const detailsBody = el("div");
  actions.append(el("legend", "Artifact actions"), button("New text artifact", compose),
    button("View saved artifacts", () => { void send({ kind: "list", planId: options.plan().id }, "Reading saved artifacts…"); }));
  details.append(el("h4", "Artifacts and feedback"),
    el("p", "Save your work and your account of what you observed. Feedback is separate from learner-reported evidence. Neither AI critique nor recorded feedback verifies performance or mastery."), detailsBody);
  controls.append(actions, status, listHost, formHost);

  function compose(): void {
    const focusAllowed = !hasOutsideFocus(panel);
    listHost.replaceChildren();
    formHost.replaceChildren();
    detailsBody.replaceChildren(el("p", "Your submitted artifact, learner-reported evidence, and recorded feedback will appear here after you save it."));
    form(formHost, "Submission", "Save artifact and evidence", (fields) => {
      const title = textField(fields, "Artifact title", ARTIFACT_LIMITS.title, 1);
      const text = textField(fields, "Artifact text (e.g. code, derivation, or explanation)", ARTIFACT_LIMITS.text, 6);
      const evidence = textField(fields, "Learner-reported evidence — what did you produce, try, or observe?", ARTIFACT_LIMITS.evidence);
      return () => {
        const plan = options.plan();
        void send({ kind: "submit", planId: plan.id, revision: plan.revision, title: title.value, text: text.value, evidence: evidence.value }, "Saving artifact and evidence…");
      };
    });
    controlHeading("New text artifact", focusAllowed);
  }

  async function send(input: ArtifactRequest, waiting: string, modelTarget?: HTMLElement): Promise<void> {
    if (!options.live() || busy) return;
    const request = readArtifactRequest(input);
    if (!request) { status.textContent = artifactStatusText.invalid; return; }
    const focus = captureFocus(panel);
    busy = true;
    const disabledFieldsets = [actions, ...formHost.querySelectorAll("fieldset")];
    for (const field of disabledFieldsets) field.disabled = true;
    status.textContent = waiting;
    let focusTarget: HTMLElement | undefined;
    let focusFallback: HTMLElement | null = null;
    let focusOwned = false;
    try {
      const result = await ctx.call<ArtifactResult>(ARTIFACT_OPERATION, request);
      if (!options.live()) return;
      focusOwned = focusClaimable(panel, focus);
      if (result.status === "model" && modelTarget && request.kind === "model") {
        const { model } = result;
        const run = button(`Request AI critique with ${model.provider} / ${model.id}`, () => {
          void send({ kind: "critique", planId: request.planId, id: request.id, model, rubricId: CRITIQUE_RUBRIC.id }, "Requesting AI critique…", modelTarget);
        });
        modelTarget.replaceChildren(run);
        focusTarget = run;
        status.textContent = "Configured model found. Request critique to send the saved artifact text.";
      } else if (result.status === "list") {
        focusFallback = renderList(request.planId, result.entries);
        status.textContent = "";
      } else if (result.status === "artifact") {
        focusFallback = renderArtifact(result);
        status.textContent = savedMessages[request.kind] ?? "Artifact loaded.";
      } else {
        if (result.status === "model_unavailable" && request.kind === "critique" && modelTarget) {
          focusTarget = renderModelCheck(modelTarget, request);
        }
        status.textContent = artifactStatusText[result.status === "model" ? "unavailable" : result.status];
      }
    } catch {
      if (options.live()) {
        focusOwned = focusClaimable(panel, focus);
        status.textContent = artifactStatusText.unavailable;
      }
    } finally {
      busy = false;
      if (options.live()) {
        for (const field of disabledFieldsets) field.disabled = false;
        if (focusOwned) {
          if (focusTarget) focusTarget.focus();
          else restoreFocusOrFallback(panel, focus, focusFallback);
        }
      }
    }
  }

  function renderList(planId: string, entries: Extract<ArtifactResult, { status: "list" }>["entries"]): HTMLHeadingElement {
    listHost.replaceChildren();
    formHost.replaceChildren();
    const heading = el("h4", "Saved artifacts");
    heading.tabIndex = -1;
    listHost.append(heading);
    detailsBody.replaceChildren();
    if (!entries.length) {
      detailsBody.append(el("p", "No saved artifacts yet."));
      return heading;
    }
    const list = el("ul");
    for (const entry of entries) {
      const row = el("li");
      if (entry.status === "artifact") {
        const { id, title, createdAt } = entry.summary;
        row.append(button(`${title} · ${createdAt.slice(0, 19).replace("T", " ")} UTC`, () => {
          void send({ kind: "get", planId, id }, "Reading saved artifact…");
        }));
      } else row.textContent = `${entry.id}: ${artifactStatusText[entry.status]}`;
      list.append(row);
    }
    listHost.append(list);
    detailsBody.append(el("p", "Choose a saved artifact in the interactive pane to read its content and feedback."));
    return heading;
  }

  function renderModelCheck(target: HTMLElement, { planId, id }: ArtifactKey): HTMLButtonElement {
    const check = button("Check configured model", () => { void send({ kind: "model", planId, id }, "Checking configured model…", target); });
    target.replaceChildren(check);
    return check;
  }

  function renderArtifact({ artifact, feedback }: Extract<ArtifactResult, { status: "artifact" }>): HTMLHeadingElement {
    const { planId, id } = artifact;
    listHost.replaceChildren();
    formHost.replaceChildren();
    const heading = outputHeading(artifact.title);
    const work = el("pre", artifact.text);
    work.className = "ultrathinking-artifact-text";
    detailsBody.append(work, el("h4", "Learner-reported evidence (not independently verified)"), el("p", artifact.evidence), el("h4", "Feedback"));
    if (feedback.status !== "ready") { detailsBody.append(el("p", artifactStatusText[feedback.status])); return heading; }
    if (!feedback.entries.length) detailsBody.append(el("p", "No feedback saved for this artifact."));
    for (const item of feedback.entries) {
      const source = PROVENANCE_LABELS[item.provenance];
      if (item.provenance === "ai") {
        detailsBody.append(el("h4", "AI critique — not performance evidence"), el("p", `Model requested: ${item.model.provider} / ${item.model.id}`),
          el("p", `Rubric (${item.rubric.id}): ${item.rubric.text}`));
      } else detailsBody.append(el("h4", `${source} feedback (learner-recorded)`), el("p", `Who or what supplied it: ${item.attribution}`));
      const critique = el("p", item.text);
      critique.className = "ultrathinking-artifact-text";
      detailsBody.append(critique);
      if (item.interpretation === null) {
        detailsBody.append(el("p", "Review pending: learner interpretation is required."));
        form(formHost, "Interpret AI critique", "Save AI critique interpretation", (fields) => {
          const interpretation = textField(fields, "What do you accept, question, or want to check next?", ARTIFACT_LIMITS.interpretation);
          return () => { void send({ kind: "interpret", planId, id, interpretation: interpretation.value }, "Saving interpretation…"); };
        });
      } else detailsBody.append(el("p", `Learner interpretation: ${item.interpretation}`));
    }
    const sources = MANUAL_SOURCES.filter((source) => !feedback.entries.some(({ provenance }) => provenance === source));
    if (sources.length) {
      form(formHost, "Record non-AI feedback", "Save non-AI feedback and interpretation", (fields) => {
        const source = el("select");
        source.required = true;
        const placeholder = el("option", "Choose source");
        placeholder.value = "";
        placeholder.selected = true;
        source.append(placeholder);
        for (const key of sources) {
          const option = el("option", PROVENANCE_LABELS[key]);
          option.value = key;
          source.append(option);
        }
        label(fields, "Feedback provenance", source);
        const attribution = textField(fields, "Who or what supplied this feedback?", ARTIFACT_LIMITS.attribution);
        const text = textField(fields, "What feedback did you receive?", ARTIFACT_LIMITS.feedback);
        const interpretation = textField(fields, "Your interpretation — what will you do with it?", ARTIFACT_LIMITS.interpretation);
        return () => {
          const provenance = MANUAL_SOURCES.find((candidate) => candidate === source.value);
          if (!provenance) { status.textContent = artifactStatusText.invalid; return; }
          void send({ kind: "manual", planId, id, provenance, attribution: attribution.value,
            text: text.value, interpretation: interpretation.value }, "Saving feedback…");
        };
      });
    }
    if (!feedback.entries.some(({ provenance }) => provenance === "ai")) {
      const controls = el("fieldset");
      const modelTarget = el("div");
      controls.append(el("legend", "Optional AI critique"), el("p", `Rubric (${CRITIQUE_RUBRIC.id}): ${CRITIQUE_RUBRIC.text}`),
        el("p", "Requesting critique sends only the saved artifact text and critique instructions to the displayed LearnHarness model and may incur cost. Do not submit sensitive text for critique. The model cannot verify real-world performance."), modelTarget);
      renderModelCheck(modelTarget, artifact);
      formHost.append(controls);
    }
    return heading;
  }

  return panel;
}
