import type {
  PluginButtonProps, PluginConfidencePickerProps, PluginDisclosureProps, PluginFocusableWidgetHandle,
  PluginFrontendContext, PluginInputProps, PluginSelectProps, PluginTextareaProps, PluginWidgetHandle,
} from "learnharness-plugin-api";
import { appendDictatedText, type FieldDictation } from "./field-dictation.ts";
import { createHostUi, type HostUiScope } from "./host-ui.ts";
import { captureFocus, restoreFocus } from "./keyboard.ts";
import { createSplitPane } from "./layout.ts";
import {
  CONFIDENCE_STOPS, EMPTY_EXPERIMENT_FILTERS, EXPERIMENT_LIMITS, EXPERIMENT_METHOD_LABELS, EXPERIMENT_OPERATION,
  EXPERIMENT_COMPARE_EVIDENCE_LIMIT, EXPERIMENT_PHASES, FEEDBACK_PROVENANCE_LABELS, INDEPENDENT_EVIDENCE_SOURCE_LABELS,
  MAX_ATTEMPTS_PER_EXPERIMENT, MAX_EXPERIMENTS_PER_PLAN, experimentStatusText, parseErrorCategoryList,
  readExperimentRequest, summarizeExperiment,
} from "./experiments.ts";
import type {
  CompletedExperimentAttempt, ConfidenceStop, Experiment, ExperimentFailure, ExperimentFeedback, ExperimentFilters,
  ExperimentIndependentEvidence, ExperimentMethod, ExperimentPhase, ExperimentRequest, ExperimentResult,
  ExperimentTaskContext, FeedbackProvenance, IndependentEvidenceSource, PendingExperimentAttempt,
} from "./experiments.ts";
import { PLAN_METHODS, PRACTICE_OPERATION, type PlanResult, type PracticePlan } from "./practice.ts";

const PROVENANCES = Object.keys(FEEDBACK_PROVENANCE_LABELS) as FeedbackProvenance[];
const INDEPENDENT_SOURCES = Object.keys(INDEPENDENT_EVIDENCE_SOURCE_LABELS) as IndependentEvidenceSource[];
const INDEPENDENT_SOURCE_VALUES = new Set<string>(["none", ...INDEPENDENT_SOURCES]);
const INDEPENDENT_SOURCE_OPTIONS = [
  { value: "none", label: "No independent evidence recorded" },
  ...INDEPENDENT_SOURCES.map((source) => ({ value: source, label: INDEPENDENT_EVIDENCE_SOURCE_LABELS[source] })),
];
const METHODS = [...PLAN_METHODS];
type ListState = Extract<ExperimentResult, { status: "list" }>;
type ExperimentResultState = Extract<ExperimentResult, { status: "experiment" }>;
type ComparisonState = Extract<ExperimentResult, { status: "comparison" }>;
type ButtonHandle = PluginWidgetHandle<PluginButtonProps>;
type TextareaHandle = PluginFocusableWidgetHandle<PluginTextareaProps>;
type InputHandle = PluginFocusableWidgetHandle<PluginInputProps>;
type SelectHandle = PluginFocusableWidgetHandle<PluginSelectProps>;
type FieldHandle = InputHandle | TextareaHandle;
type IndependentEvidenceDraftSource = IndependentEvidenceSource | "none";

interface FeedbackDraft {
  attribution: string;
  text: string;
}
interface CompletionDraft {
  evidence: string;
  errorText: string;
  independentSource: IndependentEvidenceDraftSource;
  independentAttribution: string;
  independentObservation: string;
  reflection: string;
  feedback: Record<FeedbackProvenance, FeedbackDraft>;
}
interface StartState {
  phase: ExperimentPhase;
  method: ExperimentMethod;
  confidence: ConfidenceStop;
}
interface CompletionFieldOptions {
  readonly scope: HostUiScope;
  readonly parent: HTMLElement;
  readonly label: string;
  readonly getValue: () => string;
  readonly max: number;
  readonly setValue: (next: string) => void;
  readonly rows?: number;
}
interface ExportState {
  experimentId: string;
  filename: string;
  mediaType: string;
  content: string;
  bytes: number;
}

function clipText(value: string, limit: number): string {
  if (value.length <= limit) return value;
  let cut = value.slice(0, limit);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}
function clippedLabel(value: string, limit: number): string {
  return value.length <= limit ? value : `${clipText(value, limit - 1)}…`;
}
function newCompletionDraft(): CompletionDraft {
  return {
    evidence: "", errorText: "", independentSource: "none", independentAttribution: "", independentObservation: "",
    reflection: "", feedback: { ai: { attribution: "", text: "" }, human: { attribution: "", text: "" },
      environment: { attribution: "", text: "" }, audience: { attribution: "", text: "" } },
  };
}
function newStartState(method: ExperimentMethod): StartState {
  return { phase: "before", method, confidence: 50 };
}
function completionIssue(draft: CompletionDraft): string | null {
  const evidence = draft.evidence.trim();
  const reflection = draft.reflection.trim();
  if (!evidence) return "Write what you actually did and observed before saving the completed attempt.";
  if (evidence.length > EXPERIMENT_LIMITS.evidence) return `Keep performance evidence within ${EXPERIMENT_LIMITS.evidence} characters.`;
  if (!reflection) return "Write a learner reflection before saving the completed attempt.";
  if (reflection.length > EXPERIMENT_LIMITS.reflection) return `Keep learner reflection within ${EXPERIMENT_LIMITS.reflection} characters.`;
  if (parseErrorCategoryList(draft.errorText) === null) {
    return `Use up to ${EXPERIMENT_LIMITS.errorCategories} unique comma-separated error categories (${EXPERIMENT_LIMITS.errorCategory} characters each).`;
  }
  const independentAttribution = draft.independentAttribution.trim();
  const independentObservation = draft.independentObservation.trim();
  if (draft.independentSource === "none") {
    if (independentAttribution || independentObservation) {
      return "Choose Human, Environment or Audience for independent evidence, or clear its attribution and observation.";
    }
  } else {
    if (!independentAttribution || !independentObservation) {
      return "Independent evidence needs both a source attribution and an observation or result, or choose No independent evidence recorded.";
    }
    if (independentAttribution.length > EXPERIMENT_LIMITS.independentAttribution || /\r|\n/.test(independentAttribution)) {
      return `Keep the independent evidence source attribution within ${EXPERIMENT_LIMITS.independentAttribution} single-line characters.`;
    }
    if (independentObservation.length > EXPERIMENT_LIMITS.independentObservation) {
      return `Keep the independent evidence observation within ${EXPERIMENT_LIMITS.independentObservation} characters.`;
    }
  }
  for (const provenance of PROVENANCES) {
    const { attribution, text } = draft.feedback[provenance];
    const source = attribution.trim();
    const body = text.trim();
    if (!source && !body) continue;
    const label = FEEDBACK_PROVENANCE_LABELS[provenance];
    if (!source || !body) return `${label} feedback needs both a source and feedback text, or leave both blank.`;
    if (source.length > EXPERIMENT_LIMITS.attribution) return `Keep the ${label} feedback source within ${EXPERIMENT_LIMITS.attribution} characters.`;
    if (body.length > EXPERIMENT_LIMITS.feedback) return `Keep ${label} feedback within ${EXPERIMENT_LIMITS.feedback} characters.`;
  }
  return null;
}
function completionFields(draft: CompletionDraft): {
  performanceEvidence: string; errorCategories: string[]; independentEvidence: ExperimentIndependentEvidence | null;
  feedback: ExperimentFeedback[]; reflection: string;
} | null {
  const categories = parseErrorCategoryList(draft.errorText);
  if (!categories) return null;
  const independentEvidence: ExperimentIndependentEvidence | null = draft.independentSource === "none" ? null : {
    provenance: draft.independentSource,
    attribution: draft.independentAttribution.trim(),
    observation: draft.independentObservation.trim(),
  };
  const feedback: ExperimentFeedback[] = [];
  for (const provenance of PROVENANCES) {
    const { attribution, text } = draft.feedback[provenance];
    const source = attribution.trim();
    const body = text.trim();
    if (!source && !body) continue;
    feedback.push({ provenance, attribution: source, text: body });
  }
  return {
    performanceEvidence: draft.evidence.trim(), errorCategories: categories, independentEvidence,
    feedback, reflection: draft.reflection.trim(),
  };
}
function resultFailure(result: ExperimentResult): ExperimentFailure {
  return result.status === "list" || result.status === "experiment" || result.status === "comparison" || result.status === "export"
    ? "unavailable" : result.status;
}
function resultStatusText(result: ExperimentResult): string {
  return experimentStatusText[resultFailure(result)];
}
function planFailure(result: PlanResult): ExperimentFailure {
  return result.status === "plan" || result.status === "list" ? "unavailable" : result.status;
}

/** Accessible M7 section mounted in Saved practice plans. It loads only on explicit request. */
export function mountExperiments(
  ctx: PluginFrontendContext, container: HTMLElement, options: { planId: string; signal: AbortSignal; dictation?: FieldDictation },
): () => void {
  const { planId, signal } = options;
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
    tag: "section", label: "Experiments and method comparison", className: "ultrathinking-experiments",
  });
  const root = pane.root;
  const controlsPane = pane.controls;
  const detailsPane = pane.details;
  detailsPane.append(
    el("h4", "Experiments and method comparison"),
    el("p", "Test whether a method helps by recording attempts before and after an intervention. Confidence is captured before any evidence or feedback. These are learner records: nothing here changes Learning Path progression or declares mastery."),
  );
  const toolbar = el("div");
  toolbar.className = "ultrathinking-experiments-toolbar";
  const status = el("p");
  status.setAttribute("role", "status");
  const createHost = el("section");
  const listHost = el("section");
  const detailControls = el("section");
  detailControls.setAttribute("aria-label", "Experiment attempt controls");
  const detailBody = el("section");
  detailBody.setAttribute("aria-label", "Experiment attempt details");
  const exportActionsHost = el("section");
  exportActionsHost.setAttribute("aria-label", "Experiment export controls");
  const exportDetailsHost = el("div");
  const comparisonControlsHost = el("section");
  comparisonControlsHost.setAttribute("aria-label", "Experiment comparison controls");
  const comparisonResultsHost = el("section");
  comparisonResultsHost.setAttribute("aria-label", "Experiment comparison results");
  controlsPane.append(toolbar, status, createHost, listHost, detailControls, exportActionsHost, comparisonControlsHost);
  detailsPane.append(detailBody, exportDetailsHost, comparisonResultsHost);
  container.append(root);

  const rootScope = createHostUi(ctx.ui, signal);
  let createScope = createHostUi(ctx.ui, signal);
  let listScope = createHostUi(ctx.ui, signal);
  let detailScope = createHostUi(ctx.ui, signal);
  let exportScope = createHostUi(ctx.ui, signal);
  let compareScope = createHostUi(ctx.ui, signal);

  let opened = false;
  let plan: PracticePlan | null = null;
  let listState: ListState | null = null;
  let listFailure: ExperimentFailure | null = null;
  let selectedExperimentId: string | null = null;
  let selectedExperiment: Experiment | null = null;
  let detailFailure: ExperimentFailure | null = null;
  let journalRevision = 0;
  let detailLoading = false;
  let listLoading = false;
  let actionBusy = false;
  let refreshQueued = false;
  let fieldHandles: FieldHandle[] = [];
  let completionSelects: SelectHandle[] = [];
  let exportBusy = false;
  let loadGeneration = 0;
  let detailGeneration = 0;
  let compareGeneration = 0;
  let createDraft = "";
  let startState: StartState | null = null;
  let startExperimentId: string | null = null;
  let exportState: ExportState | null = null;
  let exportFailure: ExperimentFailure | null = null;
  let compareFilters: ExperimentFilters = { ...EMPTY_EXPERIMENT_FILTERS };
  let comparison: ComparisonState | null = null;
  let comparisonFailure: ExperimentFailure | null = null;
  const completionDrafts = new Map<string, CompletionDraft>();

  let refreshCreate = () => {};
  let refreshList = () => {};
  let refreshStart = () => {};
  let refreshComplete = () => {};
  let refreshExport = () => {};
  // Mutations wait for authoritative reloads and detail reads so stale responses
  // cannot replace a newer acknowledged write with an older snapshot.
  const mutationsBlocked = () => actionBusy || listLoading || detailLoading;
  const refreshAllControls = () => {
    if (!live()) return;
    refreshCreate();
    refreshList();
    refreshStart();
    refreshComplete();
    refreshExport();
  };

  const call = (request: ExperimentRequest) => ctx.call<ExperimentResult>(EXPERIMENT_OPERATION, request);

  const loadButton = rootScope.button(toolbar, {
    label: "Load experiments", variant: "outline",
    onClick() {
      if (!live() || mutationsBlocked()) return;
      opened = true;
      updateLoadButton();
      void refreshAll();
    },
  });
  function updateLoadButton(): void {
    loadButton.update({
      label: opened ? "Reload experiments" : "Load experiments",
      disabled: opened && mutationsBlocked(),
    });
  }

  function syncExperimentSummary(experiment: Experiment, revision: number): void {
    journalRevision = revision;
    if (!listState) return;
    const summary = summarizeExperiment(experiment);
    const experiments = [...listState.experiments];
    const index = experiments.findIndex(({ id }) => id === experiment.id);
    if (index >= 0) experiments[index] = summary;
    else experiments.unshift(summary);
    listState = { status: "list", revision, experiments };
  }
  function applyExperimentResult(result: ExperimentResultState): void {
    syncExperimentSummary(result.experiment, result.revision);
    selectedExperiment = result.experiment;
    detailFailure = null;
    detailLoading = false;
    exportState = null;
    exportFailure = null;
  }
  function resetStartState(): void {
    startState = newStartState(plan?.method ?? "other");
    startExperimentId = selectedExperimentId;
  }

  function renderTaskContext(scope: HostUiScope, parent: HTMLElement, taskContext: ExperimentTaskContext | null): void {
    parent.append(el("h6", "Task context at attempt start"));
    if (!taskContext) {
      parent.append(el("p", "Task context was not recorded for this legacy attempt. The current practice plan is not substituted."));
      return;
    }
    parent.append(el("p", "Captured from the practice plan when this attempt started; later plan edits do not change this snapshot."));
    parent.append(el("p", "Objective at attempt start:"));
    const objectiveHost = el("div");
    parent.append(objectiveHost);
    scope.markdown(objectiveHost, { text: taskContext.objective });
    parent.append(el("p", "Evidence requirements at attempt start:"));
    if (!taskContext.evidenceRequirements) {
      parent.append(el("p", "No evidence requirements were recorded in the plan when this attempt started."));
    } else {
      const evidenceHost = el("div");
      parent.append(evidenceHost);
      scope.markdown(evidenceHost, { text: taskContext.evidenceRequirements });
    }
  }

  function renderCreate(): void {
    if (!live()) return;
    createScope.dispose();
    createScope = createHostUi(ctx.ui, signal);
    createHost.replaceChildren();
    refreshCreate = () => {};
    createHost.append(el("h5", "New experiment"));
    if (!listState || !plan) {
      createHost.append(el("p", listFailure ? experimentStatusText[listFailure] : "Open experiments to create one."));
      return;
    }
    if (listState.experiments.length >= MAX_EXPERIMENTS_PER_PLAN) {
      createHost.append(el("p", `This plan already has ${MAX_EXPERIMENTS_PER_PLAN} experiments. Saved experiments remain available to read, compare and export.`));
      return;
    }
    createHost.append(el("p", `What intervention or method are you testing? (${EXPERIMENT_LIMITS.question} characters max)`));
    const inputHost = el("div");
    createHost.append(inputHost);
    let inputHandle: InputHandle | null = null;
    let buttonHandle: ButtonHandle | null = null;
    inputHandle = createScope.input(inputHost, {
      label: "Experiment question", value: createDraft, placeholder: "e.g. Does retrieval reduce missed steps?",
      disabled: mutationsBlocked(),
      onChange(next) {
        if (!live()) return;
        if (mutationsBlocked()) { inputHandle?.update({ value: createDraft, disabled: true }); return; }
        const clipped = clipText(next, EXPERIMENT_LIMITS.question);
        if (clipped !== next) status.textContent = `Experiment question is limited to ${EXPERIMENT_LIMITS.question} characters.`;
        createDraft = clipped;
        inputHandle?.update({ value: clipped });
        refreshCreate();
      },
    });
    const actions = el("div");
    createHost.append(actions);
    buttonHandle = createScope.button(actions, {
      label: "Create experiment", disabled: mutationsBlocked(),
      onClick: () => { void createExperiment(); },
    });
    refreshCreate = () => {
      if (!live()) return;
      const locked = mutationsBlocked();
      inputHandle?.update({ disabled: locked });
      buttonHandle?.update({ disabled: locked || createDraft.trim().length === 0 || createDraft.length > EXPERIMENT_LIMITS.question });
    };
    refreshCreate();
  }

  function renderList(): void {
    if (!live()) return;
    listScope.dispose();
    listScope = createHostUi(ctx.ui, signal);
    listHost.replaceChildren();
    refreshList = () => {};
    listHost.append(el("h5", "Saved experiments for this plan"));
    if (listFailure) { listHost.append(el("p", experimentStatusText[listFailure])); return; }
    if (!listState) { listHost.append(el("p", "Loading experiments…")); return; }
    if (!listState.experiments.length) {
      listHost.append(el("p", "No experiments saved for this plan yet. Create one above."));
      return;
    }
    const list = el("ul");
    list.className = "ultrathinking-experiment-list";
    const itemButtons: ButtonHandle[] = [];
    for (const item of listState.experiments) {
      const row = el("li");
      const selected = item.id === selectedExperimentId;
      const label = `${selected ? "Selected — " : ""}${clippedLabel(item.question, 90)} · ${item.completed} completed, ${item.pending} pending`;
      itemButtons.push(listScope.button(row, {
        label, variant: selected ? "default" : "outline", disabled: actionBusy || listLoading,
        onClick() {
          if (!live() || actionBusy || listLoading || selected) return;
          selectExperiment(item.id);
        },
      }));
      list.append(row);
    }
    listHost.append(list);
    refreshList = () => {
      if (!live()) return;
      const locked = actionBusy || listLoading;
      for (const button of itemButtons) button.update({ disabled: locked });
    };
    refreshList();
  }

  function selectExperiment(experimentId: string): void {
    if (!live() || actionBusy || listLoading || experimentId === selectedExperimentId) return;
    selectedExperimentId = experimentId;
    selectedExperiment = null;
    detailFailure = null;
    exportState = null;
    exportFailure = null;
    resetStartState();
    renderList();
    renderDetail();
    renderExport();
    void loadDetail();
  }

  async function loadDetail(): Promise<void> {
    if (!live()) return;
    const experimentId = selectedExperimentId;
    if (!experimentId) {
      selectedExperiment = null;
      detailFailure = null;
      detailLoading = false;
      renderDetail();
      renderExport();
      updateLoadButton();
      refreshAllControls();
      drainQueuedRefresh();
      return;
    }
    const current = ++detailGeneration;
    selectedExperiment = null;
    detailFailure = null;
    detailLoading = true;
    renderDetail();
    renderExport();
    updateLoadButton();
    refreshAllControls();
    try {
      const result = await call({ kind: "get", planId, experimentId });
      if (!live() || current !== detailGeneration || experimentId !== selectedExperimentId) return;
      if (result.status === "experiment" && result.experiment.id === experimentId) {
        selectedExperiment = result.experiment;
        detailFailure = null;
        detailLoading = false;
        syncExperimentSummary(result.experiment, result.revision);
        renderList();
        renderDetail();
        renderExport();
      } else if (result.status === "experiment") {
        detailFailure = "not_found";
        detailLoading = false;
        selectedExperiment = null;
        renderDetail();
        renderExport();
      } else {
        detailFailure = resultFailure(result);
        detailLoading = false;
        selectedExperiment = null;
        renderDetail();
        renderExport();
      }
    } catch {
      if (live() && current === detailGeneration && experimentId === selectedExperimentId) {
        detailFailure = "unavailable";
        detailLoading = false;
        selectedExperiment = null;
        renderDetail();
        renderExport();
      }
    } finally {
      if (live() && current === detailGeneration && experimentId === selectedExperimentId) {
        detailLoading = false;
        updateLoadButton();
        refreshAllControls();
        drainQueuedRefresh();
      }
    }
  }

  async function loadComparison(): Promise<void> {
    if (!live() || !opened) return;
    const current = ++compareGeneration;
    comparisonFailure = null;
    try {
      const request = readExperimentRequest({ kind: "compare", filters: compareFilters });
      if (!request) {
        if (live() && current === compareGeneration) { comparisonFailure = "invalid"; comparison = null; renderComparison(); }
        return;
      }
      const result = await call(request);
      if (!live() || current !== compareGeneration) return;
      if (result.status === "comparison") {
        comparison = result;
        comparisonFailure = null;
      } else {
        comparison = null;
        comparisonFailure = resultFailure(result);
      }
      renderComparison();
    } catch {
      if (live() && current === compareGeneration) {
        comparison = null;
        comparisonFailure = "unavailable";
        renderComparison();
      }
    }
  }

  function drainQueuedRefresh(): void {
    if (!live() || !opened || !refreshQueued || mutationsBlocked()) return;
    refreshQueued = false;
    void refreshAll();
  }

  function finishAction(): void {
    actionBusy = false;
    if (!live()) return;
    updateLoadButton();
    refreshAllControls();
    drainQueuedRefresh();
  }

  async function refreshAll(): Promise<void> {
    if (!live() || !opened) return;
    if (mutationsBlocked()) { refreshQueued = true; return; }
    refreshQueued = false;
    const current = ++loadGeneration;
    ++compareGeneration;
    listLoading = true;
    detailLoading = true;
    listFailure = null;
    updateLoadButton();
    refreshAllControls();
    status.textContent = "Loading experiments…";
    renderCreate();
    renderList();
    try {
      const [planResult, listResult] = await Promise.all([
        ctx.call<PlanResult>(PRACTICE_OPERATION, { kind: "get", id: planId }),
        call({ kind: "list", planId }),
      ]);
      if (!live() || current !== loadGeneration) return;
      if (planResult.status !== "plan") {
        plan = null;
        listState = null;
        selectedExperimentId = null;
        selectedExperiment = null;
        detailFailure = null;
        listFailure = planFailure(planResult);
      } else if (listResult.status !== "list") {
        plan = null;
        listState = null;
        selectedExperimentId = null;
        selectedExperiment = null;
        detailFailure = null;
        listFailure = resultFailure(listResult);
      } else {
        plan = planResult.plan;
        listState = listResult;
        listFailure = null;
        journalRevision = listResult.revision;
        const previousSelection = selectedExperimentId;
        const exists = selectedExperimentId !== null && listResult.experiments.some(({ id }) => id === selectedExperimentId);
        if (!exists) selectedExperimentId = listResult.experiments[0]?.id ?? null;
        if (previousSelection !== selectedExperimentId) {
          selectedExperiment = null;
          detailFailure = null;
          exportState = null;
          exportFailure = null;
          resetStartState();
        } else if (!startState) resetStartState();
      }
      listLoading = false;
      detailLoading = selectedExperimentId !== null;
      renderCreate();
      renderList();
      if (selectedExperimentId) void loadDetail();
      else { selectedExperiment = null; renderDetail(); renderExport(); }
      status.textContent = listFailure ? experimentStatusText[listFailure] : "Experiments loaded.";
    } catch {
      if (live() && current === loadGeneration) {
        listLoading = false;
        detailLoading = false;
        listFailure = "unavailable";
        plan = null;
        listState = null;
        selectedExperimentId = null;
        selectedExperiment = null;
        renderCreate();
        renderList();
        renderDetail();
        renderExport();
        status.textContent = experimentStatusText.unavailable;
      }
    } finally {
      if (live() && current === loadGeneration) {
        listLoading = false;
        updateLoadButton();
        refreshAllControls();
      }
    }
    if (live() && current === loadGeneration && !refreshQueued) void loadComparison();
    drainQueuedRefresh();
  }

  async function createExperiment(): Promise<void> {
    if (!live() || mutationsBlocked() || !plan || !listState) return;
    const question = createDraft.trim();
    const request = readExperimentRequest({
      kind: "create", planId, planRevision: plan.revision, revision: journalRevision, question,
    });
    if (!request) { status.textContent = experimentStatusText.invalid; return; }
    actionBusy = true;
    refreshAllControls();
    updateLoadButton();
    status.textContent = "Creating experiment…";
    try {
      const result = await call(request);
      if (!live()) return;
      if (result.status === "experiment") {
        createDraft = "";
        selectedExperimentId = result.experiment.id;
        applyExperimentResult(result);
        resetStartState();
        status.textContent = "Experiment created. Capture pre-feedback confidence before starting an attempt.";
        renderCreate();
        renderList();
        renderDetail();
        renderExport();
        void loadComparison();
      } else status.textContent = resultStatusText(result);
    } catch {
      if (live()) status.textContent = experimentStatusText.unavailable;
    } finally {
      finishAction();
    }
  }

  async function beginAttempt(): Promise<void> {
    if (!live() || mutationsBlocked() || !plan || !listState || !selectedExperiment || !startState) return;
    const experimentId = selectedExperiment.id;
    const request = readExperimentRequest({
      kind: "begin", planId, planRevision: plan.revision, revision: journalRevision, experimentId,
      phase: startState.phase, method: startState.method, confidence: startState.confidence,
    });
    if (!request) { status.textContent = experimentStatusText.invalid; return; }
    actionBusy = true;
    refreshAllControls();
    updateLoadButton();
    status.textContent = "Saving pre-feedback confidence…";
    try {
      const result = await call(request);
      if (!live()) return;
      if (result.status === "experiment" && result.experiment.id === experimentId) {
        applyExperimentResult(result);
        resetStartState();
        status.textContent = "Pending attempt started. Pre-feedback confidence and the task-context snapshot are saved before any evidence or feedback.";
        renderList();
        renderDetail();
        renderExport();
        void loadComparison();
      } else if (result.status === "experiment") {
        status.textContent = experimentStatusText.conflict;
      } else status.textContent = resultStatusText(result);
    } catch {
      if (live()) status.textContent = experimentStatusText.unavailable;
    } finally {
      finishAction();
    }
  }

  async function completeAttempt(attemptId: string, draft: CompletionDraft): Promise<void> {
    if (!live() || mutationsBlocked() || !plan || !selectedExperiment) return;
    if (options.dictation?.available) {
      try { await options.dictation.finish(); } catch { return; }
      if (!live() || mutationsBlocked() || !plan || !selectedExperiment) return;
    }
    const issue = completionIssue(draft);
    if (issue) { status.textContent = issue; return; }
    const fields = completionFields(draft);
    if (!fields) { status.textContent = experimentStatusText.invalid; return; }
    const experimentId = selectedExperiment.id;
    const request = readExperimentRequest({
      kind: "complete", planId, planRevision: plan.revision, revision: journalRevision,
      experimentId, attemptId, ...fields,
    });
    if (!request) { status.textContent = experimentStatusText.invalid; return; }
    actionBusy = true;
    refreshAllControls();
    updateLoadButton();
    status.textContent = "Saving completed attempt…";
    try {
      const result = await call(request);
      if (!live()) return;
      if (result.status === "experiment" && result.experiment.id === experimentId) {
        completionDrafts.delete(`${experimentId}:${attemptId}`);
        applyExperimentResult(result);
        resetStartState();
        status.textContent = "Completed attempt saved. Confidence, performance evidence, error categories, feedback and reflection remain separate records.";
        renderCreate();
        renderList();
        renderDetail();
        renderExport();
        void loadComparison();
      } else if (result.status === "experiment") {
        status.textContent = experimentStatusText.conflict;
      } else status.textContent = resultStatusText(result);
    } catch {
      if (live()) status.textContent = experimentStatusText.unavailable;
    } finally {
      finishAction();
    }
  }

  async function discardAttempt(attemptId: string): Promise<void> {
    if (!live() || mutationsBlocked() || !plan || !selectedExperiment) return;
    const experimentId = selectedExperiment.id;
    const request = readExperimentRequest({
      kind: "discard", planId, planRevision: plan.revision, revision: journalRevision, experimentId, attemptId,
    });
    if (!request) { status.textContent = experimentStatusText.invalid; return; }
    actionBusy = true;
    refreshAllControls();
    updateLoadButton();
    status.textContent = "Discarding unfinished attempt…";
    try {
      const result = await call(request);
      if (!live()) return;
      if (result.status === "experiment" && result.experiment.id === experimentId) {
        completionDrafts.delete(`${experimentId}:${attemptId}`);
        applyExperimentResult(result);
        resetStartState();
        status.textContent = "Unfinished attempt discarded. No evidence or feedback was saved.";
        renderList();
        renderDetail();
        renderExport();
        void loadComparison();
      } else if (result.status === "experiment") {
        status.textContent = experimentStatusText.conflict;
      } else status.textContent = resultStatusText(result);
    } catch {
      if (live()) status.textContent = experimentStatusText.unavailable;
    } finally {
      finishAction();
    }
  }

  function renderDetail(): void {
    if (!live()) return;
    const focus = captureFocus(root);
    detailScope.dispose();
    detailScope = createHostUi(ctx.ui, signal);
    detailBody.replaceChildren();
    detailControls.replaceChildren();
    fieldHandles = [];
    completionSelects = [];
    refreshStart = () => {};
    refreshComplete = () => {};
    detailBody.append(el("h5", "Selected experiment"));
    if (!selectedExperimentId) {
      detailBody.append(el("p", listState ? "Create an experiment or select a saved one above." : "Open experiments to see attempts."));
      restoreFocus(root, focus);
      return;
    }
    if (detailLoading) { detailBody.append(el("p", "Loading experiment…")); restoreFocus(root, focus); return; }
    if (detailFailure) { detailBody.append(el("p", experimentStatusText[detailFailure])); restoreFocus(root, focus); return; }
    const experiment = selectedExperiment;
    if (!experiment) { restoreFocus(root, focus); return; }
    if (startExperimentId !== experiment.id || !startState) resetStartState();
    const summary = summarizeExperiment(experiment);
    detailBody.append(
      el("p", experiment.question),
      el("p", `Target unit: ${plan ? `${plan.unitTitle} (${plan.pathId} / ${plan.nodeId})` : "Unavailable"} · Plan method: ${EXPERIMENT_METHOD_LABELS[plan?.method ?? "other"]}`),
      el("p", `${summary.completed} completed attempt(s), ${summary.pending} pending · ${summary.before} before, ${summary.after} after. Attempt count includes pending work; comparisons use completed attempts only.`),
    );
    const pending = experiment.attempts.find((attempt): attempt is PendingExperimentAttempt => attempt.status === "pending");
    if (pending) buildPendingForm(experiment, pending);
    else if (experiment.attempts.length >= MAX_ATTEMPTS_PER_EXPERIMENT) {
      detailBody.append(el("p", `This experiment has reached its limit of ${MAX_ATTEMPTS_PER_EXPERIMENT} attempts. Saved attempts remain readable and exportable.`));
    } else if (listState && listState.experiments.reduce((total, item) => total + item.attempts, 0) >= 40) {
      detailBody.append(el("p", "This plan has reached its attempt limit. Saved experiments remain readable and exportable."));
    } else buildStartForm(experiment);

    const historyControls = el("section");
    historyControls.setAttribute("aria-label", "Experiment attempt history controls");
    detailControls.append(historyControls);
    const historyDetails = el("section");
    historyDetails.setAttribute("aria-label", "Experiment attempt history details");
    detailBody.append(historyDetails);
    const completed = experiment.attempts.filter((attempt): attempt is CompletedExperimentAttempt => attempt.status === "completed");
    historyDetails.append(el("h5", `Attempt history (${completed.length} completed)`));
    if (!completed.length) historyDetails.append(el("p", "No completed attempts yet."));
    for (const attempt of completed) buildAttemptDetail(historyControls, historyDetails, attempt);
    restoreFocus(root, focus);
  }

  function buildStartForm(experiment: Experiment): void {
    const state = startState;
    if (!state) return;
    const scope = detailScope;
    const host = el("section");
    host.className = "ultrathinking-experiment-form";
    host.setAttribute("aria-label", "Start a new experiment attempt");
    detailControls.append(host);
    host.append(
      el("h5", "Start an attempt"),
      el("p", "Choose the phase and method, then capture your confidence before checking any feedback. Starting saves a pending attempt with confidence and a snapshot of the plan's objective and evidence requirements; performance evidence, error categories, feedback and reflection are added on completion."),
    );
    let phaseHandle: SelectHandle | null = null;
    let methodHandle: SelectHandle | null = null;
    let confidenceHandle: PluginFocusableWidgetHandle<PluginConfidencePickerProps> | null = null;
    let startButton: ButtonHandle | null = null;
    let startHint: HTMLParagraphElement | null = null;
    host.append(el("p", "Phase"));
    const phaseHost = el("div");
    host.append(phaseHost);
    phaseHandle = scope.segmentedControl(phaseHost, {
      label: "Attempt phase", value: state.phase, disabled: mutationsBlocked(),
      options: (Object.keys(EXPERIMENT_PHASES) as ExperimentPhase[]).map((phase) => ({ value: phase, label: EXPERIMENT_PHASES[phase] })),
      onChange(next) {
        if (!live()) return;
        if (mutationsBlocked() || !(next in EXPERIMENT_PHASES)) { phaseHandle?.update({ value: state.phase, disabled: mutationsBlocked() }); return; }
        state.phase = next as ExperimentPhase;
        phaseHandle?.update({ value: state.phase });
        refreshStart();
      },
    });
    host.append(el("p", "Practice method"));
    const methodHost = el("div");
    host.append(methodHost);
    methodHandle = scope.select(methodHost, {
      label: "Practice method for attempt", value: state.method, disabled: mutationsBlocked(),
      options: METHODS.map((method) => ({ value: method, label: EXPERIMENT_METHOD_LABELS[method] })),
      onChange(next) {
        if (!live()) return;
        const method = METHODS.find((item) => item === next);
        if (mutationsBlocked() || !method) { methodHandle?.update({ value: state.method, disabled: mutationsBlocked() }); return; }
        state.method = method;
        methodHandle?.update({ value: state.method });
        refreshStart();
      },
    });
    host.append(el("p", "Confidence before checking feedback (0, 30, 50, 70, 90, 100). This is self-reported and never a grade or mastery verdict."));
    const confidenceHost = el("div");
    host.append(confidenceHost);
    confidenceHandle = scope.confidencePicker(confidenceHost, {
      label: "Confidence before checking feedback", value: state.confidence, disabled: mutationsBlocked(),
      onChange(next) {
        if (!live()) return;
        if (mutationsBlocked() || !CONFIDENCE_STOPS.includes(next)) {
          confidenceHandle?.update({ value: state.confidence, disabled: mutationsBlocked() });
          return;
        }
        state.confidence = next;
        confidenceHandle?.update({ value: state.confidence });
        refreshStart();
      },
    });
    startHint = el("p");
    host.append(startHint);
    const actions = el("div");
    host.append(actions);
    startButton = scope.button(actions, {
      label: "Start attempt (save confidence)", disabled: mutationsBlocked(),
      onClick: () => { void beginAttempt(); },
    });
    refreshStart = () => {
      if (!live() || selectedExperiment?.id !== experiment.id) return;
      const locked = mutationsBlocked();
      phaseHandle?.update({ disabled: locked });
      methodHandle?.update({ disabled: locked });
      confidenceHandle?.update({ disabled: locked });
      startButton?.update({ disabled: locked });
      if (startHint) startHint.textContent =
        "Start attempt captures the displayed confidence before evidence or feedback; confidence cannot be edited once the pending attempt starts.";
    };
    refreshStart();
  }

  function completionTextArea(fieldOptions: CompletionFieldOptions): TextareaHandle {
    const { scope, parent, label, getValue, max, setValue, rows = 3 } = fieldOptions;
    const host = el("div");
    parent.append(host);
    let handle!: TextareaHandle;
    const apply = (next: string) => {
      if (!live()) return;
      if (mutationsBlocked()) { handle.update({ value: getValue(), disabled: true }); return; }
      const clipped = clipText(next, max);
      if (clipped !== next) status.textContent = `${label} is limited to ${max} characters.`;
      setValue(clipped);
      handle.update({ value: clipped });
      refreshComplete();
    };
    handle = scope.textarea(host, {
      label, value: getValue(), rows, disabled: mutationsBlocked(),
      onChange: apply,
    });
    options.dictation?.bind(host, (transcript) => {
      if (!live()) return;
      apply(appendDictatedText(getValue(), transcript, max));
    });
    fieldHandles.push(handle);
    return handle;
  }
  function completionInput(options: Omit<CompletionFieldOptions, "rows">): InputHandle {
    const { scope, parent, label, getValue, max, setValue } = options;
    const host = el("div");
    parent.append(host);
    let handle!: InputHandle;
    handle = scope.input(host, {
      label, value: getValue(), disabled: mutationsBlocked(),
      onChange(next) {
        if (!live()) return;
        if (mutationsBlocked()) { handle.update({ value: getValue(), disabled: true }); return; }
        const clipped = clipText(next, max);
        if (clipped !== next) status.textContent = `${label} is limited to ${max} characters.`;
        setValue(clipped);
        handle.update({ value: clipped });
        refreshComplete();
      },
    });
    fieldHandles.push(handle);
    return handle;
  }

  function buildPendingForm(experiment: Experiment, pending: PendingExperimentAttempt): void {
    const key = `${experiment.id}:${pending.id}`;
    let draft = completionDrafts.get(key);
    if (!draft) { draft = newCompletionDraft(); completionDrafts.set(key, draft); }
    const form = draft;
    const scope = detailScope;
    const staticHost = el("section");
    staticHost.className = "ultrathinking-experiment-form";
    staticHost.setAttribute("aria-label", "Pending experiment attempt details");
    detailBody.append(staticHost);
    const badgeHost = el("div");
    staticHost.append(el("h5", "Finish pending attempt"), badgeHost);
    scope.badge(badgeHost, { text: "Pre-feedback confidence saved" });
    staticHost.append(
      el("p", `${EXPERIMENT_PHASES[pending.phase]} · ${EXPERIMENT_METHOD_LABELS[pending.method]} · Started ${pending.startedAt.slice(0, 19).replace("T", " ")} UTC`),
      el("p", "Pre-feedback confidence (captured before any evidence or feedback):"),
    );
    const readoutHost = el("div");
    staticHost.append(readoutHost);
    scope.confidenceReadout(readoutHost, {
      label: `Pre-feedback confidence for pending ${EXPERIMENT_PHASES[pending.phase]} attempt`,
      value: pending.confidenceBefore,
    });
    renderTaskContext(scope, staticHost, pending.taskContext);
    const host = el("section");
    host.className = "ultrathinking-experiment-form";
    host.setAttribute("aria-label", "Finish pending experiment attempt");
    detailControls.append(host);
    host.append(el("p", "Confidence is already saved for this pending attempt and cannot be changed here. Now record what you actually did, what you observed, and your interpretation. Performance evidence is learner-reported and not verified by Ultrathinking."));
    host.append(el("p", `Performance evidence — what did you actually do and observe? (${EXPERIMENT_LIMITS.evidence} characters max)`));
    completionTextArea({
      scope, parent: host, label: "Performance evidence (learner-reported)", getValue: () => form.evidence,
      max: EXPERIMENT_LIMITS.evidence, setValue: (next) => { form.evidence = next; },
    });
    host.append(el("p", `Error categories (optional, comma-separated; up to ${EXPERIMENT_LIMITS.errorCategories} unique categories, ${EXPERIMENT_LIMITS.errorCategory} characters each). Categories are compared by phase ignoring letter case; no score is calculated.`));
    completionInput({
      scope, parent: host, label: "Error categories", getValue: () => form.errorText, max: 600,
      setValue: (next) => { form.errorText = next; },
    });

    const independentSection = el("section");
    independentSection.className = "ultrathinking-experiment-independent-evidence";
    independentSection.setAttribute("aria-label", "Independent performance evidence");
    host.append(independentSection);
    independentSection.append(el("h6", "Independent performance evidence (optional)"));
    const independentBadgeHost = el("div");
    independentSection.append(independentBadgeHost);
    scope.badge(independentBadgeHost, { text: "External source · learner-transcribed · unverified" });
    independentSection.append(
      el("p", "Record an optional observation or result from a human, an environment (for example a test runner), or an audience. This is separate from your own performance account and AI feedback. Ultrathinking does not verify it."),
      el("p", "Choose No independent evidence recorded when none exists; absence is not a success or failure. Legacy records are never backfilled."),
    );
    const independentSourceHost = el("div");
    independentSection.append(el("p", "Independent evidence source"), independentSourceHost);
    let independentSourceHandle!: SelectHandle;
    independentSourceHandle = scope.select(independentSourceHost, {
      label: "Independent evidence source", value: form.independentSource,
      options: INDEPENDENT_SOURCE_OPTIONS, disabled: mutationsBlocked(),
      onChange(next) {
        if (!live()) return;
        if (mutationsBlocked() || !INDEPENDENT_SOURCE_VALUES.has(next)) {
          independentSourceHandle.update({ value: form.independentSource, disabled: mutationsBlocked() });
          return;
        }
        form.independentSource = next as IndependentEvidenceDraftSource;
        independentSourceHandle.update({ value: form.independentSource });
        refreshComplete();
      },
    });
    completionSelects.push(independentSourceHandle);
    independentSection.append(el("p", `Source attribution (${EXPERIMENT_LIMITS.independentAttribution} characters max) — who or what supplied this observation. Learner-recorded; not verified by Ultrathinking.`));
    completionInput({
      scope, parent: independentSection, label: "Independent evidence source attribution",
      getValue: () => form.independentAttribution, max: EXPERIMENT_LIMITS.independentAttribution,
      setValue: (next) => { form.independentAttribution = next; },
    });
    independentSection.append(el("p", `Observation or result (${EXPERIMENT_LIMITS.independentObservation} characters max) — transcribe what the external source reported.`));
    completionTextArea({
      scope, parent: independentSection, label: "Independent evidence observation or result",
      getValue: () => form.independentObservation, max: EXPERIMENT_LIMITS.independentObservation,
      setValue: (next) => { form.independentObservation = next; },
    });

    let feedbackDisclosure!: PluginWidgetHandle<PluginDisclosureProps>;
    feedbackDisclosure = scope.disclosure(host, {
      label: "Feedback by provenance (optional)",
      expanded: false,
      disabled: mutationsBlocked(),
      onChange(expanded) { if (live() && !mutationsBlocked()) feedbackDisclosure.update({ expanded }); },
      content(body, childSignal) {
        const fieldStart = fieldHandles.length;
        const childScope = createHostUi(ctx.ui, childSignal);
        body.append(el("p", "Record feedback you received, one item per source. These are learner-recorded provenance labels. AI feedback is not independent performance evidence."));
        for (const provenance of PROVENANCES) {
          const label = FEEDBACK_PROVENANCE_LABELS[provenance];
          const card = el("section");
          card.className = "ultrathinking-experiment-feedback";
          body.append(card);
          const badgeHost = el("div");
          card.append(badgeHost);
          childScope.badge(badgeHost, {
            text: `${label} feedback · learner-recorded${provenance === "ai" ? " · not performance evidence" : ""}`,
          });
          card.append(el("p", provenance === "ai"
            ? "Record feedback from an AI system here. It is not human, environmental or audience evidence and is not performance evidence."
            : `Record ${label.toLowerCase()} feedback and name who or what supplied it.`));
          card.append(el("p", `Source (${EXPERIMENT_LIMITS.attribution} characters max)`));
          completionInput({
            scope: childScope, parent: card, label: `${label} feedback source`,
            getValue: () => form.feedback[provenance].attribution,
            max: EXPERIMENT_LIMITS.attribution, setValue: (next) => { form.feedback[provenance].attribution = next; },
          });
          card.append(el("p", `Feedback (${EXPERIMENT_LIMITS.feedback} characters max)`));
          completionTextArea({
            scope: childScope, parent: card, label: `${label} feedback`,
            getValue: () => form.feedback[provenance].text,
            max: EXPERIMENT_LIMITS.feedback, setValue: (next) => { form.feedback[provenance].text = next; }, rows: 2,
          });
        }
        return () => {
          fieldHandles.splice(fieldStart);
          childScope.dispose();
        };
      },
    });

    host.append(el("p", `Learner reflection (${EXPERIMENT_LIMITS.reflection} characters max) — what does this attempt suggest about whether the method helped? This is your interpretation, not a mastery verdict.`));
    completionTextArea({
      scope, parent: host, label: "Learner reflection", getValue: () => form.reflection,
      max: EXPERIMENT_LIMITS.reflection, setValue: (next) => { form.reflection = next; },
    });
    const hint = el("p");
    host.append(hint);
    const actions = el("div");
    host.append(actions);
    const completeButton = scope.button(actions, {
      label: "Save completed attempt", disabled: mutationsBlocked(),
      onClick: () => { void completeAttempt(pending.id, form); },
    });
    const discardButton = scope.button(actions, {
      label: "Discard unfinished attempt", variant: "outline", disabled: mutationsBlocked(),
      onClick: () => { void discardAttempt(pending.id); },
    });
    refreshComplete = () => {
      if (!live() || selectedExperiment?.id !== experiment.id) return;
      const locked = mutationsBlocked();
      const issue = completionIssue(form);
      hint.textContent = issue ?? "Ready to save this completed attempt.";
      for (const handle of fieldHandles) handle.update({ disabled: locked });
      for (const handle of completionSelects) handle.update({ disabled: locked });
      feedbackDisclosure.update({ disabled: locked });
      completeButton.update({ disabled: locked || issue !== null });
      discardButton.update({ disabled: locked });
    };
    refreshComplete();
  }

  function buildAttemptDetail(parentControls: HTMLElement, parentDetails: HTMLElement, attempt: CompletedExperimentAttempt): void {
    const slot = el("div");
    slot.hidden = true;
    parentDetails.append(slot);
    let disclosure!: PluginWidgetHandle<PluginDisclosureProps>;
    disclosure = detailScope.disclosure(parentControls, {
      label: `${EXPERIMENT_PHASES[attempt.phase]} · ${EXPERIMENT_METHOD_LABELS[attempt.method]} · ${attempt.completedAt.slice(0, 19).replace("T", " ")} UTC · confidence ${attempt.confidenceBefore}`,
      expanded: false,
      onChange(expanded) { if (live()) disclosure.update({ expanded }); },
      content(_target, childSignal) {
        const scope = createHostUi(ctx.ui, childSignal);
        const body = el("div");
        slot.hidden = false;
        slot.append(body);
        const badges = el("div");
        body.append(badges);
        scope.badge(badges, { text: "Learner-reported performance evidence · unverified" });
        body.append(
          el("p", `Attempt ${attempt.id} · plan revision ${attempt.planRevision}`),
          el("p", `Started ${attempt.startedAt.slice(0, 19).replace("T", " ")} UTC · Completed ${attempt.completedAt.slice(0, 19).replace("T", " ")} UTC`),
        );
        renderTaskContext(scope, body, attempt.taskContext);
        body.append(el("p", "Pre-feedback confidence (captured at start, before any evidence or feedback):"));
        const readoutHost = el("div");
        body.append(readoutHost);
        scope.confidenceReadout(readoutHost, {
          label: `Stored pre-feedback confidence for ${EXPERIMENT_PHASES[attempt.phase]} attempt`, value: attempt.confidenceBefore,
        });
        body.append(el("p", "Self-reported six-stop rating; never a grade or mastery verdict."),
          el("h6", "Independent performance evidence (external source, learner-transcribed)"));
        if (attempt.independentEvidence) {
          const independent = attempt.independentEvidence;
          const independentBadges = el("div");
          body.append(independentBadges);
          scope.badge(independentBadges, {
            text: `${INDEPENDENT_EVIDENCE_SOURCE_LABELS[independent.provenance]} source · learner-recorded · unverified`,
          });
          body.append(
            el("p", "Separate from learner performance evidence and AI feedback. Ultrathinking did not verify the source attribution or result."),
            el("p", `Source attribution (learner-recorded): ${independent.attribution}`),
            el("p", "Observation or result (learner-transcribed, unverified):"),
          );
          const observationHost = el("div");
          body.append(observationHost);
          scope.markdown(observationHost, { text: independent.observation });
        } else {
          body.append(el("p", "No independent performance evidence was recorded for this attempt. Absence is not a success or failure; legacy records are never backfilled."));
        }
        body.append(el("h6", "Performance evidence (learner-reported, not independently verified)"));
        const evidenceHost = el("div");
        body.append(evidenceHost);
        scope.markdown(evidenceHost, { text: attempt.performanceEvidence });
        body.append(el("h6", "Error categories"));
        if (!attempt.errorCategories.length) body.append(el("p", "No error categories recorded."));
        else {
          const list = el("ul");
          for (const category of attempt.errorCategories) list.append(el("li", category));
          body.append(list);
        }
        body.append(el("h6", "Feedback (learner-recorded)"));
        if (!attempt.feedback.length) body.append(el("p", "No feedback recorded for this attempt."));
        for (const item of attempt.feedback) {
          const card = el("section");
          card.className = "ultrathinking-experiment-feedback";
          body.append(card);
          const badgeHost = el("div");
          card.append(badgeHost);
          scope.badge(badgeHost, {
            text: `${FEEDBACK_PROVENANCE_LABELS[item.provenance]} feedback · learner-recorded${item.provenance === "ai" ? " · not performance evidence" : ""}`,
          });
          card.append(el("p", `Source: ${item.attribution}`));
          const textHost = el("div");
          card.append(textHost);
          scope.markdown(textHost, { text: item.text });
        }
        body.append(el("h6", "Learner reflection"), el("p", "Your interpretation, not a mastery verdict."));
        const reflectionHost = el("div");
        body.append(reflectionHost);
        scope.markdown(reflectionHost, { text: attempt.reflection });
        return () => { scope.dispose(); body.remove(); slot.hidden = true; };
      },
    });
  }

  function renderComparison(): void {
    if (!live()) return;
    compareScope.dispose();
    compareScope = createHostUi(ctx.ui, signal);
    comparisonControlsHost.replaceChildren();
    comparisonResultsHost.replaceChildren();
    const scope = compareScope;
    comparisonResultsHost.append(el("h5", "Compare experiments"));
    comparisonResultsHost.append(el("p", "Counts of completed attempts across saved plans, sliced by unit, practice method or feedback provenance. No composite score, significance test or winning method is calculated."));
    const explainHost = el("div");
    explainHost.className = "ultrathinking-experiments-toolbar";
    comparisonControlsHost.append(explainHost);
    const anchor = el("span");
    explainHost.append(anchor);
    scope.button(anchor, {
      label: "How comparison counts work", variant: "outline", size: "sm",
      onClick() {
        if (!live()) return;
        scope.popover(anchor, {
          title: "How comparison counts work",
          preferredSide: "down",
          content(popoverHost) {
            popoverHost.className = "ultrathinking-experiment-popover";
            popoverHost.append(el("p", "Only completed attempts are counted. Pending attempts remain in their experiment until completed or discarded."));
            const list = el("ul");
            for (const line of [
              "The method filter keeps attempts that used that practice method.",
              "The provenance filter keeps attempts with at least one recorded feedback item of that provenance; provenance counts show all feedback recorded on matching attempts.",
              "The unit filter keeps attempts whose experiment targets that unit. The plan scan is bounded, so truncation is reported.",
              "Confidence is the self-reported six-stop rating captured before evidence or feedback (0, 30, 50, 70, 90, 100). We show the latest rating and counts per stop; no average or score is calculated.",
              "Error categories are counted per attempt separately for before and after phases. Categories are matched ignoring letter case.",
              "Independent performance evidence is an optional external-source observation or result (human, environment or audience) transcribed by the learner after confidence capture. It is not AI feedback and is not verified by Ultrathinking; absence is not a success or failure, and legacy records are never backfilled.",
              "The provenance filter applies to recorded feedback, not independent evidence. Independent evidence is shown for the same matching attempts.",
              "Performance evidence is the learner's account and is not independently verified. Feedback provenance is learner-recorded; AI feedback is not independent performance evidence.",
              "Use the counts and your reflection to decide whether a method helped. Ultrathinking does not declare a universal winner or mastery.",
            ]) list.append(el("li", line));
            popoverHost.append(list);
            return () => popoverHost.replaceChildren();
          },
        });
      },
    });
    if (comparisonFailure) {
      comparisonResultsHost.append(el("p", experimentStatusText[comparisonFailure]));
      return;
    }
    if (!comparison) {
      comparisonResultsHost.append(el("p", "Loading comparison…"));
      return;
    }
    const result = comparison;
    const facets = result.facets;
    let unitValue = compareFilters.unit ? `${compareFilters.unit.pathId}|${compareFilters.unit.nodeId}` : "all";
    if (compareFilters.unit && !facets.units.some((unit) => `${unit.pathId}|${unit.nodeId}` === unitValue)) {
      compareFilters = { ...compareFilters, unit: null };
      unitValue = "all";
      void loadComparison();
    }
    const filtersHost = el("div");
    filtersHost.className = "ultrathinking-experiment-filters";
    comparisonControlsHost.append(filtersHost);
    filtersHost.append(el("p", "Practice method slice"));
    const methodHost = el("div");
    filtersHost.append(methodHost);
    let methodHandle!: SelectHandle;
    methodHandle = scope.segmentedControl(methodHost, {
      label: "Comparison practice method filter",
      value: compareFilters.method ?? "all",
      options: [{ value: "all", label: "All methods" }, ...METHODS.map((method) => ({ value: method, label: EXPERIMENT_METHOD_LABELS[method] }))],
      onChange(next) {
        if (!live()) return;
        if (next !== "all" && !METHODS.includes(next as ExperimentMethod)) { methodHandle.update({ value: compareFilters.method ?? "all" }); return; }
        const method = next === "all" ? null : next as ExperimentMethod;
        if (method === compareFilters.method) return;
        compareFilters = { ...compareFilters, method };
        methodHandle.update({ value: next });
        void loadComparison();
      },
    });
    filtersHost.append(el("p", "Feedback provenance slice"));
    const provenanceHost = el("div");
    filtersHost.append(provenanceHost);
    let provenanceHandle!: SelectHandle;
    provenanceHandle = scope.select(provenanceHost, {
      label: "Comparison feedback provenance filter",
      value: compareFilters.provenance ?? "all",
      options: [{ value: "all", label: "All provenances" },
        ...PROVENANCES.map((provenance) => ({ value: provenance, label: `${FEEDBACK_PROVENANCE_LABELS[provenance]} feedback` }))],
      onChange(next) {
        if (!live()) return;
        if (next !== "all" && !PROVENANCES.includes(next as FeedbackProvenance)) {
          provenanceHandle.update({ value: compareFilters.provenance ?? "all" });
          return;
        }
        const provenance = next === "all" ? null : next as FeedbackProvenance;
        if (provenance === compareFilters.provenance) return;
        compareFilters = { ...compareFilters, provenance };
        provenanceHandle.update({ value: next });
        void loadComparison();
      },
    });
    filtersHost.append(el("p", "Target unit slice"));
    const unitHost = el("div");
    filtersHost.append(unitHost);
    let unitHandle!: SelectHandle;
    unitHandle = scope.select(unitHost, {
      label: "Comparison target unit filter",
      value: unitValue,
      options: [
        { value: "all", label: "All units" },
        ...facets.units.map((unit) => ({
          value: `${unit.pathId}|${unit.nodeId}`,
          label: `${clippedLabel(unit.unitTitle, 80)} (${unit.pathId} / ${unit.nodeId})`,
        })),
      ],
      onChange(next) {
        if (!live()) return;
        if (next === "all") {
          if (compareFilters.unit === null) return;
          compareFilters = { ...compareFilters, unit: null };
          unitHandle.update({ value: next });
          void loadComparison();
          return;
        }
        const unit = facets.units.find((entry) => `${entry.pathId}|${entry.nodeId}` === next);
        if (!unit) { unitHandle.update({ value: unitValue }); return; }
        if (compareFilters.unit?.pathId === unit.pathId && compareFilters.unit.nodeId === unit.nodeId) return;
        compareFilters = { ...compareFilters, unit: { pathId: unit.pathId, nodeId: unit.nodeId } };
        unitHandle.update({ value: next });
        void loadComparison();
      },
    });
    const issuesTotal = result.issues.corrupt + result.issues.incompatible + result.issues.unavailable + result.issues.stale;
    if (result.truncated) {
      comparisonResultsHost.append(el("p", "Comparison scanned a bounded set of saved plans; more plans or experiments may exist. Reload and narrow filters to inspect only included records."));
    }
    if (issuesTotal > 0) {
      comparisonResultsHost.append(el("p", `Some saved records could not be included (${result.issues.corrupt} invalid, ${result.issues.incompatible} newer, ${result.issues.unavailable} unavailable, ${result.issues.stale} stale) and were not changed.`));
    }
    const data = result.comparison;
    if (data.attemptCount === 0) comparisonResultsHost.append(el("p", "No completed attempts match these filters."));
    comparisonResultsHost.append(el("p", `Matching completed attempts: ${data.attemptCount} across ${data.experimentCount} experiment(s).`));
    const phaseHost = el("div");
    phaseHost.className = "ultrathinking-experiment-phases";
    comparisonResultsHost.append(phaseHost);
    for (const phase of ["before", "after"] as const) {
      const card = el("section");
      phaseHost.append(card);
      card.append(el("h6", EXPERIMENT_PHASES[phase]), el("p", `${data.phases[phase]} matching completed attempt(s).`));
      const confidence = data.confidence[phase];
      if (confidence.latest) {
        card.append(el("p", `Latest pre-feedback confidence (recorded ${confidence.latest.startedAt.slice(0, 19).replace("T", " ")} UTC):`));
        const host = el("div");
        card.append(host);
        scope.confidenceReadout(host, {
          label: `Latest pre-feedback confidence for ${EXPERIMENT_PHASES[phase]} attempts`, value: confidence.latest.value,
        });
      } else card.append(el("p", "No pre-feedback confidence recorded in matching attempts."));
      card.append(el("p", `Rating counts: ${confidence.counts.map((entry) => `${entry.value}× ${entry.attempts}`).join(" · ")}`));
      const external = data.independentEvidence[phase];
      card.append(el("p", `Independent performance evidence: ${external.recorded} recorded · ${external.notRecorded} not recorded (learner-transcribed, unverified; absence is not success or failure; legacy records are never backfilled).`));
    }
    comparisonResultsHost.append(el("h6", "Independent performance evidence alongside confidence"));
    comparisonResultsHost.append(el("p", "Optional external-source observations or results (human, environment or audience), transcribed by the learner after confidence capture. These are not AI feedback, are not verified by Ultrathinking, and absence is not a success or failure. No performance score is calculated."));
    if (!data.independentEvidence.items.length) {
      comparisonResultsHost.append(el("p", data.attemptCount === 0
        ? "No completed attempts match these filters."
        : "No independent performance evidence recorded in matching attempts. Legacy records are never backfilled."));
    } else {
      const evidenceList = el("div");
      comparisonResultsHost.append(evidenceList);
      const evidenceControls = el("section");
      evidenceControls.setAttribute("aria-label", "Independent evidence record controls");
      comparisonControlsHost.append(evidenceControls);
      for (const item of data.independentEvidence.items) {
        const slot = el("div");
        slot.hidden = true;
        evidenceList.append(slot);
        let evidenceDisclosure!: PluginWidgetHandle<PluginDisclosureProps>;
        evidenceDisclosure = scope.disclosure(evidenceControls, {
          label: `${EXPERIMENT_PHASES[item.phase]} · ${EXPERIMENT_METHOD_LABELS[item.method]} · confidence ${item.confidenceBefore}% · ${INDEPENDENT_EVIDENCE_SOURCE_LABELS[item.provenance]} source`,
          expanded: false,
          onChange(expanded) { if (live()) evidenceDisclosure.update({ expanded }); },
          content(_target, childSignal) {
            const childScope = createHostUi(ctx.ui, childSignal);
            const record = el("section");
            record.className = "ultrathinking-experiment-feedback";
            slot.hidden = false;
            slot.append(record);
            const badgeHost = el("div");
            record.append(badgeHost);
            childScope.badge(badgeHost, {
              text: `${INDEPENDENT_EVIDENCE_SOURCE_LABELS[item.provenance]} source · learner-recorded · unverified`,
            });
            record.append(
              el("p", `Experiment ${item.experimentId} · attempt ${item.attemptId} · started ${item.startedAt.slice(0, 19).replace("T", " ")} UTC`),
              el("p", `Pre-feedback confidence: ${item.confidenceBefore}% (self-reported; captured before evidence or feedback).`),
              el("p", `Source attribution (learner-recorded): ${item.attribution}`),
              el("p", "Observation or result (learner-transcribed, unverified):"),
            );
            const observationHost = el("div");
            record.append(observationHost);
            childScope.markdown(observationHost, { text: item.observation });
            return () => { childScope.dispose(); record.remove(); slot.hidden = true; };
          },
        });
      }
    }
    if (data.independentEvidence.itemsTruncated) {
      comparisonResultsHost.append(el("p", `Only the latest ${EXPERIMENT_COMPARE_EVIDENCE_LIMIT} recorded independent-evidence observations are shown; recorded counts cover all matching attempts. Narrow the filters to inspect more.`));
    }
    comparisonResultsHost.append(el("h6", "Error categories (matching attempts mentioning each)"));
    if (!data.errorCategories.length) comparisonResultsHost.append(el("p", "No error categories recorded in matching attempts."));
    else {
      const table = el("table");
      table.className = "ultrathinking-experiment-table";
      const head = el("thead");
      const headRow = el("tr");
      for (const text of ["Category", `Before (${data.phases.before})`, `After (${data.phases.after})`]) {
        const header = el("th", text);
        header.setAttribute("scope", "col");
        headRow.append(header);
      }
      head.append(headRow);
      const body = el("tbody");
      for (const entry of data.errorCategories) {
        const row = el("tr");
        row.append(el("td", entry.category), el("td", String(entry.before)), el("td", String(entry.after)));
        body.append(row);
      }
      table.append(head, body);
      comparisonResultsHost.append(table);
      if (result.categoriesTruncated) comparisonResultsHost.append(el("p", "Some error categories are omitted from this bounded table; narrow the filters to see the rest."));
    }
    comparisonResultsHost.append(el("h6", "Recorded feedback provenance (learner-recorded)"));
    const badgeHost = el("div");
    badgeHost.className = "ultrathinking-experiment-badges";
    comparisonResultsHost.append(badgeHost);
    for (const provenance of PROVENANCES) {
      scope.badge(badgeHost, {
        text: `${FEEDBACK_PROVENANCE_LABELS[provenance]}: ${data.feedback.counts[provenance]}${provenance === "ai" ? " (not performance evidence)" : ""}`,
      });
    }
    comparisonResultsHost.append(el("p", data.feedback.attemptsWithFeedback === 0
      ? "No feedback recorded in matching attempts."
      : `${data.feedback.attemptsWithFeedback} matching attempt(s) include recorded feedback. Counts include all provenance on those attempts.`));
    comparisonResultsHost.append(el("p", "Performance evidence is recorded separately in every completed attempt as the learner's account and is not independently verified. Confidence is self-reported. Compare these counts with your reflection rather than treating either as mastery."));
  }

  function renderExport(): void {
    if (!live()) return;
    exportScope.dispose();
    exportScope = createHostUi(ctx.ui, signal);
    exportActionsHost.replaceChildren();
    exportDetailsHost.replaceChildren();
    refreshExport = () => {};
    if (!selectedExperimentId || !selectedExperiment) return;
    const scope = exportScope;
    if (!exportState || exportState.experimentId !== selectedExperiment.id) {
      exportActionsHost.append(el("h5", "Export experiment"));
      if (exportFailure) exportActionsHost.append(el("p", experimentStatusText[exportFailure]));
      exportActionsHost.append(el("p", "Export includes this experiment record and its comparison counts as JSON. Existing records remain readable offline; Learning Path is never changed."));
      const actionHost = el("div");
      exportActionsHost.append(actionHost);
      let exportButton: ButtonHandle | null = null;
      exportButton = scope.button(actionHost, {
        label: "Export this experiment (JSON)", variant: "outline", disabled: mutationsBlocked() || exportBusy,
        onClick: () => { void exportExperiment(); },
      });
      refreshExport = () => {
        if (!live() || selectedExperiment?.id !== selectedExperimentId) return;
        exportButton?.update({ disabled: mutationsBlocked() || exportBusy });
      };
      refreshExport();
      return;
    }
    const saved = exportState;
    exportActionsHost.append(el("h5", "Export experiment"));
    const actionHost = el("div");
    exportActionsHost.append(actionHost);
    exportDetailsHost.append(
      el("p", `File: ${saved.filename} · ${saved.mediaType} · ${saved.bytes} bytes`),
      el("p", "Read-only export snapshot. Download or copy it; no record is modified by exporting."),
    );
    const snapshot = el("pre", saved.content);
    snapshot.className = "ultrathinking-artifact-text";
    snapshot.setAttribute("aria-label", "Experiment export JSON");
    exportDetailsHost.append(snapshot);
    const downloadBtn = scope.button(actionHost, {
      label: "Download export JSON", variant: "outline", disabled: mutationsBlocked() || exportBusy,
      onClick() { if (live() && !mutationsBlocked()) downloadExport(saved); },
    });
    const copyBtn = scope.button(actionHost, {
      label: "Copy export JSON", variant: "outline", disabled: mutationsBlocked() || exportBusy,
      onClick() { if (live() && !mutationsBlocked()) void copyExport(saved); },
    });
    refreshExport = () => {
      if (!live()) return;
      const locked = mutationsBlocked() || exportBusy;
      downloadBtn.update({ disabled: locked });
      copyBtn.update({ disabled: locked });
    };
    refreshExport();
  }

  async function exportExperiment(): Promise<void> {
    if (!live() || exportBusy || mutationsBlocked() || !selectedExperimentId) return;
    const experimentId = selectedExperimentId;
    const request = readExperimentRequest({ kind: "export", planId, experimentId });
    if (!request) { status.textContent = experimentStatusText.invalid; return; }
    exportBusy = true;
    exportFailure = null;
    refreshExport();
    status.textContent = "Preparing experiment export…";
    try {
      const result = await call(request);
      if (!live()) return;
      if (result.status === "export" && selectedExperimentId === experimentId) {
        exportState = { experimentId, filename: result.filename, mediaType: result.mediaType, content: result.content, bytes: result.bytes };
        exportFailure = null;
        status.textContent = "Experiment export ready to download or copy.";
        renderExport();
      } else if (result.status !== "export" && selectedExperimentId === experimentId) {
        exportState = null;
        exportFailure = resultFailure(result);
        status.textContent = resultStatusText(result);
        renderExport();
      }
    } catch {
      if (live() && selectedExperimentId === experimentId) {
        exportState = null;
        exportFailure = "unavailable";
        status.textContent = experimentStatusText.unavailable;
        renderExport();
      }
    } finally {
      exportBusy = false;
      if (live()) refreshExport();
    }
  }

  function downloadExport(saved: ExportState): void {
    try {
      const view = container.ownerDocument.defaultView;
      const BlobCtor = view?.Blob ?? globalThis.Blob;
      const urlApi = view?.URL ?? globalThis.URL;
      if (!BlobCtor || !urlApi?.createObjectURL) {
        status.textContent = "Download is not available here. Select and copy the JSON from the read-only export snapshot.";
        return;
      }
      const url = urlApi.createObjectURL(new BlobCtor([saved.content], { type: saved.mediaType }));
      const link = document.createElement("a");
      link.href = url;
      link.download = saved.filename;
      link.rel = "noopener";
      document.body?.append(link);
      link.click();
      link.remove();
      urlApi.revokeObjectURL(url);
      status.textContent = `Download prepared: ${saved.filename}`;
    } catch {
      if (live()) status.textContent = "Could not start the download. Select and copy the JSON from the read-only export snapshot.";
    }
  }

  async function copyExport(saved: ExportState): Promise<void> {
    try {
      const view = container.ownerDocument.defaultView;
      const clipboard = view?.navigator?.clipboard ?? globalThis.navigator?.clipboard;
      if (!clipboard?.writeText) throw new Error("Clipboard unavailable.");
      await clipboard.writeText(saved.content);
      if (live()) status.textContent = "Experiment export JSON copied.";
    } catch {
      if (live()) status.textContent = "Copy is not available here. Select the JSON in the read-only export snapshot to copy it.";
    }
  }

  const offResync = ctx.onResync(() => { if (live() && opened) void refreshAll(); });
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", cleanup);
    offResync();
    ++loadGeneration;
    ++detailGeneration;
    ++compareGeneration;
    refreshQueued = false;
    completionDrafts.clear();
    createScope.dispose();
    listScope.dispose();
    detailScope.dispose();
    exportScope.dispose();
    compareScope.dispose();
    rootScope.dispose();
    root.remove();
  };
  signal.addEventListener("abort", cleanup, { once: true });
  return cleanup;
}
