import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

export function isDirectory(directory: string): boolean {
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe record directory.");
  return true;
}

export type RecordRead<T> = { readonly status: "record"; readonly record: T }
  | { readonly status: "corrupt" | "incompatible" | "not_found" | "unavailable" };

export function readVersionedRecord<T>(target: string, maxBytes: number, version: number,
  parse: (raw: unknown) => T | null): RecordRead<T> {
  try {
    const entry = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!entry) return { status: "not_found" };
    if (!entry.isFile() || entry.size > maxBytes) return { status: "corrupt" };
    const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    let bytes: Buffer;
    try {
      if (!fs.fstatSync(fd).isFile()) return { status: "corrupt" };
      bytes = Buffer.alloc(maxBytes + 1);
      let length = 0;
      while (length < bytes.length) {
        const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
        if (!count) break;
        length += count;
      }
      if (length > maxBytes) return { status: "corrupt" };
      bytes = bytes.subarray(0, length);
    } finally {
      fs.closeSync(fd);
    }
    let raw: unknown;
    try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { return { status: "corrupt" }; }
    if (typeof raw === "object" && raw !== null && "schemaVersion" in raw
      && typeof raw.schemaVersion === "number" && Number.isSafeInteger(raw.schemaVersion)
      && raw.schemaVersion > version) return { status: "incompatible" };
    const record = parse(raw);
    return record ? { status: "record", record } : { status: "corrupt" };
  } catch (error) {
    if (errno(error) === "ENOENT") return { status: "not_found" };
    if (errno(error) === "ELOOP") return { status: "corrupt" };
    return { status: "unavailable" };
  }
}

export function writeAtomicRecord(target: string, bytes: Buffer, create: boolean): void {
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (create) fs.linkSync(temporary, target);
    else fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
