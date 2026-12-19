import { exactObject, isLearningPathId, isPlanId, isPlanRevision, isTimestamp } from "./practice.ts";

export const ARTIFACT_OPERATION = "practice.artifacts";
export const ARTIFACT_SCHEMA_VERSION = 1;

export function isArtifactId(value: unknown): value is string {
  return isPlanId(value);
}
export const MAX_ARTIFACTS_PER_PLAN = 25;
export const ARTIFACT_LIMITS = { title: 120, text: 8000, evidence: 1000, attribution: 120, feedback: 2400, interpretation: 1400 } as const;
export const MANUAL_SOURCES = ["human", "environment", "audience"] as const;
export const PROVENANCE_LABELS = { human: "Human", environment: "Environment", audience: "Audience", ai: "AI" } as const;
export const CRITIQUE_RUBRIC = {
  id: "artifact-critique-v1",
  text: "Point to one concrete strength in the submitted text. Identify one specific gap or unclear assumption and why it matters. Suggest one next check or revision the learner can do. State what cannot be judged from the text alone. Do not assign a grade or claim real-world performance or mastery.",
} as const;

type ManualSource = (typeof MANUAL_SOURCES)[number];
export interface CritiqueModel { readonly provider: string; readonly id: string }
export interface ArtifactKey { readonly planId: string; readonly id: string }
interface Submission { readonly title: string; readonly text: string; readonly evidence: string }
export interface Artifact extends ArtifactKey, Submission {
  readonly schemaVersion: typeof ARTIFACT_SCHEMA_VERSION;
  readonly planRevision: number;
  readonly pathId: string;
  readonly nodeId: string;
  readonly createdAt: string;
}
export interface ManualFeedback {
  readonly provenance: ManualSource;
  readonly attribution: string;
  readonly text: string;
  readonly interpretation: string;
}
export interface AiFeedback {
  readonly provenance: "ai";
  readonly model: CritiqueModel;
  readonly rubric: typeof CRITIQUE_RUBRIC;
  readonly text: string;
  readonly interpretation: string | null;
}
export type Feedback = (ManualFeedback | AiFeedback) & { readonly createdAt: string };
export interface FeedbackRecord {
  readonly schemaVersion: typeof ARTIFACT_SCHEMA_VERSION;
  readonly planId: string;
  readonly artifactId: string;
  readonly entries: readonly Feedback[];
}

type RecordFailure = "not_found" | "unavailable" | "corrupt" | "incompatible";
type FeedbackState = { readonly status: "ready"; readonly entries: readonly Feedback[] }
  | { readonly status: Exclude<RecordFailure, "not_found"> };
type ArtifactListEntry = { readonly status: "artifact"; readonly summary: Pick<Artifact, "id" | "title" | "createdAt"> }
  | { readonly status: Exclude<RecordFailure, "not_found">; readonly id: string };
export type ArtifactFailure = RecordFailure | "stale" | "provider_unavailable"
  | "invalid" | "conflict" | "limit" | "model_unavailable" | "critique_failed" | "busy";
export type ArtifactResult = { readonly status: "artifact"; readonly artifact: Artifact; readonly feedback: FeedbackState }
  | { readonly status: "list"; readonly entries: readonly ArtifactListEntry[] }
  | { readonly status: "model"; readonly model: CritiqueModel }
  | { readonly status: ArtifactFailure };
export type ArtifactRequest = { readonly kind: "list"; readonly planId: string }
  | ({ readonly kind: "submit"; readonly planId: string; readonly revision: number } & Submission)
  | ({ readonly kind: "get" | "model" } & ArtifactKey)
  | ({ readonly kind: "manual" } & ArtifactKey & ManualFeedback)
  | ({ readonly kind: "critique"; readonly model: CritiqueModel; readonly rubricId: typeof CRITIQUE_RUBRIC.id } & ArtifactKey)
  | ({ readonly kind: "interpret"; readonly interpretation: string } & ArtifactKey);

export const artifactStatusText: Record<ArtifactFailure, string> = {
  invalid: "Fill in the required fields and keep the text within the stated limits.",
  not_found: "This practice plan or artifact could not be found.",
  stale: "This plan's path or node no longer exists in Learning Path. Create a plan from a current unit to submit new artifacts or request AI critique; saved artifacts remain readable.",
  provider_unavailable: "Cannot verify this plan's path or node because Learning Path is unavailable or unreadable. Restore Learning Path and try again; saved artifacts, manual feedback, and interpretations remain available.",
  unavailable: "Ultrathinking could not access its artifact store. Try again.",
  corrupt: "This saved record is invalid and has not been changed.",
  incompatible: "This saved record uses a newer schema and has not been changed.",
  conflict: "The plan, artifact, or feedback changed. Reopen the saved record before trying again.",
  limit: `This plan already has ${MAX_ARTIFACTS_PER_PLAN} artifacts.`,
  model_unavailable: "No matching LearnHarness critique model is available. Check host settings, then check the configured model again.",
  critique_failed: "The model did not return a complete, usable critique. No AI feedback was saved.",
  busy: "Another artifact critique is already in progress. Check saved feedback before trying again.",
};

function bounded(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && value.trim().length > 0;
}
function text(value: unknown, max: number): string | null {
  return bounded(value, max) ? value.trim() : null;
}
function readSubmission(fields: Record<string, unknown>): Submission | null {
  const title = text(fields.title, ARTIFACT_LIMITS.title);
  const evidence = text(fields.evidence, ARTIFACT_LIMITS.evidence);
  // Preserve whitespace in the actual work, including indentation and final newlines.
  return title && evidence && bounded(fields.text, ARTIFACT_LIMITS.text) ? { title, evidence, text: fields.text } : null;
}
function readManual(fields: Record<string, unknown>): ManualFeedback | null {
  const provenance = MANUAL_SOURCES.find((source) => source === fields.provenance);
  const attribution = text(fields.attribution, ARTIFACT_LIMITS.attribution);
  const feedback = text(fields.text, ARTIFACT_LIMITS.feedback);
  const interpretation = text(fields.interpretation, ARTIFACT_LIMITS.interpretation);
  return provenance && attribution && feedback && interpretation ? { provenance, attribution, text: feedback, interpretation } : null;
}
export function readCritiqueModel(value: unknown): CritiqueModel | null {
  const model = exactObject(value, ["provider", "id"]);
  const valid = (field: unknown): field is string => bounded(field, 256) && field === field.trim()
    && ![...field].some((char) => { const code = char.charCodeAt(0); return code < 0x20 || code === 0x7f; });
  return model && valid(model.provider) && valid(model.id) ? { provider: model.provider, id: model.id } : null;
}

const SUBMISSION_FIELDS = ["title", "text", "evidence"] as const;
const MANUAL_FIELDS = ["provenance", "attribution", "text", "interpretation"] as const;
const ARTIFACT_KEYS = ["planId", "id"] as const;
export function readArtifactRequest(input: unknown): ArtifactRequest | null {
  if (typeof input !== "object" || input === null || !("kind" in input) || !("planId" in input) || !isPlanId(input.planId)) return null;
  const { kind, planId } = input;
  if (kind === "list") return exactObject(input, ["kind", "planId"]) ? { kind, planId } : null;
  if (kind === "submit") {
    const fields = exactObject(input, ["kind", "planId", "revision", ...SUBMISSION_FIELDS]);
    const submission = fields && readSubmission(fields);
    return submission && isPlanRevision(fields?.revision) ? { kind, planId, revision: fields.revision, ...submission } : null;
  }
  if (!("id" in input) || !isArtifactId(input.id)) return null;
  const id = input.id;
  const keys = ["kind", ...ARTIFACT_KEYS];
  switch (kind) {
    case "get": case "model": return exactObject(input, keys) ? { kind, planId, id } : null;
    case "manual": {
      const fields = exactObject(input, [...keys, ...MANUAL_FIELDS]);
      const manual = fields && readManual(fields);
      return manual ? { kind, planId, id, ...manual } : null;
    }
    case "critique": {
      const fields = exactObject(input, [...keys, "model", "rubricId"]);
      const model = readCritiqueModel(fields?.model);
      return model && fields?.rubricId === CRITIQUE_RUBRIC.id ? { kind, planId, id, model, rubricId: fields.rubricId } : null;
    }
    case "interpret": {
      const fields = exactObject(input, [...keys, "interpretation"]);
      const interpretation = text(fields?.interpretation, ARTIFACT_LIMITS.interpretation);
      return interpretation ? { kind, planId, id, interpretation } : null;
    }
    default: return null;
  }
}

export function readArtifactRecord(raw: unknown, { planId, id }: ArtifactKey): Artifact | null {
  const record = exactObject(raw, ["schemaVersion", ...ARTIFACT_KEYS, "planRevision", "pathId", "nodeId", "createdAt", ...SUBMISSION_FIELDS]);
  if (!record) return null;
  const { schemaVersion, planRevision, pathId, nodeId, createdAt } = record;
  const submission = readSubmission(record);
  return schemaVersion === ARTIFACT_SCHEMA_VERSION && record.planId === planId && record.id === id
    && isPlanRevision(planRevision) && isLearningPathId(pathId) && isLearningPathId(nodeId) && isTimestamp(createdAt)
    && submission && submission.title === record.title && submission.evidence === record.evidence
    ? { schemaVersion, id, planId, planRevision, pathId, nodeId, createdAt, ...submission } : null;
}

function readFeedback(raw: unknown, since: string): Feedback | null {
  if (typeof raw !== "object" || raw === null || !("createdAt" in raw) || !isTimestamp(raw.createdAt) || raw.createdAt < since) return null;
  const { createdAt } = raw;
  if ("provenance" in raw && raw.provenance === "ai") {
    const fields = exactObject(raw, ["createdAt", "provenance", "model", "rubric", "text", "interpretation"]);
    if (!fields) return null;
    const model = readCritiqueModel(fields.model);
    const rubric = exactObject(fields.rubric, ["id", "text"]);
    const critique = text(fields.text, ARTIFACT_LIMITS.feedback);
    const interpretation = text(fields.interpretation, ARTIFACT_LIMITS.interpretation);
    return model && rubric?.id === CRITIQUE_RUBRIC.id && rubric.text === CRITIQUE_RUBRIC.text
      && critique && critique === fields.text && (fields.interpretation === null || (interpretation && interpretation === fields.interpretation))
      ? { createdAt, provenance: "ai", model, rubric: CRITIQUE_RUBRIC, text: critique, interpretation } : null;
  }
  const fields = exactObject(raw, ["createdAt", ...MANUAL_FIELDS]);
  const manual = fields && readManual(fields);
  return manual && MANUAL_FIELDS.every((key) => manual[key] === fields[key]) ? { createdAt, ...manual } : null;
}

export function readFeedbackRecord(raw: unknown, artifact: Artifact): FeedbackRecord | null {
  const record = exactObject(raw, ["schemaVersion", "planId", "artifactId", "entries"]);
  if (!record || record.schemaVersion !== ARTIFACT_SCHEMA_VERSION || record.planId !== artifact.planId || record.artifactId !== artifact.id
    || !Array.isArray(record.entries) || record.entries.length < 1 || record.entries.length > MANUAL_SOURCES.length + 1) return null;
  const entries: Feedback[] = [];
  for (const item of record.entries) {
    const feedback = readFeedback(item, artifact.createdAt);
    if (!feedback || entries.some(({ provenance }) => provenance === feedback.provenance)) return null;
    entries.push(feedback);
  }
  return { schemaVersion: ARTIFACT_SCHEMA_VERSION, planId: artifact.planId, artifactId: artifact.id, entries };
}
