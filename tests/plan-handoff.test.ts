import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlanHandoff, PLAN_HANDOFF_TTL_MS } from "../src/plan-handoff.ts";

const planA = "a0c5196b-d169-4969-a57f-e283fb62f213";
const planB = "b0c5196b-d169-4969-a57f-e283fb62f213";

test("handoff holds at most one exact plan, latest wins and destination consumes once", () => {
  const handoff = createPlanHandoff();
  assert.equal(handoff.peek(), null);
  assert.equal(handoff.arm("../not-a-plan"), false);
  assert.equal(handoff.arm(planA), true);
  assert.equal(handoff.peek(), planA);
  assert.equal(handoff.arm(planB), true, "latest selection overwrites a pending older plan");
  assert.equal(handoff.take(), planB);
  assert.equal(handoff.peek(), null);
  assert.equal(handoff.take(), null, "consumed target is not replayed on a later mount");
  assert.equal(handoff.arm(planA), true);
  handoff.clear();
  assert.equal(handoff.take(), null);
});

test("handoff expires an unconsumed target after its bounded lifetime", () => {
  let now = 1_000;
  const handoff = createPlanHandoff({ ttlMs: 50, now: () => now });
  assert.equal(handoff.arm(planA), true);
  now = 1_050;
  assert.equal(handoff.peek(), planA, "exact TTL boundary is still fresh");
  now = 1_051;
  assert.equal(handoff.peek(), null, "expired target is forgotten");
  assert.equal(handoff.arm(planB), true);
  now += 1_000;
  assert.equal(handoff.take(), null);
  assert.equal(planA, "a0c5196b-d169-4969-a57f-e283fb62f213");
  assert.equal(PLAN_HANDOFF_TTL_MS > 0, true);
  assert.throws(() => createPlanHandoff({ ttlMs: 0 }), /positive/);
});
