import type { PluginBackendContext } from "learnharness-plugin-api";
import { openExperimentStore } from "./experiment-store.ts";
import {
  EXPERIMENT_COMPARE_SCAN_LIMIT, EXPERIMENT_OPERATION, MAX_EXPERIMENT_EXPORT_BYTES, buildExperimentExport,
  compareExperimentSources, readExperimentRequest,
} from "./experiments.ts";
import type {
  ExperimentComparisonIssues, ExperimentFailure, ExperimentRecordSource, ExperimentRequest, ExperimentResult,
} from "./experiments.ts";
import type { openLearningPathBackend } from "./learning-path.ts";
import type { openPracticeStore } from "./practice-store.ts";
import type { PlanResult, PracticePlan } from "./practice.ts";

function planFailure(result: Exclude<PlanResult, { status: "plan" }>): ExperimentFailure {
  return result.status === "list" ? "unavailable" : result.status;
}
function isRecordIssue(status: string): status is "corrupt" | "incompatible" | "unavailable" {
  return status === "corrupt" || status === "incompatible" || status === "unavailable";
}

export function registerExperiments(
  ctx: PluginBackendContext,
  practice: ReturnType<typeof openPracticeStore>,
  provider: ReturnType<typeof openLearningPathBackend>,
): () => void {
  const store = openExperimentStore(ctx.dataDirectory);
  const active = () => { if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active."); };

  function planFor(planId: string): { ok: true; plan: PracticePlan } | { ok: false; result: { status: ExperimentFailure } } {
    const result = practice.get(planId);
    return result.status === "plan" ? { ok: true, plan: result.plan }
      : { ok: false, result: { status: planFailure(result) } };
  }

  function exportExperiment(planId: string, experimentId: string, plan: PracticePlan): ExperimentResult {
    const stored = store.read(planId);
    if (stored.status !== "record") return stored;
    const journal = stored.record;
    if (journal.pathId !== plan.pathId || journal.nodeId !== plan.nodeId) return { status: "stale" };
    const experiment = journal.experiments.find(({ id }) => id === experimentId);
    if (!experiment) return { status: "not_found" };
    const source: ExperimentRecordSource = {
      planId, pathId: journal.pathId, nodeId: journal.nodeId, unitTitle: journal.unitTitle, experiment,
    };
    const content = `${JSON.stringify(buildExperimentExport(source), null, 2)}\n`;
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > MAX_EXPERIMENT_EXPORT_BYTES) return { status: "limit" };
    return {
      status: "export", filename: `ultrathinking-experiment-${experiment.id}.json`,
      mediaType: "application/json", content, bytes,
    };
  }

  function compareAll(filters: Extract<ExperimentRequest, { kind: "compare" }>["filters"]): ExperimentResult {
    let scanned: { ids: string[]; truncated: boolean };
    try { scanned = practice.scanIds(EXPERIMENT_COMPARE_SCAN_LIMIT); }
    catch {
      const empty = compareExperimentSources([], filters);
      return {
        status: "comparison", comparison: empty.comparison, facets: empty.facets,
        truncated: false, categoriesTruncated: false,
        issues: { corrupt: 0, incompatible: 0, unavailable: 1, stale: 0 },
      };
    }
    const issues: Record<keyof ExperimentComparisonIssues, number> = { corrupt: 0, incompatible: 0, unavailable: 0, stale: 0 };
    const sources: ExperimentRecordSource[] = [];
    for (const planId of scanned.ids) {
      let planRead: PlanResult;
      try { planRead = practice.get(planId); }
      catch { planRead = { status: "unavailable" }; }
      if (planRead.status === "not_found" || planRead.status === "list") continue;
      if (planRead.status !== "plan") {
        if (isRecordIssue(planRead.status)) issues[planRead.status] += 1;
        else issues.unavailable += 1;
        continue;
      }
      let journalRead: ReturnType<typeof store.read>;
      try { journalRead = store.read(planId); }
      catch { journalRead = { status: "unavailable" }; }
      if (journalRead.status === "not_found") continue;
      if (journalRead.status !== "record") {
        if (isRecordIssue(journalRead.status)) issues[journalRead.status] += 1;
        else issues.unavailable += 1;
        continue;
      }
      const journal = journalRead.record;
      if (journal.pathId !== planRead.plan.pathId || journal.nodeId !== planRead.plan.nodeId) {
        issues.stale += 1;
        continue;
      }
      for (const experiment of journal.experiments) {
        sources.push({ planId, pathId: journal.pathId, nodeId: journal.nodeId, unitTitle: journal.unitTitle, experiment });
      }
    }
    const { comparison, facets, categoriesTruncated } = compareExperimentSources(sources, filters);
    return { status: "comparison", comparison, facets, truncated: scanned.truncated, categoriesTruncated, issues };
  }

  const unregister = ctx.handle(EXPERIMENT_OPERATION, (input): ExperimentResult => {
    active();
    const request = readExperimentRequest(input);
    if (!request) return { status: "invalid" };
    try {
      if (request.kind === "compare") return compareAll(request.filters);
      const found = planFor(request.planId);
      if (!found.ok) return found.result;
      const plan = found.plan;
      if (request.kind === "export") return exportExperiment(request.planId, request.experimentId, plan);
      if (request.kind === "list" || request.kind === "get") return store.execute(plan, request);
      if (request.planRevision !== plan.revision) return { status: "conflict" };
      const unit = provider.artifactUnit(plan.pathId, plan.nodeId);
      if (unit.status !== "current") return { status: unit.status };
      active();
      return store.execute(plan, request);
    } catch {
      return { status: "unavailable" };
    }
  });
  return () => unregister();
}
