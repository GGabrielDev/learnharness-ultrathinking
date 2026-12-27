/** One native dictation control per view, routed to the last focused text
 * field. Uses only the public LearnHarness plugin UI API. */
import type { PluginDictationHandle, PluginFrontendContext } from "learnharness-plugin-api";
import { appendDictatedText } from "./text.ts";

export { appendDictatedText, clipText } from "./text.ts";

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

export interface DictatedFieldBinding {
  /** Whether the field is still eligible for learner input. */
  readonly live: () => boolean;
  /** Optional disabled guard (native fields, saving forms). */
  readonly disabled?: () => boolean;
  /** Maximum UTF-16 length for the field, enforced without splitting pairs. */
  readonly limit?: number;
  readonly read: () => string;
  readonly write: (next: string) => void;
}

/** Bind one field target to optional shared view dictation with a live guard,
 * bounded append, and change detection. */
export function bindDictatedField(
  dictation: FieldDictation | undefined,
  target: HTMLElement,
  binding: DictatedFieldBinding,
): () => void {
  if (!dictation) return () => {};
  return dictation.bind(target, (transcript) => {
    if (!binding.live() || binding.disabled?.()) return;
    const current = binding.read();
    const next = appendDictatedText(current, transcript, binding.limit);
    if (next !== current) binding.write(next);
  });
}

export interface DictationHostOptions {
  readonly tagName?: "span" | "div";
  readonly className?: string;
  /** Insert before this child of parent instead of appending. */
  readonly before?: Node | null;
}

/** Mount the view's optional dictation host with the shared styling class. */
export function mountDictationHost(
  dictation: FieldDictation,
  parent: HTMLElement,
  options: DictationHostOptions = {},
): HTMLElement | null {
  if (!dictation.available) return null;
  const host = parent.ownerDocument.createElement(options.tagName ?? "span");
  host.className = options.className ?? "ultrathinking-dictation";
  if (options.before && options.before.parentNode === parent) parent.insertBefore(host, options.before);
  else parent.append(host);
  dictation.mount(host);
  return host;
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
  let hadBindings = false;

  const updateControl = () => {
    if (!handle || disposed) return;
    const empty = bindings.size === 0;
    if (empty && hadBindings) {
      try {
        handle.cancel();
      } catch {
        /* Cancellation is cooperative; the host owns the mounted control. */
      }
    }
    hadBindings = !empty;
    try {
      handle.update({ disabled: empty });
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
    hadBindings = false;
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
        hadBindings = bindings.size > 0;
      } catch {
        mounted = false;
        handle = undefined;
        hadBindings = false;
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
