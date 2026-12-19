import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginSidePanelContext } from "learnharness-plugin-api";
import { COMPANION_PANEL_ID, COMPANION_SELECTION_ACTION_ID, registerCompanionFrontend } from "../src/companion-panel.ts";
import { DIRECT_OPERATION, newTask, type DirectList, type DirectRequest } from "../src/direct-practice.ts";
import { createDirectDrafts } from "../src/direct-practice-view.ts";
import { EXCERPT_OPERATION } from "../src/excerpts.ts";
import { createPlanHandoff } from "../src/plan-handoff.ts";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import { SESSION_PLAN_OPERATION } from "../src/session-companion.ts";
import { createFrontendDouble, surfaceTarget } from "./frontend-double.ts";
import { assertPanes } from "./pane-assertions.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const planId = "f0c5196b-d169-4969-a57f-e283fb62f213";
const savedAt = "2026-01-15T10:00:00.000Z";
const plan = { id: planId, revision: 1, objective: "Practice outside chat", method: "direct_practice", attemptStatus: "not_started",
  unitTitle: "Velora unit", evidence: "", updatedAt: savedAt };
const review = { hint: "Hidden hint content", rubric: "Hidden rubric content", debrief: "Hidden debrief content" };
const openLabel = "External practice and transfer";
function setup(delaySave?: Promise<void>) {
  const host = createFrontendDouble();
  const unregister = registerCompanionFrontend(host.ctx, createPlanHandoff());
  let list: DirectList = { status: "list", revision: 1, active: newTask("constraint"), entries: [] };
  const writes: DirectRequest[] = [];
  host.setCall((operation, input) => {
    if (operation === SESSION_PLAN_OPERATION) return { status: "resolved", state: "linked", candidates: [{ planId, plan,
      availability: "verified", unitState: "current", sourceAnchor: null }], issues: { unavailable: 0, corrupt: 0, incompatible: 0 } };
    if (operation === EXCERPT_OPERATION) return { status: "list", entries: [] };
    if (operation === PRACTICE_OPERATION) return { status: "plan", plan };
    assert.equal(operation, DIRECT_OPERATION);
    const request = input as DirectRequest;
    assert.equal(request.planId, planId);
    if (request.kind === "list") return list;
    writes.push(request);
    if (request.kind === "checklist") return Promise.resolve(delaySave).then(() => {
      list = { ...list, active: request.task, revision: request.revision + 1 };
      return { status: "saved" };
    });
    if (request.kind !== "submit") return { status: "invalid" };
    const id = "a0c5196b-d169-4969-a57f-e283fb62f213";
    list = { status: "list", revision: 2, active: null, entries: [{ id, kind: request.task.kind, savedAt }] };
    return { status: "attempt", attempt: { id, planRevision: 1, savedAt, session: request.session, origin: "learner_reported",
      task: request.task, ...request.evidence, review } };
  });
  async function mount(sessionId = "chat-1") {
    const root = host.document.createElement("div");
    host.document.body.append(root);
    const controller = new AbortController();
    const panel = host.panels.get(COMPANION_PANEL_ID);
    assert.ok(panel);
    panel.mount(root, { surface: "session", sessionId, kind: "teaching", surfaceTarget: surfaceTarget(),
      view: {}, signal: controller.signal } as PluginSidePanelContext);
    await tick();
    const button = (label: string) => {
      const found = [...root.querySelectorAll("button")].find((node) => node.textContent === label);
      assert.ok(found, label);
      return found;
    };
    button(openLabel).click(); await tick();
    const field = (label: string) => {
      const found = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`);
      assert.ok(found, label);
      return found;
    };
    function type(label: string, value: string) {
      const target = field(label); target.value = value; target.dispatchEvent(new host.Event("input"));
    }
    return { root, controller, button, field, type };
  }
  return { host, writes, unregister, mount };
}

test("session panel loads a saved checklist, gates transfer review and scopes host widgets to disclosures", async () => {
  const { host, writes, mount, unregister } = setup();
  const { root, button, type, controller } = await mount();
  assert.match(root.textContent ?? "", /Repeat a familiar job/);
  assert.doesNotMatch(root.textContent ?? "", /Technique hint|Hidden/);
  const save = button("Save external attempt");
  assert.equal(save.disabled, true);
  type("What did you attempt?", "I tried a different route.");
  assert.equal(save.disabled, true);
  const checks = root.querySelectorAll<HTMLInputElement>('.ultrathinking-direct input[type="checkbox"]');
  assert.equal(checks.length, 3);
  for (const check of checks) { check.checked = true; check.dispatchEvent(new host.Event("change")); }
  button("Errors, constraints and external feedback").click();
  type("Observed errors", "I lost time.");
  type("Environmental constraints", "No map.");
  type("Human source", "Peer");
  assert.equal(save.disabled, true);
  type("Human feedback", "Try again tomorrow.");
  assert.equal(save.disabled, false);
  assert.equal(writes.length, 0);
  save.click(); await tick();
  assert.equal(writes.length, 1);
  const request = writes[0];
  assert.ok(request?.kind === "submit");
  assert.deepEqual(request.session, { chatId: "chat-1", sessionKind: "teaching" });
  assert.equal(request.revision, 1);
  assert.match(root.textContent ?? "", /Human feedback · learner-attributed/);
  assert.doesNotMatch(root.textContent ?? "", /Hidden/);
  for (const [label, content] of [["Technique hint", review.hint], ["Rubric", review.rubric], ["Post-attempt debrief", review.debrief]] as const) {
    const toggle = button(label);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    toggle.click();
    assert.ok(root.textContent?.includes(content));
    assert.equal(root.textContent?.match(/Hidden/g)?.length, 1);
    const directRoot = root.querySelector<HTMLElement>(".ultrathinking-direct")!;
    assertPanes(directRoot);
    toggle.click();
    assert.doesNotMatch(root.textContent ?? "", /Hidden/);
  }
  for (const method of ["mountCheckbox", "mountInput", "mountTextarea", "mountSelect", "mountBadge", "mountDisclosure", "mountMarkdown"]) {
    assert.ok(host.ui.calls.some((item) => item.method === method));
  }
  controller.abort(); unregister();
  assert.equal(host.resyncSubscriptions(), 0);
  assert.ok(host.ui.calls.every((item) => item.disposed));
});

test("resync and repeated panel mounts reload records and retain unsaved input", async () => {
  const { host, mount, writes, unregister } = setup();
  const first = await mount();
  first.type("What did you attempt?", "Keep my account");
  host.resync(); await tick();
  assert.equal(first.field("What did you attempt?").value, "Keep my account");
  first.controller.abort();
  const second = await mount();
  assert.equal(second.field("What did you attempt?").value, "Keep my account");
  assert.equal(host.calls.filter(({ operation }) => operation === DIRECT_OPERATION).length, 3);
  assert.deepEqual(writes, []);
  second.controller.abort(); unregister();
});


test("an unsaved account stays with its session even if two sessions share a plan", async () => {
  const { mount, unregister } = setup();
  const first = await mount();
  first.type("What did you attempt?", "Session one");
  first.controller.abort();
  const second = await mount("chat-2");
  assert.equal(second.field("What did you attempt?").value, "");
  second.controller.abort(); unregister();
});

test("remount during checklist save waits for the result and retains the account", async () => {
  let finish!: () => void;
  const { mount, unregister, writes } = setup(new Promise<void>((resolve) => { finish = resolve; }));
  const first = await mount();
  first.type("What did you attempt?", "Still editing");
  first.button("Save checklist").click();
  first.controller.abort();
  const second = await mount();
  finish(); await tick();
  assert.equal(second.field("What did you attempt?").value, "Still editing");
  assert.equal(second.button("Save checklist").disabled, false);
  assert.equal(writes.length, 1);
  assert.equal(first.root.textContent, "");
  second.controller.abort(); unregister();
});

test("same-key mounts share unsaved input without letting stale cleanup erase it", async () => {
  const { host, mount, unregister } = setup();
  const first = await mount();
  const second = await mount();
  first.type("What did you attempt?", "Keep this account");
  const checkbox = second.root.querySelector<HTMLInputElement>('.ultrathinking-direct input[type="checkbox"]');
  assert.ok(checkbox);
  checkbox.checked = true;
  checkbox.dispatchEvent(new host.Event("change"));
  assert.equal(first.field("What did you attempt?").value, "Keep this account");
  second.controller.abort();
  const reopened = await mount();
  assert.equal(reopened.field("What did you attempt?").value, "Keep this account");
  assert.equal(reopened.root.querySelector<HTMLInputElement>('.ultrathinking-direct input[type="checkbox"]')?.checked, true);
  first.controller.abort();
  reopened.controller.abort(); unregister();
});

test("checklist-only saves release retained draft capacity", async () => {
  const { host, mount, unregister } = setup();
  for (let index = 0; index < 12; index += 1) {
    const editor = await mount(`checklist-${index}`);
    const checkbox = editor.root.querySelector<HTMLInputElement>('.ultrathinking-direct input[type="checkbox"]');
    assert.ok(checkbox);
    checkbox.checked = true;
    checkbox.dispatchEvent(new host.Event("change"));
    editor.button("Save checklist").click();
    await tick(); await tick();
    editor.controller.abort();
  }
  const thirteenth = await mount("checklist-12");
  thirteenth.type("What did you attempt?", "A new editor is available");
  assert.equal(thirteenth.field("What did you attempt?").value, "A new editor is available");
  thirteenth.controller.abort(); unregister();
});

test("closing pristine editors leaves capacity for a later editor", async () => {
  const { mount, unregister } = setup();
  for (let index = 0; index < 12; index += 1) {
    const editor = await mount(`pristine-${index}`);
    editor.controller.abort();
  }
  const thirteenth = await mount("pristine-12");
  thirteenth.type("What did you attempt?", "Pristine capacity is free");
  assert.equal(thirteenth.field("What did you attempt?").value, "Pristine capacity is free");
  thirteenth.controller.abort(); unregister();
});

test("discarding a retained UI draft frees capacity for another editor", async () => {
  const { mount, unregister } = setup();
  for (let index = 0; index < 12; index += 1) {
    const editor = await mount(`retained-${index}`);
    editor.type("What did you attempt?", `Unsaved ${index}`);
    editor.controller.abort();
  }
  const discardEditor = await mount("retained-0");
  discardEditor.button("Discard local evidence draft").click();
  discardEditor.controller.abort();
  const next = await mount("retained-12");
  next.type("What did you attempt?", "Capacity is available");
  assert.equal(next.field("What did you attempt?").value, "Capacity is available");
  next.controller.abort(); unregister();
});

test("clean direct-practice drafts do not consume capacity and discard releases a dirty slot", () => {
  const drafts = createDirectDrafts();
  const makeDraft = (dirty: boolean) => ({ revision: 1, task: newTask("direct"), account: "", observedErrors: "", constraints: "",
    feedback: { human: { attribution: "", text: "" }, environment: { attribution: "", text: "" }, audience: { attribution: "", text: "" } },
    dirty, saving: false });
  for (let index = 0; index < 12; index += 1) {
    const clean = makeDraft(false);
    assert.equal(drafts.put(`clean-${index}`, clean), true);
    assert.equal(drafts.get(`clean-${index}`), undefined, "pristine editors do not reserve draft slots");
  }
  for (let index = 0; index < 12; index += 1) {
    const dirty = makeDraft(true);
    dirty.account = `Unsaved account ${index}`;
    assert.equal(drafts.put(`dirty-${index}`, dirty), true);
  }
  assert.equal(drafts.put("dirty-overflow", makeDraft(true)), false);
  const retained = drafts.get("dirty-0");
  assert.ok(retained);
  drafts.discard("dirty-0");
  assert.equal(drafts.put("dirty-overflow", makeDraft(true)), true);
  assert.equal(drafts.get("dirty-1")?.account, "Unsaved account 1", "other unsaved work remains intact");
  const shared = drafts.get("dirty-1");
  assert.ok(shared);
  assert.equal(drafts.put("dirty-1", shared), true, "updating an existing retained draft remains allowed at capacity");
});

test("a selected transfer seed uses the exact selection target and only the explicit tutor excerpt operation", async () => {
  const { host, mount, unregister, writes } = setup();
  const target = surfaceTarget();
  const selection = host.selectionActions.get(COMPANION_SELECTION_ACTION_ID);
  assert.ok(selection);
  await selection.run({ sessionId: "chat-1", kind: "teaching", text: "Tutor suggestion", surfaceTarget: target,
    source: { kind: "message", messageId: "msg" }, selector: { start: 0, end: 16, prefix: "", suffix: "" },
    signal: new AbortController().signal });
  assert.equal(host.opens[0]?.target, target);
  assert.equal(host.calls.length, 0);
  const panel = await mount();
  const choice = panel.root.querySelector<HTMLOptionElement>('option[value="transfer_seed"]');
  assert.ok(choice?.parentElement);
  choice.selected = true;
  choice.parentElement.dispatchEvent(new host.Event("change"));
  assert.equal(panel.button("Save tutor excerpt").disabled, true);
  const ack = panel.root.querySelector<HTMLInputElement>('.ultrathinking-capture input[type="checkbox"]');
  assert.ok(ack);
  ack.checked = true; ack.dispatchEvent(new host.Event("change"));
  panel.button("Save tutor excerpt").click(); await tick();
  const capture = host.calls.find(({ operation, input }) => operation === EXCERPT_OPERATION && (input as { kind: string }).kind === "create");
  assert.ok(capture);
  assert.equal((capture.input as { intent: string }).intent, "transfer_seed");
  assert.equal(panel.field("What did you attempt?").value, "");
  assert.deepEqual(writes, []);
  panel.controller.abort(); unregister();
});
