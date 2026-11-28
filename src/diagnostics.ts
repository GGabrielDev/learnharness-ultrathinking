/** JSON-only bridge. Never send curriculum content or server filesystem details to the view. */
export const DIAGNOSTICS_OPERATION = "companion.diagnostics";

export interface CompanionDiagnostics {
  readonly status: "ready" | "empty" | "missing" | "incompatible" | "corrupt" | "unavailable";
  readonly transport: "learning-path-file-store";
  readonly apiVersion: number;
  readonly capabilities: readonly string[];
  readonly pathCount: number | null;
}
