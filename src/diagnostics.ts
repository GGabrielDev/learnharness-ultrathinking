/** JSON-only bridge. Never send curriculum content or server filesystem details to the view. */
export const DIAGNOSTICS_OPERATION = "companion.diagnostics";

export interface CompanionDiagnostics {
  readonly status: "ready" | "empty" | "missing" | "incompatible" | "corrupt" | "unavailable";
  readonly transport: "learning-path-file-store";
  readonly apiVersion: number;
  readonly capabilities: readonly string[];
  readonly pathCount: number | null;
}

export const storeStatusText: Record<CompanionDiagnostics["status"], string> = {
  ready: "Learning Path data is readable.",
  empty: "No saved paths were found. Create a path in Learning Path, then check again.",
  missing: "No readable Learning Path store was found. Install Learning Path alongside Ultrathinking, open it once, then check again.",
  incompatible: "This Learning Path store uses an unsupported schema. Check which Ultrathinking version supports it; no data was changed.",
  corrupt: "Learning Path contains an invalid path record. Review it in Learning Path; no data was changed.",
  unavailable: "The Learning Path store could not be read. Check the installation and try again.",
};
