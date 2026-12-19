/** Contracts and validation for explicit tutor-text excerpts captured from session transcripts. */
import { exactObject, isPlanId, isTimestamp } from "./practice.ts";
import { isNativeChatId, type SessionKind } from "./sessions.ts";

export const EXCERPT_OPERATION = "practice.excerpts";
export const EXCERPT_SCHEMA_VERSION = 1;
export const EXCERPT_PROVENANCE = "tutor_text" as const;
export const MAX_EXCERPTS_PER_SESSION = 25;
export const EXCERPT_LIMITS = { text: 4000, label: 80, note: 600, selectorContext: 64, messageId: 200 } as const;
export const EXCERPT_INTENTS = ["retrieval_seed", "feedback_note", "session_observation", "transfer_seed"] as const;
export type ExcerptIntent = (typeof EXCERPT_INTENTS)[number];
export const EXCERPT_INTENT_LABELS: Record<ExcerptIntent, string> = {
  retrieval_seed: "Retrieval or drill seed",
  feedback_note: "Feedback note",
  session_observation: "Session observation",
  transfer_seed: "Transfer seed (chat-derived, not external evidence)",
};

export interface ExcerptSource { readonly kind: "message"; readonly messageId: string }
export interface ExcerptSelector {
  readonly start: number;
  readonly end: number;
  readonly prefix: string;
  readonly suffix: string;
}
export interface ExcerptRecord {
  readonly schemaVersion: typeof EXCERPT_SCHEMA_VERSION;
  readonly id: string;
  readonly planId: string | null;
  readonly sessionId: string;
  readonly sessionKind: SessionKind;
  readonly source: ExcerptSource;
  readonly selector: ExcerptSelector;
  /** Selected tutor text, not a transcript dump. */
  readonly text: string;
  readonly intent: ExcerptIntent;
  readonly label: string;
  readonly note: string;
  /** AI/tutor transcript text selected by the learner; not M5 AI critique provenance. */
  readonly provenance: typeof EXCERPT_PROVENANCE;
  readonly createdAt: string;
}

export type ExcerptFailure =
  | "invalid"
  | "limit"
  | "not_found"
  | "corrupt"
  | "incompatible"
  | "unavailable"
  | "plan_not_found"
  | "plan_unlinked"
  | "plan_stale"
  | "plan_corrupt"
  | "plan_incompatible"
  | "plan_unavailable"
  | "links_corrupt"
  | "links_incompatible"
  | "links_unavailable"
  | "kind_changed"
  | "session_missing"
  | "session_kind_changed"
  | "session_unavailable"
  | "provider_unavailable";

export type ExcerptListEntry =
  | { readonly status: "excerpt"; readonly excerpt: ExcerptRecord }
  | { readonly status: "corrupt" | "incompatible" | "unavailable"; readonly id: string };

export type ExcerptResult =
  | { readonly status: "list"; readonly entries: readonly ExcerptListEntry[]; readonly total: number }
  | { readonly status: "excerpt"; readonly excerpt: ExcerptRecord }
  | { readonly status: ExcerptFailure };

export type ExcerptRequest =
  | { readonly kind: "list"; readonly sessionId: string }
  | {
    readonly kind: "create";
    readonly planId: string | null;
    readonly sessionId: string;
    readonly sessionKind: SessionKind;
    readonly source: ExcerptSource;
    readonly selector: ExcerptSelector;
    readonly text: string;
    readonly intent: ExcerptIntent;
    readonly label: string;
    readonly note: string;
  };

export const excerptStatusText: Record<ExcerptFailure, string> = {
  invalid: "The selected tutor excerpt or its details are invalid. Check the text, intent, label, and limits.",
  limit: `This session already has ${MAX_EXCERPTS_PER_SESSION} saved tutor excerpts.`,
  not_found: "This saved tutor excerpt was not found.",
  corrupt: "The saved tutor excerpt is invalid and has not been changed.",
  incompatible: "The saved tutor excerpt was saved by a newer version and has not been changed.",
  unavailable: "Ultrathinking could not access its tutor excerpt store. Try again.",
  plan_not_found: "The selected saved practice plan no longer exists. No excerpt was saved.",
  plan_unlinked: "The selected saved practice plan is no longer linked to this session. No excerpt was saved.",
  plan_stale: "The selected plan's Learning Path path or unit is no longer available, so this link cannot be verified. No excerpt was saved.",
  plan_corrupt: "The selected saved practice plan is invalid and has not been changed. No excerpt was saved.",
  plan_incompatible: "The selected saved practice plan uses a newer schema and has not been changed. No excerpt was saved.",
  plan_unavailable: "The selected saved practice plan could not be read. Try again. No excerpt was saved.",
  links_corrupt: "The saved session associations are invalid and have not been changed. No excerpt was saved.",
  links_incompatible: "The saved session associations use a newer schema and have not been changed. No excerpt was saved.",
  links_unavailable: "Ultrathinking could not read its saved session associations. Try again. No excerpt was saved.",
  kind_changed: "The saved link's session type no longer matches this session. No excerpt was saved.",
  session_missing: "This session was not found in LearnHarness's saved session summaries. No excerpt was saved.",
  session_kind_changed: "This session's type no longer matches the captured session. No excerpt was saved.",
  session_unavailable: "Ultrathinking could not check LearnHarness's saved session summaries. Try again. No excerpt was saved.",
  provider_unavailable: "Learning Path is unavailable or unreadable, so this plan link cannot be verified. Save with no linked plan or restore Learning Path. No excerpt was saved.",
};

const loneSurrogate = /[\uD800-\uDFFF]/u;
function hasLoneSurrogate(value: string): boolean { return loneSurrogate.test(value); }
function isControl(char: string): boolean {
  const code = char.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
}
export function isExcerptToken(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim()
    && !hasLoneSurrogate(value) && ![...value].some(isControl);
}
function isSelectorContext(value: unknown): value is string {
  return typeof value === "string" && value.length <= EXCERPT_LIMITS.selectorContext && !hasLoneSurrogate(value);
}
function isExcerptText(value: unknown): value is string {
  return typeof value === "string" && value.length <= EXCERPT_LIMITS.text && value.trim().length > 0 && !hasLoneSurrogate(value);
}
function isNote(value: unknown): value is string {
  return typeof value === "string" && value.length <= EXCERPT_LIMITS.note && !hasLoneSurrogate(value) && value === value.trim();
}
export function readExcerptSource(value: unknown): ExcerptSource | null {
  const source = exactObject(value, ["kind", "messageId"]);
  return source?.kind === "message" && isExcerptToken(source.messageId, EXCERPT_LIMITS.messageId)
    ? { kind: "message", messageId: source.messageId } : null;
}
export function readExcerptSelector(value: unknown): ExcerptSelector | null {
  const selector = exactObject(value, ["start", "end", "prefix", "suffix"]);
  if (!selector) return null;
  const { start, end, prefix, suffix } = selector;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < 0 || end <= start || end > 10_000_000 || !isSelectorContext(prefix) || !isSelectorContext(suffix)) return null;
  return { start, end, prefix, suffix };
}

export function readExcerptRequest(input: unknown): ExcerptRequest | null {
  if (typeof input !== "object" || input === null || Array.isArray(input) || !("kind" in input)) return null;
  if (input.kind === "list") {
    const data = exactObject(input, ["kind", "sessionId"]);
    return data && isNativeChatId(data.sessionId) ? { kind: "list", sessionId: data.sessionId } : null;
  }
  if (input.kind !== "create") return null;
  const data = exactObject(input, ["kind", "planId", "sessionId", "sessionKind", "source", "selector", "text", "intent", "label", "note"]);
  if (!data || !isNativeChatId(data.sessionId) || (data.sessionKind !== "teaching" && data.sessionKind !== "practice")) return null;
  if (data.planId !== null && !isPlanId(data.planId)) return null;
  const source = readExcerptSource(data.source);
  const selector = readExcerptSelector(data.selector);
  const intent = EXCERPT_INTENTS.find((option) => option === data.intent);
  if (!source || !selector || !isExcerptText(data.text) || !intent
    || typeof data.label !== "string" || data.label.length > EXCERPT_LIMITS.label
    || data.label !== data.label.trim() || hasLoneSurrogate(data.label) || !isNote(data.note)) return null;
  return {
    kind: "create", planId: data.planId, sessionId: data.sessionId, sessionKind: data.sessionKind,
    source, selector, text: data.text, intent, label: data.label, note: data.note,
  };
}

const RECORD_KEYS = [
  "schemaVersion", "id", "planId", "sessionId", "sessionKind", "source", "selector", "text", "intent", "label", "note", "provenance", "createdAt",
] as const;

export function readExcerptRecord(raw: unknown, sessionId: string, id: string): ExcerptRecord | null {
  const record = exactObject(raw, RECORD_KEYS);
  if (!record || record.schemaVersion !== EXCERPT_SCHEMA_VERSION || record.id !== id || record.sessionId !== sessionId
    || (record.sessionKind !== "teaching" && record.sessionKind !== "practice")
    || (record.planId !== null && !isPlanId(record.planId))
    || record.provenance !== EXCERPT_PROVENANCE || !isTimestamp(record.createdAt)) return null;
  const source = readExcerptSource(record.source);
  const selector = readExcerptSelector(record.selector);
  const intent = EXCERPT_INTENTS.find((option) => option === record.intent);
  if (!source || !selector || !isExcerptText(record.text) || !intent
    || typeof record.label !== "string" || record.label.length > EXCERPT_LIMITS.label
    || record.label !== record.label.trim() || hasLoneSurrogate(record.label) || !isNote(record.note)) return null;
  return {
    schemaVersion: EXCERPT_SCHEMA_VERSION, id, planId: record.planId, sessionId, sessionKind: record.sessionKind,
    source, selector, text: record.text, intent, label: record.label, note: record.note,
    provenance: EXCERPT_PROVENANCE, createdAt: record.createdAt,
  };
}

