import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttemptRequest, AttemptResult, PracticeAttempt } from "../src/attempt.ts";
import { ATTEMPT_OPERATION } from "../src/attempt.ts";
import { mountPracticePlans } from "../src/practice-view.ts";
import { PRACTICE_OPERATION, type PlanRequest, type PracticePlan } from "../src/practice.ts";
import { createFrontendDouble } from "./frontend-double.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const plan: PracticePlan = {
  id: "f0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, revision: 1,
  pathId: "path", nodeId: "unit", unitTitle: "Synthetic unit", objective: "Produce one example",
  method: "retrieval", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "",
  createdAt: "2026-01-15T10:00:00.000Z", updatedAt: "2026-01-15T10:00:00.000Z",
};
const pending: PracticeAttempt = {
  id: "a0c5196b-d169-4969-a57f-e283fb62f213", schemaVersion: 1, planId: plan.id, planRevision: plan.revision,
  pathId: plan.pathId, nodeId: plan.nodeId, sourceAnchor: { reference: "Synthetic reference" }, format: "free_recall",
  prompts: ["Write what you remember."], state: "pending", createdAt: plan.createdAt,
};
const completed: PracticeAttempt = {
  ...pending, state: "submitted", answers: ["Dictated answer"], evidence: "Written evidence",
  feedback: "Self-check: verify the assumptions.", submittedAt: plan.createdAt,
};

test("attempt response textarea receives native dictation and waits for delivery on submit", async () => {
  const host = createFrontendDouble();
  const submitted: AttemptRequest[] = [];
  host.setCall((operation, input) => {
    if (operation === PRACTICE_OPERATION) {
      const request = input as PlanRequest;
      return request.kind === "list"
        ? { status: "list", total: 1, entries: [{ status: "plan", summary: plan }] }
        : { status: "plan", plan };
    }
    assert.equal(operation, ATTEMPT_OPERATION);
    const request = input as AttemptRequest;
    if (request.kind === "generate") return { status: "attempt", attempt: pending };
    if (request.kind === "submit") {
      submitted.push(request);
      return { status: "attempt", attempt: completed };
    }
    return { status: "attempt", attempt: completed } as AttemptResult;
  });
  const container = host.document.createElement("div") as unknown as HTMLElement;
  host.document.body.append(container as unknown as Node);
  const controller = new AbortController();
  const unmount = mountPracticePlans(host.ctx)(container, controller.signal) as () => void;
  try {
    await tick();
    const planButton = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(plan.objective));
    assert.ok(planButton);
    planButton.click();
    await tick();
    const attemptPanel = container.querySelector<HTMLElement>('[aria-label="Retrieval and drills"]')!;
    const generate = [...attemptPanel.querySelectorAll("button")].find((button) => button.textContent === "Generate prompts")!;
    generate.click();
    await tick();
    const form = attemptPanel.querySelector("form")!;
    assert.ok(form);
    const [answer, evidence] = [...form.querySelectorAll("textarea")] as unknown as HTMLTextAreaElement[];
    assert.ok(answer && evidence);
    const dictationRecord = host.ui.calls.find((record) => record.method === "mountDictation");
    assert.ok(dictationRecord, "the saved practice plans view mounts one native dictation control");
    assert.equal(dictationRecord.signal, controller.signal);
    const control = dictationRecord.element as HTMLElement & { emitDictation?: (text: string) => void };
    assert.ok(control?.emitDictation);
    answer.dispatchEvent(new host.Event("focusin", { bubbles: true }) as unknown as Event);
    control.emitDictation?.("Dictated answer");
    await tick();
    assert.equal(answer.value, "Dictated answer");
    evidence.value = "Written evidence";
    form.dispatchEvent(new host.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
    await tick();
    await tick();
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0]?.kind, "submit");
    assert.deepEqual(submitted[0]?.answers, ["Dictated answer"]);
    assert.equal(submitted[0]?.evidence, "Written evidence");
  } finally {
    unmount();
    controller.abort();
  }
});
