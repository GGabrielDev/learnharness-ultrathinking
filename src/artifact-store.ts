import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ARTIFACT_SCHEMA_VERSION, isArtifactId, MAX_ARTIFACTS_PER_PLAN, readArtifactRecord, readFeedbackRecord } from "./artifacts.ts";
import type { Artifact, ArtifactRequest, ArtifactResult, FeedbackRecord } from "./artifacts.ts";
import { isPlanId } from "./practice.ts";
import type { PracticePlan } from "./practice.ts";
import { isDirectory, readVersionedRecord, writeAtomicRecord } from "./record-files.ts";

// These bounds allow the maximum field lengths even with worst-case JSON escaping.
const ARTIFACT_BYTES = 64 * 1024;
const FEEDBACK_BYTES = 128 * 1024;

interface RecordDirectories {
  readonly root: string;
  readonly kind: string;
  readonly plan: string;
}

export function openArtifactStore(dataDirectory: string) {
  function directories(kind: "artifacts" | "artifact-feedback", planId: string): RecordDirectories {
    if (!isPlanId(planId)) throw new Error("Invalid plan identifier.");
    const kindDirectory = path.join(dataDirectory, kind);
    return { root: dataDirectory, kind: kindDirectory, plan: path.join(kindDirectory, planId) };
  }
  function exists({ root, kind, plan }: RecordDirectories): boolean {
    return [root, kind, plan].every(isDirectory);
  }
  function filename({ plan }: RecordDirectories, id: string): string {
    if (!isArtifactId(id)) throw new Error("Invalid artifact identifier.");
    return path.join(plan, `${id}.json`);
  }
  function persist(directory: RecordDirectories, id: string, record: Artifact | FeedbackRecord, maxBytes: number, create: boolean): void {
    const bytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`);
    if (bytes.length > maxBytes) throw new Error("Artifact record is too large.");
    if (!isDirectory(directory.root)) fs.mkdirSync(directory.root, { recursive: true, mode: 0o700 });
    if (!isDirectory(directory.kind)) fs.mkdirSync(directory.kind, { mode: 0o700 });
    if (!isDirectory(directory.plan)) fs.mkdirSync(directory.plan, { mode: 0o700 });
    writeAtomicRecord(filename(directory, id), bytes, create);
  }
  function read(plan: PracticePlan, id: string) {
    const directory = directories("artifacts", plan.id);
    if (!exists(directory)) return { status: "not_found" } as const;
    const result = readVersionedRecord(filename(directory, id), ARTIFACT_BYTES, ARTIFACT_SCHEMA_VERSION,
      (raw) => readArtifactRecord(raw, { planId: plan.id, id }));
    if (result.status !== "record") return result;
    const { pathId, nodeId } = result.record;
    return pathId === plan.pathId && nodeId === plan.nodeId ? result : { status: "corrupt" } as const;
  }
  function ids(planId: string): string[] {
    const directory = directories("artifacts", planId);
    if (!exists(directory)) return [];
    const dir = fs.opendirSync(directory.plan);
    const names: string[] = [];
    try {
      for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
        const id = entry.name.endsWith(".json") ? entry.name.slice(0, -5) : "";
        if (isArtifactId(id)) names.push(id);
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
        const item = read(plan, id);
        if (item.status === "not_found") continue;
        entries.push(item.status === "record"
          ? { status: "artifact", summary: { id, title: item.record.title, createdAt: item.record.createdAt } }
          : { status: item.status, id });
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
      const directory = directories("artifact-feedback", artifact.planId);
      return exists(directory)
        ? readVersionedRecord(filename(directory, artifact.id), FEEDBACK_BYTES, ARTIFACT_SCHEMA_VERSION, (raw) => readFeedbackRecord(raw, artifact))
        : { status: "not_found" } as const;
    },
    saveFeedback(artifact: Artifact, entries: FeedbackRecord["entries"], create: boolean): void {
      const record: FeedbackRecord = { schemaVersion: ARTIFACT_SCHEMA_VERSION, planId: artifact.planId, artifactId: artifact.id, entries };
      if (!readFeedbackRecord(record, artifact)) throw new Error("Invalid artifact feedback record.");
      persist(directories("artifact-feedback", artifact.planId), artifact.id, record, FEEDBACK_BYTES, create);
    },
  };
}
