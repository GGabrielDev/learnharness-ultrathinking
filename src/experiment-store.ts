import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  EXPERIMENT_SCHEMA_VERSION, MAX_ATTEMPTS_PER_EXPERIMENT, MAX_ATTEMPTS_PER_PLAN, MAX_EXPERIMENTS_PER_PLAN,
  readExperimentJournal, summarizeExperiment,
} from "./experiments.ts";
import type {
  CompletedExperimentAttempt, Experiment, ExperimentJournal, ExperimentJournalRequest, ExperimentResult,
  PendingExperimentAttempt,
} from "./experiments.ts";
import type { PracticePlan } from "./practice.ts";
import { errno, isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";
import type { RecordRead } from "./record-files.ts";

// Matches the bounded direct-practice journal: worst-case bounded records fit comfortably.
const MAX_BYTES = 1024 * 1024;

/** One atomic replacement advances the journal revision and either adds one immutable attempt or one experiment. */
export function openExperimentStore(dataDirectory: string) {
  const root = path.join(dataDirectory, "experiments");
  const fileFor = (planId: string) => path.join(root, `${planId}.json`);

  function read(planId: string): RecordRead<ExperimentJournal> {
    if (!isDirectory(dataDirectory) || !isDirectory(root)) return { status: "not_found" };
    return readVersionedRecord(fileFor(planId), MAX_BYTES, EXPERIMENT_SCHEMA_VERSION, (raw) => readExperimentJournal(raw, planId));
  }

  function persist(planId: string, journal: ExperimentJournal, create: boolean): ExperimentResult | null {
    const bytes = Buffer.from(`${JSON.stringify(journal, null, 2)}\n`);
    if (bytes.length > MAX_BYTES) return { status: "limit" };
    if (!readExperimentJournal(journal, planId)) return { status: "invalid" };
    if (!isDirectory(root)) fs.mkdirSync(root, { mode: 0o700 });
    try {
      writeAtomicRecord(fileFor(planId), bytes, create);
    } catch (error) {
      if (create && errno(error) === "EEXIST") return { status: "conflict" };
      throw error;
    }
    return null;
  }

  function execute(plan: PracticePlan, request: ExperimentJournalRequest): ExperimentResult {
    const readResult = read(plan.id);
    if (readResult.status !== "record" && readResult.status !== "not_found") return readResult;
    const journal = readResult.status === "record" ? readResult.record : null;
    if (journal && (journal.pathId !== plan.pathId || journal.nodeId !== plan.nodeId)) return { status: "stale" };
    const revision = journal?.revision ?? 0;
    if (request.kind === "list") {
      const experiments = (journal?.experiments ?? []).map(summarizeExperiment);
      return { status: "list", revision, experiments };
    }
    if (request.kind === "get") {
      const experiment = journal?.experiments.find(({ id }) => id === request.experimentId);
      return experiment ? { status: "experiment", revision, experiment } : { status: "not_found" };
    }
    if (request.planRevision !== plan.revision) return { status: "conflict" };
    if (!journal && request.kind !== "create") return { status: "not_found" };
    if (request.revision !== revision || revision >= Number.MAX_SAFE_INTEGER) return { status: "conflict" };
    const now = new Date().toISOString();
    const updatedAt = journal && journal.updatedAt > now ? journal.updatedAt : now;

    if (request.kind === "create") {
      if ((journal?.experiments.length ?? 0) >= MAX_EXPERIMENTS_PER_PLAN) return { status: "limit" };
      const experiment: Experiment = { id: randomUUID(), question: request.question, createdAt: updatedAt, attempts: [] };
      const next: ExperimentJournal = {
        schemaVersion: EXPERIMENT_SCHEMA_VERSION, planId: plan.id, pathId: plan.pathId, nodeId: plan.nodeId,
        unitTitle: plan.unitTitle, revision: revision + 1, updatedAt,
        experiments: [experiment, ...(journal?.experiments ?? [])],
      };
      const failure = persist(plan.id, next, !journal);
      return failure ?? { status: "experiment", revision: next.revision, experiment };
    }

    const found = journal?.experiments.find(({ id }) => id === request.experimentId);
    if (!journal || !found) return { status: "not_found" };
    const totalAttempts = journal.experiments.reduce((sum, experiment) => sum + experiment.attempts.length, 0);

    if (request.kind === "begin") {
      if (totalAttempts >= MAX_ATTEMPTS_PER_PLAN || found.attempts.length >= MAX_ATTEMPTS_PER_EXPERIMENT) return { status: "limit" };
      if (found.attempts.some(({ status }) => status === "pending")) return { status: "conflict" };
      const attempt: PendingExperimentAttempt = {
        id: randomUUID(), status: "pending", phase: request.phase, method: request.method,
        confidenceBefore: request.confidence, startedAt: updatedAt, planRevision: plan.revision,
      };
      const experiment: Experiment = { ...found, attempts: [attempt, ...found.attempts] };
      const next: ExperimentJournal = {
        ...journal, unitTitle: plan.unitTitle, revision: revision + 1, updatedAt,
        experiments: journal.experiments.map((entry) => entry.id === found.id ? experiment : entry),
      };
      const failure = persist(plan.id, next, false);
      return failure ?? { status: "experiment", revision: next.revision, experiment };
    }

    const attemptIndex = found.attempts.findIndex(({ id }) => id === request.attemptId);
    const attempt = attemptIndex >= 0 ? found.attempts[attemptIndex] : undefined;
    if (!attempt) return { status: "not_found" };
    if (attempt.status !== "pending") return { status: "conflict" };

    if (request.kind === "discard") {
      const experiment: Experiment = {
        ...found, attempts: found.attempts.filter(({ id }) => id !== request.attemptId),
      };
      const next: ExperimentJournal = {
        ...journal, unitTitle: plan.unitTitle, revision: revision + 1, updatedAt,
        experiments: journal.experiments.map((entry) => entry.id === found.id ? experiment : entry),
      };
      const failure = persist(plan.id, next, false);
      return failure ?? { status: "experiment", revision: next.revision, experiment };
    }

    const completed: CompletedExperimentAttempt = {
      id: attempt.id, status: "completed", phase: attempt.phase, method: attempt.method,
      confidenceBefore: attempt.confidenceBefore, startedAt: attempt.startedAt, planRevision: attempt.planRevision,
      completedAt: updatedAt, performanceEvidence: request.performanceEvidence,
      errorCategories: [...request.errorCategories], feedback: [...request.feedback], reflection: request.reflection,
    };
    const experiment: Experiment = {
      ...found, attempts: found.attempts.map((entry, index) => index === attemptIndex ? completed : entry),
    };
    const next: ExperimentJournal = {
      ...journal, unitTitle: plan.unitTitle, revision: revision + 1, updatedAt,
      experiments: journal.experiments.map((entry) => entry.id === found.id ? experiment : entry),
    };
    const failure = persist(plan.id, next, false);
    return failure ?? { status: "experiment", revision: next.revision, experiment };
  }

  return { read, execute };
}
