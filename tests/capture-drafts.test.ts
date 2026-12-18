import assert from "node:assert/strict";
import { test } from "node:test";
import { captureKey, createCaptureDrafts } from "../src/capture-drafts.ts";
import type { NewCaptureDraft } from "../src/capture-drafts.ts";

function input(messageId: string, text = "Selected tutor text"): NewCaptureDraft {
  return {
    sessionId: "chat-1", sessionKind: "teaching",
    source: { kind: "message", messageId },
    selector: { start: 1, end: 1 + text.length, prefix: "", suffix: "" },
    text,
  };
}

test("pending captures keep unsaved learner input for the same selection and bound stored drafts", () => {
  const drafts = createCaptureDrafts({ maxPerSession: 2, maxTotal: 3 });
  const notifications: string[] = [];
  const off = drafts.subscribe((sessionId) => notifications.push(sessionId));
  const first = drafts.open(input("message-1"));
  assert.equal(first.created, true);
  assert.equal(first.draft.planChoice, undefined);
  assert.equal(first.draft.intent, undefined);
  assert.equal(drafts.update("chat-1", first.draft.key, { intent: "retrieval_seed", label: "  Keep spaces  " }), true);
  assert.equal(captureKey(input("message-1")), first.draft.key);

  const reopened = drafts.open(input("message-1"));
  assert.equal(reopened.created, false, "reopening the same selection reuses the pending draft");
  assert.equal(reopened.draft.intent, "retrieval_seed", "unsaved content is preserved");
  assert.equal(reopened.draft.label, "  Keep spaces  ");
  assert.deepEqual(drafts.list("chat-1").map((draft) => draft.key), [first.draft.key]);
  assert.deepEqual(notifications, ["chat-1"], "field updates do not trigger a remount notification");

  const second = drafts.open(input("message-2"));
  const third = drafts.open(input("message-3"));
  assert.equal(drafts.list("chat-1").length, 2, "per-session cap evicts the oldest draft");
  assert.equal(drafts.list("chat-1")[0]?.key, third.draft.key, "newest pending capture is listed first");
  assert.equal(drafts.list("chat-1").some((draft) => draft.key === first.draft.key), false);
  assert.equal(drafts.list("chat-1").some((draft) => draft.key === second.draft.key), true);

  const otherSession = drafts.open({
    ...input("message-9"), sessionId: "chat-2", sessionKind: "practice",
  });
  assert.equal(drafts.list("chat-2").length, 1);
  const fourth = drafts.open(input("message-4"));
  assert.equal(drafts.list("chat-1").length, 2);
  assert.equal(drafts.list("chat-1").some((draft) => draft.key === fourth.draft.key), true);
  assert.equal(drafts.list("chat-1").some((draft) => draft.key === second.draft.key), false, "new draft evicted the previous oldest");
  assert.equal(drafts.list("chat-2").some((draft) => draft.key === otherSession.draft.key), true, "global cap keeps latest session drafts");

  assert.equal(drafts.discard("chat-1", fourth.draft.key), true);
  assert.equal(drafts.discard("chat-1", fourth.draft.key), false);
  assert.deepEqual(notifications, ["chat-1", "chat-1", "chat-1", "chat-2", "chat-1", "chat-1"]);
  off();
  drafts.update("chat-1", third.draft.key, { acknowledged: true });
  assert.equal(drafts.list("chat-1").find((draft) => draft.key === third.draft.key)?.acknowledged, true);
  assert.equal(drafts.list("chat-1").find((draft) => draft.key === third.draft.key)?.intent, undefined);
  drafts.clear();
  assert.deepEqual(drafts.list("chat-1"), []);
  assert.deepEqual(drafts.list("chat-2"), []);
});
