/** M7 contracts, validation, comparison and export for method experiments. */
import {
  PLAN_LIMITS, PLAN_METHODS, exactObject, isLearningPathId, isPlanId, isPlanRevision, isTimestamp,
} from "./practice.ts";
import type { PlanFields } from "./practice.ts";

export const EXPERIMENT_OPERATION = "practice.experiments";
// Schema 3 adds independent performance-evidence observations to completed attempts.
// Schema 1 and 2 journals remain readable/exportable and are upgraded only on the next explicit write.
export const EXPERIMENT_SCHEMA_VERSION = 3;
export const PREVIOUS_EXPERIMENT_SCHEMA_VERSION = 2;
export const LEGACY_EXPERIMENT_SCHEMA_VERSION = 1;
export type StoredExperimentSchemaVersion =
  typeof EXPERIMENT_SCHEMA_VERSION | typeof PREVIOUS_EXPERIMENT_SCHEMA_VERSION | typeof LEGACY_EXPERIMENT_SCHEMA_VERSION;
export const CONFIDENCE_STOPS = [0, 30, 50, 70, 90, 100] as const;
export const EXPERIMENT_PHASES = { before: "Before intervention", after: "After intervention" } as const;
export const FEEDBACK_PROVENANCE_LABELS = { ai: "AI", human: "Human", environment: "Environment", audience: "Audience" } as const;
export const INDEPENDENT_EVIDENCE_SOURCE_LABELS = { human: "Human", environment: "Environment", audience: "Audience" } as const;
export const EXPERIMENT_METHOD_LABELS: Record<PlanFields["method"], string> = {
  retrieval: "Retrieval", drill: "Drill", direct_practice: "Direct practice", other: "Other",
};
export const MAX_EXPERIMENTS_PER_PLAN = 8;
export const MAX_ATTEMPTS_PER_EXPERIMENT = 20;
export const MAX_ATTEMPTS_PER_PLAN = 40;
export const EXPERIMENT_LIMITS = {
  question: 300, evidence: 1200, reflection: 1000,
  errorCategory: 80, errorCategories: 6, attribution: 120, feedback: 800,
  independentAttribution: 120, independentObservation: 1200,
} as const;
export const EXPERIMENT_COMPARE_SCAN_LIMIT = 24;
export const EXPERIMENT_COMPARE_UNIT_LIMIT = 32;
export const EXPERIMENT_COMPARE_CATEGORY_LIMIT = 40;
export const EXPERIMENT_COMPARE_EVIDENCE_LIMIT = 24;
export const EXPERIMENT_EXPORT_FORMAT = "ultrathinking.experiment-export";
export const EXPERIMENT_EXPORT_VERSION = 3;
export const MAX_EXPERIMENT_EXPORT_BYTES = 1024 * 1024;

export type ConfidenceStop = (typeof CONFIDENCE_STOPS)[number];
export type ExperimentPhase = keyof typeof EXPERIMENT_PHASES;
export type FeedbackProvenance = keyof typeof FEEDBACK_PROVENANCE_LABELS;
export type IndependentEvidenceSource = keyof typeof INDEPENDENT_EVIDENCE_SOURCE_LABELS;
export type ExperimentMethod = PlanFields["method"];
export interface ExperimentFeedback {
  readonly provenance: FeedbackProvenance;
  readonly attribution: string;
  readonly text: string;
}
export interface ExperimentIndependentEvidence {
  readonly provenance: IndependentEvidenceSource;
  readonly attribution: string;
  readonly observation: string;
}
export interface ExperimentTaskContext {
  readonly objective: string;
  readonly evidenceRequirements: string;
}
interface AttemptBase {
  readonly id: string;
  readonly phase: ExperimentPhase;
  readonly method: ExperimentMethod;
  readonly confidenceBefore: ConfidenceStop;
  readonly startedAt: string;
  readonly planRevision: number;
  readonly taskContext: ExperimentTaskContext | null;
}
export interface PendingExperimentAttempt extends AttemptBase {
  readonly status: "pending";
}
export interface CompletedExperimentAttempt extends AttemptBase {
  readonly status: "completed";
  readonly completedAt: string;
  readonly performanceEvidence: string;
  readonly errorCategories: readonly string[];
  readonly independentEvidence: ExperimentIndependentEvidence | null;
  readonly feedback: readonly ExperimentFeedback[];
  readonly reflection: string;
}
export type ExperimentAttempt = PendingExperimentAttempt | CompletedExperimentAttempt;
export interface Experiment {
  readonly id: string;
  readonly question: string;
  readonly createdAt: string;
  readonly attempts: readonly ExperimentAttempt[];
}
export interface ExperimentJournal {
  readonly schemaVersion: typeof EXPERIMENT_SCHEMA_VERSION;
  readonly planId: string;
  readonly pathId: string;
  readonly nodeId: string;
  readonly unitTitle: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly experiments: readonly Experiment[];
}
export interface ExperimentSummary {
  readonly id: string;
  readonly question: string;
  readonly createdAt: string;
  readonly attempts: number;
  readonly completed: number;
  readonly pending: number;
  readonly before: number;
  readonly after: number;
}
export interface ExperimentUnitFilter {
  readonly pathId: string;
  readonly nodeId: string;
}
export interface ExperimentFilters {
  readonly method: ExperimentMethod | null;
  readonly provenance: FeedbackProvenance | null;
  readonly unit: ExperimentUnitFilter | null;
}
export const EMPTY_EXPERIMENT_FILTERS: ExperimentFilters = { method: null, provenance: null, unit: null };
export interface ExperimentConfidencePhase {
  readonly counts: readonly { readonly value: ConfidenceStop; readonly attempts: number }[];
  readonly latest: { readonly value: ConfidenceStop; readonly startedAt: string } | null;
}
export interface ExperimentIndependentEvidenceCount {
  readonly recorded: number;
  readonly notRecorded: number;
}
export interface ExperimentIndependentEvidenceItem {
  readonly attemptId: string;
  readonly experimentId: string;
  readonly phase: ExperimentPhase;
  readonly method: ExperimentMethod;
  readonly confidenceBefore: ConfidenceStop;
  readonly provenance: IndependentEvidenceSource;
  readonly attribution: string;
  readonly observation: string;
  readonly startedAt: string;
}
export interface ExperimentIndependentEvidenceComparison {
  readonly before: ExperimentIndependentEvidenceCount;
  readonly after: ExperimentIndependentEvidenceCount;
  readonly items: readonly ExperimentIndependentEvidenceItem[];
  readonly itemsTruncated: boolean;
}
export interface ExperimentComparison {
  readonly experimentCount: number;
  readonly attemptCount: number;
  readonly phases: { readonly before: number; readonly after: number };
  readonly errorCategories: readonly { readonly category: string; readonly before: number; readonly after: number }[];
  readonly confidence: { readonly before: ExperimentConfidencePhase; readonly after: ExperimentConfidencePhase };
  readonly feedback: { readonly attemptsWithFeedback: number; readonly counts: Readonly<Record<FeedbackProvenance, number>> };
  readonly independentEvidence: ExperimentIndependentEvidenceComparison;
}
export interface ExperimentUnitFacet extends ExperimentUnitFilter {
  readonly unitTitle: string;
  readonly attemptCount: number;
}
export interface ExperimentFacets {
  readonly units: readonly ExperimentUnitFacet[];
  readonly methods: readonly { readonly method: ExperimentMethod; readonly attemptCount: number }[];
  readonly provenances: readonly { readonly provenance: FeedbackProvenance; readonly attemptCount: number }[];
}
export interface ExperimentComparisonIssues {
  readonly corrupt: number;
  readonly incompatible: number;
  readonly unavailable: number;
  readonly stale: number;
}
export interface ExperimentRecordSource {
  readonly planId: string;
  readonly pathId: string;
  readonly nodeId: string;
  readonly unitTitle: string;
  readonly experiment: Experiment;
}
export interface ExperimentExport {
  readonly format: typeof EXPERIMENT_EXPORT_FORMAT;
  readonly formatVersion: typeof EXPERIMENT_EXPORT_VERSION;
  readonly source: {
    readonly plugin: "learnharness-ultrathinking";
    readonly recordSchemaVersion: typeof EXPERIMENT_SCHEMA_VERSION;
    readonly planId: string;
    readonly pathId: string;
    readonly nodeId: string;
    readonly unitTitle: string;
  };
  readonly experiment: Experiment;
  readonly comparison: ExperimentComparison;
}
export type ExperimentRequest =
  | { readonly kind: "list"; readonly planId: string }
  | { readonly kind: "get"; readonly planId: string; readonly experimentId: string }
  | { readonly kind: "export"; readonly planId: string; readonly experimentId: string }
  | { readonly kind: "compare"; readonly filters: ExperimentFilters }
  | {
    readonly kind: "create"; readonly planId: string; readonly planRevision: number; readonly revision: number;
    readonly question: string;
  }
  | {
    readonly kind: "begin"; readonly planId: string; readonly planRevision: number; readonly revision: number;
    readonly experimentId: string; readonly phase: ExperimentPhase; readonly method: ExperimentMethod;
    readonly confidence: ConfidenceStop;
  }
  | {
    readonly kind: "complete"; readonly planId: string; readonly planRevision: number; readonly revision: number;
    readonly experimentId: string; readonly attemptId: string; readonly performanceEvidence: string;
    readonly errorCategories: readonly string[]; readonly independentEvidence: ExperimentIndependentEvidence | null;
    readonly feedback: readonly ExperimentFeedback[]; readonly reflection: string;
  }
  | {
    readonly kind: "discard"; readonly planId: string; readonly planRevision: number; readonly revision: number;
    readonly experimentId: string; readonly attemptId: string;
  };
export type ExperimentJournalRequest = Extract<ExperimentRequest, { readonly kind: "list" | "get" | "create" | "begin" | "complete" | "discard" }>;
export type ExperimentPlanRequest = Extract<ExperimentJournalRequest, { readonly kind: "create" | "begin" | "complete" | "discard" }>;
export type ExperimentFailure = "invalid" | "limit" | "stale" | "provider_unavailable"
  | "not_found" | "corrupt" | "incompatible" | "unavailable" | "conflict";
export type ExperimentResult =
  | { readonly status: "list"; readonly revision: number; readonly experiments: readonly ExperimentSummary[] }
  | { readonly status: "experiment"; readonly revision: number; readonly experiment: Experiment }
  | {
    readonly status: "comparison"; readonly comparison: ExperimentComparison; readonly facets: ExperimentFacets;
    readonly truncated: boolean; readonly categoriesTruncated: boolean; readonly issues: ExperimentComparisonIssues;
  }
  | {
    readonly status: "export"; readonly filename: string; readonly mediaType: "application/json";
    readonly content: string; readonly bytes: number;
  }
  | { readonly status: ExperimentFailure };

export const experimentStatusText: Record<ExperimentFailure, string> = {
  invalid: "Check the experiment fields, confidence, performance and independent evidence, error categories, feedback text and limits.",
  limit: `This plan has reached its experiment (${MAX_EXPERIMENTS_PER_PLAN}) or attempt limit (${MAX_ATTEMPTS_PER_EXPERIMENT} per experiment, ${MAX_ATTEMPTS_PER_PLAN} per plan), or the record would exceed its size bound. Saved records remain readable.`,
  stale: "This path or unit no longer exists in Learning Path. Saved experiments remain readable and exportable.",
  provider_unavailable: "Learning Path is unavailable or unreadable. Restore it to create or save new attempts. Saved experiments remain readable and exportable.",
  not_found: "This practice plan, experiment, or attempt could not be found.",
  corrupt: "The saved plan or experiment record is invalid and has not been changed.",
  incompatible: "The saved plan or experiment record uses a newer schema and has not been changed.",
  unavailable: "Could not access experiments. Reload to check the saved state.",
  conflict: "The plan or experiment record changed. Reload and review the saved state before trying again.",
};

function hasDisallowedText(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0) return true;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}
function clean(value: unknown, max: number, required = true, singleLine = false): value is string {
  if (typeof value !== "string" || value.length > max) return false;
  if (required && value.length === 0) return false;
  if (value !== value.trim() || hasDisallowedText(value)) return false;
  return !singleLine || (!value.includes("\n") && !value.includes("\r"));
}
function isJournalRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function findConfidence(value: unknown): ConfidenceStop | null {
  return CONFIDENCE_STOPS.find((stop) => stop === value) ?? null;
}
function findPhase(value: unknown): ExperimentPhase | null {
  return typeof value === "string" && Object.hasOwn(EXPERIMENT_PHASES, value) ? value as ExperimentPhase : null;
}
function findMethod(value: unknown): ExperimentMethod | null {
  return PLAN_METHODS.find((method) => method === value) ?? null;
}
function findProvenance(value: unknown): FeedbackProvenance | null {
  return typeof value === "string" && Object.hasOwn(FEEDBACK_PROVENANCE_LABELS, value) ? value as FeedbackProvenance : null;
}
function findIndependentEvidenceSource(value: unknown): IndependentEvidenceSource | null {
  return typeof value === "string" && Object.hasOwn(INDEPENDENT_EVIDENCE_SOURCE_LABELS, value)
    ? value as IndependentEvidenceSource : null;
}
function findStoredSchemaVersion(value: unknown): StoredExperimentSchemaVersion | null {
  if (value === EXPERIMENT_SCHEMA_VERSION) return EXPERIMENT_SCHEMA_VERSION;
  if (value === PREVIOUS_EXPERIMENT_SCHEMA_VERSION) return PREVIOUS_EXPERIMENT_SCHEMA_VERSION;
  if (value === LEGACY_EXPERIMENT_SCHEMA_VERSION) return LEGACY_EXPERIMENT_SCHEMA_VERSION;
  return null;
}

/** Parse the learner's comma-separated category draft using the same rules as records. */
export function parseErrorCategoryList(raw: string): string[] | null {
  const categories: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const category = part.trim();
    if (!category) continue;
    if (categories.length >= EXPERIMENT_LIMITS.errorCategories || !clean(category, EXPERIMENT_LIMITS.errorCategory, true, true)) return null;
    const key = category.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    categories.push(category);
  }
  return categories;
}
function readErrorCategories(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > EXPERIMENT_LIMITS.errorCategories) return null;
  const categories: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!clean(item, EXPERIMENT_LIMITS.errorCategory, true, true) || item.includes(",")) return null;
    const key = item.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    categories.push(item);
  }
  return categories;
}
function readFeedback(raw: unknown): ExperimentFeedback[] | null {
  if (!Array.isArray(raw) || raw.length > Object.keys(FEEDBACK_PROVENANCE_LABELS).length) return null;
  const feedback: ExperimentFeedback[] = [];
  for (const value of raw) {
    const row = exactObject(value, ["provenance", "attribution", "text"]);
    const provenance = row && findProvenance(row.provenance);
    if (!row || !provenance || feedback.some((item) => item.provenance === provenance)
      || !clean(row.attribution, EXPERIMENT_LIMITS.attribution, true, true)
      || !clean(row.text, EXPERIMENT_LIMITS.feedback)) return null;
    feedback.push({ provenance, attribution: row.attribution, text: row.text });
  }
  return feedback;
}
function readIndependentEvidence(raw: unknown): { value: ExperimentIndependentEvidence | null } | null {
  if (raw === null) return { value: null };
  const row = exactObject(raw, ["provenance", "attribution", "observation"]);
  const provenance = row && findIndependentEvidenceSource(row.provenance);
  if (!row || !provenance
    || !clean(row.attribution, EXPERIMENT_LIMITS.independentAttribution, true, true)
    || !clean(row.observation, EXPERIMENT_LIMITS.independentObservation)) return null;
  return { value: { provenance, attribution: row.attribution, observation: row.observation } };
}
function readFilters(raw: unknown): ExperimentFilters | null {
  const row = exactObject(raw, ["method", "provenance", "unit"]);
  if (!row) return null;
  const method = row.method === null ? null : findMethod(row.method);
  const provenance = row.provenance === null ? null : findProvenance(row.provenance);
  if ((row.method !== null && method === null) || (row.provenance !== null && provenance === null)) return null;
  let unit: ExperimentUnitFilter | null = null;
  if (row.unit !== null) {
    const rawUnit = exactObject(row.unit, ["pathId", "nodeId"]);
    if (!rawUnit || !isLearningPathId(rawUnit.pathId) || !isLearningPathId(rawUnit.nodeId)) return null;
    unit = { pathId: rawUnit.pathId, nodeId: rawUnit.nodeId };
  }
  return { method, provenance, unit };
}

export function readExperimentRequest(input: unknown): ExperimentRequest | null {
  if (typeof input !== "object" || input === null || Array.isArray(input) || !("kind" in input)) return null;
  switch (input.kind) {
    case "list": {
      const row = exactObject(input, ["kind", "planId"]);
      return row && isPlanId(row.planId) ? { kind: "list", planId: row.planId } : null;
    }
    case "get":
    case "export": {
      const row = exactObject(input, ["kind", "planId", "experimentId"]);
      return row && isPlanId(row.planId) && isPlanId(row.experimentId)
        ? { kind: input.kind, planId: row.planId, experimentId: row.experimentId } : null;
    }
    case "compare": {
      const row = exactObject(input, ["kind", "filters"]);
      const filters = row && readFilters(row.filters);
      return filters ? { kind: "compare", filters } : null;
    }
    case "create": {
      const row = exactObject(input, ["kind", "planId", "planRevision", "revision", "question"]);
      return row && isPlanId(row.planId) && isPlanRevision(row.planRevision) && isJournalRevision(row.revision)
        && clean(row.question, EXPERIMENT_LIMITS.question, true, true)
        ? { kind: "create", planId: row.planId, planRevision: row.planRevision, revision: row.revision, question: row.question } : null;
    }
    case "begin": {
      const row = exactObject(input, ["kind", "planId", "planRevision", "revision", "experimentId", "phase", "method", "confidence"]);
      const phase = row && findPhase(row.phase);
      const method = row && findMethod(row.method);
      const confidence = row && findConfidence(row.confidence);
      return row && isPlanId(row.planId) && isPlanRevision(row.planRevision) && isJournalRevision(row.revision)
        && isPlanId(row.experimentId) && phase && method && confidence !== null
        ? { kind: "begin", planId: row.planId, planRevision: row.planRevision, revision: row.revision,
          experimentId: row.experimentId, phase, method, confidence } : null;
    }
    case "complete": {
      const row = exactObject(input, ["kind", "planId", "planRevision", "revision", "experimentId", "attemptId",
        "performanceEvidence", "errorCategories", "independentEvidence", "feedback", "reflection"]);
      const categories = row && readErrorCategories(row.errorCategories);
      const independentEvidence = row && readIndependentEvidence(row.independentEvidence);
      const feedback = row && readFeedback(row.feedback);
      return row && isPlanId(row.planId) && isPlanRevision(row.planRevision) && isJournalRevision(row.revision)
        && isPlanId(row.experimentId) && isPlanId(row.attemptId)
        && clean(row.performanceEvidence, EXPERIMENT_LIMITS.evidence) && clean(row.reflection, EXPERIMENT_LIMITS.reflection)
        && categories && independentEvidence && feedback
        ? { kind: "complete", planId: row.planId, planRevision: row.planRevision, revision: row.revision,
          experimentId: row.experimentId, attemptId: row.attemptId, performanceEvidence: row.performanceEvidence,
          errorCategories: categories, independentEvidence: independentEvidence.value, feedback, reflection: row.reflection } : null;
    }
    case "discard": {
      const row = exactObject(input, ["kind", "planId", "planRevision", "revision", "experimentId", "attemptId"]);
      return row && isPlanId(row.planId) && isPlanRevision(row.planRevision) && isJournalRevision(row.revision)
        && isPlanId(row.experimentId) && isPlanId(row.attemptId)
        ? { kind: "discard", planId: row.planId, planRevision: row.planRevision, revision: row.revision,
          experimentId: row.experimentId, attemptId: row.attemptId } : null;
    }
    default: return null;
  }
}

function readTaskContext(raw: unknown): { value: ExperimentTaskContext | null } | null {
  if (raw === null) return { value: null };
  const row = exactObject(raw, ["objective", "evidenceRequirements"]);
  if (!row || !clean(row.objective, PLAN_LIMITS.objective)
    || !clean(row.evidenceRequirements, PLAN_LIMITS.evidence, false)) return null;
  return { value: { objective: row.objective, evidenceRequirements: row.evidenceRequirements } };
}

function readAttempt(raw: unknown, schemaVersion: StoredExperimentSchemaVersion): ExperimentAttempt | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !("status" in raw)) return null;
  const baseKeys = ["id", "status", "phase", "method", "confidenceBefore", "startedAt", "planRevision"];
  const hasTaskContext = schemaVersion !== LEGACY_EXPERIMENT_SCHEMA_VERSION;
  const hasIndependentEvidence = schemaVersion === EXPERIMENT_SCHEMA_VERSION;
  const pendingKeys = hasTaskContext ? [...baseKeys, "taskContext"] : baseKeys;
  const parseContext = (row: Record<string, unknown>): ExperimentTaskContext | null | undefined => {
    if (!hasTaskContext) return null;
    const parsed = readTaskContext(row.taskContext);
    return parsed ? parsed.value : undefined;
  };
  const parseIndependentEvidence = (row: Record<string, unknown>): ExperimentIndependentEvidence | null | undefined => {
    if (!hasIndependentEvidence) return null;
    const parsed = readIndependentEvidence(row.independentEvidence);
    return parsed ? parsed.value : undefined;
  };
  if (raw.status === "pending") {
    const row = exactObject(raw, pendingKeys);
    const phase = row && findPhase(row.phase);
    const method = row && findMethod(row.method);
    const confidence = row && findConfidence(row.confidenceBefore);
    const taskContext = row ? parseContext(row) : undefined;
    return row && isPlanId(row.id) && phase && method && confidence !== null && taskContext !== undefined
      && isTimestamp(row.startedAt) && isPlanRevision(row.planRevision)
      ? { id: row.id, status: "pending", phase, method, confidenceBefore: confidence,
        startedAt: row.startedAt, planRevision: row.planRevision, taskContext } : null;
  }
  if (raw.status !== "completed") return null;
  const completedKeys = [...pendingKeys, ...(hasIndependentEvidence ? ["independentEvidence"] : []),
    "completedAt", "performanceEvidence", "errorCategories", "feedback", "reflection"];
  const row = exactObject(raw, completedKeys);
  const phase = row && findPhase(row.phase);
  const method = row && findMethod(row.method);
  const confidence = row && findConfidence(row.confidenceBefore);
  const categories = row && readErrorCategories(row.errorCategories);
  const independentEvidence = row ? parseIndependentEvidence(row) : undefined;
  const feedback = row && readFeedback(row.feedback);
  const taskContext = row ? parseContext(row) : undefined;
  if (!row || !isPlanId(row.id) || !phase || !method || confidence === null || taskContext === undefined
    || independentEvidence === undefined || !isTimestamp(row.startedAt) || !isPlanRevision(row.planRevision)
    || !isTimestamp(row.completedAt) || row.completedAt < row.startedAt
    || !clean(row.performanceEvidence, EXPERIMENT_LIMITS.evidence) || !categories || !feedback
    || !clean(row.reflection, EXPERIMENT_LIMITS.reflection)) return null;
  return { id: row.id, status: "completed", phase, method, confidenceBefore: confidence,
    startedAt: row.startedAt, planRevision: row.planRevision, taskContext, completedAt: row.completedAt,
    performanceEvidence: row.performanceEvidence, errorCategories: categories,
    independentEvidence, feedback, reflection: row.reflection };
}

function readExperiment(raw: unknown, previousCreatedAt: string, updatedAt: string,
  schemaVersion: StoredExperimentSchemaVersion): Experiment | null {
  const row = exactObject(raw, ["id", "question", "createdAt", "attempts"]);
  if (!row || !isPlanId(row.id) || !clean(row.question, EXPERIMENT_LIMITS.question, true, true)
    || !isTimestamp(row.createdAt) || row.createdAt > previousCreatedAt
    || !Array.isArray(row.attempts) || row.attempts.length > MAX_ATTEMPTS_PER_EXPERIMENT) return null;
  const attempts: ExperimentAttempt[] = [];
  let pending = 0;
  let latestStarted = updatedAt;
  for (const value of row.attempts) {
    const attempt = readAttempt(value, schemaVersion);
    if (!attempt || attempt.startedAt > latestStarted || attempt.startedAt < row.createdAt
      || (attempt.status === "pending" && ++pending > 1)
      || (attempt.status === "completed" && attempt.completedAt > updatedAt)) return null;
    attempts.push(attempt);
    latestStarted = attempt.startedAt;
  }
  return { id: row.id, question: row.question, createdAt: row.createdAt, attempts };
}

export function readExperimentJournal(raw: unknown, planId: string): ExperimentJournal | null {
  const row = exactObject(raw, ["schemaVersion", "planId", "pathId", "nodeId", "unitTitle", "revision", "updatedAt", "experiments"]);
  const schemaVersion = findStoredSchemaVersion(row?.schemaVersion);
  if (!row || schemaVersion === null || !isPlanId(planId) || row.planId !== planId
    || !isLearningPathId(row.pathId) || !isLearningPathId(row.nodeId)
    || typeof row.unitTitle !== "string" || row.unitTitle.trim().length === 0 || row.unitTitle.length > 200
    || !isPlanRevision(row.revision) || !isTimestamp(row.updatedAt)
    || !Array.isArray(row.experiments) || row.experiments.length < 1 || row.experiments.length > MAX_EXPERIMENTS_PER_PLAN) return null;
  const experiments: Experiment[] = [];
  const experimentIds = new Set<string>();
  const attemptIds = new Set<string>();
  let latestCreated = row.updatedAt;
  let attemptCount = 0;
  for (const value of row.experiments) {
    const experiment = readExperiment(value, latestCreated, row.updatedAt, schemaVersion);
    if (!experiment || experimentIds.has(experiment.id)) return null;
    experimentIds.add(experiment.id);
    attemptCount += experiment.attempts.length;
    if (attemptCount > MAX_ATTEMPTS_PER_PLAN) return null;
    for (const attempt of experiment.attempts) {
      if (attemptIds.has(attempt.id)) return null;
      attemptIds.add(attempt.id);
    }
    experiments.push(experiment);
    latestCreated = experiment.createdAt;
  }
  return { schemaVersion: EXPERIMENT_SCHEMA_VERSION, planId, pathId: row.pathId, nodeId: row.nodeId,
    unitTitle: row.unitTitle, revision: row.revision, updatedAt: row.updatedAt, experiments };
}

export function summarizeExperiment(experiment: Experiment): ExperimentSummary {
  const completed = experiment.attempts.filter((attempt) => attempt.status === "completed");
  return {
    id: experiment.id,
    question: experiment.question,
    createdAt: experiment.createdAt,
    attempts: experiment.attempts.length,
    completed: completed.length,
    pending: experiment.attempts.length - completed.length,
    before: completed.filter((attempt) => attempt.phase === "before").length,
    after: completed.filter((attempt) => attempt.phase === "after").length,
  };
}

function emptyConfidenceCounts(): Map<ConfidenceStop, number> {
  return new Map(CONFIDENCE_STOPS.map((value) => [value, 0]));
}
function confidenceSummary(counts: Map<ConfidenceStop, number>,
  latest: { value: ConfidenceStop; startedAt: string; id: string } | null): ExperimentConfidencePhase {
  const ordered = CONFIDENCE_STOPS.map((value) => ({ value, attempts: counts.get(value) ?? 0 }));
  return { counts: ordered, latest: latest ? { value: latest.value, startedAt: latest.startedAt } : null };
}
function emptyProvenanceCounts(): Record<FeedbackProvenance, number> {
  return { ai: 0, environment: 0, human: 0, audience: 0 } as Record<FeedbackProvenance, number>;
}
function matchesFilters(source: ExperimentRecordSource, attempt: CompletedExperimentAttempt, filters: ExperimentFilters): boolean {
  if (filters.unit && (source.pathId !== filters.unit.pathId || source.nodeId !== filters.unit.nodeId)) return false;
  if (filters.method && attempt.method !== filters.method) return false;
  if (filters.provenance && !attempt.feedback.some((item) => item.provenance === filters.provenance)) return false;
  return true;
}

/** Simple counts only: no score, weighting, significance test or method ranking. */
export function compareExperimentSources(sources: readonly ExperimentRecordSource[], filters: ExperimentFilters): {
  comparison: ExperimentComparison; facets: ExperimentFacets; categoriesTruncated: boolean;
} {
  const units = new Map<string, ExperimentUnitFacet>();
  const methodCounts = new Map<ExperimentMethod, number>();
  const provenanceCounts = new Map<FeedbackProvenance, number>();
  const experimentIds = new Set<string>();
  const phaseTotals = { before: 0, after: 0 };
  const categories = new Map<string, { before: number; after: number }>();
  const confidenceCounts = { before: emptyConfidenceCounts(), after: emptyConfidenceCounts() };
  const latest: Record<ExperimentPhase, { value: ConfidenceStop; startedAt: string; id: string } | null> = { before: null, after: null };
  const feedbackCounts = emptyProvenanceCounts();
  const independentEvidence = {
    before: { recorded: 0, notRecorded: 0 }, after: { recorded: 0, notRecorded: 0 },
  };
  const independentEvidenceItems: ExperimentIndependentEvidenceItem[] = [];
  let attemptsWithFeedback = 0;
  let attemptCount = 0;

  for (const source of sources) {
    for (const attempt of source.experiment.attempts) {
      if (attempt.status !== "completed") continue;
      const key = `${source.pathId}|${source.nodeId}`;
      const unit = units.get(key);
      if (unit) {
        units.set(key, {
          ...unit,
          unitTitle: source.unitTitle < unit.unitTitle ? source.unitTitle : unit.unitTitle,
          attemptCount: unit.attemptCount + 1,
        });
      } else {
        units.set(key, { pathId: source.pathId, nodeId: source.nodeId, unitTitle: source.unitTitle, attemptCount: 1 });
      }
      methodCounts.set(attempt.method, (methodCounts.get(attempt.method) ?? 0) + 1);
      for (const item of attempt.feedback) provenanceCounts.set(item.provenance, (provenanceCounts.get(item.provenance) ?? 0) + 1);
      if (!matchesFilters(source, attempt, filters)) continue;
      attemptCount += 1;
      experimentIds.add(source.experiment.id);
      phaseTotals[attempt.phase] += 1;
      confidenceCounts[attempt.phase].set(attempt.confidenceBefore, (confidenceCounts[attempt.phase].get(attempt.confidenceBefore) ?? 0) + 1);
      const previous = latest[attempt.phase];
      if (!previous || attempt.startedAt > previous.startedAt || (attempt.startedAt === previous.startedAt && attempt.id > previous.id)) {
        latest[attempt.phase] = { value: attempt.confidenceBefore, startedAt: attempt.startedAt, id: attempt.id };
      }
      for (const category of attempt.errorCategories) {
        const categoryKey = category.toLowerCase();
        const counts = categories.get(categoryKey) ?? { before: 0, after: 0 };
        counts[attempt.phase] += 1;
        categories.set(categoryKey, counts);
      }
      if (attempt.independentEvidence) {
        independentEvidence[attempt.phase].recorded += 1;
        independentEvidenceItems.push({
          attemptId: attempt.id, experimentId: source.experiment.id, phase: attempt.phase,
          method: attempt.method, confidenceBefore: attempt.confidenceBefore,
          provenance: attempt.independentEvidence.provenance,
          attribution: attempt.independentEvidence.attribution,
          observation: attempt.independentEvidence.observation, startedAt: attempt.startedAt,
        });
      } else {
        independentEvidence[attempt.phase].notRecorded += 1;
      }
      if (attempt.feedback.length > 0) attemptsWithFeedback += 1;
      for (const item of attempt.feedback) feedbackCounts[item.provenance] += 1;
    }
  }

  const orderedUnits = [...units.values()]
    .sort((left, right) => left.unitTitle.localeCompare(right.unitTitle)
      || left.pathId.localeCompare(right.pathId) || left.nodeId.localeCompare(right.nodeId))
    .slice(0, EXPERIMENT_COMPARE_UNIT_LIMIT);
  const orderedCategories = [...categories.entries()]
    .map(([category, counts]) => ({ category, before: counts.before, after: counts.after }))
    .sort((left, right) => (right.before + right.after) - (left.before + left.after) || left.category.localeCompare(right.category));
  const categoriesTruncated = orderedCategories.length > EXPERIMENT_COMPARE_CATEGORY_LIMIT;
  const orderedEvidence = independentEvidenceItems
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt)
      || right.attemptId.localeCompare(left.attemptId) || right.experimentId.localeCompare(left.experimentId))
    .slice(0, EXPERIMENT_COMPARE_EVIDENCE_LIMIT);
  return {
    comparison: {
      experimentCount: experimentIds.size,
      attemptCount,
      phases: { before: phaseTotals.before, after: phaseTotals.after },
      errorCategories: orderedCategories.slice(0, EXPERIMENT_COMPARE_CATEGORY_LIMIT),
      confidence: {
        before: confidenceSummary(confidenceCounts.before, latest.before),
        after: confidenceSummary(confidenceCounts.after, latest.after),
      },
      feedback: { attemptsWithFeedback, counts: feedbackCounts },
      independentEvidence: {
        before: independentEvidence.before,
        after: independentEvidence.after,
        items: orderedEvidence,
        itemsTruncated: independentEvidenceItems.length > EXPERIMENT_COMPARE_EVIDENCE_LIMIT,
      },
    },
    facets: {
      units: orderedUnits,
      methods: PLAN_METHODS.map((method) => ({ method, attemptCount: methodCounts.get(method) ?? 0 }))
        .filter((item) => item.attemptCount > 0),
      provenances: (Object.keys(FEEDBACK_PROVENANCE_LABELS) as FeedbackProvenance[])
        .map((provenance) => ({ provenance, attemptCount: provenanceCounts.get(provenance) ?? 0 }))
        .filter((item) => item.attemptCount > 0),
    },
    categoriesTruncated,
  };
}

export function buildExperimentExport(source: ExperimentRecordSource): ExperimentExport {
  return {
    format: EXPERIMENT_EXPORT_FORMAT,
    formatVersion: EXPERIMENT_EXPORT_VERSION,
    source: {
      plugin: "learnharness-ultrathinking",
      recordSchemaVersion: EXPERIMENT_SCHEMA_VERSION,
      planId: source.planId,
      pathId: source.pathId,
      nodeId: source.nodeId,
      unitTitle: source.unitTitle,
    },
    experiment: source.experiment,
    comparison: compareExperimentSources([source], EMPTY_EXPERIMENT_FILTERS).comparison,
  };
}
