import type { PluginBackendContext } from "learnharness-plugin-api";
import { registerArtifactReviews } from "./artifact-service.ts";
import { registerDirectPractice } from "./direct-practice-service.ts";
import { registerExperiments } from "./experiment-service.ts";
import { registerCompanion } from "./companion-service.ts";
import { ATTEMPT_OPERATION, readAttemptRequest } from "./attempt.ts";
import type { AttemptResult } from "./attempt.ts";
import { openAttemptStore } from "./attempt-store.ts";
import { BROWSER_OPERATION } from "./browser.ts";
import type { BrowserRequest } from "./browser.ts";
import { DIAGNOSTICS_OPERATION } from "./diagnostics.ts";
import { openLearningPathBackend } from "./learning-path.ts";
import { isLearningPathId, PRACTICE_OPERATION, readPlanRequest } from "./practice.ts";
import type { PlanResult } from "./practice.ts";
import { openPracticeStore } from "./practice-store.ts";
import { registerPlanSessions } from "./session-service.ts";

/** IDs follow Learning Path v1's identifier syntax; no caller-supplied store paths. */
function readId(value: unknown): string {
  if (!isLearningPathId(value)) {
    throw new Error("Invalid Learning Path identifier.");
  }
  return value;
}

function readBrowserRequest(input: unknown): BrowserRequest {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Invalid browser request.");
  }
  const { kind, pathId, moduleId, nodeId, offset } = input as Record<string, unknown>;
  if (kind === "node") return { kind, pathId: readId(pathId), moduleId: readId(moduleId), nodeId: readId(nodeId) };
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Invalid browser page offset.");
  }
  switch (kind) {
    case "paths": return { kind, offset };
    case "modules": return { kind, offset, pathId: readId(pathId) };
    case "nodes": return { kind, offset, pathId: readId(pathId), moduleId: readId(moduleId) };
    default: throw new Error("Invalid browser request.");
  }
}

export function activate(ctx: PluginBackendContext): () => void {
  const provider = openLearningPathBackend(ctx.directory);
  const disposeDiagnostics = ctx.handle(DIAGNOSTICS_OPERATION, (input) => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    if (input !== undefined && input !== null) throw new Error("Diagnostics takes no input.");
    return provider.diagnose();
  });
  const disposeBrowser = ctx.handle(BROWSER_OPERATION, (input) => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    return provider.browse(readBrowserRequest(input));
  });
  const practice = openPracticeStore(ctx.dataDirectory);
  const disposePractice = ctx.handle(PRACTICE_OPERATION, (input): PlanResult => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    const request = readPlanRequest(input);
    if (!request) return { status: "invalid" };
    try {
      switch (request.kind) {
        case "list": return practice.list(request.offset);
        case "get": return practice.get(request.id);
        case "update": return practice.update(request.id, request.revision, request.fields);
        case "create": {
          const unit = provider.practiceUnit(request.unit);
          return unit.status === "unit" ? practice.create(request.unit, unit.title, request.fields) : { status: unit.status };
        }
      }
    } catch {
      return { status: "unavailable" };
    }
  });
  const attempts = openAttemptStore(ctx.dataDirectory);
  const disposeAttempts = ctx.handle(ATTEMPT_OPERATION, (input): AttemptResult => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    const request = readAttemptRequest(input);
    if (!request) return { status: "invalid" };
    try {
      switch (request.kind) {
        case "list": return attempts.list(request.planId);
        case "get": return attempts.get(request.planId, request.id);
        case "submit": return attempts.submit(request.planId, request.id, request.answers, request.evidence);
        case "generate": {
          const result = practice.get(request.planId);
          if (result.status !== "plan") return { status: result.status === "list" ? "unavailable" : result.status };
          if (result.plan.revision !== request.revision) return { status: "conflict" };
          const unit = provider.attemptUnit(result.plan.pathId, result.plan.nodeId);
          return unit.status === "unit"
            ? attempts.generate(result.plan, unit.sourceAnchor, unit.title, request.format, request.count)
            : { status: unit.status };
        }
      }
    } catch {
      return { status: "unavailable" };
    }
  });
  const disposeSessions = registerPlanSessions(ctx, practice, provider);
  const disposeArtifacts = registerArtifactReviews(ctx, practice, provider);
  const disposeDirectPractice = registerDirectPractice(ctx, practice, provider);
  const disposeExperiments = registerExperiments(ctx, practice, provider);
  const disposeCompanion = registerCompanion(ctx, practice, provider);
  return () => {
    disposeCompanion();
    disposeExperiments();
    disposeDirectPractice();
    disposeArtifacts();
    disposeSessions();
    disposeAttempts();
    disposePractice();
    disposeBrowser();
    disposeDiagnostics();
  };
}
