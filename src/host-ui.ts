/** Small per-mount wrappers over host-controlled UI widgets actually used by the
 * session companion. Each handle is scoped to the supplied mount signal and
 * disposed explicitly on section teardown. */
import type {
  PluginBadgeProps, PluginButtonProps, PluginCheckboxProps, PluginConfidencePickerProps, PluginConfidenceReadoutProps,
  PluginDisclosureProps, PluginFocusableWidgetHandle, PluginHighlightCodeProps, PluginHighlightCodeResult,
  PluginInputProps, PluginMarkdownProps, PluginPopoverProps, PluginSelectProps, PluginTextareaProps, PluginUi,
  PluginWidgetHandle,
} from "learnharness-plugin-api";

export interface HostUiScope {
  button(container: HTMLElement, props: PluginButtonProps): PluginWidgetHandle<PluginButtonProps>;
  badge(container: HTMLElement, props: PluginBadgeProps): PluginWidgetHandle<PluginBadgeProps>;
  select(container: HTMLElement, props: PluginSelectProps): PluginFocusableWidgetHandle<PluginSelectProps>;
  segmentedControl(container: HTMLElement, props: PluginSelectProps): PluginFocusableWidgetHandle<PluginSelectProps>;
  confidencePicker(container: HTMLElement, props: PluginConfidencePickerProps): PluginFocusableWidgetHandle<PluginConfidencePickerProps>;
  confidenceReadout(container: HTMLElement, props: PluginConfidenceReadoutProps): PluginWidgetHandle<PluginConfidenceReadoutProps>;
  input(container: HTMLElement, props: PluginInputProps): PluginFocusableWidgetHandle<PluginInputProps>;
  textarea(container: HTMLElement, props: PluginTextareaProps): PluginFocusableWidgetHandle<PluginTextareaProps>;
  checkbox(container: HTMLElement, props: PluginCheckboxProps): PluginFocusableWidgetHandle<PluginCheckboxProps>;
  disclosure(container: HTMLElement, props: PluginDisclosureProps): PluginFocusableWidgetHandle<PluginDisclosureProps>;
  markdown(container: HTMLElement, props: PluginMarkdownProps): PluginWidgetHandle<PluginMarkdownProps>;
  popover(anchor: HTMLElement, props: PluginPopoverProps): PluginWidgetHandle<PluginPopoverProps>;
  highlightCode(props: PluginHighlightCodeProps): Promise<PluginHighlightCodeResult>;
  dispose(): void;
}

export function createHostUi(ui: PluginUi, signal: AbortSignal): HostUiScope {
  const disposals = new Set<() => void>();
  const options = { signal };
  const scopeController = new AbortController();
  const abortScope = () => { if (!scopeController.signal.aborted) scopeController.abort(signal.reason); };
  if (signal.aborted) abortScope();
  else signal.addEventListener("abort", abortScope, { once: true });
  const scopedSignal = AbortSignal.any([signal, scopeController.signal]);
  function track<P>(handle: PluginWidgetHandle<P>): PluginWidgetHandle<P> {
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      disposals.delete(dispose);
      handle.dispose();
    };
    disposals.add(dispose);
    return {
      update(props: Partial<P>) { if (!disposed && !signal.aborted) handle.update(props); },
      dispose,
    };
  }
  function trackFocusable<P>(handle: PluginFocusableWidgetHandle<P>): PluginFocusableWidgetHandle<P> {
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      disposals.delete(dispose);
      handle.dispose();
    };
    disposals.add(dispose);
    return {
      update(props: Partial<P>) { if (!disposed && !signal.aborted) handle.update(props); },
      dispose,
      focus() { if (!disposed && !signal.aborted) handle.focus(); },
    };
  }
  return {
    button: (container, props) => track(ui.mountButton(container, props, options)),
    badge: (container, props) => track(ui.mountBadge(container, props, options)),
    select: (container, props) => trackFocusable(ui.mountSelect(container, props, options)),
    segmentedControl: (container, props) => trackFocusable(ui.mountSegmentedControl(container, props, options)),
    confidencePicker: (container, props) => trackFocusable(ui.mountConfidencePicker(container, props, options)),
    confidenceReadout: (container, props) => track(ui.mountConfidenceReadout(container, props, options)),
    input: (container, props) => trackFocusable(ui.mountInput(container, props, options)),
    textarea: (container, props) => trackFocusable(ui.mountTextarea(container, props, options)),
    checkbox: (container, props) => trackFocusable(ui.mountCheckbox(container, props, options)),
    disclosure: (container, props) => trackFocusable(ui.mountDisclosure(container, props, options)),
    markdown: (container, props) => track(ui.mountMarkdown(container, props, options)),
    popover: (anchor, props) => track(ui.openPopover(anchor, props, options)),
    async highlightCode(props) {
      if (signal.aborted || scopeController.signal.aborted) {
        throw new DOMException("Highlighting was cancelled.", "AbortError");
      }
      return ui.highlightCode(props, { signal: scopedSignal });
    },
    dispose() {
      signal.removeEventListener("abort", abortScope);
      abortScope();
      for (const dispose of [...disposals].reverse()) {
        try { dispose(); } catch { /* Host teardown continues for remaining widgets. */ }
      }
      disposals.clear();
    },
  };
}
