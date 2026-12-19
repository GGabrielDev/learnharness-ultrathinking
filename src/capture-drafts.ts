/** Activation-scoped, bounded drafts for explicit tutor-text captures.
 * Keeps unsaved learner input out of the DOM so repeated panel mounts restore it. */
import { EXCERPT_LIMITS, type ExcerptIntent, type ExcerptSelector, type ExcerptSource } from "./excerpts.ts";
import type { SessionKind } from "./sessions.ts";

export interface CaptureDraft {
  readonly key: string;
  readonly sessionId: string;
  readonly sessionKind: SessionKind;
  readonly source: ExcerptSource;
  readonly selector: ExcerptSelector;
  readonly text: string;
  /** undefined = not chosen yet; null = explicit no plan; string = chosen saved plan. */
  planChoice: string | null | undefined;
  intent: ExcerptIntent | undefined;
  label: string;
  note: string;
  acknowledged: boolean;
}

export interface NewCaptureDraft {
  readonly sessionId: string;
  readonly sessionKind: SessionKind;
  readonly source: ExcerptSource;
  readonly selector: ExcerptSelector;
  readonly text: string;
}

export type CaptureDraftPatch = Partial<Pick<CaptureDraft, "planChoice" | "intent" | "label" | "note" | "acknowledged">>;

export function captureKey(input: NewCaptureDraft): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.text.length; index += 1) {
    hash ^= input.text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return [
    input.sessionId, input.source.messageId, input.selector.start, input.selector.end, input.text.length, hash.toString(16).padStart(8, "0"),
  ].join(":");
}

export interface CaptureDrafts {
  /** Add a new pending selection, or return the existing draft without overwriting learner input. */
  open(input: NewCaptureDraft): { draft: CaptureDraft; created: boolean };
  update(sessionId: string, key: string, patch: CaptureDraftPatch): boolean;
  discard(sessionId: string, key: string): boolean;
  list(sessionId: string): readonly CaptureDraft[];
  subscribe(listener: (sessionId: string) => void): () => void;
  clear(): void;
}

export function createCaptureDrafts(options: { maxPerSession?: number; maxTotal?: number } = {}): CaptureDrafts {
  const maxPerSession = Math.max(1, options.maxPerSession ?? 3);
  const maxTotal = Math.max(1, options.maxTotal ?? 12);
  const sessions = new Map<string, Map<string, CaptureDraft>>();
  const listeners = new Set<(sessionId: string) => void>();
  const emit = (sessionId: string) => {
    for (const listener of [...listeners]) listener(sessionId);
  };
  const total = () => {
    let count = 0;
    for (const map of sessions.values()) count += map.size;
    return count;
  };
  const ensureSession = (sessionId: string): Map<string, CaptureDraft> => {
    let map = sessions.get(sessionId);
    if (!map) { map = new Map(); sessions.set(sessionId, map); }
    return map;
  };
  return {
    open(input) {
      const key = captureKey(input);
      const map = ensureSession(input.sessionId);
      const existing = map.get(key);
      if (existing) {
        map.delete(key);
        map.set(key, existing);
        return { draft: existing, created: false };
      }
      const draft: CaptureDraft = {
        key, sessionId: input.sessionId, sessionKind: input.sessionKind,
        source: input.source, selector: input.selector, text: input.text,
        planChoice: undefined, intent: undefined, label: "", note: "", acknowledged: false,
      };
      map.set(key, draft);
      while (map.size > maxPerSession) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      while (total() > maxTotal) {
        let removed = false;
        for (const [sessionId, sessionMap] of sessions) {
          const oldest = sessionMap.keys().next().value;
          if (oldest === undefined) continue;
          sessionMap.delete(oldest);
          if (sessionMap.size === 0) sessions.delete(sessionId);
          removed = true;
          break;
        }
        if (!removed) break;
      }
      emit(input.sessionId);
      return { draft, created: true };
    },
    update(sessionId, key, patch) {
      const draft = sessions.get(sessionId)?.get(key);
      if (!draft) return false;
      Object.assign(draft, patch);
      return true;
    },
    discard(sessionId, key) {
      const map = sessions.get(sessionId);
      if (!map || !map.delete(key)) return false;
      if (map.size === 0) sessions.delete(sessionId);
      emit(sessionId);
      return true;
    },
    list(sessionId) {
      const map = sessions.get(sessionId);
      return map ? [...map.values()].reverse() : [];
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    clear() {
      sessions.clear();
    },
  };
}

// Exported for the panel's form validation limits without importing store internals.
export const CAPTURE_LIMITS = EXCERPT_LIMITS;
