import type { PluginBackendContext } from "learnharness-plugin-api";
import type { openLearningPathBackend } from "./learning-path.ts";
import { openExcerptStore } from "./excerpt-store.ts";
import { EXCERPT_OPERATION, readExcerptRequest } from "./excerpts.ts";
import type { ExcerptFailure, ExcerptRequest, ExcerptResult } from "./excerpts.ts";
import type { openPracticeStore } from "./practice-store.ts";
import { openSessionStore } from "./session-store.ts";
import {
  SESSION_PLAN_CANDIDATE_LIMIT, SESSION_PLAN_OPERATION, SESSION_PLAN_SCAN_LIMIT, readSessionPlansRequest,
} from "./session-companion.ts";
import type {
  SessionCompanionState, SessionPlanAvailability, SessionPlanCandidate, SessionPlanIssues, SessionPlansResult,
  SessionPlanUnitState,
} from "./session-companion.ts";
import type { SessionAssociation, SessionKind, SessionLink } from "./sessions.ts";
import type { RecordRead } from "./record-files.ts";

function isHostSessionSummary(value: unknown): value is { readonly id: string; readonly kind: "teach" | "practice" } {
  if (value === null || typeof value !== "object") return false;
  const record = value as { readonly id?: unknown; readonly kind?: unknown };
  return typeof record.id === "string" && (record.kind === "teach" || record.kind === "practice");
}

function deriveState(
  sessionState: "current" | "missing" | "kind_changed" | "host_unavailable",
  providerState: "ready" | "provider_unavailable",
  candidates: readonly SessionPlanCandidate[],
  issues: SessionPlanIssues,
): SessionCompanionState {
  if (sessionState === "missing") return "missing";
  if (sessionState === "kind_changed") return "kind_changed";
  if (sessionState === "host_unavailable") return "unverified";
  if (candidates.some((candidate) => candidate.availability === "verified")) return "linked";
  if (candidates.length > 0) {
    const availability = new Set(candidates.map((candidate) => candidate.availability));
    if (availability.has("unverified")) return providerState === "provider_unavailable" ? "provider_unavailable" : "unverified";
    if (availability.has("kind_changed")) return "kind_changed";
    if (candidates.every((candidate) => candidate.availability === "plan_corrupt")) return "corrupt";
    if (candidates.every((candidate) => candidate.availability === "plan_incompatible")) return "incompatible";
    if (candidates.every((candidate) => candidate.availability === "plan_unavailable")) return "unavailable";
    return "stale";
  }
  if (providerState === "provider_unavailable") return "provider_unavailable";
  if (issues.corrupt > 0) return "corrupt";
  if (issues.incompatible > 0) return "incompatible";
  if (issues.unavailable > 0) return "unavailable";
  return "unlinked";
}

export function registerCompanion(
  ctx: PluginBackendContext,
  practice: ReturnType<typeof openPracticeStore>,
  provider: ReturnType<typeof openLearningPathBackend>,
): () => void {
  const sessions = openSessionStore(ctx.dataDirectory);
  const excerpts = openExcerptStore(ctx.dataDirectory);
  const active = () => { if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active."); };

  function resolvePlans(input: unknown): SessionPlansResult {
    active();
    const request = readSessionPlansRequest(input);
    if (!request) return { status: "invalid" };
    const { chatId, sessionKind } = request;
    let sessionState: "current" | "missing" | "kind_changed" | "host_unavailable";
    try {
      const summaries = ctx.learning.listSessions();
      if (!Array.isArray(summaries)) throw new Error("Invalid session summary list.");
      let found: SessionKind | undefined;
      for (const summary of summaries) {
        if (!isHostSessionSummary(summary) || summary.id !== chatId) continue;
        found = summary.kind === "teach" ? "teaching" : "practice";
        break;
      }
      sessionState = found === undefined ? "missing" : found === sessionKind ? "current" : "kind_changed";
    } catch {
      sessionState = "host_unavailable";
    }
    let providerState: "ready" | "provider_unavailable" = provider.available() ? "ready" : "provider_unavailable";
    const issues = { corrupt: 0, incompatible: 0, unavailable: 0 };
    const recordIssue = (status: string) => {
      if (status === "corrupt" || status === "incompatible" || status === "unavailable") issues[status] += 1;
    };
    const candidates: SessionPlanCandidate[] = [];
    let total = 0;
    let scanned: { ids: string[]; truncated: boolean };
    try {
      scanned = practice.scanIds(SESSION_PLAN_SCAN_LIMIT);
    } catch {
      return {
        status: "resolved", state: "unavailable", sessionState, providerState,
        candidates: [], total: 0, truncated: false, issues: { corrupt: 0, incompatible: 0, unavailable: 1 },
      };
    }
    let truncated = scanned.truncated;
    for (const planId of scanned.ids) {
      let planRead: ReturnType<typeof practice.get>;
      try { planRead = practice.get(planId); }
      catch { planRead = { status: "unavailable" }; }
      if (planRead.status === "not_found" || planRead.status === "list") continue;
      const plan = planRead.status === "plan" ? planRead.plan : null;
      const planState = planRead.status === "plan" ? "ready" : planRead.status;
      if (plan === null) recordIssue(planState);

      let stored: RecordRead<readonly SessionAssociation[]>;
      try { stored = sessions.read(planId); }
      catch { stored = { status: "unavailable" }; }
      if (stored.status !== "record" && stored.status !== "not_found") recordIssue(stored.status);
      const remembered = stored.status === "record" ? stored.record.find((entry) => entry.chatId === chatId) : undefined;

      let unitState: SessionPlanUnitState = "unknown";
      let sourceAnchor: SessionPlanCandidate["sourceAnchor"] = null;
      let providerLink: SessionLink | undefined;
      if (plan) {
        if (providerState === "ready") {
          const unit = provider.sessionUnit(plan.pathId, plan.nodeId);
          if (unit.status === "ready") {
            unitState = "current";
            sourceAnchor = unit.sourceAnchor;
            providerLink = unit.links.find((link) => link.chatId === chatId);
          } else if (unit.status === "unit_missing") {
            unitState = "stale";
          } else {
            unitState = "provider_unavailable";
            providerState = "provider_unavailable";
          }
        } else {
          unitState = "provider_unavailable";
        }
      }
      if (!remembered && !providerLink) continue;

      let availability: SessionPlanAvailability;
      if (!plan) {
        availability = planState === "corrupt" ? "plan_corrupt"
          : planState === "incompatible" ? "plan_incompatible" : "plan_unavailable";
      } else if (sessionState === "missing") {
        availability = "session_missing";
      } else if (sessionState === "kind_changed"
        || (remembered && remembered.kind !== sessionKind)
        || (providerLink && providerLink.kind !== sessionKind)) {
        availability = "kind_changed";
      } else if (unitState === "stale") {
        availability = "stale";
      } else if (providerState === "provider_unavailable") {
        availability = "unverified";
      } else if (providerLink && providerLink.kind === sessionKind && unitState === "current") {
        availability = sessionState === "current" ? "verified" : "unverified";
      } else if (remembered && unitState === "current") {
        availability = sessionState === "current" ? "unlinked" : "unverified";
      } else {
        availability = "unverified";
      }
      const linkSource = remembered && providerLink ? "both" : remembered ? "remembered" : "provider";
      candidates.push({
        planId, availability, linkSource,
        plan: plan ? {
          objective: plan.objective, method: plan.method, attemptStatus: plan.attemptStatus,
          evidence: plan.evidence, unitTitle: plan.unitTitle, revision: plan.revision, updatedAt: plan.updatedAt,
        } : null,
        sourceAnchor: unitState === "current" ? sourceAnchor : null,
        unitState,
      });
      total += 1;
      if (candidates.length >= SESSION_PLAN_CANDIDATE_LIMIT) { truncated = true; break; }
    }
    return {
      status: "resolved", state: deriveState(sessionState, providerState, candidates, issues),
      sessionState, providerState, candidates: candidates.slice(0, SESSION_PLAN_CANDIDATE_LIMIT),
      total, truncated, issues,
    };
  }

  type LinkCheck = { readonly ok: true } | { readonly ok: false; readonly status: ExcerptFailure };
  type SessionCheck = LinkCheck;

  /** Re-read the live public host session summary at save time without requesting transcripts. */
  function verifyNativeSession(chatId: string, sessionKind: SessionKind): SessionCheck {
    let summaries: unknown;
    try { summaries = ctx.learning.listSessions(); }
    catch { return { ok: false, status: "session_unavailable" }; }
    if (!Array.isArray(summaries)) return { ok: false, status: "session_unavailable" };
    let liveKind: SessionKind | undefined;
    for (const summary of summaries) {
      if (!isHostSessionSummary(summary) || summary.id !== chatId) continue;
      liveKind = summary.kind === "teach" ? "teaching" : "practice";
      break;
    }
    if (liveKind === undefined) return { ok: false, status: "session_missing" };
    return liveKind === sessionKind ? { ok: true } : { ok: false, status: "session_kind_changed" };
  }

  function verifyPlanLink(planId: string, chatId: string, sessionKind: SessionKind): LinkCheck {
    const planRead = practice.get(planId);
    if (planRead.status !== "plan") {
      switch (planRead.status) {
        case "not_found": return { ok: false, status: "plan_not_found" };
        case "corrupt": return { ok: false, status: "plan_corrupt" };
        case "incompatible": return { ok: false, status: "plan_incompatible" };
        default: return { ok: false, status: "plan_unavailable" };
      }
    }
    let stored: RecordRead<readonly SessionAssociation[]>;
    try { stored = sessions.read(planId); } catch { stored = { status: "unavailable" }; }
    let linkIssue: ExcerptFailure | null = null;
    if (stored.status === "corrupt") linkIssue = "links_corrupt";
    else if (stored.status === "incompatible") linkIssue = "links_incompatible";
    else if (stored.status === "unavailable") linkIssue = "links_unavailable";
    const remembered = stored.status === "record" ? stored.record.find((entry) => entry.chatId === chatId) : undefined;

    if (!provider.available()) return { ok: false, status: linkIssue ?? "provider_unavailable" };
    const unit = provider.sessionUnit(planRead.plan.pathId, planRead.plan.nodeId);
    if (unit.status === "unit_missing") return { ok: false, status: "plan_stale" };
    if (unit.status !== "ready") return { ok: false, status: linkIssue ?? "provider_unavailable" };
    const link = unit.links.find((entry) => entry.chatId === chatId);
    if (!link) {
      if (linkIssue) return { ok: false, status: linkIssue };
      if (remembered) return { ok: false, status: remembered.kind === sessionKind ? "plan_unlinked" : "kind_changed" };
      return { ok: false, status: "plan_unlinked" };
    }
    return link.kind === sessionKind ? { ok: true } : { ok: false, status: "kind_changed" };
  }

  function excerptsCall(input: unknown): ExcerptResult {
    active();
    const request: ExcerptRequest | null = readExcerptRequest(input);
    if (!request) return { status: "invalid" };
    if (request.kind === "list") {
      try { return excerpts.list(request.sessionId); }
      catch { return { status: "unavailable" }; }
    }
    let session: SessionCheck;
    try { session = verifyNativeSession(request.sessionId, request.sessionKind); }
    catch { session = { ok: false, status: "session_unavailable" }; }
    if (!session.ok) return { status: session.status };
    active();
    if (request.planId !== null) {
      let link: LinkCheck;
      try { link = verifyPlanLink(request.planId, request.sessionId, request.sessionKind); }
      catch { link = { ok: false, status: "plan_unavailable" }; }
      if (!link.ok) return { status: link.status };
      active();
    }
    try { return excerpts.create(request); }
    catch { return { status: "unavailable" }; }
  }

  const unregisterPlans = ctx.handle(SESSION_PLAN_OPERATION, resolvePlans);
  const unregisterExcerpts = ctx.handle(EXCERPT_OPERATION, excerptsCall);
  return () => {
    unregisterExcerpts();
    unregisterPlans();
  };
}
