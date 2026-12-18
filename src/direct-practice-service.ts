import type { PluginBackendContext } from "learnharness-plugin-api";
import { openDirectPracticeStore } from "./direct-practice-store.ts";
import { DIRECT_OPERATION, readDirectRequest } from "./direct-practice.ts";
import type { DirectFailure, DirectResult } from "./direct-practice.ts";
import type { openLearningPathBackend } from "./learning-path.ts";
import type { openPracticeStore } from "./practice-store.ts";
import type { SessionKind } from "./sessions.ts";

function isSummary(value: unknown): value is { readonly id: string; readonly kind: "teach" | "practice" } {
  if (!value || typeof value !== "object") return false;
  const row = value as { id?: unknown; kind?: unknown };
  return typeof row.id === "string" && (row.kind === "teach" || row.kind === "practice");
}
function sessionStatus(ctx: PluginBackendContext, session: { chatId: string; sessionKind: SessionKind }): DirectFailure | "ok" {
  try {
    const summaries = ctx.learning.listSessions();
    if (!Array.isArray(summaries)) return "session_unavailable";
    const found = summaries.find((item) => isSummary(item) && item.id === session.chatId);
    if (!found) return "session_missing";
    const kind = found.kind === "teach" ? "teaching" : "practice";
    return kind === session.sessionKind ? "ok" : "session_kind_changed";
  } catch { return "session_unavailable"; }
}
export function registerDirectPractice(
  ctx: PluginBackendContext,
  practice: ReturnType<typeof openPracticeStore>,
  provider: ReturnType<typeof openLearningPathBackend>,
): () => void {
  const store = openDirectPracticeStore(ctx.dataDirectory);
  const active = () => { if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active."); };
  const handle = ctx.handle(DIRECT_OPERATION, (input): DirectResult => {
    active();
    const request = readDirectRequest(input);
    if (!request) return { status: "invalid" };
    const planResult = practice.get(request.planId);
    if (planResult.status !== "plan") return { status: planResult.status === "list" ? "unavailable" : planResult.status };
    const plan = planResult.plan;
    if (request.kind === "list" || request.kind === "get") {
      try { return store(plan, request, plan.unitTitle); } catch { return { status: "unavailable" }; }
    }
    if (request.planRevision !== plan.revision) return { status: "conflict" };
    const unit = provider.artifactUnit(plan.pathId, plan.nodeId);
    if (unit.status !== "current") return { status: unit.status };
    if (request.session) {
      const status = sessionStatus(ctx, request.session);
      if (status !== "ok") return { status };
      if (request.session.sessionKind === "teaching" || request.session.sessionKind === "practice") {
        const linked = provider.sessionUnit(plan.pathId, plan.nodeId);
        if (linked.status === "unit_missing") return { status: "stale" };
        if (linked.status !== "ready") return { status: "provider_unavailable" };
        const link = linked.links.find((entry) => entry.chatId === request.session!.chatId);
        if (!link) return { status: "unlinked" };
        if (link.kind !== request.session.sessionKind) return { status: "session_kind_changed" };
      }
    }
    try { return store(plan, request, plan.unitTitle); } catch { return { status: "unavailable" }; }
  });
  return () => handle();
}
