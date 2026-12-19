import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PLAN_PAGE_SIZE, PLAN_SCHEMA_VERSION, isPlanId, readPlanRecord } from "./practice.ts";
import { isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";
import type { PlanFields, PlanListEntry, PlanResult, PlanUnit, PracticePlan } from "./practice.ts";

type ReadResult = Extract<PlanResult, { status: "plan" }> | { readonly status: "corrupt" | "incompatible" | "not_found" | "unavailable" };

const MAX_RECORD_BYTES = 24 * 1024;

/** Access only the host-granted data directory. No migrations, settings or ability to relocate it via RPC. */
export function openPracticeStore(dataDirectory: string) {
  const plans = path.join(dataDirectory, "plans");
  const filename = (id: string) => {
    if (!isPlanId(id)) throw new Error("Invalid practice plan identifier.");
    return path.join(plans, `${id}.json`);
  };
  const exists = () => isDirectory(dataDirectory) && isDirectory(plans);

  function read(id: string): ReadResult {
    const result = readVersionedRecord(filename(id), MAX_RECORD_BYTES, PLAN_SCHEMA_VERSION, (raw) => readPlanRecord(raw, id));
    return result.status === "record" ? { status: "plan", plan: result.record } : result;
  }

  function persist(plan: PracticePlan, create: boolean): void {
    const bytes = Buffer.from(`${JSON.stringify(plan, null, 2)}\n`);
    if (!readPlanRecord(plan, plan.id) || bytes.length > MAX_RECORD_BYTES) throw new Error("Invalid practice plan record.");
    writeAtomicRecord(filename(plan.id), bytes, create);
  }

  return {
    /** Bounded directory scan for callers that must not read every plan. */
    scanIds(limit: number): { ids: string[]; truncated: boolean } {
      if (!Number.isSafeInteger(limit) || limit < 1 || !exists()) return { ids: [], truncated: false };
      const directory = fs.opendirSync(plans);
      const ids: string[] = [];
      let examined = 0;
      let truncated = false;
      try {
        for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
          examined += 1;
          if (examined > limit * 4 + 32) { truncated = true; break; }
          const id = entry.name.endsWith(".json") ? entry.name.slice(0, -5) : "";
          if (!isPlanId(id)) continue;
          if (ids.length >= limit) { truncated = true; break; }
          ids.push(id);
        }
      } finally {
        directory.closeSync();
      }
      ids.sort();
      return { ids, truncated };
    },
    list(offset: number): PlanResult {
      if (!exists()) return { status: "list", entries: [], total: 0 };
      const ids = fs.readdirSync(plans).filter((name) => name.endsWith(".json"))
        .map((name) => name.slice(0, -5)).filter(isPlanId).sort();
      const entries: PlanListEntry[] = [];
      for (const id of ids.slice(offset, offset + PLAN_PAGE_SIZE)) {
        const result = read(id);
        if (result.status === "not_found") continue;
        if (result.status === "plan") {
          const { objective, unitTitle, attemptStatus } = result.plan;
          entries.push({ status: "plan", summary: { id, objective, unitTitle, attemptStatus } });
        } else {
          entries.push({ status: result.status, id });
        }
      }
      return { status: "list", entries, total: ids.length };
    },
    get(id: string): PlanResult {
      return exists() ? read(id) : { status: "not_found" };
    },
    create(unit: PlanUnit, unitTitle: string, fields: PlanFields): PlanResult {
      const now = new Date().toISOString();
      const plan: PracticePlan = {
        schemaVersion: PLAN_SCHEMA_VERSION, id: randomUUID(), revision: 1, pathId: unit.pathId, nodeId: unit.nodeId,
        unitTitle, createdAt: now, updatedAt: now, ...fields,
      };
      if (!isDirectory(dataDirectory)) fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
      if (!isDirectory(plans)) fs.mkdirSync(plans, { mode: 0o700 });
      persist(plan, true);
      return { status: "plan", plan };
    },
    update(id: string, revision: number, fields: PlanFields): PlanResult {
      const result = exists() ? read(id) : { status: "not_found" } as const;
      if (result.status !== "plan") return result;
      if (result.plan.revision !== revision || revision >= Number.MAX_SAFE_INTEGER) return { status: "conflict" };
      const updatedAt = new Date().toISOString();
      const plan: PracticePlan = {
        ...result.plan, ...fields, revision: revision + 1, updatedAt: updatedAt > result.plan.updatedAt ? updatedAt : result.plan.updatedAt,
      };
      persist(plan, false);
      return { status: "plan", plan };
    },
  };
}
