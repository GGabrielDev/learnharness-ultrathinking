import type { PluginFrontendContext, PluginWidgetHandle, PluginDisclosureProps } from "learnharness-plugin-api";
import { bindDictatedField, type FieldDictation } from "./field-dictation.ts";
import { createHostUi, type HostUiScope } from "./host-ui.ts";
import { captureFocus, restoreFocusIfOwned } from "./keyboard.ts";
import { clipText } from "./text.ts";
import { createSplitPane } from "./layout.ts";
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
type DraftOrigin = object;
type DraftListener = (origin?: DraftOrigin) => void;
export interface DirectDrafts {
  get(key: string): Draft | undefined;
  put(key: string, draft: Draft, retainedBeforeChange?: boolean): boolean;
  discard(key: string, origin?: DraftOrigin): void;
  release(key: string, draft: Draft): void;
  subscribe(key: string, listener: DraftListener): () => void;
  touch(key: string, origin?: DraftOrigin): void;
  clear(): void;
}
/** Never evict learner input silently. Only dirty or in-flight drafts hold one of 12 slots. */
export function createDirectDrafts(): DirectDrafts {
  const drafts = new Map<string, Draft>();
  const listeners = new Map<string, Set<DraftListener>>();
  const emit = (key: string, origin?: DraftOrigin) => {
    for (const listener of [...(listeners.get(key) ?? [])]) listener(origin);
  };
  return {
    get: (key) => drafts.get(key),
    put(key, draft, retainedBeforeChange = Boolean(drafts.get(key)?.dirty || drafts.get(key)?.saving)) {
      const existing = drafts.get(key);
      if (existing && existing !== draft) return false;
      if (draft.dirty || draft.saving) {
        const retained = [...drafts.values()].filter((entry) => entry.dirty || entry.saving).length;
        if (retained > 12 || (!retainedBeforeChange && retained >= 12)) return false;
      }
      if (!draft.dirty && !draft.saving && !listeners.get(key)?.size) {
        if (existing === draft) drafts.delete(key);
        return true;
      }
      drafts.set(key, draft);
      return true;
    },
    discard(key, origin) { drafts.delete(key); emit(key, origin); },
    release(key, draft) {
      if (drafts.get(key) === draft && !draft.dirty && !draft.saving && !listeners.get(key)?.size) drafts.delete(key);
    },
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
function hasEvidenceDraft(draft: Draft): boolean {
  return draft.account.length > 0 || draft.observedErrors.length > 0 || draft.constraints.length > 0
    || Object.values(draft.feedback).some(({ attribution, text }) => attribution.length > 0 || text.length > 0);
}

/** A compact entry point shared by saved plans and the session companion. */
export function mountDirectPractice(
  ctx: PluginFrontendContext, container: HTMLElement,
  options: { planId: string; signal: AbortSignal; drafts: DirectDrafts; session?: DirectSession; dictation?: FieldDictation },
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
  const pane = createSplitPane(document, {
    tag: "section", label: "Direct practice and transfer evidence", className: "ultrathinking-direct",
  });
  const root = pane.root;
  const controlsCell = pane.controls;
  const detailHost = el("div");
  detailHost.setAttribute("aria-label", "Direct practice details");
  const detailPlaceholder = el("p", "Expand External practice and transfer on the left to view saved external attempts and review guidance here.");
  pane.details.append(detailPlaceholder, detailHost);
  container.append(root);
  const scope = createHostUi(ctx.ui, signal);
  let editorCleanup: (() => void) | undefined;
  let disclosure!: PluginWidgetHandle<PluginDisclosureProps>;
  disclosure = scope.disclosure(controlsCell, {
    label: "External practice and transfer", expanded: false,
    onChange(expanded) { if (live()) disclosure.update({ expanded }); },
    content(body, childSignal) {
      detailPlaceholder.hidden = true;
      editorCleanup = mountEditor(body, detailHost, childSignal);
      return () => {
        editorCleanup?.();
        editorCleanup = undefined;
        detailHost.replaceChildren();
        detailPlaceholder.hidden = false;
      };
    },
  });

  function mountEditor(body: HTMLElement, detail: HTMLElement, childSignal: AbortSignal): () => void {
    let ended = false;
    let generation = 0;
    let detailGeneration = 0;
    let plan: PracticePlan | null = null;
    let saved: DirectList | null = null;
    let draft: Draft | null = null;
    let loadBusy = false;
    const active = () => live() && !ended && !childSignal.aborted;
    const origin: DraftOrigin = {};
    const toolbarScope = createHostUi(ctx.ui, childSignal);
    const offDraft = drafts.subscribe(draftKey, (source) => {
      if (!active() || source === origin) return;
      const current = drafts.get(draftKey);
      if (current) { draft = current; buildForm(); refresh(); }
      else { draft = null; void reload(); }
    });
    let formScope = createHostUi(ctx.ui, childSignal);
    let historyScope = createHostUi(ctx.ui, childSignal);
    let detailScope = createHostUi(ctx.ui, childSignal);
    let reviewScope = createHostUi(ctx.ui, childSignal);
    const status = el("p");
    status.setAttribute("role", "status");
    const toolbar = el("div");
    const formHost = el("div");
    const history = el("section");
    history.setAttribute("aria-label", "Saved external attempts");
    const reviewControls = el("section");
    reviewControls.setAttribute("aria-label", "Review controls for saved attempt");
    body.append(el("p", "Record your account of an external attempt. Feedback is learner-attributed and is separate from M5 AI critique. Ultrathinking does not observe or verify the event."), toolbar, status, formHost, history, reviewControls);
    toolbarScope.button(toolbar, { label: "Reload external practice", variant: "outline", onClick: () => reload() });
    const call = (request: DirectRequest) => ctx.call<DirectResult>(DIRECT_OPERATION, request);
    const statusFor = (result: DirectResult) => result.status === "list" || result.status === "attempt" || result.status === "saved"
      ? "Unexpected direct-practice response." : directStatusText[result.status];
    let refresh = () => {};

    function request(kind: "checklist" | "submit"): DirectRequest | null {
      if (!draft || !plan || !saved || loadBusy || draft.saving) return null;
      const currentDraft = draft;
      const base = { planId, planRevision: plan.revision, revision: currentDraft.revision, session: options.session ?? null, task: currentDraft.task };
      if (kind === "checklist") return readDirectRequest({ kind, ...base });
      const feedback: DirectEvidence["feedback"] = (Object.keys(EXTERNAL_SOURCES) as (keyof typeof EXTERNAL_SOURCES)[])
        .filter((source) => currentDraft.feedback[source].text.trim() || currentDraft.feedback[source].attribution.trim())
        .map((provenance) => ({ provenance, text: currentDraft.feedback[provenance].text.trim(), attribution: currentDraft.feedback[provenance].attribution.trim() }));
      return readDirectRequest({ kind, ...base, evidence: {
        account: currentDraft.account.trim(), observedErrors: currentDraft.observedErrors.trim(), constraints: currentDraft.constraints.trim(), feedback,
      } });
    }
    function markDirty(target: Draft): Draft | null {
      const canonical = drafts.get(draftKey) ?? target;
      if (canonical.saving) {
        draft = canonical;
        status.textContent = "This draft is already saving in another editor.";
        return null;
      }
      const wasRetained = canonical.dirty || canonical.saving;
      const wasDirty = canonical.dirty;
      canonical.dirty = true;
      if (drafts.put(draftKey, canonical, wasRetained)) { draft = canonical; return canonical; }
      canonical.dirty = wasDirty;
      status.textContent = "Twelve plans have local drafts. Discard a draft in one of those plans before editing another.";
      return null;
    }
    function textField(fieldScope: HostUiScope, parent: HTMLElement, fieldOptions: {
      label: string; value: string; limit: number;
      accept: (target: Draft, next: string) => void; multiline?: boolean;
    }): void {
      const { label, value, limit, accept, multiline = true } = fieldOptions;
      parent.append(el("p", `${label} (${limit} characters max)`));
      const host = el("div"); parent.append(host);
      // Keep drafts bounded even when the host field allows arbitrary input.
      let current = value;
      const change = (next: string) => {
        if (!active() || !draft || draft.saving) return;
        const text = clipText(next, limit);
        const writable = markDirty(draft);
        if (!writable) { handle.update({ value: current }); return; }
        current = text;
        accept(writable, text); handle.update({ value: text }); refresh(); drafts.touch(draftKey, origin);
        if (next.length > limit) status.textContent = `${label} is limited to ${limit} characters.`;
      };
      const handle = multiline
        ? fieldScope.textarea(host, { label, value, rows: 3, onChange: change })
        : fieldScope.input(host, { label, value, onChange: change });
      if (multiline) {
        bindDictatedField(options.dictation, host, {
          live: () => active() && !!draft && !draft.saving && live(),
          limit,
          read: () => current,
          write: (next) => { change(next); },
        });
      }
    }
    function buildForm(): void {
      const focus = captureFocus(formHost);
      formScope.dispose(); formScope = createHostUi(ctx.ui, childSignal); formHost.replaceChildren();
      if (!draft || !plan || !saved) { restoreFocusIfOwned(root, focus); return; }
      const value = draft;
      const taskHost = el("div"); formHost.append(el("h4", "External-practice checklist"), taskHost);
      let select = formScope.select(taskHost, {
        label: "External practice task", value: value.task.kind,
        options: Object.entries(DIRECT_TASKS).map(([kind, task]) => ({ value: kind, label: task.label })),
        onChange(next) {
          if (!active() || value.saving || !Object.hasOwn(DIRECT_TASKS, next)) return;
          const writable = markDirty(value);
          if (!writable) { select.update({ value: value.task.kind }); return; }
          writable.task = newTask(next as TaskKind);
          select.update({ value: next }); buildForm(); drafts.touch(draftKey, origin);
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
            const writable = markDirty(value);
            if (!writable) { checkbox.update({ checked: item.checked }); return; }
            writable.task = { ...writable.task, checklist: writable.task.checklist.map((entry, position) => position === index ? { ...entry, checked } : entry) };
            checkbox.update({ checked }); refresh(); drafts.touch(draftKey, origin);
          },
        });
      });
      textField(formScope, formHost, {
        label: "What did you attempt?", value: value.account, limit: DIRECT_LIMITS.account,
        accept: (target, text) => { target.account = text; },
      });
      let extra!: PluginWidgetHandle<PluginDisclosureProps>;
      extra = formScope.disclosure(formHost, {
        label: "Errors, constraints and external feedback", expanded: false,
        onChange(expanded) { if (active()) extra.update({ expanded }); },
        content(fields, fieldsSignal) {
          const fieldsScope = createHostUi(ctx.ui, fieldsSignal);
          textField(fieldsScope, fields, {
            label: "Observed errors", value: value.observedErrors, limit: DIRECT_LIMITS.observedErrors,
            accept: (target, text) => { target.observedErrors = text; },
          });
          textField(fieldsScope, fields, {
            label: "Environmental constraints", value: value.constraints, limit: DIRECT_LIMITS.constraints,
            accept: (target, text) => { target.constraints = text; },
          });
          for (const source of Object.keys(EXTERNAL_SOURCES) as (keyof typeof EXTERNAL_SOURCES)[]) {
            const card = el("section"); card.className = "ultrathinking-direct-feedback"; fields.append(card);
            fieldsScope.badge(card, { text: `${EXTERNAL_SOURCES[source]} feedback · learner-attributed` });
            textField(fieldsScope, card, {
              label: `${EXTERNAL_SOURCES[source]} source`, value: value.feedback[source].attribution,
              limit: DIRECT_LIMITS.attribution, multiline: false,
              accept: (target, text) => { target.feedback[source].attribution = text; },
            });
            textField(fieldsScope, card, {
              label: `${EXTERNAL_SOURCES[source]} feedback`, value: value.feedback[source].text, limit: DIRECT_LIMITS.feedback,
              accept: (target, text) => { target.feedback[source].text = text; },
            });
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
          if (drafts.get(draftKey) === value) {
            drafts.discard(draftKey, origin);
            draft = blankDraft(saved.revision, saved.active);
            drafts.put(draftKey, draft);
          } else {
            draft = drafts.get(draftKey) ?? blankDraft(saved.revision, saved.active);
          }
          status.textContent = "Local evidence draft discarded. Saved records are unchanged."; buildForm();
        },
      });
      refresh = () => {
        checklistButton.update({ disabled: !request("checklist") });
        submitButton.update({ disabled: !request("submit") });
      };
      refresh();
      restoreFocusIfOwned(root, focus);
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
      history.append(el("p", "Choose a saved attempt on the left to read its account and guidance on the right."));
    }
    function markdown(parent: HTMLElement, title: string, text: string): void {
      parent.append(el("h5", title)); const host = el("div"); parent.append(host);
      detailScope.markdown(host, { text });
    }
    function showAttempt(attempt: DirectAttempt): void {
      detailScope.dispose(); detailScope = createHostUi(ctx.ui, childSignal);
      reviewScope.dispose(); reviewScope = createHostUi(ctx.ui, childSignal);
      detail.replaceChildren();
      reviewControls.replaceChildren();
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
        const reviewHost = el("section");
        reviewHost.setAttribute("aria-label", "Review guidance for saved attempt");
        detail.append(reviewHost);
        reviewControls.append(el("h4", "Review guidance"));
        const reviewSections: readonly (readonly [string, string])[] = [
          ["Technique hint", review.hint], ["Rubric", review.rubric], ["Post-attempt debrief", review.debrief],
        ];
        for (const [label, text] of reviewSections) {
          let reveal!: PluginWidgetHandle<PluginDisclosureProps>;
          reveal = reviewScope.disclosure(reviewControls, {
            label, expanded: false,
            onChange(expanded) { if (active()) reveal.update({ expanded }); },
            content(_target, contentSignal) {
              const card = el("section");
              card.className = "ultrathinking-direct-feedback";
              reviewHost.append(card);
              card.append(el("h5", label));
              const host = el("div"); card.append(host);
              const contentScope = createHostUi(ctx.ui, contentSignal);
              contentScope.markdown(host, { text });
              return () => { contentScope.dispose(); card.remove(); };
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
        if (existing && !existing.dirty && !existing.saving) {
          existing.revision = result.revision;
          existing.task = result.active ?? newTask("direct");
        }
        draft = existing ?? blankDraft(result.revision, result.active);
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
      const current = drafts.get(draftKey);
      if (current && current !== draft) {
        draft = current;
        buildForm();
        status.textContent = "This draft changed in another editor; its current input was retained.";
        return;
      }
      const input = request(kind);
      if (!input) { status.textContent = directStatusText.invalid; return; }
      const savingDraft = draft;
      const wasRetained = savingDraft.dirty || savingDraft.saving;
      savingDraft.saving = true;
      if (!drafts.put(draftKey, savingDraft, wasRetained)) {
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
            if (result.status === "attempt") drafts.discard(draftKey, origin);
            else {
              savingDraft.revision += 1;
              if (!hasEvidenceDraft(savingDraft)) savingDraft.dirty = false;
            }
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
        drafts.release(draftKey, savingDraft);
        drafts.touch(draftKey, origin);
        if (active()) refresh();
      }
    }
    const offResync = ctx.onResync(() => { if (active()) void reload(); });
    const cleanup = () => {
      if (ended) return;
      ended = true; ++generation; ++detailGeneration;
      childSignal.removeEventListener("abort", cleanup); offResync(); offDraft();
      if (draft) drafts.release(draftKey, draft);
      toolbarScope.dispose(); formScope.dispose(); historyScope.dispose(); detailScope.dispose(); reviewScope.dispose();
      detail.replaceChildren();
      body.replaceChildren();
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
