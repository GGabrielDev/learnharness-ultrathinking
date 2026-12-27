/** Plugin-owned keyboard traversal and focus restoration.
 *
 * LearnHarness intentionally disables browser Tab traversal. Plugin views
 * therefore provide their own predictable arrow/Home/End traversal across
 * their visible native controls, while leaving text editing and other
 * arrow-owning widgets to the browser.
 */

export interface KeyboardTraversalOptions {
  /** Return true only when this plugin consumed Escape for an eligible local
   * panel. Otherwise Escape is left untouched for the host's layered escape
   * ownership (dialogs, surfaces, dictation and abort confirmation). */
  readonly onEscape?: (event: KeyboardEvent) => boolean;
}

export interface FocusSnapshot {
  readonly element: HTMLElement | null;
  readonly key: string | null;
}

const CANDIDATE_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "[contenteditable]",
  "[tabindex]",
].join(", ");

const ROLE_OWNS_ARROW_KEYS = [
  "combobox",
  "listbox",
  "menu",
  "menubar",
  "menuitem",
  "menuitemradio",
  "menuitemcheckbox",
  "radiogroup",
  "radio",
  "slider",
  "spinbutton",
  "tab",
  "tablist",
  "tree",
  "treeitem",
  "grid",
  "treegrid",
].map((role) => `[role="${role}"]`).join(", ");

const NON_EDITING_INPUT_TYPES = new Set(["checkbox", "button", "submit", "reset", "image"]);

function attribute(node: Element, name: string): string | null {
  return typeof node.getAttribute === "function" ? node.getAttribute(name) : null;
}

function isDisabled(node: HTMLElement): boolean {
  if ((node as HTMLButtonElement).disabled === true) return true;
  if (attribute(node, "disabled") !== null) return true;
  if (attribute(node, "aria-disabled") === "true") return true;
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === "FIELDSET" && ((parent as HTMLFieldSetElement).disabled === true || attribute(parent, "disabled") !== null)) return true;
  }
  return false;
}

/** True when an element's own inline style or computed style hides it. */
function styleHides(node: HTMLElement): boolean {
  const inline = node.style;
  if (inline && (inline.display === "none" || inline.visibility === "hidden" || inline.visibility === "collapse")) return true;
  const view = node.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return false;
  try {
    const computed = view.getComputedStyle(node);
    if (!computed) return false;
    return computed.display === "none" || computed.visibility === "hidden" || computed.visibility === "collapse";
  } catch {
    return false;
  }
}

function hiddenElement(node: HTMLElement): boolean {
  return node.hasAttribute?.("hidden") === true
    || attribute(node, "aria-hidden") === "true"
    || attribute(node, "inert") !== null
    || styleHides(node);
}

/** Check the element and its ancestors up to root for hidden/inert state. */
function hasHiddenAncestor(node: HTMLElement, root?: HTMLElement): boolean {
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    if (hiddenElement(current)) return true;
    if (root && current === root) break;
  }
  return false;
}

/** True for a focusable candidate that is connected and not hidden/inert. */
export function isKeyboardFocusable(node: HTMLElement, root?: HTMLElement): boolean {
  if (!node || node.nodeType !== 1) return false;
  if (root && !root.contains(node)) return false;
  if (node.tagName === "INPUT" && (attribute(node, "type") ?? "").toLowerCase() === "hidden") return false;
  if (attribute(node, "contenteditable") === "false") return false;
  if (hasHiddenAncestor(node, root)) return false;
  if (isDisabled(node)) return false;
  const tabIndex = attribute(node, "tabindex");
  if (tabIndex !== null && Number(tabIndex) < 0) return false;
  return true;
}

/** Visible, enabled, keyboard-reachable controls in DOM order. */
export function keyboardFocusableElements(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(CANDIDATE_SELECTOR)]
    .filter((node) => isKeyboardFocusable(node, root));
}

function ownsArrowKeys(target: HTMLElement): boolean {
  if (target.closest?.(ROLE_OWNS_ARROW_KEYS)) return true;
  if (target.closest?.("select, textarea")) return true;
  if (target.closest?.('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) return true;
  const input = target.closest?.("input");
  if (input) {
    const type = (attribute(input, "type") ?? "text").toLowerCase();
    return !NON_EDITING_INPUT_TYPES.has(type);
  }
  return false;
}

function isNativeActivationTarget(target: HTMLElement): boolean {
  return !!target.closest?.("button, a[href], input, select, textarea, [contenteditable]");
}

function activateRoleButton(target: HTMLElement): boolean {
  const control = target.closest?.<HTMLElement>('[role="button"], [role="link"], [role="checkbox"], [role="switch"]');
  if (!control || isDisabled(control) || isNativeActivationTarget(control)) return false;
  (control as HTMLElement & { click?: () => void }).click?.();
  return true;
}

function elementTarget(target: EventTarget | null): HTMLElement | null {
  if (!target || typeof target !== "object") return null;
  return (target as Node).nodeType === 1 ? target as HTMLElement : null;
}

function currentIndex(elements: readonly HTMLElement[], target: EventTarget | null): number {
  const focused = elementTarget(target);
  if (!focused) return -1;
  return elements.findIndex((element) => element === focused || element.contains(focused));
}

/** Attach plugin-owned arrow/Home/End traversal to a view root. Returns a
 * disposer. Text editing, select/range widgets, menus/radios/sliders and
 * IME/modified keys are never intercepted. */
export function attachKeyboardTraversal(
  root: HTMLElement,
  options: KeyboardTraversalOptions = {},
): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = elementTarget(event.target);
    if (!target || !root.contains(target)) return;
    if (event.key === "Escape") {
      if (options.onEscape?.(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
      if (ownsArrowKeys(target)) return;
      if (event.key !== " " || !isNativeActivationTarget(target)) {
        if (activateRoleButton(target)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }
      return;
    }
    const key = event.key;
    if (key !== "ArrowUp" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
    if (ownsArrowKeys(target)) return;
    if (target.isContentEditable) return;
    const elements = keyboardFocusableElements(root);
    if (elements.length === 0) return;
    const index = currentIndex(elements, target);
    let next: number;
    if (key === "Home") next = 0;
    else if (key === "End") next = elements.length - 1;
    else {
      const backwards = key === "ArrowUp" || key === "ArrowLeft";
      if (index < 0) next = backwards ? elements.length - 1 : 0;
      else if (backwards) next = index === 0 ? elements.length - 1 : index - 1;
      else next = index + 1 >= elements.length ? 0 : index + 1;
    }
    const nextElement = elements[next];
    if (!nextElement || nextElement === target) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    nextElement.focus({ preventScroll: false });
  };
  root.addEventListener("keydown", onKeyDown);
  return () => root.removeEventListener("keydown", onKeyDown);
}

function focusKey(element: HTMLElement): string | null {
  const label = attribute(element, "aria-label");
  if (label) return `label:${label}`;
  const id = attribute(element, "id");
  if (id) return `id:${id}`;
  if (element.tagName === "BUTTON") {
    const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
    if (text) return `button:${text}`;
  }
  return null;
}

/** Capture the active element inside root so an in-view replacement can
 * restore focus to the same control (or its stable replacement). */
export function captureFocus(root: HTMLElement): FocusSnapshot {
  const active = root.ownerDocument.activeElement as HTMLElement | null;
  if (!active || !root.contains(active)) return { element: null, key: null };
  return { element: active, key: focusKey(active) };
}

function canRestore(node: HTMLElement, root: HTMLElement): boolean {
  if (!root.contains(node) || isDisabled(node)) return false;
  return !hasHiddenAncestor(node, root);
}

/** True when focus currently belongs somewhere outside this view. Body,
 * documentElement and null are neutral (the view may reclaim them after its
 * focused control was removed). */
export function hasOutsideFocus(root: HTMLElement): boolean {
  const document = root.ownerDocument;
  const active = document.activeElement as HTMLElement | null;
  return !!active && active !== document.body && active !== document.documentElement && active !== root && !root.contains(active);
}

/** Report whether the captured focus still belongs to this view at restore
 * time. Focus that moved to another explicit control/panel is respected; a
 * focused control removed from this view (leaving neutral body focus) is
 * reclaimable when the snapshot had focus. */
export function focusStillOwned(root: HTMLElement, snapshot: FocusSnapshot): boolean {
  if (!snapshot.element && !snapshot.key) return false;
  const document = root.ownerDocument;
  const active = document.activeElement as HTMLElement | null;
  const neutral = !active || active === document.body || active === document.documentElement;
  if (neutral) return snapshot.element !== null;
  const activeInside = active === root || root.contains(active);
  if (activeInside) {
    if (snapshot.element && (active === snapshot.element || snapshot.element.contains(active))) return true;
    if (snapshot.key && focusKey(active) === snapshot.key) return true;
    return false;
  }
  return false;
}

/** True when async in-view focus may be restored/replaced: neutral body or
 * root focus is claimable, a captured control/key still owns focus, and
 * focus moved outside or to a different in-view control is respected. */
export function focusClaimable(root: HTMLElement, snapshot: FocusSnapshot): boolean {
  const document = root.ownerDocument;
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || active === document.documentElement || active === root) return true;
  if (!root.contains(active)) return false;
  if (!snapshot.element && !snapshot.key) return false;
  return focusStillOwned(root, snapshot);
}

/** Restore captured focus when the original element survived; otherwise use
 * the same stable key, then the optional fallback. Never steals focus when
 * the view did not own it. */
export function restoreFocus(root: HTMLElement, snapshot: FocusSnapshot, fallback?: HTMLElement | null): boolean {
  if (!snapshot.element && !snapshot.key) return false;
  if (snapshot.element && snapshot.element !== root.ownerDocument.body && canRestore(snapshot.element, root)) {
    snapshot.element.focus({ preventScroll: true });
    return true;
  }
  if (snapshot.key) {
    const candidates = [...root.querySelectorAll<HTMLElement>(CANDIDATE_SELECTOR)];
    for (const candidate of candidates) {
      if (focusKey(candidate) === snapshot.key && canRestore(candidate, root)) {
        candidate.focus({ preventScroll: true });
        return true;
      }
    }
  }
  if (fallback && canRestore(fallback, root)) {
    fallback.focus({ preventScroll: true });
    return true;
  }
  return false;
}

/** Restore only when the view still owns focus (or focus was lost to its
 * neutral document body after a focused control was removed). */
export function restoreFocusIfOwned(
  root: HTMLElement,
  snapshot: FocusSnapshot,
  fallback?: HTMLElement | null,
): boolean {
  if (!focusStillOwned(root, snapshot)) return false;
  return restoreFocus(root, snapshot, fallback);
}

/** Restore focus or focus a newly rendered fallback after async ownership was
 * confirmed with focusClaimable. */
export function restoreFocusOrFallback(
  root: HTMLElement,
  snapshot: FocusSnapshot,
  fallback?: HTMLElement | null,
): boolean {
  if (restoreFocus(root, snapshot, fallback)) return true;
  if (fallback && canRestore(fallback, root)) {
    fallback.focus({ preventScroll: true });
    return true;
  }
  return false;
}

/** Focus the first available control in root, if any. */
export function focusFirstKeyboard(root: HTMLElement): HTMLElement | null {
  const first = keyboardFocusableElements(root)[0];
  if (first) first.focus({ preventScroll: true });
  return first ?? null;
}
