/** M6 contracts. The checklist describes a task, never a verdict about the learner. */
import { exactObject, isLearningPathId, isPlanId, isPlanRevision, isTimestamp } from "./practice.ts";
import { isNativeChatId, type SessionKind } from "./sessions.ts";

export const DIRECT_OPERATION = "practice.directEvidence";
export const DIRECT_SCHEMA_VERSION = 1;
export const MAX_DIRECT_ATTEMPTS = 20;
export const DIRECT_LIMITS = { account: 2000, observedErrors: 800, constraints: 800, attribution: 120, feedback: 800 } as const;
export const EXTERNAL_SOURCES = { human: "Human", environment: "Environment", audience: "Audience" } as const;
export type ExternalSource = keyof typeof EXTERNAL_SOURCES;

// Keep plan, unit, method, source and tutor text out of these prompts and steps.
export const DIRECT_TASKS = {
  direct: {
    label: "Direct practice",
    prompt: "Choose a real task outside this chat. Decide what result you can observe, try the task and check the outcome.",
    firstStep: "Chose an observable result",
  },
  constraint: {
    label: "Transfer · changed constraint",
    prompt: "Repeat a familiar job with one usual resource unavailable. Choose your own approach and compare the result with the original job.",
    firstStep: "Changed one resource or constraint",
  },
  audience: {
    label: "Transfer · new audience",
    prompt: "Help a newcomer do something you usually do yourself. Let them try unaided, then observe where they succeed or get stuck.",
    firstStep: "Chose a new audience and task",
  },
} as const;
export type TaskKind = keyof typeof DIRECT_TASKS;
export interface DirectTask {
  readonly kind: TaskKind;
  readonly prompt: string;
  readonly checklist: readonly { readonly label: string; readonly checked: boolean }[];
}
export function newTask(kind: TaskKind): DirectTask {
  const { prompt, firstStep } = DIRECT_TASKS[kind];
  const labels = [firstStep, "Tried the task outside chat", "Checked the outcome against my goal"];
  return { kind, prompt, checklist: labels.map((label) => ({ label, checked: false })) };
}
export interface ExternalFeedback {
  readonly provenance: ExternalSource;
  readonly attribution: string;
  readonly text: string;
}
export interface DirectEvidence {
  readonly account: string;
  readonly observedErrors: string;
  readonly constraints: string;
  readonly feedback: readonly ExternalFeedback[];
}
export interface TransferReview {
  readonly hint: string;
  readonly rubric: string;
  readonly debrief: string;
}
export function transferReview(kind: TaskKind, unitTitle: string): TransferReview | null {
  if (kind === "direct") return null;
  return {
    hint: `Revisit “${unitTitle}”. Which part of that approach could you apply here?`,
    rubric: "Compare your intended result with what happened. Identify a concrete observation, a mismatch and a way to check it again.",
    debrief: kind === "constraint"
      ? "What stopped working without the usual resource? What would you change on the next try?"
      : "Where did the newcomer need help? How would you change the handoff and test it again?",
  };
}
export interface DirectAttempt extends DirectEvidence {
  readonly id: string;
  readonly planRevision: number;
  readonly savedAt: string;
  readonly session: DirectSession | null;
  readonly origin: "learner_reported";
  readonly task: DirectTask;
  readonly review: TransferReview | null;
}
export interface DirectJournal {
  readonly schemaVersion: typeof DIRECT_SCHEMA_VERSION;
  readonly planId: string;
  readonly pathId: string;
  readonly nodeId: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly active: DirectTask | null;
  readonly attempts: readonly DirectAttempt[];
}
export interface DirectSession { readonly chatId: string; readonly sessionKind: SessionKind }
interface DirectWrite {
  readonly planId: string;
  readonly planRevision: number;
  readonly revision: number;
  readonly session: DirectSession | null;
  readonly task: DirectTask;
}
export type DirectRequest =
  | { readonly kind: "list"; readonly planId: string }
  | { readonly kind: "get"; readonly planId: string; readonly id: string }
  | (DirectWrite & { readonly kind: "checklist" })
  | (DirectWrite & { readonly kind: "submit"; readonly evidence: DirectEvidence });
export type DirectFailure = "invalid" | "limit" | "stale" | "provider_unavailable" | "not_found" | "corrupt" | "incompatible"
  | "unavailable" | "conflict" | "unlinked" | "session_missing" | "session_kind_changed" | "session_unavailable";
export interface DirectList {
  readonly status: "list";
  readonly revision: number;
  readonly active: DirectTask | null;
  readonly entries: readonly { readonly id: string; readonly kind: TaskKind; readonly savedAt: string }[];
}
export type DirectResult = DirectList | { readonly status: "attempt"; readonly attempt: DirectAttempt }
  | { readonly status: "saved" } | { readonly status: DirectFailure };
export const directStatusText: Record<DirectFailure, string> = {
  invalid: "Check the checklist, account, feedback sources and text limits.",
  limit: `This plan has reached its limit of ${MAX_DIRECT_ATTEMPTS} external attempts. Saved evidence remains readable.`,
  stale: "This path or unit no longer exists in Learning Path. Saved evidence remains readable.",
  provider_unavailable: "Learning Path is unavailable or unreadable. Restore it to save. Saved evidence remains readable.",
  not_found: "This plan or external attempt could not be found.",
  corrupt: "The saved plan or direct-practice record is invalid and has not been changed.",
  incompatible: "The saved plan or direct-practice record uses a newer schema and has not been changed.",
  unavailable: "Could not access direct practice. Reload to check the saved state.",
  conflict: "The plan or checklist changed. Reload and review the saved state before saving again.",
  unlinked: "Learning Path no longer links this session to the unit. Reopen the saved plan to continue.",
  session_missing: "The native session no longer exists. Reopen the saved plan to continue.",
  session_kind_changed: "The session type has changed. Check the link before continuing.",
  session_unavailable: "Could not check the current native session. Try again.",
};

function clean(value: unknown, max: number, required = true): value is string {
  return typeof value === "string" && value.length <= max && (!required || value.length > 0)
    && value === value.trim() && !/[\uD800-\uDFFF\u0000]/u.test(value);
}
function readTask(raw: unknown): DirectTask | null {
  const row = exactObject(raw, ["kind", "prompt", "checklist"]);
  if (!row || typeof row.kind !== "string" || !Object.hasOwn(DIRECT_TASKS, row.kind)) return null;
  const task = newTask(row.kind as TaskKind);
  if (row.prompt !== task.prompt || !Array.isArray(row.checklist) || row.checklist.length !== task.checklist.length) return null;
  const checklist = [];
  for (const [index, { label }] of task.checklist.entries()) {
    const item = exactObject(row.checklist[index], ["label", "checked"]);
    if (item?.label !== label || typeof item.checked !== "boolean") return null;
    checklist.push({ label, checked: item.checked });
  }
  return { ...task, checklist };
}
const EVIDENCE_KEYS = ["account", "observedErrors", "constraints", "feedback"];
function readEvidence(raw: unknown): DirectEvidence | null {
  const row = exactObject(raw, EVIDENCE_KEYS);
  if (!row || !clean(row.account, DIRECT_LIMITS.account) || !clean(row.observedErrors, DIRECT_LIMITS.observedErrors, false)
    || !clean(row.constraints, DIRECT_LIMITS.constraints, false) || !Array.isArray(row.feedback)
    || row.feedback.length > Object.keys(EXTERNAL_SOURCES).length) return null;
  const feedback: ExternalFeedback[] = [];
  for (const rawItem of row.feedback) {
    const item = exactObject(rawItem, ["provenance", "attribution", "text"]);
    const provenance = item?.provenance;
    if (!item || (provenance !== "human" && provenance !== "environment" && provenance !== "audience")
      || feedback.some((entry) => entry.provenance === provenance)
      || !clean(item.attribution, DIRECT_LIMITS.attribution) || !clean(item.text, DIRECT_LIMITS.feedback)) return null;
    feedback.push({ provenance, attribution: item.attribution, text: item.text });
  }
  return { account: row.account, observedErrors: row.observedErrors, constraints: row.constraints, feedback };
}
function readSession(raw: unknown): DirectSession | null {
  const row = exactObject(raw, ["chatId", "sessionKind"]);
  return row && isNativeChatId(row.chatId) && (row.sessionKind === "teaching" || row.sessionKind === "practice")
    ? { chatId: row.chatId, sessionKind: row.sessionKind } : null;
}
export function readDirectRequest(input: unknown): DirectRequest | null {
  if (!input || typeof input !== "object" || !("kind" in input) || !("planId" in input) || !isPlanId(input.planId)) return null;
  const { kind, planId } = input;
  if (kind === "list") return exactObject(input, ["kind", "planId"]) ? { kind, planId } : null;
  if (kind === "get") {
    const id = exactObject(input, ["kind", "planId", "id"])?.id;
    return isPlanId(id) ? { kind, planId, id } : null;
  }
  if (kind !== "checklist" && kind !== "submit") return null;
  const keys = ["kind", "planId", "planRevision", "revision", "session", "task"];
  const row = exactObject(input, kind === "submit" ? [...keys, "evidence"] : keys);
  if (!row || !isPlanRevision(row.planRevision) || (row.revision !== 0 && !isPlanRevision(row.revision))) return null;
  const task = readTask(row.task);
  const session = readSession(row.session);
  if (!task || (!session && row.session !== null)) return null;
  const base = { planId, planRevision: row.planRevision, revision: row.revision, session, task } as const;
  if (kind === "checklist") return { kind, ...base };
  const evidence = readEvidence(row.evidence);
  return evidence && task.checklist.every(({ checked }) => checked) ? { kind, ...base, evidence } : null;
}

function readAttempt(raw: unknown): DirectAttempt | null {
  const row = exactObject(raw, ["id", "planRevision", "savedAt", "session", "origin", "task", "review", ...EVIDENCE_KEYS]);
  if (!row) return null;
  const { id, planRevision, savedAt, session: rawSession, origin, task: rawTask, review: rawReview, ...fields } = row;
  const task = readTask(rawTask);
  const evidence = readEvidence(fields);
  const session = readSession(rawSession);
  if (!isPlanId(id) || !isPlanRevision(planRevision) || !isTimestamp(savedAt) || origin !== "learner_reported"
    || (!session && rawSession !== null) || !task || !task.checklist.every(({ checked }) => checked) || !evidence) return null;
  const base = { id, planRevision, savedAt, session, origin, task, ...evidence } as const;
  if (task.kind === "direct") return rawReview === null ? { ...base, review: null } : null;
  const review = exactObject(rawReview, ["hint", "rubric", "debrief"]);
  if (!review || !clean(review.hint, 400) || !clean(review.rubric, 400) || !clean(review.debrief, 400)) return null;
  return { ...base, review: { hint: review.hint, rubric: review.rubric, debrief: review.debrief } };
}
export function readDirectJournal(raw: unknown, planId: string): DirectJournal | null {
  const row = exactObject(raw, ["schemaVersion", "planId", "pathId", "nodeId", "revision", "updatedAt", "active", "attempts"]);
  if (!row || row.schemaVersion !== DIRECT_SCHEMA_VERSION || !isPlanId(planId) || row.planId !== planId
    || !isLearningPathId(row.pathId) || !isLearningPathId(row.nodeId) || !isPlanRevision(row.revision)
    || !isTimestamp(row.updatedAt) || !Array.isArray(row.attempts) || row.attempts.length > MAX_DIRECT_ATTEMPTS) return null;
  const active = readTask(row.active);
  if ((!active && row.active !== null) || (!active && !row.attempts.length) || row.attempts.length + Number(!!active) > row.revision) return null;
  const attempts: DirectAttempt[] = [];
  let latest = row.updatedAt;
  for (const value of row.attempts) {
    const attempt = readAttempt(value);
    if (!attempt || attempt.savedAt > latest || attempts.some(({ id }) => id === attempt.id)) return null;
    attempts.push(attempt);
    latest = attempt.savedAt;
  }
  return { schemaVersion: DIRECT_SCHEMA_VERSION, planId, pathId: row.pathId, nodeId: row.nodeId,
    revision: row.revision, updatedAt: row.updatedAt, active, attempts };
}
