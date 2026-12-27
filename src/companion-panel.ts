import type {
  PluginButtonProps, PluginCheckboxProps, PluginDisclosureProps, PluginFocusableWidgetHandle, PluginFrontendContext,
  PluginInputProps, PluginSelectProps, PluginSelection, PluginSidePanelContext, PluginTextareaProps,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import { createCaptureDrafts, type CaptureDraft, type CaptureDrafts } from "./capture-drafts.ts";
import { appendDictatedText, createFieldDictation, type FieldDictation } from "./field-dictation.ts";
import { createHostUi } from "./host-ui.ts";
import { attachKeyboardTraversal, captureFocus, restoreFocus } from "./keyboard.ts";
import { createDirectDrafts, mountDirectPractice, type DirectDrafts } from "./direct-practice-view.ts";
import { EXCERPT_INTENTS, EXCERPT_INTENT_LABELS, EXCERPT_LIMITS, EXCERPT_OPERATION, excerptStatusText, isExcerptToken } from "./excerpts.ts";
import type { ExcerptRecord, ExcerptRequest, ExcerptResult } from "./excerpts.ts";
import type { PlanHandoff } from "./plan-handoff.ts";
import { PRACTICE_VIEW, isPlanId, type PlanFields } from "./practice.ts";
import { planAvailabilityText, SESSION_PLAN_OPERATION, sessionCompanionStateText } from "./session-companion.ts";
import type { SessionPlanCandidate, SessionPlansResult } from "./session-companion.ts";
import { isNativeChatId, type SessionKind } from "./sessions.ts";

export const COMPANION_PANEL_ID = "practice-companion";
export const COMPANION_ACTION_ID = "open-practice-companion";
export const COMPANION_TOP_BAR_ID = "practice-companion-top-bar";
export const COMPANION_SELECTION_ACTION_ID = "save-tutor-excerpt";

const SESSION_KINDS = ["teaching", "practice"] as const;
const methodLabels: Record<PlanFields["method"], string> = {
  retrieval: "Retrieval", drill: "Drill", direct_practice: "Direct practice", other: "Other",
};
const attemptLabels: Record<PlanFields["attemptStatus"], string> = {
  not_started: "Not started", in_progress: "In progress", completed: "Completed",
};

function bounded(value: string, limit: number): string {
  if (value.length <= limit) return value;
  const end = limit - 1;
  const split = (value.charCodeAt(end) & 0xfc00) === 0xdc00;
  return `${value.slice(0, end - Number(split))}…`;
}

export function selectionDisabledReason(selection: PluginSelection): string | null {
  if (selection.text.trim().length === 0) return "No tutor text selected";
  if (selection.text.length > EXCERPT_LIMITS.text) return `Selection is too long (${EXCERPT_LIMITS.text.toLocaleString()} characters max)`;
  if (selection.kind !== "teaching" && selection.kind !== "practice") return "Not available in this session";
  if (!isNativeChatId(selection.sessionId)) return "Session identity is unavailable";
  if (selection.source?.kind !== "message" || !isExcerptToken(selection.source.messageId, EXCERPT_LIMITS.messageId)) {
    return "Selection source is unavailable";
  }
  const { start, end, prefix, suffix } = selection.selector;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return "Selection location is unavailable";
  if (prefix.length > EXCERPT_LIMITS.selectorContext || suffix.length > EXCERPT_LIMITS.selectorContext) return "Selection context is too long";
  return null;
}

export function registerCompanionFrontend(ctx: PluginFrontendContext, handoff: PlanHandoff): () => void {
  const drafts = createCaptureDrafts();
  const directDrafts = createDirectDrafts();
  const panel = ctx.registerSidePanel({
    id: COMPANION_PANEL_ID,
    title: "Ultrathinking",
    mount(container, context) {
      return mountCompanionPanel(ctx, container, context, handoff, drafts, directDrafts);
    },
  });
  const unregisterAction = ctx.registerAction({
    id: COMPANION_ACTION_ID,
    name: "Open Ultrathinking companion",
    shortcut: { scope: { sessions: [...SESSION_KINDS] }, defaultBinding: "alt+shift+u" },
    run(context) {
      if (context.surface !== "session") return;
      if (context.kind !== "teaching" && context.kind !== "practice") return;
      panel.open(context.surfaceTarget);
    },
  });
  const unplaceAction = ctx.placeAction({
    id: COMPANION_TOP_BAR_ID,
    actionId: COMPANION_ACTION_ID,
    location: "top-bar",
    sessions: [...SESSION_KINDS],
    iconOnly: true,
  });
  const unregisterSelection = ctx.registerSelectionAction({
    id: COMPANION_SELECTION_ACTION_ID,
    name: "Save tutor excerpt",
    ariaLabel: "Save selected tutor text to Ultrathinking",
    visible: (selection) => selection.text.trim().length > 0 && (selection.kind === "teaching" || selection.kind === "practice"),
    disabledLabel: (selection) => selectionDisabledReason(selection),
    run(selection) {
      if (selection.signal.aborted || ctx.signal.aborted) return;
      if (selectionDisabledReason(selection) !== null) return;
      const { draft, created } = drafts.open({
        sessionId: selection.sessionId,
        sessionKind: selection.kind,
        source: { kind: "message", messageId: selection.source.messageId },
        selector: {
          start: selection.selector.start, end: selection.selector.end,
          prefix: selection.selector.prefix, suffix: selection.selector.suffix,
        },
        text: selection.text,
      });
      try {
        panel.open(selection.surfaceTarget);
      } catch (error) {
        if (created) drafts.discard(draft.sessionId, draft.key);
        throw error;
      }
    },
  });
  return () => {
    unregisterSelection();
    unplaceAction();
    unregisterAction();
    panel.dispose();
    drafts.clear();
    directDrafts.clear();
  };
}

function mountCompanionPanel(
  ctx: PluginFrontendContext,
  container: HTMLElement,
  context: PluginSidePanelContext,
  handoff: PlanHandoff,
  drafts: CaptureDrafts,
  directDrafts: DirectDrafts,
): () => void {
  const signal = context.signal;
  if (signal.aborted) return () => {};
  const document = container.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  let disposed = false;
  const root = el("section");
  root.className = "ultrathinking-browser ultrathinking-panel";
  root.setAttribute("aria-label", "Ultrathinking companion");
  container.append(root);
  const rootScope = createHostUi(ctx.ui, signal);
  let offResync: (() => void) | undefined;
  let offEvents: (() => void) | undefined;
  let offDrafts: (() => void) | undefined;
  let cleanupSections: (() => void) | undefined;
  let dictation: FieldDictation | undefined;
  const detachKeyboard = attachKeyboardTraversal(root);
  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener("abort", cleanup);
    offResync?.();
    offEvents?.();
    offDrafts?.();
    cleanupSections?.();
    detachKeyboard();
    dictation?.dispose();
    dictation = undefined;
    rootScope.dispose();
    root.remove();
  };
  signal.addEventListener("abort", cleanup, { once: true });
  const live = () => !disposed && !signal.aborted && !ctx.signal.aborted;

  root.append(el("h2", "Ultrathinking companion"));
  if (context.surface !== "session") {
    const message = context.surface === "draft"
      ? "This new session is not saved yet. Once a turn is saved, reopen the companion to see linked practice plans. Saved plans remain in Ultrathinking."
      : "Open a saved teaching or practice session to use the in-session companion. Saved practice plans remain available in Ultrathinking.";
    root.append(el("p", message));
    if (context.surface !== "draft") {
      const actions = el("div");
      actions.className = "ultrathinking-panel-actions";
      root.append(actions);
      rootScope.button(actions, {
        label: "Open saved practice plans", variant: "outline",
        onClick: () => { if (live()) ctx.app.openView(PRACTICE_VIEW); },
      });
    }
    return cleanup;
  }
  if (!isNativeChatId(context.sessionId) || (context.kind !== "teaching" && context.kind !== "practice")) {
    root.append(el("p", "This session's identity could not be read, so linked practice plans are unavailable."));
    return cleanup;
  }
  const sessionId = context.sessionId;
  const sessionKind: SessionKind = context.kind;

  root.append(el("p", "See the saved practice plan linked to this session and explicitly capture selected tutor text. Nothing is sent to a model or written to the chat or Learning Path."));
  const status = el("p");
  status.setAttribute("role", "status");
  const planHost = el("section");
  planHost.setAttribute("aria-label", "Linked practice plan");
  const directHost = el("div");
  let directPlanId: string | null = null;
  let disposeDirect: (() => void) | undefined;
  const captureHost = el("section");
  captureHost.setAttribute("aria-label", "Selected tutor text");
  const excerptsHost = el("section");
  excerptsHost.setAttribute("aria-label", "Saved tutor excerpts");
  root.append(status, planHost, directHost, captureHost, excerptsHost);
  dictation = createFieldDictation(ctx, { root, signal });
  if (dictation.available) {
    const dictateHost = el("div");
    dictateHost.className = "ultrathinking-panel-dictation ultrathinking-dictation";
    root.insertBefore(dictateHost, status);
    dictation.mount(dictateHost);
  }

  let resolution: SessionPlansResult | null = null;
  let excerptsResult: ExcerptResult | null = null;
  let loadFailed = false;
  let generation = 0;
  let selectedPlanId: string | null = null;
  let excerptsExpanded = true;
  let lastCaptureKey = "";
  const saving = new Set<string>();
  const saveHandles = new Map<string, PluginWidgetHandle<PluginButtonProps>>();
  const formUpdaters = new Map<string, () => void>();
  let planScope = createHostUi(ctx.ui, signal);
  let planContextScope = createHostUi(ctx.ui, signal);
  let planContextHost: HTMLElement | null = null;
  let captureScope = createHostUi(ctx.ui, signal);
  let excerptsScope = createHostUi(ctx.ui, signal);

  const readableCandidates = (): SessionPlanCandidate[] =>
    resolution?.status === "resolved" ? resolution.candidates.filter((candidate) => candidate.plan !== null) : [];
  const linkableCandidates = (): SessionPlanCandidate[] =>
    readableCandidates().filter((candidate) => candidate.availability === "verified" || candidate.availability === "unverified");

  function anchorText(anchor: NonNullable<SessionPlanCandidate["sourceAnchor"]>): string {
    return [anchor.reference, anchor.chapter && `Chapter ${bounded(anchor.chapter, 160)}`,
      anchor.section && `Section ${bounded(anchor.section, 160)}`, anchor.pages && `Pages ${bounded(anchor.pages, 160)}`]
      .filter(Boolean).join(" · ");
  }

  function reconcileSelection(): void {
    const readable = readableCandidates();
    if (selectedPlanId === null || !readable.some((candidate) => candidate.planId === selectedPlanId)) {
      selectedPlanId = readable.length === 1 ? readable[0]!.planId : null;
    }
  }

  // Keep the editor mounted across invalidation of the same plan; it owns its
  // disclosure lifetime and reloads its own records on resync.
  function syncDirectPractice(): void {
    if (directPlanId === selectedPlanId) return;
    disposeDirect?.();
    directPlanId = selectedPlanId;
    disposeDirect = directPlanId ? mountDirectPractice(ctx, directHost, {
      planId: directPlanId, drafts: directDrafts, signal, session: { chatId: sessionId, sessionKind }, dictation,
    }) : undefined;
  }

  function renderPlanContext(): void {
    if (!live()) return;
    syncDirectPractice();
    planContextScope.dispose();
    planContextScope = createHostUi(ctx.ui, signal);
    if (!planContextHost) return;
    planContextHost.replaceChildren();
    const candidate = resolution?.status === "resolved"
      ? resolution.candidates.find((item) => item.planId === selectedPlanId && item.plan !== null) : undefined;
    const plan = candidate?.plan;
    if (!candidate || !plan) return;
    const badgeHost = el("div");
    planContextHost.append(badgeHost);
    planContextScope.badge(badgeHost, { text: planAvailabilityText[candidate.availability] });
    planContextHost.append(el("p", `Objective: ${plan.objective}`));
    planContextHost.append(el("p", `Practice method: ${methodLabels[plan.method]} · Attempt status: ${attemptLabels[plan.attemptStatus]}`));
    planContextHost.append(el("p", `Unit: ${plan.unitTitle}`));
    if (candidate.sourceAnchor) {
      planContextHost.append(el("p", `Source anchor: ${anchorText(candidate.sourceAnchor)}`));
    } else {
      let reason = "the unit could not be verified";
      if (candidate.unitState === "stale") reason = "the unit is no longer in Learning Path";
      if (candidate.unitState === "provider_unavailable") reason = "Learning Path is unavailable";
      planContextHost.append(el("p", `Source anchor unavailable: ${reason}.`));
    }
    planContextHost.append(el("p", plan.evidence.trim() ? `Evidence requirements: ${plan.evidence}` : "Evidence requirements: None recorded."));
    const actions = el("div");
    actions.className = "ultrathinking-panel-actions";
    planContextHost.append(actions);
    const planId = candidate.planId;
    planContextScope.button(actions, {
      label: "Open saved practice plan", variant: "outline",
      onClick() {
        if (!live() || !isPlanId(planId)) return;
        if (!handoff.arm(planId)) {
          status.textContent = "This saved plan identifier is invalid.";
          return;
        }
        try {
          ctx.app.openView(PRACTICE_VIEW);
        } catch (error) {
          handoff.clear();
          throw error;
        }
      },
    });
  }

  function renderPlan(): void {
    if (!live()) return;
    planScope.dispose();
    planContextScope.dispose();
    planScope = createHostUi(ctx.ui, signal);
    planContextScope = createHostUi(ctx.ui, signal);
    planContextHost = null;
    planHost.replaceChildren();
    planHost.append(el("h3", "Linked saved practice plan"));
    if (loadFailed && !resolution) {
      planHost.append(el("p", "Could not read linked saved practice plans. Reload or try again."));
      return;
    }
    if (!resolution) {
      planHost.append(el("p", "Loading linked practice plans…"));
      return;
    }
    if (resolution.status === "invalid") {
      planHost.append(el("p", "The session link request was invalid."));
      return;
    }
    planHost.append(el("p", sessionCompanionStateText[resolution.state]));
    const readable = readableCandidates();
    for (const candidate of resolution.candidates.filter((item) => item.plan === null)) {
      const row = el("p", `Saved plan ${candidate.planId}: ${planAvailabilityText[candidate.availability]}. It was not changed.`);
      row.className = "ultrathinking-warning";
      planHost.append(row);
    }
    if (resolution.truncated) {
      planHost.append(el("p", "Results are truncated; additional linked plans may exist."));
    }
    const issueTotal = resolution.issues.corrupt + resolution.issues.incompatible + resolution.issues.unavailable;
    if (issueTotal > 0) {
      planHost.append(el("p", `Some saved records could not be checked (${resolution.issues.corrupt} invalid, ${resolution.issues.incompatible} newer, ${resolution.issues.unavailable} unavailable) and were not changed.`));
    }
    if (!readable.length) return;
    if (readable.length > 1) {
      planHost.append(el("p", `Choose one of ${readable.length} linked saved plans to see its context.`));
      const selectHost = el("div");
      planHost.append(selectHost);
      const options = [
        { value: "", label: "Choose a linked saved practice plan" },
        ...readable.map((candidate) => ({
          value: candidate.planId,
          label: `${bounded(candidate.plan!.objective, 80)} — ${bounded(candidate.plan!.unitTitle, 80)} (${planAvailabilityText[candidate.availability]})`,
        })),
      ];
      const value = selectedPlanId && readable.some((candidate) => candidate.planId === selectedPlanId) ? selectedPlanId : "";
      let selectHandle!: PluginFocusableWidgetHandle<PluginSelectProps>;
      selectHandle = planScope.select(selectHost, {
        label: "Linked saved practice plan", value, options,
        onChange(next) {
          if (!live() || next === "") return;
          if (!readable.some((candidate) => candidate.planId === next)) return;
          selectedPlanId = next;
          selectHandle.update({ value: next });
          renderPlanContext();
        },
      });
    } else {
      selectedPlanId = readable[0]!.planId;
    }
    planContextHost = el("div");
    planHost.append(planContextHost);
    renderPlanContext();
  }

  function draftIssue(draft: CaptureDraft): string | null {
    if (saving.has(draft.key)) return "Saving tutor excerpt…";
    if (resolution === null) return "Wait for linked saved plans to load.";
    if (resolution.status !== "resolved") return "The session link request was invalid.";
    if (!draft.intent) return "Choose what you intend to do with this excerpt.";
    if (!draft.acknowledged) return "Confirm that this is AI/tutor text, not human feedback or verified performance evidence.";
    if (draft.label.length > EXCERPT_LIMITS.label) return `Keep the excerpt label within ${EXCERPT_LIMITS.label} characters.`;
    if (draft.note.length > EXCERPT_LIMITS.note) return `Keep your note within ${EXCERPT_LIMITS.note} characters.`;
    if (draft.planChoice === undefined) return "Choose a linked saved plan or no linked plan.";
    if (draft.planChoice !== null && !linkableCandidates().some((candidate) => candidate.planId === draft.planChoice)) {
      return "The chosen saved plan is no longer linked to this session. Choose another plan or no linked plan.";
    }
    return null;
  }

  async function saveDraft(draft: CaptureDraft): Promise<void> {
    if (!live() || saving.has(draft.key)) return;
    if (dictation?.available) {
      try { await dictation.finish(); } catch { return; }
      if (!live()) return;
    }
    const issue = draftIssue(draft);
    if (issue) { status.textContent = issue; return; }
    if (draft.planChoice === undefined || !draft.intent) return;
    saving.add(draft.key);
    formUpdaters.get(draft.key)?.();
    status.textContent = "Saving tutor excerpt…";
    const request: ExcerptRequest = {
      kind: "create", planId: draft.planChoice, sessionId, sessionKind,
      source: draft.source, selector: draft.selector, text: draft.text,
      intent: draft.intent, label: draft.label.trim(), note: draft.note.trim(),
    };
    try {
      const result = await ctx.call<ExcerptResult>(EXCERPT_OPERATION, request);
      saving.delete(draft.key);
      if (result.status === "excerpt") {
        drafts.discard(sessionId, draft.key);
        if (live()) {
          status.textContent = "Tutor excerpt saved.";
          void reload();
        }
        return;
      }
      if (live()) {
        status.textContent = excerptStatusText[result.status === "list" ? "unavailable" : result.status];
        formUpdaters.get(draft.key)?.();
      }
    } catch {
      saving.delete(draft.key);
      if (live()) {
        status.textContent = excerptStatusText.unavailable;
        formUpdaters.get(draft.key)?.();
      }
    }
  }

  function buildCaptureForm(draft: CaptureDraft): HTMLElement {
    const card = el("section");
    card.className = "ultrathinking-capture";
    card.setAttribute("aria-label", "Pending tutor excerpt");
    const badgeHost = el("div");
    card.append(badgeHost);
    captureScope.badge(badgeHost, { text: "Tutor text (AI)" });
    card.append(el("p", "Selected from a native tutor transcript. This is AI/tutor text, not human feedback and not verified performance evidence. Saving rechecks that this native session still exists with this type and records its session ID and type."));
    const preview = el("blockquote", bounded(draft.text, EXCERPT_LIMITS.text));
    preview.className = "ultrathinking-artifact-text";
    preview.setAttribute("aria-label", "Selected tutor text");
    card.append(preview);
    card.append(el("p", `Source: ${draft.sessionKind} session ${draft.sessionId} · message ${bounded(draft.source.messageId, EXCERPT_LIMITS.messageId)} · offsets ${draft.selector.start}–${draft.selector.end}`));

    let refreshSave = () => {};
    const planBox = el("div");
    card.append(planBox);
    if (resolution === null) {
      planBox.append(el("p", "Checking linked saved plans…"));
    } else if (resolution.status === "invalid") {
      planBox.append(el("p", "Linked saved plans could not be resolved; saving is unavailable."));
    } else {
      const linkable = linkableCandidates();
      if (linkable.length === 0) {
        if (draft.planChoice !== null) drafts.update(sessionId, draft.key, { planChoice: null });
        planBox.append(el("p", `No linked saved plan will be attached. This is an explicit session observation. ${sessionCompanionStateText[resolution.state]} Saving still rechecks the native session and records its ID and type.`));
      } else {
        planBox.append(el("p", "Linked saved plan"));
        const selectHost = el("div");
        planBox.append(selectHost);
        let value: string;
        if (draft.planChoice === undefined) {
          if (linkable.length === 1) {
            value = linkable[0]!.planId;
            drafts.update(sessionId, draft.key, { planChoice: value });
          } else value = "";
        } else if (draft.planChoice === null) value = "none";
        else if (linkable.some((candidate) => candidate.planId === draft.planChoice)) value = draft.planChoice;
        else {
          drafts.update(sessionId, draft.key, { planChoice: undefined });
          value = "";
        }
        const options = [
          { value: "", label: "Choose a linked saved plan or no linked plan" },
          ...linkable.map((candidate) => ({
            value: candidate.planId,
            label: `${bounded(candidate.plan!.objective, 60)} — ${bounded(candidate.plan!.unitTitle, 40)} (${planAvailabilityText[candidate.availability]})`,
          })),
          { value: "none", label: "No linked plan (save as session observation)" },
        ];
        let planSelect!: PluginFocusableWidgetHandle<PluginSelectProps>;
        planSelect = captureScope.select(selectHost, {
          label: "Linked saved plan for excerpt", value, options,
          onChange(next) {
            if (!live() || next === "") return;
            const choice = next === "none" ? null : next;
            if (choice !== null && !linkable.some((candidate) => candidate.planId === choice)) return;
            drafts.update(sessionId, draft.key, { planChoice: choice });
            planSelect.update({ value: next });
            refreshSave();
          },
        });
      }
    }

    const intentBox = el("div");
    intentBox.append(el("p", "Learner intent"));
    card.append(intentBox);
    const intentHost = el("div");
    intentBox.append(intentHost);
    let intentSelect!: PluginFocusableWidgetHandle<PluginSelectProps>;
    intentSelect = captureScope.select(intentHost, {
      label: "Learner intent", value: draft.intent ?? "",
      options: [
        { value: "", label: "Choose learner intent" },
        ...EXCERPT_INTENTS.map((intent) => ({ value: intent, label: EXCERPT_INTENT_LABELS[intent] })),
      ],
      onChange(next) {
        if (!live() || next === "") return;
        const intent = EXCERPT_INTENTS.find((option) => option === next);
        if (!intent) return;
        drafts.update(sessionId, draft.key, { intent });
        intentSelect.update({ value: next });
        refreshSave();
      },
    });

    card.append(el("p", `Excerpt label (optional, ${EXCERPT_LIMITS.label} characters max)`));
    const labelHost = el("div");
    card.append(labelHost);
    let labelInput!: PluginFocusableWidgetHandle<PluginInputProps>;
    labelInput = captureScope.input(labelHost, {
      label: "Excerpt label", value: draft.label, placeholder: "Short label",
      onChange(next) {
        if (!live()) return;
        drafts.update(sessionId, draft.key, { label: next });
        labelInput.update({ value: next });
        refreshSave();
      },
    });

    card.append(el("p", `What do you intend to do with this excerpt? (optional, ${EXCERPT_LIMITS.note} characters max)`));
    const noteHost = el("div");
    card.append(noteHost);
    let noteInput!: PluginFocusableWidgetHandle<PluginTextareaProps>;
    noteInput = captureScope.textarea(noteHost, {
      label: "Learner note", value: draft.note, rows: 3, placeholder: "What will you check or try?",
      onChange(next) {
        if (!live()) return;
        drafts.update(sessionId, draft.key, { note: next });
        noteInput.update({ value: next });
        refreshSave();
      },
    });
    dictation?.bind(noteHost, (transcript) => {
      if (!live()) return;
      const next = appendDictatedText(draft.note, transcript, EXCERPT_LIMITS.note);
      drafts.update(sessionId, draft.key, { note: next });
      noteInput.update({ value: next });
      refreshSave();
    });

    const ackHost = el("div");
    card.append(ackHost);
    let ackCheckbox!: PluginFocusableWidgetHandle<PluginCheckboxProps>;
    ackCheckbox = captureScope.checkbox(ackHost, {
      label: "I understand this is AI/tutor text, not human feedback or verified performance evidence.",
      checked: draft.acknowledged,
      onChange(next) {
        if (!live()) return;
        drafts.update(sessionId, draft.key, { acknowledged: next });
        ackCheckbox.update({ checked: next });
        refreshSave();
      },
    });

    const actions = el("div");
    actions.className = "ultrathinking-panel-actions";
    card.append(actions);
    const saveButton = captureScope.button(actions, {
      label: "Save tutor excerpt", disabled: draftIssue(draft) !== null,
      onClick: () => { if (!live()) return; void saveDraft(draft); },
    });
    captureScope.button(actions, {
      label: "Discard selected excerpt", variant: "outline",
      onClick() {
        if (!live()) return;
        drafts.discard(sessionId, draft.key);
        status.textContent = "Pending tutor excerpt discarded.";
      },
    });
    refreshSave = () => {
      if (!live()) return;
      saveButton.update({ disabled: draftIssue(draft) !== null });
    };
    saveHandles.set(draft.key, saveButton);
    formUpdaters.set(draft.key, refreshSave);
    return card;
  }

  function renderCapture(): void {
    if (!live()) return;
    const draftList = drafts.list(sessionId);
    let linkKey = "loading";
    if (resolution?.status === "invalid") linkKey = "invalid";
    if (resolution?.status === "resolved") {
      linkKey = `${resolution.state}:${linkableCandidates().map((candidate) => `${candidate.planId}:${candidate.availability}:${candidate.plan?.updatedAt ?? ""}`).join(",")}`;
    }
    const key = `${linkKey}|${draftList.map((draft) => draft.key).join(",")}`;
    if (key === lastCaptureKey) return;
    lastCaptureKey = key;
    const focus = captureFocus(captureHost);
    saveHandles.clear();
    formUpdaters.clear();
    captureScope.dispose();
    captureScope = createHostUi(ctx.ui, signal);
    captureHost.replaceChildren();
    captureHost.append(el("h3", "Selected tutor text"));
    captureHost.append(el("p", "Select tutor text in the transcript and choose Save tutor excerpt to capture it. Captures are explicit; no transcript is stored automatically."));
    for (const draft of draftList) captureHost.append(buildCaptureForm(draft));
    restoreFocus(captureHost, focus);
  }

  function renderExcerpts(): void {
    if (!live()) return;
    excerptsScope.dispose();
    excerptsScope = createHostUi(ctx.ui, signal);
    excerptsHost.replaceChildren();
    excerptsHost.append(el("h3", "Saved tutor excerpts"));
    if (loadFailed && !excerptsResult) {
      excerptsHost.append(el("p", "Could not read saved tutor excerpts."));
      return;
    }
    if (!excerptsResult) {
      excerptsHost.append(el("p", "Loading saved tutor excerpts…"));
      return;
    }
    if (excerptsResult.status !== "list") {
      excerptsHost.append(el("p", excerptStatusText[excerptsResult.status === "excerpt" ? "unavailable" : excerptsResult.status]));
      return;
    }
    const entries = excerptsResult.entries;
    if (!entries.length) {
      excerptsHost.append(el("p", "No saved tutor excerpts for this session."));
      return;
    }
    let disclosure!: PluginWidgetHandle<PluginDisclosureProps>;
    disclosure = excerptsScope.disclosure(excerptsHost, {
      label: `Saved tutor excerpts (${entries.length})`,
      expanded: excerptsExpanded,
      onChange(next) {
        if (!live()) return;
        excerptsExpanded = next;
        disclosure.update({ expanded: next });
      },
      content(body, childSignal) {
        const scope = createHostUi(ctx.ui, childSignal);
        const onAbort = () => scope.dispose();
        childSignal.addEventListener("abort", onAbort, { once: true });
        body.className = "ultrathinking-excerpt-list";
        for (const entry of entries) {
          if (entry.status !== "excerpt") {
            const row = el("p", `Saved tutor excerpt ${entry.id}: ${excerptStatusText[entry.status]}`);
            row.className = "ultrathinking-warning";
            body.append(row);
            continue;
          }
          body.append(buildExcerptEntry(entry.excerpt, scope));
        }
        return () => {
          childSignal.removeEventListener("abort", onAbort);
          scope.dispose();
          body.replaceChildren();
        };
      },
    });
  }

  function buildExcerptEntry(record: ExcerptRecord, scope: ReturnType<typeof createHostUi>): HTMLElement {
    const article = el("article");
    article.className = "ultrathinking-excerpt";
    article.setAttribute("aria-label", "Saved tutor excerpt");
    const badgeHost = el("div");
    article.append(badgeHost);
    scope.badge(badgeHost, { text: "Tutor text (AI) — not human feedback or verified evidence" });
    if (record.label) article.append(el("h4", bounded(record.label, EXCERPT_LIMITS.label)));
    article.append(el("p", `${EXCERPT_INTENT_LABELS[record.intent]} · Saved ${record.createdAt.slice(0, 19).replace("T", " ")} UTC`));
    let planText = "No linked plan (session observation).";
    if (record.planId) {
      const linkedPlan = resolution?.status === "resolved"
        ? resolution.candidates.find((candidate) => candidate.planId === record.planId) : undefined;
      planText = linkedPlan?.plan
        ? `Linked saved plan: ${bounded(linkedPlan.plan.objective, 80)} (${record.planId})`
        : `Linked saved plan: ${record.planId}`;
    }
    article.append(el("p", planText));
    const textHost = el("div");
    textHost.className = "ultrathinking-excerpt-text";
    article.append(textHost);
    scope.markdown(textHost, { text: bounded(record.text, EXCERPT_LIMITS.text) });
    if (record.note) article.append(el("p", `Learner note: ${bounded(record.note, EXCERPT_LIMITS.note)}`));
    const sourceHost = el("div");
    sourceHost.className = "ultrathinking-panel-actions";
    article.append(sourceHost);
    const anchor = el("span");
    sourceHost.append(anchor);
    scope.button(anchor, {
      label: "Source details", variant: "outline", size: "sm",
      onClick() {
        if (!live()) return;
        scope.popover(anchor, {
          title: "Tutor excerpt source",
          content(container) {
            container.className = "ultrathinking-source-details";
            const list = el("ul");
            for (const line of [
              "Provenance: tutor transcript text (AI-generated), captured explicitly by the learner. Not M5 AI critique, human feedback, or real-world verification.",
              `Session: ${record.sessionKind} · ${record.sessionId}`,
              `Source message: ${record.source.messageId}`,
              `Selector: UTF-16 ${record.selector.start}–${record.selector.end} · prefix "${bounded(record.selector.prefix, EXCERPT_LIMITS.selectorContext)}" · suffix "${bounded(record.selector.suffix, EXCERPT_LIMITS.selectorContext)}"`,
              `Intent: ${EXCERPT_INTENT_LABELS[record.intent]}`,
              `Saved record: ${record.id} · schema v${record.schemaVersion} · ${record.createdAt}`,
              record.planId ? `Plan link: ${record.planId}` : "Plan link: none (session observation)",
            ]) list.append(el("li", line));
            container.append(list);
            return () => container.replaceChildren();
          },
        });
      },
    });
    return article;
  }

  async function reload(): Promise<void> {
    if (!live()) return;
    const current = ++generation;
    try {
      const [plansResult, savedResult] = await Promise.all([
        ctx.call<SessionPlansResult>(SESSION_PLAN_OPERATION, { kind: "resolve", chatId: sessionId, sessionKind }),
        ctx.call<ExcerptResult>(EXCERPT_OPERATION, { kind: "list", sessionId }),
      ]);
      if (!live() || current !== generation) return;
      const recovered = loadFailed;
      resolution = plansResult;
      excerptsResult = savedResult;
      loadFailed = false;
      reconcileSelection();
      syncDirectPractice();
      if (recovered) status.textContent = "";
      const focus = captureFocus(root);
      renderPlan();
      renderCapture();
      renderExcerpts();
      restoreFocus(root, focus);
    } catch {
      if (!live() || current !== generation) return;
      loadFailed = true;
      status.textContent = "Could not reach the Ultrathinking backend. Try again.";
      const focus = captureFocus(root);
      renderPlan();
      renderCapture();
      renderExcerpts();
      restoreFocus(root, focus);
    }
  }

  offResync = ctx.onResync(() => { if (live()) void reload(); });
  offEvents = ctx.onAppEvent((event) => {
    if (!live() || !event || typeof event !== "object") return;
    if (event.type === "chats-changed") void reload();
  });
  offDrafts = drafts.subscribe((changed) => {
    if (changed === sessionId && live()) renderCapture();
  });
  renderPlan();
  renderCapture();
  renderExcerpts();
  void reload();

  cleanupSections = () => {
    disposeDirect?.();
    planScope.dispose();
    planContextScope.dispose();
    captureScope.dispose();
    excerptsScope.dispose();
    saveHandles.clear();
    formUpdaters.clear();
    saving.clear();
  };
  return cleanup;
}
