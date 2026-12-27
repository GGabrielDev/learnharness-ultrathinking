import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { appendDictatedText, bindDictatedField, clipText, createFieldDictation, mountDictationHost, type FieldDictation } from "../src/field-dictation.ts";
import { createHostUiDouble } from "./host-double.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

test("dictated transcripts join existing drafts and respect field limits", () => {
  assert.equal(appendDictatedText("", "hello"), "hello");
  assert.equal(appendDictatedText("first thought", "second thought"), "first thought second thought");
  assert.equal(appendDictatedText("first thought   ", "second thought", 100), "first thought second thought");
  assert.equal(appendDictatedText("abc", "defgh", 6), "abc de", "truncation keeps the configured limit");
  assert.equal(appendDictatedText("abc", "\u{1F600}", 4), "abc", "truncation never splits a surrogate pair");
  assert.equal(appendDictatedText("abc", "", 3), "abc");
  assert.equal(clipText("abcdef", 4), "abcd");
  assert.equal(clipText("abc\u{1F600}", 4), "abc");
  assert.equal(clipText("abc", 0), "");
});

test("dictation stays disabled without a bound target and updates as fields bind or detach", async () => {
  const { document, Event } = parseHTML("<main><textarea id='field'></textarea></main>");
  const root = document.querySelector("main")! as unknown as HTMLElement;
  const host = createHostUiDouble(document as unknown as Document);
  const ctx = { ui: host.ui } as unknown as PluginFrontendContext;
  const view = new AbortController();
  const dictation = createFieldDictation(ctx, { root, signal: view.signal });
  const hostElement = document.createElement("span") as unknown as HTMLElement;
  root.append(hostElement);
  dictation.mount(hostElement);
  const record = host.calls.find((entry) => entry.method === "mountDictation")!;
  const control = record.element as HTMLElement & { emitDictation?: (text: string) => void };
  assert.ok(control?.emitDictation);
  assert.equal((record.props as { disabled?: boolean }).disabled, true, "mount starts disabled before a field binds");
  const received: string[] = [];
  control.emitDictation?.("no target yet");
  await tick();
  assert.equal(received.length, 0, "speech is not silently delivered without a target");
  const field = document.querySelector("#field") as unknown as HTMLTextAreaElement;
  const unbind = dictation.bind(field, (text) => received.push(text));
  assert.equal((record.props as { disabled?: boolean }).disabled, false);
  control.emitDictation?.("first");
  await tick();
  assert.equal(received.length, 1);
  assert.equal(received[0], "first");
  unbind();
  assert.equal((record.props as { disabled?: boolean }).disabled, true);
  control.emitDictation?.("after unbind");
  await tick();
  assert.equal(received.length, 1);
  const unbindAgain = dictation.bind(field, (text) => received.push(text));
  assert.equal((record.props as { disabled?: boolean }).disabled, false);
  field.remove();
  root.dispatchEvent(new Event("focusin", { bubbles: true }) as unknown as Event);
  assert.equal((record.props as { disabled?: boolean }).disabled, true, "removed fields are pruned on focus");
  control.emitDictation?.("after remove");
  await tick();
  assert.equal(received.length, 1);
  unbindAgain();
  dictation.dispose();
  assert.equal(record.disposed, true);
});

test("one mounted dictation control routes to the last focused field and falls back to the first", async () => {
  const { document, Event } = parseHTML("<main><section id='form'><div id='answer-host'><textarea id='answer'></textarea></div><div id='note-host'><textarea id='note'></textarea></div></section></main>");
  const root = document.querySelector("main")! as unknown as HTMLElement;
  const host = createHostUiDouble(document as unknown as Document);
  const ctx = { ui: host.ui } as unknown as PluginFrontendContext;
  const view = new AbortController();
  const dictation = createFieldDictation(ctx, { root, signal: view.signal });
  assert.equal(dictation.available, true);
  const hostElement = document.createElement("span") as unknown as HTMLElement;
  root.append(hostElement);
  dictation.mount(hostElement);
  dictation.mount(hostElement);
  const records = host.calls.filter((record) => record.method === "mountDictation");
  assert.equal(records.length, 1, "mounting is idempotent and creates one microphone owner");
  assert.equal(records[0]!.signal, view.signal, "the host receives the exact view mount signal");
  const control = records[0]!.element as HTMLElement & { emitDictation?: (text: string) => void };
  assert.ok(control?.emitDictation);
  const answer = document.querySelector("#answer") as unknown as HTMLTextAreaElement;
  const note = document.querySelector("#note") as unknown as HTMLTextAreaElement;
  const received: string[] = [];
  dictation.bind(answer, (text) => received.push(`answer:${text}`));
  dictation.bind(document.querySelector("#note-host") as unknown as HTMLElement, (text) => received.push(`note:${text}`));
  control.emitDictation?.("first");
  await tick();
  assert.deepEqual(received, ["answer:first"], "the first bound field is the default target");
  note.dispatchEvent(new Event("focusin", { bubbles: true }) as unknown as Event);
  control.emitDictation?.("second");
  await dictation.finish();
  assert.deepEqual(received, ["answer:first", "note:second"]);
  answer.remove();
  control.emitDictation?.("third");
  await tick();
  assert.deepEqual(received, ["answer:first", "note:second", "note:third"], "removed fields are pruned");
  dictation.dispose();
  assert.equal(records[0]!.disposed, true);
  control.emitDictation?.("ignored");
  await tick();
  assert.equal(received.length, 3);
  assert.equal(view.signal.aborted, false, "dispose does not abort the caller's mount signal");
});

test("dispose cancels the mounted control, signal abort disposes it, and missing host support degrades quietly", () => {
  const { document } = parseHTML("<main></main>");
  const root = document.querySelector("main")! as unknown as HTMLElement;
  const host = createHostUiDouble(document as unknown as Document);
  const ctx = { ui: host.ui } as unknown as PluginFrontendContext;
  const view = new AbortController();
  const dictation = createFieldDictation(ctx, { root, signal: view.signal });
  const hostElement = document.createElement("span") as unknown as HTMLElement;
  root.append(hostElement);
  dictation.mount(hostElement);
  const record = host.calls.find((entry) => entry.method === "mountDictation")!;
  const before = dictation.finish();
  dictation.dispose();
  assert.equal(record.disposed, true);
  const abort = new AbortController();
  const aborted = createFieldDictation(ctx, { root, signal: abort.signal });
  aborted.mount(hostElement);
  const abortedRecord = host.calls.filter((entry) => entry.method === "mountDictation").at(-1)!;
  abort.abort();
  assert.equal(abortedRecord.signal.aborted, true);
  assert.equal(abortedRecord.disposed, true, "aborting the view signal disposes the mounted control");
  return before.then(() => {
    assert.equal(record.signal.aborted, false, "manual dispose leaves the host signal intact");
    const unsupported = createFieldDictation({ ui: {} } as unknown as PluginFrontendContext, { root, signal: new AbortController().signal });
    assert.equal(unsupported.available, false);
    const fallbackHost = document.createElement("span") as unknown as HTMLElement;
    assert.doesNotThrow(() => unsupported.mount(fallbackHost));
    assert.equal(fallbackHost.childNodes.length, 0);
    unsupported.dispose();
  });
});

test("shared dictation host helper mounts one classed control with optional placement", () => {
  const { document } = parseHTML("<main><div id='toolbar'><button id='before'>B</button></div></main>");
  const root = document.querySelector("main")! as unknown as HTMLElement;
  const host = createHostUiDouble(document as unknown as Document);
  const ctx = { ui: host.ui } as unknown as PluginFrontendContext;
  const dictation = createFieldDictation(ctx, { root, signal: new AbortController().signal });
  const toolbar = document.querySelector("#toolbar") as unknown as HTMLElement;
  const before = document.querySelector("#before") as unknown as HTMLElement;
  const mounted = mountDictationHost(dictation, toolbar, {
    tagName: "div",
    className: "custom-dictation",
    before,
  });
  assert.ok(mounted);
  assert.equal(mounted.tagName, "DIV");
  assert.equal(mounted.className, "custom-dictation");
  assert.equal(toolbar.firstElementChild, mounted);
  assert.equal(host.calls.filter((entry) => entry.method === "mountDictation").length, 1);

  const unsupported = createFieldDictation({ ui: {} } as unknown as PluginFrontendContext, { root, signal: new AbortController().signal });
  assert.equal(mountDictationHost(unsupported, toolbar), null);
  dictation.dispose();
  unsupported.dispose();
});


test("bindDictatedField applies live/disabled guards and bounded append", () => {
  const { document } = parseHTML("<main><textarea id='field'></textarea></main>");
  const field = document.querySelector("#field") as unknown as HTMLElement;
  let listener: ((text: string) => void) | undefined;
  const dictation = {
    available: true,
    mount() {},
    bind(_target: HTMLElement, append: (text: string) => void) { listener = append; return () => { listener = undefined; }; },
    finish: async () => {},
    dispose() {},
  } satisfies FieldDictation;
  let value = "abc";
  let live = true;
  let disabled = false;
  const writes: string[] = [];
  const unbind = bindDictatedField(dictation, field, {
    live: () => live,
    disabled: () => disabled,
    limit: 6,
    read: () => value,
    write: (next) => { value = next; writes.push(next); },
  });
  listener?.("defgh");
  assert.equal(value, "abc de");
  assert.deepEqual(writes, ["abc de"]);
  live = false;
  listener?.("ignored");
  assert.equal(value, "abc de");
  live = true;
  disabled = true;
  listener?.("ignored too");
  assert.equal(value, "abc de");
  disabled = false;
  listener?.("");
  assert.equal(writes.length, 1, "empty transcript does not rewrite");
  unbind();
  assert.equal(listener, undefined);
});

test("dictation cancels when the last target leaves and never delivers afterwards", async () => {
  const { document, Event } = parseHTML("<main><textarea id='field'></textarea></main>");
  const root = document.querySelector("main")! as unknown as HTMLElement;
  let cancelCalls = 0;
  let disabled: boolean | undefined;
  let onTranscript: ((text: string) => void) | undefined;
  const ctx = {
    ui: {
      mountDictation(_host: HTMLElement, props: { disabled?: boolean; onTranscript: (text: string) => void }) {
        disabled = props.disabled;
        onTranscript = props.onTranscript;
        return {
          update(next: { disabled?: boolean }) { if (next.disabled !== undefined) disabled = next.disabled; },
          cancel() { cancelCalls += 1; },
          dispose() {},
          toggle() {},
          finish() { return Promise.resolve(); },
        };
      },
    },
  } as unknown as PluginFrontendContext;
  const dictation = createFieldDictation(ctx, { root, signal: new AbortController().signal });
  const host = document.createElement("span") as unknown as HTMLElement;
  root.append(host);
  dictation.mount(host);
  const field = document.querySelector("#field") as unknown as HTMLElement;
  const received: string[] = [];
  const unbind = dictation.bind(field, (text) => received.push(text));
  assert.equal(disabled, false);
  onTranscript?.("kept");
  await tick();
  assert.deepEqual(received, ["kept"]);
  unbind();
  assert.equal(disabled, true);
  assert.equal(cancelCalls, 1, "removing the final target cancels active host recording");
  onTranscript?.("dropped");
  await tick();
  assert.deepEqual(received, ["kept"], "no speech is delivered without a destination");

  const unbindAgain = dictation.bind(field, (text) => received.push(text));
  assert.equal(disabled, false);
  field.remove();
  root.dispatchEvent(new Event("focusin", { bubbles: true }) as unknown as Event);
  assert.equal(cancelCalls, 2, "pruning a removed final target also cancels recording");
  assert.equal(disabled, true);
  unbindAgain();
  dictation.dispose();
});
