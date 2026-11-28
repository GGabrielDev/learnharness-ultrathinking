/** Bounded JSON projections for the read-only browser. No store records or source bodies cross this bridge. */
import type {
  IntegrationErrorCategory, IntegrationNodeType, IntegrationProgression, NodeSummary, PendingPivotRef,
} from "../vendor/learning-path/src/integration/api.ts";
import type { CompanionDiagnostics } from "./diagnostics.ts";

export const BROWSER_OPERATION = "companion.browse";
export const BROWSER_VIEW = "paths";
export const DIAGNOSTICS_VIEW = "diagnostics";
export const PAGE_SIZE = 50;
export const DETAIL_LIMIT = 12;

export type BrowserRequest =
  | { readonly kind: "paths"; readonly offset: number }
  | { readonly kind: "modules"; readonly offset: number; readonly pathId: string }
  | { readonly kind: "nodes"; readonly offset: number; readonly pathId: string; readonly moduleId: string }
  | { readonly kind: "node"; readonly pathId: string; readonly moduleId: string; readonly nodeId: string };

export interface BrowserChoice {
  readonly id: string;
  readonly title: string;
}

export interface Preview<T> {
  readonly items: readonly T[];
  readonly total: number;
}

export interface BrowserNode {
  readonly title: string;
  readonly goal: string;
  readonly type: IntegrationNodeType;
  readonly progression: IntegrationProgression;
  readonly sourceAnchor: NodeSummary["sourceAnchor"];
  readonly errors: Preview<{ readonly category: IntegrationErrorCategory; readonly summary: string }>;
  readonly pivots: Preview<Pick<PendingPivotRef, "proposalType" | "title" | "rationale">>;
  readonly sessions: Preview<{
    readonly chatId: string;
    readonly kind: "teaching" | "practice";
    readonly label: string;
    readonly createdAt: string;
  }>;
}

export type StoreFailure = Exclude<CompanionDiagnostics["status"], "ready" | "empty">;
export type BrowserResult =
  | { readonly status: "list"; readonly page: Preview<BrowserChoice> }
  | { readonly status: "node"; readonly node: BrowserNode }
  | { readonly status: StoreFailure | "stale" };
