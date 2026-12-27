import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import {
  attachKeyboardTraversal, captureFocus, focusClaimable, focusFirstKeyboard, focusStillOwned, keyboardFocusableElements, restoreFocus, restoreFocusIfOwned, restoreFocusOrFallback,
} from "../src/keyboard.ts";

function keyEvent(Event: new (type: string, init?: { bubbles?: boolean; cancelable?: boolean }) => Event, key: string, extra: Record<string, unknown> = {}) {
  const event = new Event("keydown", { bubbles: true, cancelable: true });
  const values: Record<string, unknown> = {
    key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, keyCode: 0, ...extra,
  };
  for (const [name, value] of Object.entries(values)) Object.defineProperty(event, name, { value, configurable: true });
  return event;
}

function setup(html: string) {
  const { document, window, Event } = parseHTML(`<main>${html}</main>`);
  const root = document.querySelector("main")! as unknown as HTMLElement;
  const $ = <T extends HTMLElement>(selector: string) => root.querySelector(selector) as T;
  return { document, window, Event, root, $ };
}

test("arrows and Home/End traverse visible native controls and skip disabled or hidden ones", () => {
  const { Event, root, $ } = setup(`
    <button id="a">A</button>
    <button id="hidden" hidden>Hidden</button>
    <button id="disabled" disabled>Disabled</button>
    <input id="text" type="text">
    <select id="choice"><option>One</option></select>
    <textarea id="notes"></textarea>
    <input id="check" type="checkbox">
    <button id="b" aria-label="Second">B</button>
    <button id="c">C</button>
  `);
  const focused: string[] = [];
  for (const node of root.querySelectorAll("button, input, select, textarea")) {
    (node as unknown as HTMLElement).focus = () => { focused.push(node.id); };
  }
  const events: string[] = [];
  root.addEventListener("keydown", (event) => events.push((event.target as HTMLElement).id));
  const detach = attachKeyboardTraversal(root);
  const a = $("#a"), text = $("#text"), choice = $("#choice"), notes = $("#notes"), check = $("#check"), b = $("#b"), c = $("#c");

  const downA = keyEvent(Event, "ArrowDown");
  a.dispatchEvent(downA);
  assert.equal(downA.defaultPrevented, true);
  assert.deepEqual(focused.at(-1), "text");
  assert.deepEqual(events, ["a"], "handled traversal stops bubbling to host listeners");

  const downText = keyEvent(Event, "ArrowDown");
  text.dispatchEvent(downText);
  assert.equal(downText.defaultPrevented, false);
  assert.equal(focused.at(-1), "text", "text inputs keep arrow keys for caret movement");

  const downChoice = keyEvent(Event, "ArrowDown");
  choice.dispatchEvent(downChoice);
  assert.equal(downChoice.defaultPrevented, false);
  assert.equal(focused.at(-1), "text", "selects keep arrow keys for option selection");

  const downNotes = keyEvent(Event, "ArrowDown");
  notes.dispatchEvent(downNotes);
  assert.equal(downNotes.defaultPrevented, false);

  const downCheck = keyEvent(Event, "ArrowDown");
  check.dispatchEvent(downCheck);
  assert.equal(downCheck.defaultPrevented, true);
  assert.equal(focused.at(-1), "b", "checkbox arrows move to the next control");

  const downB = keyEvent(Event, "ArrowDown");
  b.dispatchEvent(downB);
  assert.equal(focused.at(-1), "c");

  const downC = keyEvent(Event, "ArrowDown");
  c.dispatchEvent(downC);
  assert.equal(focused.at(-1), "a", "traversal wraps by default");

  const endA = keyEvent(Event, "End");
  a.dispatchEvent(endA);
  assert.equal(focused.at(-1), "c");
  const homeC = keyEvent(Event, "Home");
  c.dispatchEvent(homeC);
  assert.equal(focused.at(-1), "a");

  const list = keyboardFocusableElements(root).map((node) => node.id);
  assert.deepEqual(list, ["a", "text", "choice", "notes", "check", "b", "c"]);
  detach();
});

test("ignores modified, composing, default-prevented and role-owned arrow keys", () => {
  const { Event, root, $ } = setup(`
    <button id="a">A</button>
    <div id="slider" role="slider" tabindex="0">Slider</div>
    <button id="b">B</button>
  `);
  const focused: string[] = [];
  for (const node of root.querySelectorAll("button, [role=slider]")) (node as unknown as HTMLElement).focus = () => { focused.push(node.id); };
  const detach = attachKeyboardTraversal(root);
  const a = $("#a");
  for (const event of [
    keyEvent(Event, "ArrowDown", { ctrlKey: true }),
    keyEvent(Event, "ArrowDown", { altKey: true }),
    keyEvent(Event, "ArrowDown", { shiftKey: true }),
    keyEvent(Event, "ArrowDown", { isComposing: true }),
    keyEvent(Event, "ArrowDown", { keyCode: 229 }),
  ]) {
    a.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    assert.deepEqual(focused, []);
  }
  const slider = $("#slider");
  const sliderEvent = keyEvent(Event, "ArrowDown");
  slider.dispatchEvent(sliderEvent);
  assert.equal(sliderEvent.defaultPrevented, false, "slider owns its arrow keys");
  const prevented = keyEvent(Event, "ArrowDown");
  prevented.preventDefault();
  a.dispatchEvent(prevented);
  assert.deepEqual(focused, []);
  detach();
});

test("Enter and Space activate custom role buttons without double-activating native buttons", () => {
  const { Event, root, $ } = setup(`
    <div id="custom" role="button" tabindex="0">Custom</div>
    <button id="native">Native</button>
  `);
  const clicks: string[] = [];
  for (const node of root.querySelectorAll("#custom, #native")) node.addEventListener("click", () => clicks.push(node.id));
  const detach = attachKeyboardTraversal(root);
  const custom = $("#custom");
  for (const key of ["Enter", " "]) {
    const event = keyEvent(Event, key);
    custom.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  }
  assert.deepEqual(clicks, ["custom", "custom"]);
  const native = $("#native");
  const nativeEvent = keyEvent(Event, "Enter");
  native.dispatchEvent(nativeEvent);
  assert.equal(nativeEvent.defaultPrevented, false, "native buttons keep browser Enter activation");
  assert.deepEqual(clicks, ["custom", "custom"]);
  detach();
});

test("Escape is left to the host unless a local handler claims it", () => {
  const { Event, document, root, $ } = setup(`<button id="a">A</button>`);
  const a = $("#a");
  let sawEscape = 0;
  const detach = attachKeyboardTraversal(root);
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") sawEscape += 1; });
  const unclaimed = keyEvent(Event, "Escape");
  a.dispatchEvent(unclaimed);
  assert.equal(unclaimed.defaultPrevented, false);
  assert.equal(sawEscape, 1);
  detach();

  const detachLocal = attachKeyboardTraversal(root, { onEscape: (event) => event.target === a });
  const claimed = keyEvent(Event, "Escape");
  a.dispatchEvent(claimed);
  assert.equal(claimed.defaultPrevented, true);
  assert.equal(sawEscape, 1, "claimed Escape stops before host listeners");
  const other = keyEvent(Event, "Escape");
  // Dispatch on a target outside the local handler still reaches the host.
  root.dispatchEvent(other);
  assert.equal(other.defaultPrevented, false);
  detachLocal();
});

test("focus restoration uses a surviving element, then a matching key and fallback", () => {
  const { root, document, $ } = setup(`
    <button id="first" aria-label="Reload">Reload</button>
    <section id="host"><button id="old" aria-label="Open plan">Open plan</button></section>
  `);
  const focused: string[] = [];
  const spy = (node: Element) => { (node as HTMLElement).focus = () => { focused.push(node.id); }; };
  const old = $("#old");
  spy(old);
  const snapshot = { element: old as unknown as HTMLElement, key: "label:Open plan" };
  assert.equal(restoreFocus(root, snapshot), true);
  assert.deepEqual(focused, ["old"]);

  old.remove();
  const replacement = document.createElement("button") as unknown as HTMLElement;
  replacement.id = "new";
  replacement.setAttribute("aria-label", "Open plan");
  spy(replacement);
  $("#host").append(replacement);
  assert.equal(restoreFocus(root, snapshot), true);
  assert.deepEqual(focused, ["old", "new"]);

  replacement.remove();
  const fallback = $("#first");
  spy(fallback);
  assert.equal(restoreFocus(root, snapshot, fallback), true);
  assert.deepEqual(focused, ["old", "new", "first"]);
  assert.equal(restoreFocus(root, { element: null, key: null }), false);

  const before = focused.length;
  old.remove();
  assert.equal(focusFirstKeyboard(root), fallback);
  assert.equal(focused.length, before + 1);
  assert.equal(captureFocus(root).element !== undefined, true);
});

test("ownership-aware restoration respects outside focus and only reclaims neutral body focus", () => {
  const { document, root, $ } = setup(`
    <button id="a">A</button>
    <button id="b">B</button>
    <button id="keyed" data-ultrathinking-focus-key="legacy">K</button>
  `);
  const focused: string[] = [];
  for (const node of root.querySelectorAll("button")) (node as HTMLElement).focus = () => { focused.push(node.id); };
  let active: HTMLElement | null = $("#a");
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
  const snapshot = captureFocus(root);
  assert.equal(snapshot.element, $("#a"));
  const external = document.createElement("button") as unknown as HTMLElement;
  external.id = "external";
  active = external;
  assert.equal(focusStillOwned(root, snapshot), false);
  assert.equal(restoreFocusIfOwned(root, snapshot, $("#b")), false);
  assert.deepEqual(focused, []);
  active = document.body as unknown as HTMLElement;
  assert.equal(focusStillOwned(root, snapshot), true);
  assert.equal(restoreFocusIfOwned(root, snapshot, $("#b")), true);
  assert.deepEqual(focused, ["a"]);
  active = $("#b");
  assert.equal(focusStillOwned(root, snapshot), false, "focus moved to a different in-view control is respected");
  assert.equal(restoreFocus(root, { element: null, key: "explicit:legacy" }), false, "legacy explicit focus-key attribute is not consulted");
});

test("computed-style hidden controls are skipped by traversal and refused by focus restoration", () => {
  const { Event, root, window, $ } = setup(`
    <button id="a">A</button>
    <div class="css-hidden"><button id="css-hidden">Hidden</button></div>
    <button id="b">B</button>
  `);
  (window as unknown as { getComputedStyle: (node: Element) => { display: string; visibility: string } }).getComputedStyle =
    (node: Element) => ({ display: node.closest(".css-hidden") ? "none" : "block", visibility: "visible" });
  const focused: string[] = [];
  for (const node of root.querySelectorAll("button")) (node as unknown as HTMLElement).focus = () => { focused.push(node.id); };
  assert.deepEqual(keyboardFocusableElements(root).map((node) => node.id), ["a", "b"]);
  const detach = attachKeyboardTraversal(root);
  const down = keyEvent(Event, "ArrowDown");
  $("#a").dispatchEvent(down);
  assert.equal(down.defaultPrevented, true);
  assert.equal(focused.at(-1), "b", "hidden controls are skipped by arrow traversal");
  const hidden = $("#css-hidden");
  assert.equal(restoreFocus(root, { element: hidden, key: null }, $("#a")), true);
  assert.equal(focused.at(-1), "a", "restoration uses the fallback instead of a computed-hidden control");
  detach();
});


test("focusClaimable and restoreFocusOrFallback respect neutral, owned, moved, and outside focus", () => {
  const { document, root, $ } = setup(`<button id="a">A</button><button id="b">B</button>`);
  const focused: string[] = [];
  for (const node of root.querySelectorAll("button")) (node as HTMLElement).focus = () => { focused.push(node.id); };
  let active: HTMLElement | null = document.body as unknown as HTMLElement;
  Object.defineProperty(document, "activeElement", { configurable: true, get: () => active });
  const snapshotA = { element: $("#a") as unknown as HTMLElement, key: "button:A" };
  assert.equal(focusClaimable(root, { element: null, key: null }), true, "neutral body can claim focus");
  assert.equal(focusClaimable(root, snapshotA), true, "neutral body still restores a captured control");
  active = $("#a");
  assert.equal(focusClaimable(root, snapshotA), true, "the captured in-view control still owns focus");
  active = $("#b");
  assert.equal(focusClaimable(root, snapshotA), false, "moved in-view control is respected");
  assert.equal(focusClaimable(root, { element: null, key: null }), false, "unknown in-view focus is not replaced");
  active = document.createElement("button") as unknown as HTMLElement;
  assert.equal(focusClaimable(root, snapshotA), false, "outside focus is never claimable");
  assert.equal(focusClaimable(root, { element: null, key: null }), false, "outside focus is not claimable without a snapshot");
  const fallback = $("#b");
  assert.equal(restoreFocusOrFallback(root, { element: null, key: null }, fallback), true);
  assert.deepEqual(focused, ["b"], "fallback focuses when no snapshot exists but ownership was confirmed");
});
