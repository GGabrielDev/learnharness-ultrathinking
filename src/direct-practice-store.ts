import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DIRECT_SCHEMA_VERSION, MAX_DIRECT_ATTEMPTS, readDirectJournal, transferReview } from "./direct-practice.ts";
import type { DirectAttempt, DirectJournal, DirectRequest, DirectResult } from "./direct-practice.ts";
import { isPlanId, type PracticePlan } from "./practice.ts";
import { isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";

// Includes worst-case JSON escaping for 20 bounded attempts, prompts and metadata.
const MAX_BYTES = 1024 * 1024;

/** One atomic replacement moves the active checklist into immutable history. */
export function openDirectPracticeStore(dataDirectory: string) {
  const root = path.join(dataDirectory, "direct-practice");
  return function execute(plan: PracticePlan, request: DirectRequest, unitTitle?: string): DirectResult {
    if (!isPlanId(plan.id) || request.planId !== plan.id) return { status: "invalid" };
    const file = path.join(root, `${plan.id}.json`);
    const result = isDirectory(dataDirectory) && isDirectory(root)
      ? readVersionedRecord(file, MAX_BYTES, DIRECT_SCHEMA_VERSION, (raw) => readDirectJournal(raw, plan.id))
      : { status: "not_found" } as const;
    if (result.status !== "record" && result.status !== "not_found") return result;
    const journal = result.status === "record" ? result.record : null;
    if (journal && (journal.pathId !== plan.pathId || journal.nodeId !== plan.nodeId)) return { status: "stale" };
    const attempts = journal?.attempts ?? [];
    const revision = journal?.revision ?? 0;
    if (request.kind === "list") {
      const entries = attempts.map(({ id, savedAt, task }) => ({ id, savedAt, kind: task.kind }));
      return { status: "list", revision, active: journal?.active ?? null, entries };
    }
    if (request.kind === "get") {
      const attempt = attempts.find(({ id }) => id === request.id);
      return attempt ? { status: "attempt", attempt } : { status: "not_found" };
    }
    if (!unitTitle || request.planRevision !== plan.revision || request.revision !== revision || revision >= Number.MAX_SAFE_INTEGER) {
      return { status: "conflict" };
    }
    if (request.kind === "submit" && attempts.length >= MAX_DIRECT_ATTEMPTS) return { status: "limit" };
    const now = new Date().toISOString();
    const updatedAt = journal && journal.updatedAt > now ? journal.updatedAt : now;
    const attempt: DirectAttempt | null = request.kind === "submit" ? {
      id: randomUUID(), planRevision: plan.revision, savedAt: updatedAt, session: request.session,
      origin: "learner_reported", task: request.task, ...request.evidence, review: transferReview(request.task.kind, unitTitle),
    } : null;
    const next: DirectJournal = {
      schemaVersion: DIRECT_SCHEMA_VERSION, planId: plan.id, pathId: plan.pathId, nodeId: plan.nodeId,
      revision: revision + 1, updatedAt, active: attempt ? null : request.task, attempts: attempt ? [attempt, ...attempts] : attempts,
    };
    const bytes = Buffer.from(`${JSON.stringify(next, null, 2)}\n`);
    if (bytes.length > MAX_BYTES || !readDirectJournal(next, plan.id)) return { status: "invalid" };
    if (!isDirectory(root)) fs.mkdirSync(root, { mode: 0o700 });
    writeAtomicRecord(file, bytes, !journal);
    return attempt ? { status: "attempt", attempt } : { status: "saved" };
  };
}
