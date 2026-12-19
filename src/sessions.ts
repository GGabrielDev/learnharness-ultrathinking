import { exactObject, isPlanId } from "./practice.ts";

export const SESSION_OPERATION = "companion.sessions";
export const SESSION_PAGE_SIZE = 25;
export const SESSION_LIMIT = 20;
export type SessionKind = "teaching" | "practice";
export interface SessionLink {
  readonly chatId: string;
  readonly kind: SessionKind;
  readonly label: string;
}
export interface SessionAssociation extends SessionLink {
  readonly rememberedAt: string;
}
export type SessionAvailability = "available" | "missing" | "unlinked" | "kind_changed" | "unverified";
export interface SessionRow extends SessionLink {
  readonly availability: SessionAvailability;
  readonly rememberedAt?: string;
}
export type DiscoveryStatus = "ready" | "unit_missing" | "provider_unavailable" | "host_unavailable";
export type SessionFailure = "invalid" | "plan_unavailable" | "unit_missing" | "provider_unavailable" | "host_unavailable"
  | "missing" | "unlinked" | "kind_changed" | "corrupt" | "incompatible" | "unavailable" | "limit";
export type SessionRequest =
  | { readonly kind: "list"; readonly planId: string; readonly offset: number }
  | { readonly kind: "open" | "remember" | "forget"; readonly planId: string; readonly chatId: string };
export type SessionResult =
  | { readonly status: "list"; readonly discovery: DiscoveryStatus; readonly remembered: readonly SessionRow[];
      readonly candidates: readonly SessionRow[]; readonly total: number }
  | { readonly status: "open"; readonly chatId: string }
  | { readonly status: "saved" | "removed" | SessionFailure };

/** Matches the host's native session navigation IDs; never a file path. */
export function isNativeChatId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

export function readSessionRequest(input: unknown): SessionRequest | null {
  if (typeof input !== "object" || input === null || !("kind" in input)) return null;
  const { kind } = input;
  if (kind === "list") {
    const row = exactObject(input, ["kind", "planId", "offset"]);
    const offset = row?.offset;
    return isPlanId(row?.planId) && typeof offset === "number" && Number.isSafeInteger(offset)
      && offset >= 0 && offset % SESSION_PAGE_SIZE === 0 ? { kind, planId: row.planId, offset } : null;
  }
  if (kind !== "open" && kind !== "remember" && kind !== "forget") return null;
  const row = exactObject(input, ["kind", "planId", "chatId"]);
  return isPlanId(row?.planId) && isNativeChatId(row.chatId) ? { kind, planId: row.planId, chatId: row.chatId } : null;
}
