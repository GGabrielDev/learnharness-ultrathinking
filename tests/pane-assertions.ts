import assert from "node:assert/strict";

const INTERACTIVE_SELECTOR = "button, input, select, textarea, form, fieldset, [role=\"button\"]";

/** The right pane is for static data only; every interactive element must stay in a controls pane. */
export function assertPanes(root: ParentNode): void {
  const controls = [...root.querySelectorAll('[data-ultrathinking-pane="controls"]')];
  const details = [...root.querySelectorAll('[data-ultrathinking-pane="details"]')];
  assert.ok(controls.length > 0, "expected at least one interaction pane");
  assert.ok(details.length > 0, "expected at least one static-details pane");
  for (const pane of details) {
    assert.equal(pane.querySelectorAll(INTERACTIVE_SELECTOR).length, 0, "static details pane must not contain interactive controls");
  }
  for (const node of root.querySelectorAll(INTERACTIVE_SELECTOR)) {
    assert.ok(node.closest('[data-ultrathinking-pane="controls"]'), `interactive element is outside the left controls pane: ${node.outerHTML.slice(0, 160)}`);
  }
}
