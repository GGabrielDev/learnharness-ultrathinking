/** One native dictation control per view, routed to the last focused text
 * field. Uses only the public LearnHarness plugin UI API. */
import type { PluginDictationHandle, PluginFrontendContext } from "learnharness-plugin-api";

const SURROGATE_TAIL = /[\uD800-\uDBFF]$/;

/** Append a transcript to an existing field draft without losing text and
 * without exceeding the field's character limit. Mirrors the host's
 * joinDictation spacing while keeping form limits authoritative. */
export function appendDictatedText(current: string, transcript: string, limit?: number): string {
  if (!transcript) return current;
  const prefix = current.replace(/\s+$/, "");
  const joined = current ? `${prefix} ${transcript}` : transcript;
  if (limit === undefined || limit <= 0 || joined.length <= limit) return joined;
  let cut = joined.slice(0, limit);
  if (SURROGATE_TAIL.test(cut)) cut = cut.slice(0, -1);
  if (prefix && cut === `${prefix} `) return prefix;
  return cut;
}

export interface FieldDictation {
  /** True when the host exposes the public mountDictation capability. */
  readonly available: boolean;
  /** Mount the view's single dictation control into host. Idempotent. */
  mount(host: HTMLElement): void;
  /** Route a focused field (or wrapper around a field) to a transcript
   * appender. Returns an optional unregister callback. */
  bind(target: HTMLElement, append: (text: string) => void): () => void;
  /** Stop and await currently recording speech delivery. */
  finish(): Promise<void>;
  /** Release the control and all bindings. */
  dispose(): void;
}

export interface FieldDictationOptions {
  readonly root: HTMLElement;
  readonly signal: AbortSignal;
}

export function createFieldDictation(ctx: PluginFrontendContext, options: FieldDictationOptions): FieldDictation {
  const { root, signal } = options;
  const mountDictation = typeof ctx.ui?.mountDictation === "function" ? ctx.ui.mountDictation.bind(ctx.ui) : undefined;
  const available = !!mountDictation;
  const bindings = new Map<HTMLElement, (text: string) => void>();
  let active: HTMLElement | null = null;
  let handle: PluginDictationHandle | undefined;
  let disposed = false;
  let mounted = false;

  const prune = () => {
    for (const target of [...bindings.keys()]) {
      if (!root.contains(target)) {
        bindings.delete(target);
        if (active === target) active = null;
      }
    }
  };

  const onFocusIn = (event: Event) => {
    prune();
    const origin = event.target;
    if (!origin || typeof origin !== "object" || (origin as Node).nodeType !== 1) return;
    let node: HTMLElement | null = origin as HTMLElement;
    while (node && root.contains(node)) {
      if (bindings.has(node)) {
        active = node;
        return;
      }
      node = node.parentElement;
    }
  };
  root.addEventListener("focusin", onFocusIn);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    root.removeEventListener("focusin", onFocusIn);
    bindings.clear();
    active = null;
    handle?.cancel();
    handle?.dispose();
    handle = undefined;
    mounted = false;
  };
  if (signal.aborted) cleanup();
  else signal.addEventListener("abort", cleanup, { once: true });

  const deliver = (text: string) => {
    if (disposed || signal.aborted || !text) return;
    prune();
    const target = active && root.contains(active) && bindings.has(active)
      ? active
      : [...bindings.keys()].find((candidate) => root.contains(candidate));
    if (!target) return;
    bindings.get(target)?.(text);
  };

  return {
    available,
    mount(host) {
      if (!available || mounted || disposed || signal.aborted || !mountDictation) return;
      mounted = true;
      try {
        handle = mountDictation(host, {
          onTranscript(text) { deliver(text); },
        }, { signal });
      } catch {
        mounted = false;
        handle = undefined;
      }
    },
    bind(target, append) {
      if (disposed || signal.aborted) return () => {};
      bindings.set(target, append);
      if (!active || !root.contains(active)) active = target;
      return () => {
        if (bindings.get(target) === append) bindings.delete(target);
        if (active === target) active = null;
      };
    },
    finish() {
      if (disposed || !handle) return Promise.resolve();
      return Promise.resolve(handle.finish());
    },
    dispose: cleanup,
  };
}
