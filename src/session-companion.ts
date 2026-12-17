/** Contracts and validation for resolving saved practice plans linked to a native session. */
import type { SourceAnchor } from "./attempt.ts";
import { exactObject, type PlanFields, type PracticePlan } from "./practice.ts";
import { isNativeChatId, type SessionKind } from "./sessions.ts";

export const SESSION_PLAN_OPERATION = "companion.sessionPlans";
export const SESSION_PLAN_SCAN_LIMIT = 100;
export const SESSION_PLAN_CANDIDATE_LIMIT = 25;

export type SessionCompanionState =
  | "linked"
  | "unlinked"
  | "missing"
  | "kind_changed"
  | "stale"
  | "unverified"
  | "provider_unavailable"
  | "corrupt"
  | "incompatible"
  | "unavailable";

export type SessionPlanAvailability =
  | "verified"
  | "unverified"
  | "stale"
  | "unlinked"
  | "kind_changed"
  | "session_missing"
  | "plan_corrupt"
  | "plan_incompatible"
  | "plan_unavailable";

export type SessionPlanLinkSource = "remembered" | "provider" | "both";
export type SessionPlanUnitState = "current" | "stale" | "provider_unavailable" | "unknown";
export type PlanMethod = PlanFields["method"];
export type PlanAttemptStatus = PlanFields["attemptStatus"];
export type SessionPlanSummary = Pick<PracticePlan, "objective" | "method" | "attemptStatus" | "evidence" | "unitTitle" | "revision" | "updatedAt">;

export interface SessionPlanCandidate {
  readonly planId: string;
  readonly availability: SessionPlanAvailability;
  readonly linkSource: SessionPlanLinkSource;
  /** Null when the saved plan record itself is unreadable; never invented. */
  readonly plan: SessionPlanSummary | null;
  /** Only present when Learning Path still resolves the referenced unit. */
  readonly sourceAnchor: SourceAnchor | null;
  readonly unitState: SessionPlanUnitState;
}

export interface SessionPlanIssues {
  readonly corrupt: number;
  readonly incompatible: number;
  readonly unavailable: number;
}

export type SessionPlansResult =
  | {
    readonly status: "resolved";
    readonly state: SessionCompanionState;
    readonly sessionState: "current" | "missing" | "kind_changed" | "host_unavailable";
    readonly providerState: "ready" | "provider_unavailable";
    readonly candidates: readonly SessionPlanCandidate[];
    readonly total: number;
    readonly truncated: boolean;
    readonly issues: SessionPlanIssues;
  }
  | { readonly status: "invalid" };

export type SessionPlansRequest = { readonly kind: "resolve"; readonly chatId: string; readonly sessionKind: SessionKind };

export function readSessionPlansRequest(input: unknown): SessionPlansRequest | null {
  const data = exactObject(input, ["kind", "chatId", "sessionKind"]);
  if (!data || data.kind !== "resolve" || !isNativeChatId(data.chatId)
    || (data.sessionKind !== "teaching" && data.sessionKind !== "practice")) return null;
  return { kind: "resolve", chatId: data.chatId, sessionKind: data.sessionKind };
}

export const sessionCompanionStateText: Record<SessionCompanionState, string> = {
  linked: "A saved practice plan is linked to this session.",
  unlinked: "No saved practice plan is linked to this session. Saved plans are unchanged.",
  missing: "This session was not found in LearnHarness's saved session summaries. Remembered links are shown as unverified.",
  kind_changed: "This session's type no longer matches the saved link. Verify the plan before using it.",
  stale: "The linked plan's Learning Path unit is stale or no longer linked. Saved plan context is shown without a verified source anchor.",
  unverified: "The session link could not be verified because LearnHarness session summaries or Learning Path are unavailable.",
  provider_unavailable: "Learning Path is unavailable. Remembered plan links are shown without a verified unit or source anchor.",
  corrupt: "A saved record linked to this session is invalid and was not changed.",
  incompatible: "A saved record linked to this session uses a newer schema and was not changed.",
  unavailable: "Ultrathinking could not read saved plan links. Try again.",
};

export const planAvailabilityText: Record<SessionPlanAvailability, string> = {
  verified: "Linked and verified",
  unverified: "Link not verified",
  stale: "Unit is stale in Learning Path",
  unlinked: "No longer linked in Learning Path",
  kind_changed: "Session type no longer matches",
  session_missing: "Session not found in LearnHarness",
  plan_corrupt: "Saved plan record is invalid",
  plan_incompatible: "Saved plan record uses a newer schema",
  plan_unavailable: "Saved plan record could not be read",
};
