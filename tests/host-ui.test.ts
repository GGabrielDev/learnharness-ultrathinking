import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import { createHostUi } from "../src/host-ui.ts";
import { createHostUiDouble } from "./host-double.ts";

const props = { text: "const answer = 42;", language: "ts" };
const isAbort = (error: unknown) => (error as { name?: string }).name === "AbortError";

test("highlightCode wrapper passes a per-mount-scoped signal", async () => {
  const { document } = parseHTML("<main></main>");
  const host = createHostUiDouble(document as unknown as Document);
  const mount = new AbortController();
  const scope = createHostUi(host.ui, mount.signal);
  const pending = scope.highlightCode(props);
  assert.equal(host.calls.length, 1);
  const record = host.calls[0]!;
  assert.equal(record.method, "highlightCode");
  assert.deepEqual(record.props, props);
  assert.equal(record.signal.aborted, false);

  mount.abort();
  assert.equal(record.signal.aborted, true, "aborting the per-mount signal cancels host highlighting");
  await assert.rejects(pending, isAbort);
  scope.dispose();
  assert.equal(host.calls.length, 1);
});

test("scope disposal aborts highlightCode and prevents later host work", async () => {
  const { document } = parseHTML("<main></main>");
  const host = createHostUiDouble(document as unknown as Document);
  const mount = new AbortController();
  const scope = createHostUi(host.ui, mount.signal);
  const pending = scope.highlightCode(props);
  const record = host.calls[0]!;
  scope.dispose();
  assert.equal(mount.signal.aborted, false, "disposing the scope does not abort the caller's mount signal");
  assert.equal(record.signal.aborted, true);
  await assert.rejects(pending, isAbort);
  await assert.rejects(scope.highlightCode(props), isAbort);
  assert.equal(host.calls.length, 1, "disposed scope does not start new host work");
  scope.dispose();
});
