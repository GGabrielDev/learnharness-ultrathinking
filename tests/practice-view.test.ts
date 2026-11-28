import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { PRACTICE_OPERATION } from "../src/practice.ts";
import type { PlanRequest, PlanResult, PracticePlan } from "../src/practice.ts";
import { mountPracticePlans } from "../src/practice-view.ts";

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
