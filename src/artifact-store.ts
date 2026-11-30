import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ARTIFACT_SCHEMA_VERSION, MAX_ARTIFACTS_PER_PLAN, readArtifactRecord, readFeedbackRecord } from "./artifacts.ts";
import type { Artifact, ArtifactKey, ArtifactRequest, ArtifactResult, FeedbackRecord } from "./artifacts.ts";
import { isPlanId } from "./practice.ts";
import type { PracticePlan } from "./practice.ts";
import { isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";

// These bounds allow the maximum field lengths even with worst-case JSON escaping.
const ARTIFACT_BYTES = 64 * 1024;
const FEEDBACK_BYTES = 128 * 1024;

export function openArtifactStore(dataDirectory: string) {
  function directories(kind: "artifacts" | "artifact-feedback", planId: string): string[] {
    if (!isPlanId(planId)) throw new Error("Invalid plan identifier.");
    return [dataDirectory, path.join(dataDirectory, kind), path.join(dataDirectory, kind, planId)];
  }
  function filename(dirs: string[], id: string): string {
    if (!isPlanId(id)) throw new Error("Invalid artifact identifier.");
    return path.join(dirs[2]!, `${id}.json`);
  }
  function persist(dirs: string[], id: string, record: Artifact | FeedbackRecord, maxBytes: number, create: boolean): void {
    const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
    if (bytes.length > maxBytes) throw new Error("Artifact record is too large.");
    for (const dir of dirs) {
      if (!isDirectory(dir)) fs.mkdirSync(dir, { recursive: dir === dataDirectory, mode: 0o700 });
    }
    writeAtomicRecord(filename(dirs, id), bytes, create);
  }
  function read(key: ArtifactKey) {
    const dirs = directories("artifacts", key.planId);
    return dirs.every(isDirectory)
      ? readVersionedRecord(filename(dirs, key.id), ARTIFACT_BYTES, ARTIFACT_SCHEMA_VERSION, (raw) => readArtifactRecord(raw, key))
      : { status: "not_found" } as const;
  }
  function ids(planId: string): string[] {
    const dirs = directories("artifacts", planId);
    if (!dirs.every(isDirectory)) return [];
    const dir = fs.opendirSync(dirs[2]!);
    const names: string[] = [];
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        const id = entry.name.endsWith(".json") ? entry.name.slice(0, -5) : "";
        if (isPlanId(id)) names.push(id);
        if (names.length > MAX_ARTIFACTS_PER_PLAN) break;
      }
    } finally { dir.closeSync(); }
    return names.sort();
  }
  return {
    read,
    list(plan: PracticePlan): ArtifactResult {
      const names = ids(plan.id);
      if (names.length > MAX_ARTIFACTS_PER_PLAN) return { status: "unavailable" };
      const entries: Extract<ArtifactResult, { status: "list" }>["entries"][number][] = [];
      for (const id of names) {
        const item = read({ planId: plan.id, id });
        if (item.status === "not_found") continue;
        if (item.status === "record") {
          const { pathId, nodeId, title, createdAt } = item.record;
          if (pathId !== plan.pathId || nodeId !== plan.nodeId) entries.push({ status: "corrupt", id });
          else entries.push({ status: "artifact", summary: { id, title, createdAt } });
        } else entries.push({ status: item.status, id });
      }
      entries.sort((a, b) => (b.status === "artifact" ? b.summary.createdAt : "")
        .localeCompare(a.status === "artifact" ? a.summary.createdAt : ""));
      return { status: "list", entries };
    },
    submit(plan: PracticePlan, { title, text, evidence }: Extract<ArtifactRequest, { kind: "submit" }>): ArtifactResult {
      if (ids(plan.id).length >= MAX_ARTIFACTS_PER_PLAN) return { status: "limit" };
      const artifact: Artifact = { schemaVersion: ARTIFACT_SCHEMA_VERSION, id: randomUUID(), planId: plan.id,
        planRevision: plan.revision, pathId: plan.pathId, nodeId: plan.nodeId, createdAt: new Date().toISOString(), title, text, evidence };
      if (!readArtifactRecord(artifact, artifact)) throw new Error("Invalid artifact record.");
      persist(directories("artifacts", plan.id), artifact.id, artifact, ARTIFACT_BYTES, true);
      return { status: "artifact", artifact, feedback: { status: "ready", entries: [] } };
    },
    readFeedback(artifact: Artifact) {
      const dirs = directories("artifact-feedback", artifact.planId);
      return dirs.every(isDirectory)
        ? readVersionedRecord(filename(dirs, artifact.id), FEEDBACK_BYTES, ARTIFACT_SCHEMA_VERSION, (raw) => readFeedbackRecord(raw, artifact))
        : { status: "not_found" } as const;
    },
    saveFeedback(artifact: Artifact, entries: FeedbackRecord["entries"], create: boolean): void {
      const record: FeedbackRecord = { schemaVersion: ARTIFACT_SCHEMA_VERSION, planId: artifact.planId, artifactId: artifact.id, entries };
      if (!readFeedbackRecord(record, artifact)) throw new Error("Invalid artifact feedback record.");
      persist(directories("artifact-feedback", artifact.planId), artifact.id, record, FEEDBACK_BYTES, create);
    },
  };
}
