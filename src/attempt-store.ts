import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ATTEMPT_SCHEMA_VERSION, MAX_ATTEMPTS_PER_PLAN, readAttemptRecord } from "./attempt.ts";
import type { AttemptListEntry, AttemptResult, PracticeAttempt, PracticeFormat, SourceAnchor } from "./attempt.ts";
import { isPlanId } from "./practice.ts";
import type { PracticePlan } from "./practice.ts";
import { PRACTICE_FEEDBACK, practicePrompts } from "./practice-templates.ts";
import { isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";

// Sized for three worst-case JSON-escaped responses plus the other bounded fields.
const MAX_BYTES = 64 * 1024;
type ReadResult = Extract<AttemptResult, { status: "attempt" }> | { status: "corrupt" | "incompatible" | "not_found" | "unavailable" };

export function openAttemptStore(dataDirectory: string) {
  const attempts = path.join(dataDirectory, "attempts");
  function folder(planId: string): string {
    if (!isPlanId(planId)) throw new Error("Invalid plan identifier.");
    return path.join(attempts, planId);
  }
  function filename(planId: string, id: string): string {
    if (!isPlanId(id)) throw new Error("Invalid attempt identifier.");
    return path.join(folder(planId), `${id}.json`);
  }
  function exists(planId: string): boolean {
    return isDirectory(dataDirectory) && isDirectory(attempts) && isDirectory(folder(planId));
  }
  function ids(planId: string): string[] {
    return fs.readdirSync(folder(planId)).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter(isPlanId);
  }
  function get(planId: string, id: string): ReadResult {
    if (!exists(planId)) return { status: "not_found" };
    const result = readVersionedRecord(filename(planId, id), MAX_BYTES, ATTEMPT_SCHEMA_VERSION, (raw) => readAttemptRecord(raw, planId, id));
    return result.status === "record" ? { status: "attempt", attempt: result.record } : result;
  }
  function persist(attempt: PracticeAttempt, create: boolean): void {
    const bytes = Buffer.from(`${JSON.stringify(attempt, null, 2)}\n`);
    if (bytes.length > MAX_BYTES || !readAttemptRecord(attempt, attempt.planId, attempt.id)) throw new Error("Invalid attempt record.");
    writeAtomicRecord(filename(attempt.planId, attempt.id), bytes, create);
  }

  return {
    get,
    list(planId: string): AttemptResult {
      if (!exists(planId)) return { status: "list", entries: [] };
      const items: AttemptListEntry[] = [];
      const names = ids(planId);
      // Do not silently hide saved records if an external edit broke the cap.
      if (names.length > MAX_ATTEMPTS_PER_PLAN) return { status: "unavailable" };
      for (const id of names.sort()) {
        const result = get(planId, id);
        if (result.status === "not_found") continue;
        if (result.status === "attempt") {
          const { format, state, createdAt } = result.attempt;
          items.push({ status: "attempt", summary: { id, format, state, createdAt } });
        } else items.push({ status: result.status, id });
      }
      items.sort((a, b) => (b.status === "attempt" ? b.summary.createdAt : "")
        .localeCompare(a.status === "attempt" ? a.summary.createdAt : ""));
      return { status: "list", entries: items };
    },
    generate(plan: PracticePlan, sourceAnchor: SourceAnchor, title: string, format: PracticeFormat, count: number): AttemptResult {
      const directory = folder(plan.id);
      if (!isDirectory(dataDirectory)) fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
      if (!isDirectory(attempts)) fs.mkdirSync(attempts, { mode: 0o700 });
      if (!isDirectory(directory)) fs.mkdirSync(directory, { mode: 0o700 });
      if (ids(plan.id).length >= MAX_ATTEMPTS_PER_PLAN) return { status: "limit" };
      const attempt: PracticeAttempt = {
        schemaVersion: ATTEMPT_SCHEMA_VERSION, id: randomUUID(), planId: plan.id, planRevision: plan.revision,
        pathId: plan.pathId, nodeId: plan.nodeId, sourceAnchor, format,
        prompts: practicePrompts(format, title, plan.objective, count), createdAt: new Date().toISOString(), state: "pending",
      };
      persist(attempt, true);
      return { status: "attempt", attempt };
    },
    submit(planId: string, id: string, answers: readonly string[], evidence: string): AttemptResult {
      const result = get(planId, id);
      if (result.status !== "attempt") return result;
      const pending = result.attempt;
      if (pending.state !== "pending") return { status: "conflict" };
      if (answers.length !== pending.prompts.length) return { status: "invalid" };
      const now = new Date().toISOString();
      const attempt: PracticeAttempt = {
        ...pending, state: "submitted", answers, evidence,
        feedback: PRACTICE_FEEDBACK[pending.format], submittedAt: now > pending.createdAt ? now : pending.createdAt,
      };
      persist(attempt, false);
      return { status: "attempt", attempt };
    },
  };
}
