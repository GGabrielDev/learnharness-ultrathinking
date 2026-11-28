import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PLAN_PAGE_SIZE, PLAN_SCHEMA_VERSION, isPlanId, readPlanRecord } from "./practice.ts";
import type { PlanFields, PlanListEntry, PlanResult, PlanUnit, PracticePlan } from "./practice.ts";

type ReadResult = Extract<PlanResult, { status: "plan" }> | { readonly status: "corrupt" | "incompatible" | "not_found" | "unavailable" };

const MAX_RECORD_BYTES = 24 * 1024;

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

function isDirectory(directory: string): boolean {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe practice plan directory.");
  return true;
}

/** Access only the host-granted data directory. No migrations, settings or ability to relocate it via RPC. */
export function openPracticeStore(dataDirectory: string) {
  const plans = path.join(dataDirectory, "plans");
  const filename = (id: string) => {
    if (!isPlanId(id)) throw new Error("Invalid practice plan identifier.");
    return path.join(plans, `${id}.json`);
  };
  const exists = () => isDirectory(dataDirectory) && isDirectory(plans);

  function read(id: string): ReadResult {
    try {
      const target = filename(id);
      const entry = fs.lstatSync(target, { throwIfNoEntry: false });
      if (!entry) return { status: "not_found" };
      if (!entry.isFile() || entry.size > MAX_RECORD_BYTES) return { status: "corrupt" };
      const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
      let bytes: Buffer;
      try {
        if (!fs.fstatSync(fd).isFile()) return { status: "corrupt" };
        bytes = Buffer.alloc(MAX_RECORD_BYTES + 1);
        let length = 0;
        while (length < bytes.length) {
          const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
          if (!count) break;
          length += count;
        }
        if (length > MAX_RECORD_BYTES) return { status: "corrupt" };
        bytes = bytes.subarray(0, length);
      } finally {
        fs.closeSync(fd);
      }
      let raw: unknown;
      try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { return { status: "corrupt" }; }
      if (typeof raw === "object" && raw !== null && "schemaVersion" in raw
        && typeof raw.schemaVersion === "number" && Number.isSafeInteger(raw.schemaVersion)
        && raw.schemaVersion > PLAN_SCHEMA_VERSION) return { status: "incompatible" };
      const plan = readPlanRecord(raw, id);
      return plan ? { status: "plan", plan } : { status: "corrupt" };
    } catch (error) {
      if (errno(error) === "ENOENT") return { status: "not_found" };
      if (errno(error) === "ELOOP") return { status: "corrupt" };
      return { status: "unavailable" };
    }
  }

  function persist(plan: PracticePlan, create: boolean): void {
    const bytes = Buffer.from(`${JSON.stringify(plan, null, 2)}\n`);
    if (!readPlanRecord(plan, plan.id) || bytes.length > MAX_RECORD_BYTES) throw new Error("Invalid practice plan record.");
    const target = filename(plan.id);
    const temporary = path.join(plans, `.${randomUUID()}.tmp`);
    const fd = fs.openSync(temporary, "wx", 0o600);
    try {
      try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      // New IDs never overwrite any existing file, even in case of a collision.
      if (create) fs.linkSync(temporary, target);
      else fs.renameSync(temporary, target);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  return {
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
