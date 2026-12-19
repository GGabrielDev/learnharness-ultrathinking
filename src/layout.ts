/** Shared accessibility/DOM seams for the interaction-left, static-details-right layout. */
export const PANE_ATTRIBUTE = "data-ultrathinking-pane";

export interface SplitPaneOptions {
  readonly tag?: "div" | "section";
  readonly label?: string;
  readonly className?: string;
}

export interface SplitPane {
  readonly root: HTMLElement;
  readonly controls: HTMLDivElement;
  readonly details: HTMLDivElement;
}

export function createSplitPane(document: Document, options: SplitPaneOptions = {}): SplitPane {
  const root = document.createElement(options.tag ?? "div") as HTMLElement;
  root.className = options.className ? `ultrathinking-split ${options.className}` : "ultrathinking-split";
  if (options.label) root.setAttribute("aria-label", options.label);
  const label = options.label ?? "Ultrathinking section";
  const controls = document.createElement("div");
  controls.className = "ultrathinking-pane-controls";
  controls.setAttribute(PANE_ATTRIBUTE, "controls");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", `${label} interactive controls`);
  const details = document.createElement("div");
  details.className = "ultrathinking-pane-details";
  details.setAttribute(PANE_ATTRIBUTE, "details");
  details.setAttribute("role", "region");
  details.setAttribute("aria-label", `${label} read-only details`);
  root.append(controls, details);
  return { root, controls, details };
}
