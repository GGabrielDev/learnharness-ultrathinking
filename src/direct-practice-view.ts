import type { PluginFrontendContext, PluginWidgetHandle, PluginDisclosureProps } from "learnharness-plugin-api";
import { createHostUi, type HostUiScope } from "./host-ui.ts";
import {
  DIRECT_OPERATION, DIRECT_TASKS, DIRECT_LIMITS, EXTERNAL_SOURCES, directStatusText, newTask, readDirectRequest,
} from "./direct-practice.ts";
import type { DirectAttempt, DirectEvidence, DirectList, DirectRequest, DirectResult, DirectSession, DirectTask, TaskKind } from "./direct-practice.ts";
import { PRACTICE_OPERATION, type PlanResult, type PracticePlan } from "./practice.ts";

interface Draft {
  revision: number;
  task: DirectTask;
  account: string;
  observedErrors: string;
  constraints: string;
  feedback: Record<keyof typeof EXTERNAL_SOURCES, { attribution: string; text: string }>;
  dirty: boolean;
  saving: boolean;
}
export interface DirectDrafts {
  get(key: string): Draft | undefined;
  put(key: string, draft: Draft): boolean;
  discard(key: string): void;
  subscribe(key: string, listener: () => void): () => void;
  touch(key: string): void;
  clear(): void;
}
/** Never evict learner input silently. Only dirty or in-flight drafts hold one of 12 slots. */
export function createDirectDrafts(): DirectDrafts {
  const drafts = new Map<string, Draft>();
  const listeners = new Map<string, Set<() => void>>();
  const emit = (key: string) => { for (const listener of [...(listeners.get(key) ?? [])]) listener(); };
  return {
    get: (key) => drafts.get(key),
    put(key, draft) {
      const existing = drafts.get(key);
      if (!draft.dirty && !draft.saving) {
        if (existing === draft || (existing && !existing.dirty && !existing.saving)) drafts.delete(key);
        return drafts.has(key) || drafts.size < 12;
      }
      if (!existing && drafts.size >= 12) return false;
      drafts.set(key, draft);
      return true;
    },
    discard(key) { drafts.delete(key); emit(key); },
    subscribe(key, listener) {
      let set = listeners.get(key);
      if (!set) { set = new Set(); listeners.set(key, set); }
      set.add(listener);
      return () => { set?.delete(listener); if (set?.size === 0) listeners.delete(key); };
    },
    touch: emit,
    clear() { drafts.clear(); listeners.clear(); },
  };
}
function blankDraft(revision: number, task: DirectTask | null): Draft {
  return { revision, task: task ?? newTask("direct"), account: "", observedErrors: "", constraints: "",
    feedback: { human: { attribution: "", text: "" }, environment: { attribution: "", text: "" }, audience: { attribution: "", text: "" } },
    dirty: false, saving: false };
}

/** A compact entry point shared by saved plans and the session companion. */
export function mountDirectPractice(
  ctx: PluginFrontendContext, container: HTMLElement,
  options: { planId: string; signal: AbortSignal; drafts: DirectDrafts; session?: DirectSession },
): () => void {
  const { planId, signal, drafts } = options;
  const draftKey = options.session ? `${planId}:${options.session.chatId}:${options.session.sessionKind}` : planId;
  const document = container.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  let disposed = false;
  const live = () => !disposed && !signal.aborted && !ctx.signal.aborted;
  if (!live()) return () => {};
  const root = el("section");
  root.className = "ultrathinking-direct";
  root.setAttribute("aria-label", "Direct practice and transfer evidence");
  container.append(root);
  const scope = createHostUi(ctx.ui, signal);
  let editorCleanup: (() => void) | undefined;
  let disclosure!: PluginWidgetHandle<PluginDisclosureProps>;
  disclosure = scope.disclosure(root, {
    label: "External practice and transfer", expanded: false,
    onChange(expanded) { if (live()) disclosure.update({ expanded }); },
    content(body, childSignal) {
      editorCleanup = mountEditor(body, childSignal);
      return () => { editorCleanup?.(); editorCleanup = undefined; };
    },
  });

  function mountEditor(body: HTMLElement, childSignal: AbortSignal): () => void {
    let ended = false;
    let generation = 0;
    let detailGeneration = 0;
    let plan: PracticePlan | null = null;
    let saved: DirectList | null = null;
    let draft: Draft | null = null;
    let loadBusy = false;
    const active = () => live() && !ended && !childSignal.aborted;
    const toolbarScope = createHostUi(ctx.ui, childSignal);
    const offDraft = drafts.subscribe(draftKey, () => {
      if (!active()) return;
      const current = drafts.get(draftKey);
      if (current) { draft = current; refresh(); }
      else if (draft?.dirty || draft?.saving) { draft = null; void reload(); }
      else { refresh(); }
    });
    let formScope = createHostUi(ctx.ui, childSignal);
    let historyScope = createHostUi(ctx.ui, childSignal);
    let detailScope = createHostUi(ctx.ui, childSignal);
    const status = el("p");
    status.setAttribute("role", "status");
    const toolbar = el("div");
    const formHost = el("div");
    const history = el("div");
    const detail = el("div");
    body.append(el("p", "Record your account of an external attempt. Feedback is learner-attributed and is separate from M5 AI critique. Ultrathinking does not observe or verify the event."), toolbar, status, formHost, history, detail);
    toolbarScope.button(toolbar, { label: "Reload external practice", variant: "outline", onClick: () => reload() });
    const call = (request: DirectRequest) => ctx.call<DirectResult>(DIRECT_OPERATION, request);
    const statusFor = (result: DirectResult) => result.status === "list" || result.status === "attempt" || result.status === "saved"
      ? "Unexpected direct-practice response." : directStatusText[result.status];
    let refresh = () => {};

    function request(kind: "checklist" | "submit"): DirectRequest | null {
      if (!draft || !plan || !saved || loadBusy || draft.saving) return null;
      const base = { planId, planRevision: plan.revision, revision: draft.revision, session: options.session ?? null, task: draft.task };
      if (kind === "checklist") return readDirectRequest({ kind, ...base });
      const feedback: DirectEvidence["feedback"] = (Object.keys(EXTERNAL_SOURCES) as (keyof typeof EXTERNAL_SOURCES)[])
        .filter((source) => draft!.feedback[source].text.trim() || draft!.feedback[source].attribution.trim())
        .map((provenance) => ({ provenance, text: draft!.feedback[provenance].text.trim(), attribution: draft!.feedback[provenance].attribution.trim() }));
      return readDirectRequest({ kind, ...base, evidence: {
        account: draft.account.trim(), observedErrors: draft.observedErrors.trim(), constraints: draft.constraints.trim(), feedback,
      } });
    }
    function markDirty(target: Draft): boolean {
      const wasDirty = target.dirty;
      target.dirty = true;
      if (drafts.put(draftKey, target)) return true;
      target.dirty = wasDirty;
      status.textContent = "Twelve plans have local drafts. Discard a draft in one of those plans before editing another.";
      return false;
    }
    function textField(fieldScope: HostUiScope, parent: HTMLElement, label: string, value: string, limit: number,
      accept: (next: string) => void, multiline = true): void {
      parent.append(el("p", `${label} (${limit} characters max)`));
      const host = el("div"); parent.append(host);
      // Keep drafts bounded even when the host field allows arbitrary input.
      let current = value;
      const change = (next: string) => {
        if (!active() || !draft || draft.saving) return;
        const cut = next.slice(0, limit);
        const text = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
        if (!markDirty(draft)) { handle.update({ value: current }); return; }
        current = text;
        accept(text); handle.update({ value: text }); refresh();
        if (next.length > limit) status.textContent = `${label} is limited to ${limit} characters.`;
      };
      const handle = multiline
        ? fieldScope.textarea(host, { label, value, rows: 3, onChange: change })
        : fieldScope.input(host, { label, value, onChange: change });
    }
    function buildForm(): void {
      formScope.dispose(); formScope = createHostUi(ctx.ui, childSignal); formHost.replaceChildren();
      if (!draft || !plan || !saved) return;
      const value = draft;
      const taskHost = el("div"); formHost.append(el("h4", "External-practice checklist"), taskHost);
      let select = formScope.select(taskHost, {
        label: "External practice task", value: value.task.kind,
        options: Object.entries(DIRECT_TASKS).map(([kind, task]) => ({ value: kind, label: task.label })),
        onChange(next) {
          if (!active() || value.saving || !Object.hasOwn(DIRECT_TASKS, next)) return;
          if (!markDirty(value)) { select.update({ value: value.task.kind }); return; }
          value.task = newTask(next as TaskKind);
          select.update({ value: next }); buildForm();
        },
      });
      const promptHost = el("div"); formHost.append(promptHost);
      formScope.markdown(promptHost, { text: value.task.prompt });
      formHost.append(el("p", "Transfer prompts omit unit and technique cues. Hints, rubric and debrief become available only after you save an attempted task."));
      value.task.checklist.forEach((item, index) => {
        const host = el("div"); host.className = "ultrathinking-direct-check";
        host.append(el("span", item.label)); formHost.append(host);
        const checkbox = formScope.checkbox(host, {
          label: item.label, checked: item.checked,
          onChange(checked) {
            if (!active() || value.saving) return;
            if (!markDirty(value)) { checkbox.update({ checked: item.checked }); return; }
            value.task = { ...value.task, checklist: value.task.checklist.map((entry, position) => position === index ? { ...entry, checked } : entry) };
            checkbox.update({ checked }); refresh();
          },
        });
      });
      textField(formScope, formHost, "What did you attempt?", value.account, DIRECT_LIMITS.account, (text) => { value.account = text; });
      let extra!: PluginWidgetHandle<PluginDisclosureProps>;
      extra = formScope.disclosure(formHost, {
        label: "Errors, constraints and external feedback", expanded: false,
        onChange(expanded) { if (active()) extra.update({ expanded }); },
        content(fields, fieldsSignal) {
          const fieldsScope = createHostUi(ctx.ui, fieldsSignal);
          textField(fieldsScope, fields, "Observed errors", value.observedErrors, DIRECT_LIMITS.observedErrors, (text) => { value.observedErrors = text; });
          textField(fieldsScope, fields, "Environmental constraints", value.constraints, DIRECT_LIMITS.constraints, (text) => { value.constraints = text; });
          for (const source of Object.keys(EXTERNAL_SOURCES) as (keyof typeof EXTERNAL_SOURCES)[]) {
            const card = el("section"); card.className = "ultrathinking-direct-feedback"; fields.append(card);
            fieldsScope.badge(card, { text: `${EXTERNAL_SOURCES[source]} feedback · learner-attributed` });
            textField(fieldsScope, card, `${EXTERNAL_SOURCES[source]} source`, value.feedback[source].attribution, DIRECT_LIMITS.attribution, (text) => { value.feedback[source].attribution = text; }, false);
            textField(fieldsScope, card, `${EXTERNAL_SOURCES[source]} feedback`, value.feedback[source].text, DIRECT_LIMITS.feedback, (text) => { value.feedback[source].text = text; });
          }
          return () => fieldsScope.dispose();
        },
      });
      const buttons = el("div"); formHost.append(buttons);
      const checklistButton = formScope.button(buttons, { label: "Save checklist", variant: "outline", onClick: () => save("checklist") });
      const submitButton = formScope.button(buttons, { label: "Save external attempt", onClick: () => save("submit") });
      formScope.button(buttons, {
        label: "Discard local evidence draft", variant: "outline",
        onClick() {
          if (!active() || value.saving || !saved) return;
          if (drafts.get(draftKey) === value) drafts.discard(draftKey);
          draft = blankDraft(saved.revision, saved.active);
          status.textContent = "Local evidence draft discarded. Saved records are unchanged."; buildForm();
        },
      });
      refresh = () => {
        checklistButton.update({ disabled: !request("checklist") });
        submitButton.update({ disabled: !request("submit") });
      };
      refresh();
    }
    function buildHistory(): void {
      historyScope.dispose(); historyScope = createHostUi(ctx.ui, childSignal); history.replaceChildren();
      history.append(el("h4", "Saved external attempts"));
      if (!saved?.entries.length) { history.append(el("p", "No saved external attempts.")); return; }
      for (const entry of saved.entries) {
        historyScope.button(history, {
          label: `${DIRECT_TASKS[entry.kind].label} · ${entry.savedAt.slice(0, 19).replace("T", " ")} UTC`, variant: "outline",
          onClick: () => openAttempt(entry.id),
        });
      }
    }
    function markdown(parent: HTMLElement, title: string, text: string): void {
      parent.append(el("h5", title)); const host = el("div"); parent.append(host);
      detailScope.markdown(host, { text });
    }
    function showAttempt(attempt: DirectAttempt): void {
      detailScope.dispose(); detailScope = createHostUi(ctx.ui, childSignal); detail.replaceChildren();
      detail.append(el("h4", "Learner-reported evidence"));
      detailScope.badge(detail, { text: "Learner account · independently unverified" });
      markdown(detail, "Task", attempt.task.prompt);
      markdown(detail, "Attempt account", attempt.account);
      if (attempt.observedErrors) markdown(detail, "Observed errors", attempt.observedErrors);
      if (attempt.constraints) markdown(detail, "Environmental constraints", attempt.constraints);
      for (const feedback of attempt.feedback) {
        const card = el("section"); card.className = "ultrathinking-direct-feedback"; detail.append(card);
        detailScope.badge(card, { text: `${EXTERNAL_SOURCES[feedback.provenance]} feedback · learner-attributed` });
        card.append(el("p", `Source ${feedback.attribution}`)); markdown(card, "External feedback", feedback.text);
      }
      if (attempt.session) detail.append(el("p", `Captured beside ${attempt.session.sessionKind} session ${attempt.session.chatId}. Chat is not external verification.`));
      if (attempt.review) {
        const review = attempt.review;
        for (const [label, text] of [["Technique hint", review.hint], ["Rubric", review.rubric], ["Post-attempt debrief", review.debrief]]) {
          let reveal!: PluginWidgetHandle<PluginDisclosureProps>;
          reveal = detailScope.disclosure(detail, {
            label: label!, expanded: false,
            onChange(expanded) { if (active()) reveal.update({ expanded }); },
            content(target, contentSignal) {
              const contentScope = createHostUi(ctx.ui, contentSignal);
              contentScope.markdown(target, { text: text! });
              return () => contentScope.dispose();
            },
          });
        }
      }
    }
    async function openAttempt(id: string): Promise<void> {
      if (!active()) return;
      const current = ++detailGeneration;
      try {
        const result = await call({ kind: "get", planId, id });
        if (!active() || current !== detailGeneration) return;
        if (result.status === "attempt") showAttempt(result.attempt);
        else status.textContent = statusFor(result);
      } catch { if (active() && current === detailGeneration) status.textContent = directStatusText.unavailable; }
    }
    async function reload(): Promise<void> {
      if (!active()) return;
      const current = ++generation;
      loadBusy = true; refresh();
      try {
        const [planResult, result] = await Promise.all([
          ctx.call<PlanResult>(PRACTICE_OPERATION, { kind: "get", id: planId }), call({ kind: "list", planId }),
        ]);
        if (!active() || current !== generation) return;
        if (planResult.status !== "plan" || result.status !== "list") {
          status.textContent = result.status === "list" ? "The saved practice plan could not be read." : statusFor(result);
          saved = null; plan = null; return;
        }
        plan = planResult.plan; saved = result;
        const existing = drafts.get(draftKey);
        draft = existing?.dirty || existing?.saving ? existing : blankDraft(result.revision, result.active);
        if (!drafts.put(draftKey, draft)) {
          draft = null; status.textContent = "Twelve plans have local drafts. Discard a draft in one of those plans before editing another.";
          formHost.replaceChildren(); buildHistory(); return;
        }
        loadBusy = false;
        status.textContent = draft.dirty && draft.revision !== saved.revision
          ? "The saved checklist changed. Your local draft is retained. Discard it to load the saved checklist, or review it before an explicit save."
          : "Saved evidence loaded. Local drafts remain in this window until saved or discarded.";
        buildForm(); buildHistory();
      } catch { if (active() && current === generation) { saved = null; plan = null; status.textContent = directStatusText.unavailable; } }
      finally { if (active() && current === generation) { loadBusy = false; refresh(); } }
    }
    async function save(kind: "checklist" | "submit"): Promise<void> {
      if (!active() || !draft) return;
      const input = request(kind);
      if (!input) { status.textContent = directStatusText.invalid; return; }
      const savingDraft = draft;
      savingDraft.saving = true;
      if (!drafts.put(draftKey, savingDraft)) {
        savingDraft.saving = false; refresh();
        status.textContent = "Twelve plans have local drafts. Discard a draft in one of those plans before editing another.";
        return;
      }
      refresh();
      status.textContent = "Saving external practice…";
      try {
        const result = await call(input);
        if (result.status === "attempt" || result.status === "saved") {
          // This acknowledgement remains safe after unmount and never replaces a newer draft.
          if (drafts.get(draftKey) === savingDraft) {
            if (result.status === "attempt") drafts.discard(draftKey);
            else { savingDraft.revision += 1; }
          }
          if (active()) {
            savingDraft.saving = false;
            await reload();
            if (result.status === "attempt") showAttempt(result.attempt);
            status.textContent = result.status === "attempt" ? "External attempt saved as a learner report." : "Checklist saved. Your account draft is retained.";
          }
        } else if (active()) status.textContent = statusFor(result);
      } catch { if (active()) status.textContent = directStatusText.unavailable; }
      finally {
        savingDraft.saving = false;
        if (!savingDraft.dirty && drafts.get(draftKey) === savingDraft) drafts.discard(draftKey);
        drafts.touch(draftKey);
        if (active()) refresh();
      }
    }
    const offResync = ctx.onResync(() => { if (active()) void reload(); });
    const cleanup = () => {
      if (ended) return;
      ended = true; ++generation; ++detailGeneration;
      childSignal.removeEventListener("abort", cleanup); offResync(); offDraft();
      if (draft && !draft.dirty && !draft.saving && drafts.get(draftKey) === draft) drafts.discard(draftKey);
      toolbarScope.dispose(); formScope.dispose(); historyScope.dispose(); detailScope.dispose(); body.replaceChildren();
    };
    childSignal.addEventListener("abort", cleanup, { once: true });
    void reload();
    return cleanup;
  }
  const cleanup = () => {
    if (disposed) return;
    disposed = true; signal.removeEventListener("abort", cleanup);
    editorCleanup?.(); scope.dispose(); root.remove();
  };
  signal.addEventListener("abort", cleanup, { once: true });
  return cleanup;
}
