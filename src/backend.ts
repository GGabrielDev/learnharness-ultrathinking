import type { PluginBackendContext } from "learnharness-plugin-api";
import { BROWSER_OPERATION } from "./browser.ts";
import type { BrowserRequest } from "./browser.ts";
import { DIAGNOSTICS_OPERATION } from "./diagnostics.ts";
import { openLearningPathBackend } from "./learning-path.ts";

/** IDs follow Learning Path v1's identifier syntax; no caller-supplied store paths. */
function readId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) || value.includes("..")) {
    throw new Error("Invalid Learning Path identifier.");
  }
  return value;
}

function readBrowserRequest(input: unknown): BrowserRequest {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("Invalid browser request.");
  }
  const { kind, pathId, moduleId, nodeId, offset } = input as Record<string, unknown>;
  if (kind === "node") return { kind, pathId: readId(pathId), moduleId: readId(moduleId), nodeId: readId(nodeId) };
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("Invalid browser page offset.");
  }
  switch (kind) {
    case "paths": return { kind, offset };
    case "modules": return { kind, offset, pathId: readId(pathId) };
    case "nodes": return { kind, offset, pathId: readId(pathId), moduleId: readId(moduleId) };
    default: throw new Error("Invalid browser request.");
  }
}

export function activate(ctx: PluginBackendContext): () => void {
  const provider = openLearningPathBackend(ctx.directory);
  const disposeDiagnostics = ctx.handle(DIAGNOSTICS_OPERATION, (input) => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    if (input !== undefined && input !== null) throw new Error("Diagnostics takes no input.");
    return provider.diagnose();
  });
  const disposeBrowser = ctx.handle(BROWSER_OPERATION, (input) => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    return provider.browse(readBrowserRequest(input));
  });
  return () => {
    disposeBrowser();
    disposeDiagnostics();
  };
}
