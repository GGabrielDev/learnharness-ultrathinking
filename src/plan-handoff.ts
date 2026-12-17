/** Bounded, per-window handoff from the session companion to the saved-plans view.
 * openView accepts only the plugin view ID; the destination consumes this once. */
import { isPlanId } from "./practice.ts";

export const PLAN_HANDOFF_TTL_MS = 30_000;

export interface PlanHandoff {
  /** Remember the exact saved plan the learner selected. Latest call wins. */
  arm(planId: string): boolean;
  /** Consume the armed plan once if it is still fresh; expired or absent returns null. */
  take(): string | null;
  /** Inspect without consuming; expired targets are forgotten. */
  peek(): string | null;
  clear(): void;
}

export function createPlanHandoff(options: { ttlMs?: number; now?: () => number } = {}): PlanHandoff {
  const ttlMs = options.ttlMs ?? PLAN_HANDOFF_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error("Plan handoff lifetime must be positive.");
  const now = options.now ?? Date.now;
  let pending: { readonly planId: string; readonly issuedAt: number } | null = null;
  function fresh(): string | null {
    if (!pending) return null;
    if (now() - pending.issuedAt > ttlMs) {
      pending = null;
      return null;
    }
    return pending.planId;
  }
  return {
    arm(planId) {
      if (!isPlanId(planId)) return false;
      pending = { planId, issuedAt: now() };
      return true;
    },
    take() {
      const planId = fresh();
      pending = null;
      return planId;
    },
    peek() { return fresh(); },
    clear() { pending = null; },
  };
}
