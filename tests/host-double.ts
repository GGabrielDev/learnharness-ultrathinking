/** Minimal host-UI double for panel tests. It renders ordinary DOM controls so
 * tests exercise the same public ctx.ui methods and signal scope as a host. */
import type {
  PluginBadgeProps, PluginButtonProps, PluginCheckboxProps, PluginConfidencePickerProps, PluginConfidenceReadoutProps,
  PluginDictationHandle, PluginDictationProps, PluginDisclosureProps, PluginFocusableWidgetHandle, PluginHighlightCodeProps,
  PluginHighlightCodeResult, PluginInputProps, PluginMarkdownProps, PluginPopoverProps, PluginSelectProps,
  PluginTextareaProps, PluginUi, PluginWidgetOptions,
} from "learnharness-plugin-api";

export interface HostWidgetRecord {
  readonly method: string;
  readonly props: unknown;
  readonly signal: AbortSignal;
  readonly disposed: boolean;
  readonly element?: Element;
}
export interface HostUiDouble {
  readonly ui: PluginUi;
  readonly calls: HostWidgetRecord[];
}

type Bind<P> = (element: HTMLElement, current: () => P, active: () => boolean) => void;

export function createHostUiDouble(document: Document): HostUiDouble {
  const calls: HostWidgetRecord[] = [];
  const activePopovers = new Map<Element, () => void>();

  function construct<P>(
    method: string, container: HTMLElement | null, initialProps: P, options: PluginWidgetOptions,
    element: HTMLElement, bind: Bind<P>, apply: (element: HTMLElement, props: P) => void,
    cleanup?: () => void, anchor?: HTMLElement,
  ): PluginFocusableWidgetHandle<P> {
    let current = initialProps;
    let disposed = false;
    const record: HostWidgetRecord = {
      method,
      get props() { return current; },
      signal: options.signal,
      get disposed() { return disposed; },
      element,
    };
    calls.push(record);
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      options.signal.removeEventListener("abort", onAbort);
      if (anchor) activePopovers.delete(anchor);
      try { cleanup?.(); } finally { element.remove(); }
    };
    const onAbort = () => dispose();
    options.signal.addEventListener("abort", onAbort, { once: true });
    const handle: PluginFocusableWidgetHandle<P> = {
      update(partial: Partial<P>) {
        if (disposed || options.signal.aborted) return;
        current = { ...current, ...partial };
        apply(element, current);
      },
      dispose,
      focus() {
        if (disposed || options.signal.aborted) return;
        if (typeof element.focus === "function") element.focus();
      },
    };
    bind(element, () => current, () => !disposed && !options.signal.aborted);
    apply(element, current);
    container?.append(element);
    return handle;
  }

  function mountSelectControl(
    method: string, container: HTMLElement, props: PluginSelectProps, options: PluginWidgetOptions,
  ): PluginFocusableWidgetHandle<PluginSelectProps> {
    const element = document.createElement("select");
    let locked = false;
    const bind: Bind<PluginSelectProps> = (el, current, active) => {
      el.addEventListener("change", () => {
        if (!active() || locked) return;
        const value = current();
        if (value.disabled) return;
        void value.onChange((el as HTMLSelectElement).value);
      });
    };
    const apply = (el: HTMLElement, value: PluginSelectProps) => {
      const select = el as HTMLSelectElement;
      const values = value.options.map((option) => option.value);
      if (new Set(values).size !== values.length) throw new Error(`Duplicate select option values for ${value.label}`);
      if (!values.includes(value.value)) throw new Error(`Controlled select value "${value.value}" is missing from options for ${value.label}`);
      locked = true;
      try {
        select.replaceChildren(...value.options.map((option) => {
          const node = document.createElement("option");
          node.value = option.value;
          node.textContent = option.label;
          node.disabled = option.disabled === true;
          node.selected = option.value === value.value;
          return node;
        }));
        select.disabled = value.disabled === true;
        select.setAttribute("aria-label", value.label);
        select.className = method === "mountSegmentedControl" ? "host-segmented-control" : "host-select";
      } finally { locked = false; }
    };
    return construct(method, container, props, options, element, bind, apply);
  }

  const ui = {
    mountDictation(container: HTMLElement, props: PluginDictationProps, options: PluginWidgetOptions): PluginDictationHandle {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = "Dictate";
      element.setAttribute("aria-label", "Dictate");
      let current = props;
      let recording = false;
      let pending = Promise.resolve();
      const emit = (text: string) => {
        if (options.signal.aborted || current.disabled) return;
        pending = pending.then(() => current.onTranscript(text)).catch(() => undefined);
      };
      (element as unknown as { emitDictation?: (text: string) => void }).emitDictation = emit;
      const base = construct("mountDictation", container, props, options, element, (el, value, active) => {
        el.addEventListener("click", () => {
          if (!active() || value().disabled) return;
          recording = !recording;
          el.setAttribute("aria-pressed", String(recording));
        });
      }, (el, value) => {
        current = value;
        (el as HTMLButtonElement).disabled = value.disabled === true;
        el.setAttribute("aria-pressed", String(recording));
      }, () => { recording = false; });
      return {
        update(next) { base.update(next); },
        dispose() { recording = false; base.dispose(); },
        toggle() {
          if (options.signal.aborted || current.disabled) return;
          recording = !recording;
          element.setAttribute("aria-pressed", String(recording));
        },
        finish() { return pending; },
        cancel() {
          recording = false;
          element.setAttribute("aria-pressed", "false");
          pending = Promise.resolve();
        },
      };
    },
    mountButton(container: HTMLElement, props: PluginButtonProps, options: PluginWidgetOptions) {
      const element = document.createElement("button");
      element.type = "button";
      return construct("mountButton", container, props, options, element, (el, current, active) => {
        el.addEventListener("click", () => {
          if (!active()) return;
          const value = current();
          if (value.disabled) return;
          void value.onClick();
        });
      }, (el, value) => {
        el.textContent = value.label;
        (el as HTMLButtonElement).disabled = value.disabled === true;
        if (value.title) el.title = value.title; else el.removeAttribute("title");
      });
    },
    mountBadge(container: HTMLElement, props: PluginBadgeProps, options: PluginWidgetOptions) {
      const element = document.createElement("span");
      element.className = "host-badge";
      return construct("mountBadge", container, props, options, element, () => {}, (el, value) => {
        el.textContent = value.text;
      });
    },
    mountSelect(container: HTMLElement, props: PluginSelectProps, options: PluginWidgetOptions) {
      return mountSelectControl("mountSelect", container, props, options);
    },
    mountSegmentedControl(container: HTMLElement, props: PluginSelectProps, options: PluginWidgetOptions) {
      return mountSelectControl("mountSegmentedControl", container, props, options);
    },
    mountConfidencePicker(container: HTMLElement, props: PluginConfidencePickerProps, options: PluginWidgetOptions) {
      const element = document.createElement("select");
      element.className = "host-confidence-picker";
      const stops = [0, 30, 50, 70, 90, 100] as const;
      return construct("mountConfidencePicker", container, props, options, element, (el, current, active) => {
        el.addEventListener("change", () => {
          if (!active()) return;
          const value = current();
          if (value.disabled) return;
          const parsed = Number((el as HTMLSelectElement).value);
          if (!stops.includes(parsed as (typeof stops)[number])) return;
          void value.onChange(parsed as (typeof stops)[number]);
        });
      }, (el, value) => {
        const select = el as HTMLSelectElement;
        select.replaceChildren(...stops.map((stop) => {
          const node = document.createElement("option");
          node.value = String(stop);
          node.textContent = String(stop);
          node.selected = stop === value.value;
          return node;
        }));
        select.disabled = value.disabled === true;
        select.setAttribute("aria-label", value.label);
      });
    },
    mountConfidenceReadout(container: HTMLElement, props: PluginConfidenceReadoutProps, options: PluginWidgetOptions) {
      const element = document.createElement("span");
      element.className = "host-confidence-readout";
      return construct("mountConfidenceReadout", container, props, options, element, () => {}, (el, value) => {
        if (!Number.isFinite(value.value) || value.value < 0 || value.value > 100) {
          throw new Error("Confidence readout requires a finite percentage from 0 to 100.");
        }
        el.setAttribute("aria-label", value.label);
        el.setAttribute("data-value", String(value.value));
        el.textContent = `${value.value}%`;
      });
    },
    mountInput(container: HTMLElement, props: PluginInputProps, options: PluginWidgetOptions) {
      const element = document.createElement("input");
      return construct("mountInput", container, props, options, element, (el, current, active) => {
        el.addEventListener("input", () => {
          if (!active()) return;
          const value = current();
          if (value.disabled || value.readOnly) return;
          void value.onChange((el as HTMLInputElement).value);
        });
      }, (el, value) => {
        const input = el as HTMLInputElement;
        input.type = value.type ?? "text";
        input.value = value.value;
        input.disabled = value.disabled === true;
        input.readOnly = value.readOnly === true;
        input.setAttribute("aria-label", value.label);
        if (value.placeholder === undefined) input.removeAttribute("placeholder");
        else input.placeholder = value.placeholder;
        if (value.min === undefined) input.removeAttribute("min");
        else input.min = String(value.min);
        if (value.max === undefined) input.removeAttribute("max");
        else input.max = String(value.max);
        if (value.step === undefined) input.removeAttribute("step");
        else input.step = String(value.step);
      });
    },
    mountTextarea(container: HTMLElement, props: PluginTextareaProps, options: PluginWidgetOptions) {
      const element = document.createElement("textarea");
      return construct("mountTextarea", container, props, options, element, (el, current, active) => {
        el.addEventListener("input", () => {
          if (!active()) return;
          const value = current();
          if (value.disabled || value.readOnly) return;
          void value.onChange((el as HTMLTextAreaElement).value);
        });
      }, (el, value) => {
        const textarea = el as HTMLTextAreaElement;
        if (textarea.value !== value.value) textarea.value = value.value;
        textarea.disabled = value.disabled === true;
        textarea.readOnly = value.readOnly === true;
        if (value.rows !== undefined) textarea.rows = value.rows;
        textarea.setAttribute("aria-label", value.label);
        if (value.placeholder === undefined) textarea.removeAttribute("placeholder");
        else textarea.placeholder = value.placeholder;
      });
    },
    mountCheckbox(container: HTMLElement, props: PluginCheckboxProps, options: PluginWidgetOptions) {
      const element = document.createElement("input");
      element.type = "checkbox";
      return construct("mountCheckbox", container, props, options, element, (el, current, active) => {
        el.addEventListener("change", () => {
          if (!active()) return;
          const value = current();
          if (value.disabled) return;
          void value.onChange((el as HTMLInputElement).checked);
        });
      }, (el, value) => {
        const input = el as HTMLInputElement;
        input.checked = value.checked;
        input.indeterminate = value.indeterminate === true;
        input.disabled = value.disabled === true;
        input.setAttribute("aria-label", value.label);
      });
    },
    mountDisclosure(container: HTMLElement, props: PluginDisclosureProps, options: PluginWidgetOptions) {
      const wrapper = document.createElement("div");
      wrapper.className = "host-disclosure";
      const trigger = document.createElement("button");
      trigger.type = "button";
      const contentHost = document.createElement("div");
      wrapper.append(trigger, contentHost);
      let mounted = false;
      let mountedContent: unknown;
      let childController: AbortController | undefined;
      let contentCleanup: (() => void) | undefined;
      const unmountContent = () => {
        if (!mounted) return;
        mounted = false;
        mountedContent = undefined;
        childController?.abort();
        try { contentCleanup?.(); } finally {
          contentCleanup = undefined;
          childController = undefined;
          contentHost.replaceChildren();
        }
      };
      const mountContent = (value: PluginDisclosureProps) => {
        if (mounted) return;
        mounted = true;
        mountedContent = value.content;
        childController = new AbortController();
        if (typeof value.content === "function") {
          const result = value.content(contentHost, childController.signal);
          if (typeof result === "function") contentCleanup = result;
          else if (result && typeof (result as Promise<unknown>).then === "function") {
            void Promise.resolve(result).then((cleanup) => {
              if (typeof cleanup !== "function") return;
              if (!mounted || childController?.signal.aborted) cleanup();
              else contentCleanup = cleanup;
            });
          }
        } else {
          contentHost.append(value.content);
        }
      };
      const cleanup = () => { unmountContent(); };
      return construct("mountDisclosure", container, props, options, wrapper, (_el, current, active) => {
        trigger.addEventListener("click", () => {
          if (!active()) return;
          const value = current();
          if (value.disabled) return;
          void value.onChange(!value.expanded);
        });
      }, (_el, value) => {
        trigger.textContent = value.label;
        trigger.disabled = value.disabled === true;
        trigger.setAttribute("aria-expanded", String(value.expanded));
        if (value.expanded) {
          if (mounted && mountedContent !== value.content) unmountContent();
          mountContent(value);
        } else unmountContent();
      }, cleanup);
    },
    mountMarkdown(container: HTMLElement, props: PluginMarkdownProps, options: PluginWidgetOptions) {
      const element = document.createElement("div");
      element.className = "host-markdown";
      return construct("mountMarkdown", container, props, options, element, () => {}, (el, value) => {
        el.textContent = value.text;
      });
    },
    highlightCode(props: PluginHighlightCodeProps, options: PluginWidgetOptions) {
      let cancelled = false;
      let settled = false;
      calls.push({
        method: "highlightCode", props, signal: options.signal,
        get disposed() { return cancelled; },
      });
      return new Promise<PluginHighlightCodeResult>((resolve, reject) => {
        const abort = () => {
          if (settled) return;
          cancelled = true;
          settled = true;
          reject(options.signal.reason ?? new DOMException("Highlighting was cancelled.", "AbortError"));
        };
        if (options.signal.aborted) { abort(); return; }
        options.signal.addEventListener("abort", abort, { once: true });
        queueMicrotask(() => {
          if (settled) return;
          settled = true;
          options.signal.removeEventListener("abort", abort);
          resolve({ status: "plain", reason: "unavailable" });
        });
      });
    },
    openPopover(anchor: HTMLElement, props: PluginPopoverProps, options: PluginWidgetOptions) {
      const existing = activePopovers.get(anchor);
      if (existing) {
        existing();
        return { update() {}, dispose() {} };
      }
      const element = document.createElement("div");
      element.className = "host-popover";
      const contentHost = document.createElement("div");
      element.append(contentHost);
      const controller = new AbortController();
      let contentCleanup: (() => void) | undefined;
      let detached = false;
      const apply = (el: HTMLElement, value: PluginPopoverProps) => {
        el.setAttribute("aria-label", value.title);
        contentHost.replaceChildren();
        if (typeof value.content === "function") {
          const result = value.content(contentHost, controller.signal);
          if (typeof result === "function") contentCleanup = result;
          else if (result && typeof (result as Promise<unknown>).then === "function") {
            void Promise.resolve(result).then((cleanup) => {
              if (typeof cleanup !== "function") return;
              if (detached) cleanup();
              else contentCleanup = cleanup;
            });
          }
        } else contentHost.append(value.content);
      };
      const cleanup = () => {
        detached = true;
        controller.abort();
        try { contentCleanup?.(); } finally { contentCleanup = undefined; }
      };
      const handle = construct("openPopover", null, props, options, element, () => {}, apply, cleanup, anchor);
      activePopovers.set(anchor, () => handle.dispose());
      document.body.append(element);
      return handle;
    },
  } as unknown as PluginUi;
  return { ui, calls };
}
