import fs from "node:fs";
import path from "node:path";
import { exactObject, isPlanId, isTimestamp } from "./practice.ts";
import { isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";
import { isNativeChatId, SESSION_LIMIT } from "./sessions.ts";
import type { SessionAssociation } from "./sessions.ts";

const SESSION_STORE_VERSION = 1;
const MAX_BYTES = 32 * 1024;

function parse(raw: unknown, planId: string): readonly SessionAssociation[] | null {
  const record = exactObject(raw, ["schemaVersion", "planId", "sessions"]);
  if (record?.schemaVersion !== SESSION_STORE_VERSION || record.planId !== planId
    || !Array.isArray(record.sessions) || record.sessions.length > SESSION_LIMIT) return null;
  const sessions: SessionAssociation[] = [];
  const seen = new Set<string>();
  for (const entry of record.sessions) {
    const row = exactObject(entry, ["chatId", "kind", "label", "rememberedAt"]);
    if (!row || !isNativeChatId(row.chatId) || seen.has(row.chatId)
      || (row.kind !== "teaching" && row.kind !== "practice")
      || typeof row.label !== "string" || row.label.length > 200 || !isTimestamp(row.rememberedAt)) return null;
    seen.add(row.chatId);
    sessions.push({ chatId: row.chatId, kind: row.kind, label: row.label, rememberedAt: row.rememberedAt });
  }
  return sessions;
}

/** One companion-owned file per plan. Read fresh; never repair unsupported files. */
export function openSessionStore(dataDirectory: string) {
  const directory = path.join(dataDirectory, "sessions");
  const filename = (id: string) => {
    if (!isPlanId(id)) throw new Error("Invalid practice plan ID.");
    return path.join(directory, `${id}.json`);
  };
  return {
    read(planId: string) {
      if (!isDirectory(dataDirectory) || !isDirectory(directory)) return { status: "not_found" } as const;
      return readVersionedRecord(filename(planId), MAX_BYTES, SESSION_STORE_VERSION, (raw) => parse(raw, planId));
    },
    save(planId: string, sessions: readonly SessionAssociation[], create: boolean): void {
      const target = filename(planId);
      const record = { schemaVersion: SESSION_STORE_VERSION, planId, sessions };
      const bytes = Buffer.from(JSON.stringify(record));
      if (!parse(record, planId) || bytes.length > MAX_BYTES) throw new Error("Invalid session association record.");
      if (!isDirectory(dataDirectory)) fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
      if (!isDirectory(directory)) fs.mkdirSync(directory, { mode: 0o700 });
      writeAtomicRecord(target, bytes, create);
    },
  };
}
