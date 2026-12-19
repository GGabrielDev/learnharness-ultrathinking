/** The only module that knows the current file-store transport. */
import {
  IntegrationError,
  INTEGRATION_API_VERSION,
} from "../vendor/learning-path/src/integration/api.ts";
import {
  createFileStoreIntegration,
  discoverLearningPathDataDirectory,
} from "../vendor/learning-path/src/integration/reader.ts";
import { DETAIL_LIMIT, PAGE_SIZE } from "./browser.ts";
import type { BrowserChoice, BrowserRequest, BrowserResult, Preview, StoreFailure } from "./browser.ts";
import type { CompanionDiagnostics } from "./diagnostics.ts";
import type { SourceAnchor } from "./attempt.ts";
import type { PlanUnit } from "./practice.ts";
import { isNativeChatId } from "./sessions.ts";
import type { SessionLink } from "./sessions.ts";

function failureStatus(error: unknown): StoreFailure {
  if (error instanceof IntegrationError) {
    switch (error.code) {
      case "storeNotFound": return "missing";
      case "unsupportedVersion": return "incompatible";
      case "corruptRecord": return "corrupt";
    }
  }
  return "unavailable";
}

function bounded(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // If the boundary lands inside a surrogate pair, omit the whole character.
  const end = limit - 1;
  const split = (text.charCodeAt(end) & 0xfc00) === 0xdc00;
  return `${text.slice(0, end - Number(split))}…`;
}

function projectSourceAnchor({ reference, chapter, section, pages }: SourceAnchor): SourceAnchor {
  return {
    reference: bounded(reference, 200),
    ...(chapter === undefined ? {} : { chapter: bounded(chapter, 160) }),
    ...(section === undefined ? {} : { section: bounded(section, 160) }),
    ...(pages === undefined ? {} : { pages: bounded(pages, 160) }),
  };
}

function page(rows: readonly BrowserChoice[] | null, offset: number): BrowserResult {
  if (!rows) return { status: "stale" };
  return {
    status: "list",
    page: {
      items: rows.slice(offset, offset + PAGE_SIZE).map(({ id, title }) => ({ id, title: bounded(title, 200) })),
      total: rows.length,
    },
  };
}

function preview<T, U>(rows: readonly T[], project: (row: T) => U): Preview<U> {
  return { items: rows.slice(0, DETAIL_LIMIT).map(project), total: rows.length };
}

export function openLearningPathBackend(pluginDirectory: string) {
  const integration = createFileStoreIntegration({
    dataDirectory: discoverLearningPathDataDirectory(pluginDirectory),
  });
  const base = { transport: "learning-path-file-store", apiVersion: INTEGRATION_API_VERSION } as const;
  const failure = (status: CompanionDiagnostics["status"]): CompanionDiagnostics => ({
    ...base, status, capabilities: [], pathCount: null,
  });

  return {
    diagnose(): CompanionDiagnostics {
      try {
        const capabilities = integration.getCapabilities();
        if (!capabilities.includes("paths")) return failure("missing");
        // The probe verifies path records as well as directory discovery. Upstream
        // v1 has no paginated listing; only the count (not the records) crosses RPC.
        const pathCount = integration.listPaths().length;
        return { ...base, status: pathCount === 0 ? "empty" : "ready", capabilities, pathCount };
      } catch (error) {
        return failure(failureStatus(error));
      }
    },

    practiceUnit(unit: PlanUnit): { status: "unit"; title: string } | { status: "stale" | "provider_unavailable" } {
      try {
        const node = integration.getNode(unit.pathId, unit.nodeId);
        return node?.moduleId === unit.moduleId ? { status: "unit", title: bounded(node.title, 200) } : { status: "stale" };
      } catch {
        return { status: "provider_unavailable" };
      }
    },

    attemptUnit(pathId: string, nodeId: string): { status: "unit"; title: string; sourceAnchor: SourceAnchor }
      | { status: "stale" | "provider_unavailable" } {
      try {
        const node = integration.getNode(pathId, nodeId);
        return node ? { status: "unit", title: bounded(node.title, 200), sourceAnchor: projectSourceAnchor(node.sourceAnchor) }
          : { status: "stale" };
      } catch {
        return { status: "provider_unavailable" };
      }
    },

    artifactUnit(pathId: string, nodeId: string): { status: "current" }
      | { status: "stale" | "provider_unavailable" } {
      try {
        return integration.getNode(pathId, nodeId) ? { status: "current" } : { status: "stale" };
      } catch {
        return { status: "provider_unavailable" };
      }
    },

    available(): boolean {
      try {
        return integration.getCapabilities().includes("paths");
      } catch {
        return false;
      }
    },

    sessionUnit(pathId: string, nodeId: string): {
      status: "ready"; title: string; sourceAnchor: SourceAnchor; links: readonly SessionLink[];
    } | { status: "unit_missing" | "provider_unavailable" } {
      try {
        const node = integration.getNode(pathId, nodeId);
        if (!node) return { status: "unit_missing" };
        const links = new Map<string, SessionLink>();
        for (const { chatId, kind, label } of node.childSessions) {
          if (isNativeChatId(chatId) && !links.has(chatId)) links.set(chatId, { chatId, kind, label: bounded(label, 200) });
        }
        return { status: "ready", title: bounded(node.title, 200), sourceAnchor: projectSourceAnchor(node.sourceAnchor), links: [...links.values()] };
      } catch {
        return { status: "provider_unavailable" };
      }
    },

    linkedSessions(pathId: string, nodeId: string): { status: "ready"; links: readonly SessionLink[] }
      | { status: "unit_missing" | "provider_unavailable" } {
      try {
        const node = integration.getNode(pathId, nodeId);
        if (!node) return { status: "unit_missing" };
        const links = new Map<string, SessionLink>();
        for (const { chatId, kind, label } of node.childSessions) {
          if (isNativeChatId(chatId) && !links.has(chatId)) links.set(chatId, { chatId, kind, label: bounded(label, 200) });
        }
        return { status: "ready", links: [...links.values()] };
      } catch {
        return { status: "provider_unavailable" };
      }
    },

    browse(request: BrowserRequest): BrowserResult {
      try {
        switch (request.kind) {
          // The upstream API reads full lists; only the projected page crosses RPC.
          case "paths": return page(integration.listPaths(), request.offset);
          case "modules": return page(integration.listModules(request.pathId), request.offset);
          case "nodes": return page(integration.listNodes(request.pathId, request.moduleId), request.offset);
          case "node": {
            const { pathId, moduleId, nodeId } = request;
            const node = integration.getNode(pathId, nodeId);
            if (!node || node.moduleId !== moduleId) return { status: "stale" };
            const errors = integration.listOpenErrors(pathId, nodeId);
            const pivots = integration.listPendingPivots(pathId);
            if (!errors || !pivots) return { status: "stale" };
            return {
              status: "node",
              node: {
                title: bounded(node.title, 200), goal: bounded(node.goal, 800),
                type: node.type, progression: node.progression,
                sourceAnchor: projectSourceAnchor(node.sourceAnchor),
                errors: preview(errors, ({ category, summary }) => ({ category, summary: bounded(summary, 400) })),
                pivots: preview(pivots.filter((pivot) => pivot.nodeId === nodeId), ({ proposalType, title, rationale }) => ({
                  proposalType, title: bounded(title, 200), rationale: bounded(rationale, 400),
                })),
                sessions: preview(node.childSessions, ({ chatId, kind, label, createdAt }) => ({
                  chatId, kind, label: bounded(label, 200), createdAt,
                })),
              },
            };
          }
        }
      } catch (error) {
        return { status: failureStatus(error) };
      }
    },
  };
}
