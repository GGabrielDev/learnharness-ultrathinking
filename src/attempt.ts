import { exactObject, isLearningPathId, isPlanId, isPlanRevision, isTimestamp } from "./practice.ts";

export const ATTEMPT_OPERATION = "practice.attempts";
export const ATTEMPT_SCHEMA_VERSION = 1;
export const MAX_ATTEMPTS_PER_PLAN = 100;
export const ATTEMPT_LIMITS = { items: 3, prompt: 600, answer: 2000, evidence: 1000, feedback: 600 } as const;
export const PRACTICE_FORMATS = {
  free_recall: "Free recall",
  self_explanation: "Self-explanation",
  compare_contrast: "Compare and contrast",
  transfer: "Unlabelled transfer",
} as const;
export type PracticeFormat = keyof typeof PRACTICE_FORMATS;
export interface SourceAnchor {
  readonly reference: string;
  readonly chapter?: string;
  readonly section?: string;
  readonly pages?: string;
}
interface AttemptBase {
  readonly schemaVersion: typeof ATTEMPT_SCHEMA_VERSION;
  readonly id: string;
  readonly planId: string;
  readonly planRevision: number;
  readonly pathId: string;
  readonly nodeId: string;
  readonly sourceAnchor: SourceAnchor;
  readonly format: PracticeFormat;
  readonly prompts: readonly string[];
  readonly createdAt: string;
}
export type PracticeAttempt = AttemptBase & (
  | { readonly state: "pending" }
  | { readonly state: "submitted"; readonly answers: readonly string[]; readonly evidence: string;
    readonly feedback: string; readonly submittedAt: string }
);
export type AttemptFailure = "invalid" | "stale" | "conflict" | "provider_unavailable" | "limit"
  | "not_found" | "corrupt" | "incompatible" | "unavailable";
export type AttemptSummary = Pick<PracticeAttempt, "id" | "format" | "state" | "createdAt">;
export type AttemptListEntry = { status: "attempt"; summary: AttemptSummary }
  | { status: "corrupt" | "incompatible" | "unavailable"; id: string };
export type AttemptResult = { status: "attempt"; attempt: PracticeAttempt }
  | { status: "list"; entries: readonly AttemptListEntry[] } | { status: AttemptFailure };
export type AttemptRequest = { kind: "list"; planId: string }
  | { kind: "get"; planId: string; id: string }
  | { kind: "generate"; planId: string; revision: number; format: PracticeFormat; count: number }
  | { kind: "submit"; planId: string; id: string; answers: readonly string[]; evidence: string };

export const attemptStatusText: Record<AttemptFailure, string> = {
  invalid: "Enter a response to every prompt and a short evidence note.",
  stale: "This unit no longer exists in Learning Path. Saved attempts are still available.",
  conflict: "The plan changed or this attempt was already submitted. Reopen it to continue.",
  provider_unavailable: "Learning Path is unavailable. You can still open or finish a saved attempt.",
  limit: `This plan already has ${MAX_ATTEMPTS_PER_PLAN} saved attempts; no new attempt was created.`,
  not_found: "The practice plan or attempt was not found.",
  corrupt: "The saved record is invalid and has not been changed.",
  incompatible: "The saved record is from a newer version and has not been changed.",
  unavailable: "Ultrathinking could not access its practice attempts. Try again.",
};

function isFormat(value: unknown): value is PracticeFormat {
  return typeof value === "string" && Object.hasOwn(PRACTICE_FORMATS, value);
}
function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max && value.trim().length > 0 ? value.trim() : null;
}
function texts(value: unknown, max: number, canonical = false): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > ATTEMPT_LIMITS.items) return null;
  const entries: string[] = [];
  for (const item of value) {
    const cleaned = text(item, max);
    if (!cleaned || (canonical && cleaned !== item)) return null;
    entries.push(cleaned);
  }
  return entries;
}
function readAnchor(value: unknown): SourceAnchor | null {
  if (typeof value !== "object" || !value || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Object.keys(record).every((key) => ["reference", "chapter", "section", "pages"].includes(key))) return null;
  const reference = text(record.reference, 200);
  if (!reference || reference !== record.reference) return null;
  const out: { reference: string; chapter?: string; section?: string; pages?: string } = { reference };
  for (const key of ["chapter", "section", "pages"] as const) {
    if (!Object.hasOwn(record, key)) continue;
    const value = text(record[key], 160);
    if (!value || value !== record[key]) return null;
    out[key] = value;
  }
  return out;
}

export function readAttemptRequest(input: unknown): AttemptRequest | null {
  if (!input || typeof input !== "object" || !("kind" in input)) return null;
  switch (input.kind) {
    case "list": {
      const data = exactObject(input, ["kind", "planId"]);
      return isPlanId(data?.planId) ? { kind: "list", planId: data.planId } : null;
    }
    case "get": {
      const data = exactObject(input, ["kind", "planId", "id"]);
      return isPlanId(data?.planId) && isPlanId(data?.id) ? { kind: "get", planId: data.planId, id: data.id } : null;
    }
    case "generate": {
      const data = exactObject(input, ["kind", "planId", "revision", "format", "count"]);
      if (!isPlanId(data?.planId) || !isPlanRevision(data.revision) || !isFormat(data.format)
        || typeof data.count !== "number" || !Number.isInteger(data.count) || data.count < 1 || data.count > ATTEMPT_LIMITS.items) return null;
      return { kind: "generate", planId: data.planId, revision: data.revision, format: data.format, count: data.count };
    }
    case "submit": {
      const data = exactObject(input, ["kind", "planId", "id", "answers", "evidence"]);
      const answers = texts(data?.answers, ATTEMPT_LIMITS.answer);
      const evidence = text(data?.evidence, ATTEMPT_LIMITS.evidence);
      return isPlanId(data?.planId) && isPlanId(data.id) && answers && evidence
        ? { kind: "submit", planId: data.planId, id: data.id, answers, evidence } : null;
    }
    default: return null;
  }
}

const BASE_KEYS = ["schemaVersion", "id", "planId", "planRevision", "pathId", "nodeId", "sourceAnchor", "format", "prompts", "createdAt", "state"];
export function readAttemptRecord(raw: unknown, planId: string, id: string): PracticeAttempt | null {
  const pending = exactObject(raw, BASE_KEYS);
  const submitted = exactObject(raw, [...BASE_KEYS, "answers", "evidence", "feedback", "submittedAt"]);
  const record = pending ?? submitted;
  if (!record) return null;
  const { schemaVersion, planRevision, pathId, nodeId, format, createdAt } = record;
  const sourceAnchor = readAnchor(record.sourceAnchor);
  const prompts = texts(record.prompts, ATTEMPT_LIMITS.prompt, true);
  if (schemaVersion !== ATTEMPT_SCHEMA_VERSION || record.id !== id || record.planId !== planId
    || !isPlanRevision(planRevision) || !isLearningPathId(pathId) || !isLearningPathId(nodeId)
    || !sourceAnchor || !isFormat(format) || !prompts || !isTimestamp(createdAt)) return null;
  const base: AttemptBase = { schemaVersion, id, planId, planRevision, pathId, nodeId, sourceAnchor, format, prompts, createdAt };
  if (pending?.state === "pending") return { ...base, state: "pending" };
  if (submitted?.state !== "submitted") return null;
  const answers = texts(submitted.answers, ATTEMPT_LIMITS.answer, true);
  const evidence = text(submitted.evidence, ATTEMPT_LIMITS.evidence);
  const feedback = text(submitted.feedback, ATTEMPT_LIMITS.feedback);
  const { submittedAt } = submitted;
  if (answers?.length !== prompts.length || !evidence || evidence !== submitted.evidence || !feedback
    || feedback !== submitted.feedback || !isTimestamp(submittedAt) || submittedAt < createdAt) return null;
  return { ...base, state: "submitted", answers, evidence, feedback, submittedAt };
}
