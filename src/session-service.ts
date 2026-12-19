import type { PluginBackendContext } from "learnharness-plugin-api";
import type { openLearningPathBackend } from "./learning-path.ts";
import type { openPracticeStore } from "./practice-store.ts";
import { openSessionStore } from "./session-store.ts";
import { readSessionRequest, SESSION_LIMIT, SESSION_OPERATION, SESSION_PAGE_SIZE } from "./sessions.ts";
import type { DiscoveryStatus, SessionAvailability, SessionKind, SessionLink, SessionResult, SessionRow } from "./sessions.ts";

function isHostSessionSummary(value: unknown): value is { readonly id: string; readonly kind: "teach" | "practice" } {
  if (value === null || typeof value !== "object") return false;
  const record = value as { readonly id?: unknown; readonly kind?: unknown };
  return typeof record.id === "string" && (record.kind === "teach" || record.kind === "practice");
}
export function registerPlanSessions(ctx: PluginBackendContext, practice: ReturnType<typeof openPracticeStore>,
  provider: ReturnType<typeof openLearningPathBackend>): () => void {
  const store = openSessionStore(ctx.dataDirectory);
  return ctx.handle(SESSION_OPERATION, (input): SessionResult => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    const request = readSessionRequest(input);
    if (!request) return { status: "invalid" };
    try {
      const { planId } = request;
      const saved = practice.get(planId);
      if (saved.status !== "plan") return { status: "plan_unavailable" };
      const stored = store.read(planId);
      if (stored.status !== "record" && stored.status !== "not_found") return { status: stored.status };
      const remembered = stored.status === "record" ? stored.record : [];
      if (request.kind === "forget") {
        const filtered = remembered.filter(({ chatId }) => chatId !== request.chatId);
        if (filtered.length !== remembered.length) store.save(planId, filtered, false);
        return { status: "removed" };
      }

      const unit = provider.linkedSessions(saved.plan.pathId, saved.plan.nodeId);
      if (unit.status !== "ready" && request.kind !== "list") return { status: unit.status };
      const links = new Map((unit.status === "ready" ? unit.links : []).map((link) => [link.chatId, link]));
      const savedById = new Map(remembered.map((item) => [item.chatId, item]));
      if (request.kind !== "list" && !links.has(request.chatId)) return { status: "unlinked" };
      const candidates = request.kind === "list" ? [...links.values()].filter(({ chatId }) => !savedById.has(chatId)) : [];
      const page = request.kind === "list" ? candidates.slice(request.offset, request.offset + SESSION_PAGE_SIZE) : [];
      const ids = new Set(request.kind === "list"
        ? [...page, ...remembered].map(({ chatId }) => chatId).filter((id) => links.has(id))
        : [request.chatId]);
      const native = new Map<string, SessionKind>();
      let discovery: DiscoveryStatus = unit.status;
      if (ids.size) {
        try {
          // Only summary IDs and kinds for this unit are retained. No transcripts.
          for (const item of ctx.learning.listSessions()) {
            if (isHostSessionSummary(item) && ids.has(item.id)) {
              native.set(item.id, item.kind === "teach" ? "teaching" : "practice");
            }
          }
        } catch {
          discovery = "host_unavailable";
        }
      }
      function availability(link: SessionLink, current = links.get(link.chatId)): SessionAvailability {
        if (unit.status !== "ready") return "unverified";
        if (!current) return "unlinked";
        if (current.kind !== link.kind) return "kind_changed";
        if (discovery === "host_unavailable") return "unverified";
        const kind = native.get(link.chatId);
        return !kind ? "missing" : kind !== current.kind ? "kind_changed" : "available";
      }
      if (request.kind === "list") {
        const row = (link: SessionLink): SessionRow => ({ ...link, availability: availability(link) });
        return { status: "list", discovery, remembered: remembered.map(row), candidates: page.map(row), total: candidates.length };
      }

      const link = links.get(request.chatId)!;
      const previous = savedById.get(link.chatId);
      const state = availability(previous ?? link, link);
      if (state !== "available") return { status: state === "unverified" ? "host_unavailable" : state };
      if (request.kind === "open") return { status: "open", chatId: link.chatId };
      if (previous) return { status: "saved" };
      if (remembered.length >= SESSION_LIMIT) return { status: "limit" };
      store.save(planId, [...remembered, { ...link, rememberedAt: new Date().toISOString() }], stored.status === "not_found");
      return { status: "saved" };
    } catch {
      return { status: "unavailable" };
    }
  });
}
