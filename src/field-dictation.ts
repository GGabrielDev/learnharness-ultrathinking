/** One native dictation control per view, routed to the last focused text
 * field. Uses only the public LearnHarness plugin UI API. */
import type { PluginDictationHandle, PluginFrontendContext } from "learnharness-plugin-api";

const SURROGATE_TAIL = /[\uD800-\uDBFF]$/;

/** Clip text to a UTF-16 length without splitting a surrogate pair. */
export function clipText(value: string, limit: number): string {
  if (limit <= 0) return "";
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  return SURROGATE_TAIL.test(cut) ? cut.slice(0, -1) : cut;
}

/** Append a transcript to an existing field draft without losing text and
 * without exceeding the field's character limit. Mirrors the host's
 * joinDictation spacing while keeping form limits authoritative. */
export function appendDictatedText(current: string, transcript: string, limit?: number): string {
  if (!transcript) return current;
  const prefix = current.replace(/\s+$/, "");
  const joined = current ? `${prefix} ${transcript}` : transcript;
  if (limit === undefined || limit <= 0 || joined.length <= limit) return joined;
  const cut = clipText(joined, limit);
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

/** Wait for active dictation to finish before an action. Returns false when
 * delivery fails; true when unavailable or completed. */
export async function finishDictation(dictation?: FieldDictation): Promise<boolean> {
  if (!dictation?.available) return true;
  try {
    await dictation.finish();
    return true;
  } catch {
    return false;
  }
}

/** Run an action synchronously when dictation is unavailable; otherwise wait
 * for active dictation to finish and then run it. Failure skips the action. */
export function afterDictation(
  dictation: FieldDictation | undefined,
  action: () => void,
  onFailure?: () => void,
): void {
  if (!dictation?.available) {
    action();
    return;
  }
  void finishDictation(dictation).then((completed) => {
    if (completed) action();
    else onFailure?.();
  });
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

  const updateControl = () => {
    if (!handle || disposed) return;
    try {
      handle.update({ disabled: bindings.size === 0 });
    } catch {
      /* The host owns the mounted control; a raced update must not break the view. */
    }
  };

  const prune = () => {
    if (disposed) return;
    let changed = false;
    for (const target of [...bindings.keys()]) {
      if (!root.contains(target)) {
        bindings.delete(target);
        if (active === target) active = null;
        changed = true;
      }
    }
    if (changed) updateControl();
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
  const Observer = root.ownerDocument?.defaultView?.MutationObserver;
  const observer = typeof Observer === "function" ? new Observer(() => prune()) : undefined;
  observer?.observe(root, { childList: true, subtree: true });

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    root.removeEventListener("focusin", onFocusIn);
    observer?.disconnect();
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
          disabled: bindings.size === 0,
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
      updateControl();
      return () => {
        if (bindings.get(target) === append) bindings.delete(target);
        if (active === target) active = null;
        updateControl();
      };
    },
    finish() {
      if (disposed || !handle) return Promise.resolve();
      return Promise.resolve(handle.finish());
    },
    dispose: cleanup,
  };
}
