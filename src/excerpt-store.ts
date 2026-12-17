import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  EXCERPT_SCHEMA_VERSION, MAX_EXCERPTS_PER_SESSION, readExcerptRecord,
} from "./excerpts.ts";
import type {
  ExcerptFailure, ExcerptListEntry, ExcerptRecord, ExcerptRequest, ExcerptResult,
} from "./excerpts.ts";
import { isNativeChatId } from "./sessions.ts";
import { isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";

// Sized for worst-case JSON escaping of 4,000 text units plus note, label, selector, and metadata.
const MAX_RECORD_BYTES = 48 * 1024;

export function openExcerptStore(dataDirectory: string) {
  const root = path.join(dataDirectory, "excerpts");
  const folder = (sessionId: string): string => {
    if (!isNativeChatId(sessionId)) throw new Error("Invalid native session identifier.");
    return path.join(root, sessionId);
  };
  const filename = (sessionId: string, id: string): string => {
    if (!isNativeChatId(sessionId) || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) {
      throw new Error("Invalid tutor excerpt identifier.");
    }
    return path.join(folder(sessionId), `${id}.json`);
  };
  const exists = (directory: string): boolean => isDirectory(directory);

  function scanIds(sessionId: string): { status: "ok"; ids: string[] } | { status: "unavailable" } {
    if (!exists(dataDirectory) || !exists(root)) return { status: "ok", ids: [] };
    const directory = folder(sessionId);
    if (!exists(directory)) return { status: "ok", ids: [] };
    let handle: fs.Dir;
    try {
      handle = fs.opendirSync(directory);
    } catch {
      return { status: "unavailable" };
    }
    const ids: string[] = [];
    let examined = 0;
    try {
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        examined += 1;
        if (examined > MAX_EXCERPTS_PER_SESSION * 4 + 32) return { status: "unavailable" };
        const id = entry.name.endsWith(".json") ? entry.name.slice(0, -5) : "";
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) continue;
        if (ids.length >= MAX_EXCERPTS_PER_SESSION) return { status: "unavailable" };
        ids.push(id);
      }
    } finally {
      handle.closeSync();
    }
    return { status: "ok", ids: ids.sort() };
  }

  function read(sessionId: string, id: string) {
    return readVersionedRecord(filename(sessionId, id), MAX_RECORD_BYTES, EXCERPT_SCHEMA_VERSION,
      (raw) => readExcerptRecord(raw, sessionId, id));
  }

  function persist(record: ExcerptRecord): void {
    const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
    if (bytes.length > MAX_RECORD_BYTES || !readExcerptRecord(record, record.sessionId, record.id)) {
      throw new Error("Invalid tutor excerpt record.");
    }
    if (!exists(dataDirectory)) fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    if (!exists(root)) fs.mkdirSync(root, { mode: 0o700 });
    const directory = folder(record.sessionId);
    if (!exists(directory)) fs.mkdirSync(directory, { mode: 0o700 });
    writeAtomicRecord(filename(record.sessionId, record.id), bytes, true);
  }

  return {
    list(sessionId: string): Extract<ExcerptResult, { status: "list" }> | { status: Extract<ExcerptFailure, "unavailable"> } {
      const scanned = scanIds(sessionId);
      if (scanned.status !== "ok") return { status: "unavailable" };
      if (!scanned.ids.length) return { status: "list", entries: [], total: 0 };
      const entries: ExcerptListEntry[] = [];
      for (const id of scanned.ids) {
        let result;
        try { result = read(sessionId, id); } catch { result = { status: "unavailable" } as const; }
        if (result.status === "record") entries.push({ status: "excerpt", excerpt: result.record });
        else if (result.status !== "not_found") entries.push({ status: result.status, id });
      }
      entries.sort((a, b) => {
        const left = a.status === "excerpt" ? a.excerpt.createdAt : "";
        const right = b.status === "excerpt" ? b.excerpt.createdAt : "";
        return right.localeCompare(left) || (a.status === "excerpt" ? a.excerpt.id : a.id).localeCompare(b.status === "excerpt" ? b.excerpt.id : b.id);
      });
      return { status: "list", entries, total: entries.length };
    },
    read,
    create(request: Extract<ExcerptRequest, { kind: "create" }>): ExcerptResult {
      const scanned = scanIds(request.sessionId);
      if (scanned.status !== "ok") return { status: "unavailable" };
      if (scanned.ids.length >= MAX_EXCERPTS_PER_SESSION) return { status: "limit" };
      const record: ExcerptRecord = {
        schemaVersion: EXCERPT_SCHEMA_VERSION, id: randomUUID(), planId: request.planId,
        sessionId: request.sessionId, sessionKind: request.sessionKind,
        source: request.source, selector: request.selector, text: request.text,
        intent: request.intent, label: request.label, note: request.note,
        provenance: "tutor_text", createdAt: new Date().toISOString(),
      };
      if (!readExcerptRecord(record, record.sessionId, record.id)) return { status: "invalid" };
      try { persist(record); } catch { return { status: "unavailable" }; }
      return { status: "excerpt", excerpt: record };
    },
  };
}
