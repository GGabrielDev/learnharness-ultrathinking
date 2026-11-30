/** JSON contracts and validation shared by the practice editor and backend. */
export const PRACTICE_OPERATION = "practice.plans";
export const PRACTICE_VIEW = "practice-plans";
export const PLAN_SCHEMA_VERSION = 1;
export const PLAN_PAGE_SIZE = 25;
export const PLAN_METHODS = ["retrieval", "drill", "direct_practice", "other"] as const;
export const ATTEMPT_STATES = ["not_started", "in_progress", "completed"] as const;
export const FEEDBACK_SOURCES = ["none", "self", "human", "environment", "audience", "ai"] as const;
export const PLAN_LIMITS = { objective: 600, evidence: 1000, reflection: 1400 } as const;

export interface PlanFields {
  readonly objective: string;
  readonly method: (typeof PLAN_METHODS)[number];
  readonly attemptStatus: (typeof ATTEMPT_STATES)[number];
  readonly evidence: string;
  readonly feedbackSource: (typeof FEEDBACK_SOURCES)[number];
  readonly reflection: string;
}

export interface PlanUnit {
  readonly pathId: string;
  readonly moduleId: string;
  readonly nodeId: string;
}

export interface PracticePlan extends PlanFields {
  readonly schemaVersion: typeof PLAN_SCHEMA_VERSION;
  readonly id: string;
  readonly revision: number;
  readonly pathId: string;
  readonly nodeId: string;
  readonly unitTitle: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type PlanFailure = "invalid" | "stale" | "provider_unavailable" | "not_found" | "conflict" | "corrupt" | "incompatible" | "unavailable";
export type PlanSummary = Pick<PracticePlan, "id" | "objective" | "unitTitle" | "attemptStatus">;
export type PlanListEntry =
  | { readonly status: "plan"; readonly summary: PlanSummary }
  | { readonly status: "corrupt" | "incompatible" | "unavailable"; readonly id: string };
export type PlanRequest =
  | { readonly kind: "list"; readonly offset: number }
  | { readonly kind: "get"; readonly id: string }
  | { readonly kind: "create"; readonly unit: PlanUnit; readonly fields: PlanFields }
  | { readonly kind: "update"; readonly id: string; readonly revision: number; readonly fields: PlanFields };
export type PlanResult =
  | { readonly status: "list"; readonly entries: readonly PlanListEntry[]; readonly total: number }
  | { readonly status: "plan"; readonly plan: PracticePlan }
  | { readonly status: PlanFailure };

export const planStatusText: Record<PlanFailure, string> = {
  invalid: "Check the practice plan fields and try again.",
  stale: "This unit is no longer available. Reload paths and select it again.",
  provider_unavailable: "Cannot verify this unit in Learning Path. Previously saved plans are still available.",
  not_found: "This practice plan was not found.",
  conflict: "This practice plan changed elsewhere. Reopen it before editing again.",
  corrupt: "This practice plan is invalid and has not been changed.",
  incompatible: "This practice plan was saved by a newer version and has not been changed.",
  unavailable: "Ultrathinking could not access its practice plan store. Try again.",
};

export function isLearningPathId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) && !value.includes("..");
}

export function isPlanId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}

export function exactObject(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key))
    ? value as Record<string, unknown> : null;
}

const FIELD_KEYS = ["objective", "method", "attemptStatus", "evidence", "feedbackSource", "reflection"] as const;

export function readPlanFields(input: unknown): PlanFields | null {
  const fields = exactObject(input, FIELD_KEYS);
  if (!fields) return null;
  const { objective, evidence, reflection } = fields;
  const method = PLAN_METHODS.find((option) => option === fields.method);
  const attemptStatus = ATTEMPT_STATES.find((option) => option === fields.attemptStatus);
  const feedbackSource = FEEDBACK_SOURCES.find((option) => option === fields.feedbackSource);
  if (typeof objective !== "string" || objective.trim().length === 0 || objective.length > PLAN_LIMITS.objective
    || typeof evidence !== "string" || evidence.length > PLAN_LIMITS.evidence
    || typeof reflection !== "string" || reflection.length > PLAN_LIMITS.reflection
    || !method || !attemptStatus || !feedbackSource) return null;
  return { objective: objective.trim(), method, attemptStatus, evidence: evidence.trim(), feedbackSource, reflection: reflection.trim() };
}

export function readPlanRequest(input: unknown): PlanRequest | null {
  if (typeof input !== "object" || input === null || !("kind" in input)) return null;
  switch (input.kind) {
    case "list": {
      const offset = exactObject(input, ["kind", "offset"])?.offset;
      return typeof offset === "number" && Number.isSafeInteger(offset) && offset >= 0 && offset % PLAN_PAGE_SIZE === 0
        ? { kind: "list", offset } : null;
    }
    case "get": {
      const id = exactObject(input, ["kind", "id"])?.id;
      return isPlanId(id) ? { kind: "get", id } : null;
    }
    case "create": {
      const payload = exactObject(input, ["kind", "unit", "fields"]);
      const unit = exactObject(payload?.unit, ["pathId", "moduleId", "nodeId"]);
      const fields = readPlanFields(payload?.fields);
      if (!unit || !fields || !isLearningPathId(unit.pathId) || !isLearningPathId(unit.moduleId) || !isLearningPathId(unit.nodeId)) return null;
      return { kind: "create", unit: { pathId: unit.pathId, moduleId: unit.moduleId, nodeId: unit.nodeId }, fields };
    }
    case "update": {
      const payload = exactObject(input, ["kind", "id", "revision", "fields"]);
      const fields = readPlanFields(payload?.fields);
      if (!payload || !fields || !isPlanId(payload.id) || !isPlanRevision(payload.revision)) return null;
      return { kind: "update", id: payload.id, revision: payload.revision, fields };
    }
    default: return null;
  }
}

export function isPlanRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

export function readPlanRecord(input: unknown, id: string): PracticePlan | null {
  const record = exactObject(input, ["schemaVersion", "id", "revision", "pathId", "nodeId", "unitTitle", "createdAt", "updatedAt", ...FIELD_KEYS]);
  if (!record) return null;
  const { schemaVersion, id: storedId, revision, pathId, nodeId, unitTitle, createdAt, updatedAt, ...rawFields } = record;
  const fields = readPlanFields(rawFields);
  if (schemaVersion !== PLAN_SCHEMA_VERSION || storedId !== id || !isPlanRevision(revision) || !isLearningPathId(pathId)
    || !isLearningPathId(nodeId) || typeof unitTitle !== "string" || !unitTitle.trim() || unitTitle.length > 200
    || !isTimestamp(createdAt) || !isTimestamp(updatedAt) || updatedAt < createdAt || !fields
    || fields.objective !== rawFields.objective || fields.evidence !== rawFields.evidence || fields.reflection !== rawFields.reflection) return null;
  return { schemaVersion, id, revision, pathId, nodeId, unitTitle, createdAt, updatedAt, ...fields };
}
