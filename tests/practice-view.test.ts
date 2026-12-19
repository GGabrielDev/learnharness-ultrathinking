import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanRequest, PlanResult, PracticePlan } from "../src/practice.ts";
import { mountPracticePlans } from "../src/practice-view.ts";
import { SESSION_OPERATION } from "../src/sessions.ts";
import type { SessionRequest, SessionResult } from "../src/sessions.ts";
import { assertPanes } from "./pane-assertions.ts";

const plan: PracticePlan = {
  id: "f0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, revision: 1,
  pathId: "unavailable-path", nodeId: "unavailable-node", unitTitle: "Transfer counters",
  objective: "Describe a transfer", method: "retrieval", attemptStatus: "not_started",
  evidence: "One example", feedbackSource: "self", reflection: "",
  createdAt: "2026-01-15T10:00:00.000Z", updatedAt: "2026-01-15T10:00:00.000Z",
};
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("lists and edits saved plans using only practice RPCs; accepts new revisions and ignores late results after unmount", async () => {
  const { document, Event } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const calls: PlanRequest[] = [];
  let current = plan;
  let release!: (result: PlanResult) => void;
  const pending = new Promise<PlanResult>((resolve) => { release = resolve; });
  const context = {
    signal: new AbortController().signal,
    async call(operation: string, request: PlanRequest): Promise<PlanResult> {
      assert.equal(operation, PRACTICE_OPERATION);
      calls.push(request);
      switch (request.kind) {
        case "list": return { status: "list", total: 1, entries: [{ status: "plan", summary: plan }] };
        case "get": return { status: "plan", plan: current };
        case "update":
          assert.equal(request.revision, current.revision);
          if (request.revision === 2) return pending;
          current = { ...current, ...request.fields, revision: current.revision + 1 };
          return { status: "plan", plan: current };
        default: assert.fail("Unexpected request");
      }
    },
  } as unknown as PluginFrontendContext;
  const unmount = mountPracticePlans(context)(container, new AbortController().signal) as () => void;
  await tick();
  const row = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(plan.objective));
  assert.ok(row);
  row.click(); await tick();
  assert.match(container.textContent ?? "", /unavailable-path \/ unavailable-node/);
  assertPanes(container);
  const summary = container.querySelector<HTMLElement>('[data-ultrathinking-pane="details"]')!;
  assert.match(summary.textContent ?? "", /Learner reflection: None recorded/);
  const form = container.querySelector("form")!;
  form.querySelector("textarea")!.value = "Describe two transfers";
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }) as unknown as globalThis.Event);
  submit(); await tick();
  assert.match(container.textContent ?? "", /Practice plan saved/);
  assert.match(row.textContent ?? "", /Describe two transfers/);
  submit(); await tick();
  assert.deepEqual(calls.map((call) => call.kind), ["list", "get", "update", "update"]);
  unmount();
  release({ status: "conflict" }); await tick();
  assert.equal(container.textContent, "");
  submit();
  assert.equal(calls.length, 4);
});


test("saved plans discover explicitly and open only revalidated sessions; offline links can be forgotten", async () => {
  const { document } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const calls: SessionRequest[] = [];
  const navigated: string[] = [];
  const session = { chatId: "teach-1", kind: "teaching" as const, label: "Lesson", availability: "available" as const };
  let remembered = false;
  let offline = false;
  let gone = false;
  let delay = false;
  let resolveOpen!: (result: SessionResult) => void;
  const pending = new Promise<SessionResult>((resolve) => { resolveOpen = resolve; });
  const context = {
    signal: new AbortController().signal,
    app: { openSession(id: string) { navigated.push(id); } },
    async call(operation: string, input: PlanRequest | SessionRequest): Promise<PlanResult | SessionResult> {
      if (operation === PRACTICE_OPERATION) {
        return input.kind === "list" ? { status: "list", total: 1, entries: [{ status: "plan", summary: plan }] }
          : { status: "plan", plan };
      }
      assert.equal(operation, SESSION_OPERATION);
      const request = input as SessionRequest;
      assert.equal(request.planId, plan.id);
      calls.push(request);
      if (request.kind === "list") return { status: "list", discovery: offline ? "provider_unavailable" : "ready", total: remembered || offline ? 0 : 1,
        candidates: remembered || offline ? [] : [session], remembered: remembered ? [{ ...session, rememberedAt: plan.createdAt,
          availability: offline ? "unverified" : gone ? "missing" : "available" }] : [] };
      assert.equal(request.chatId, session.chatId);
      if (request.kind === "remember") { remembered = true; return { status: "saved" }; }
      if (request.kind === "forget") { remembered = false; return { status: "removed" }; }
      return delay ? pending : gone ? { status: "missing" } : { status: "open", chatId: session.chatId };
    },
  } as unknown as PluginFrontendContext;
  const unmount = mountPracticePlans(context)(container, new AbortController().signal) as () => void;
  const find = (text: string) => [...container.querySelectorAll("button")].find((button) => button.textContent === text);
  const click = async (text: string) => { const control = find(text); assert.ok(control, text); control.click(); await tick(); };
  await tick();
  await click("Describe a transfer — Transfer counters (Not started)");
  assert.deepEqual(calls, []);
  assertPanes(container);
  await click("Find linked sessions");
  assert.match(container.textContent ?? "", /Lesson \(Teaching\) — Available/);
  await click("Remember for this plan");
  assert.match(container.textContent ?? "", /Session remembered for this plan/);
  assert.deepEqual(navigated, []);
  await click("Open session");
  assert.deepEqual(navigated, [session.chatId]);
  gone = true;
  await click("Open session");
  assert.deepEqual(navigated, [session.chatId]);
  assert.match(container.textContent ?? "", /This session was not found/);
  assert.equal(find("Open session"), undefined);
  offline = true;
  await click("Refresh linked sessions");
  assert.match(container.textContent ?? "", /Cannot read Learning Path right now/);
  assert.match(container.textContent ?? "", /Lesson \(Teaching\) — Could not verify this link/);
  await click("Forget association");
  assert.match(container.textContent ?? "", /The native session is unchanged/);
  assert.match(container.textContent ?? "", /No remembered sessions/);
  gone = offline = false;
  await click("Refresh linked sessions");
  delay = true;
  await click("Open session");
  unmount();
  resolveOpen({ status: "open", chatId: session.chatId });
  await tick();
  assert.deepEqual(navigated, [session.chatId], "a late open response cannot navigate from a closed panel");
  assert.equal(container.textContent, "");
});
