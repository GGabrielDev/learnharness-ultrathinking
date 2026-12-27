import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHTML } from "linkedom";
import type { PluginFrontendContext, PluginView } from "learnharness-plugin-api";
import { activate } from "../src/main.ts";
import { DIAGNOSTICS_OPERATION } from "../src/diagnostics.ts";
import type { CompanionDiagnostics } from "../src/diagnostics.ts";

const ready: CompanionDiagnostics = {
  status: "ready", transport: "learning-path-file-store", apiVersion: 1,
  capabilities: ["paths", "structure"], pathCount: 1,
};

function setup(load: () => Promise<CompanionDiagnostics>) {
  const { document } = parseHTML("<main></main>");
  const container = document.querySelector("main")! as unknown as HTMLElement;
  const views = new Map<string, PluginView>();
  let check: (() => Promise<void>) | undefined;
  let widgetDisposals = 0;
  const registrations: string[] = [];
  const disposed: string[] = [];
  const orders = { open: "" };
  const actions = new Map<string, (context: unknown) => void>();
  const actionEntries = new Map<string, { id: string; name?: string; shortcut?: unknown; run: (context: unknown) => void }>();
  const context = {
    signal: new AbortController().signal,
    registerView(view: PluginView) {
      views.set(view.id, view);
      registrations.push(view.id);
      return () => { disposed.push(view.id); };
    },
    registerSidePanel(panel: { id: string; title: string }) {
      assert.ok(panel.title);
      registrations.push(panel.id);
      return { open() {}, dispose() { disposed.push(panel.id); } };
    },
    registerAction(entry: { id: string; name?: string; shortcut?: unknown; run: (context: unknown) => void }) {
      actions.set(entry.id, entry.run);
      actionEntries.set(entry.id, entry);
      registrations.push(entry.id);
      return () => { disposed.push(entry.id); };
    },
    registerSelectionAction(entry: { id: string }) {
      registrations.push(entry.id);
      return () => { disposed.push(entry.id); };
    },
    placeAction(entry: { id: string; location: string; actionId: string; iconOnly?: boolean; sessions?: string[] }) {
      if (entry.location === "top-bar") {
        assert.equal(entry.actionId, "open-practice-companion");
        assert.deepEqual(entry.sessions, ["teaching", "practice"]);
        assert.equal(entry.iconOnly, true);
      } else {
        assert.equal(entry.location, "sidebar");
        assert.equal(entry.actionId, "open-path-browser");
      }
      registrations.push(entry.id);
      return () => { disposed.push(entry.id); };
    },
    app: { openView: (id: string) => { orders.open = id; } },
    ui: {
      mountButton(_host: HTMLElement, props: { onClick: () => Promise<void> }) {
        check = props.onClick;
        return { update() {}, dispose() { widgetDisposals++; } };
      },
    },
    call(name: string, input: unknown) {
      assert.equal(name, DIAGNOSTICS_OPERATION);
      assert.equal(input, undefined);
      return load();
    },
  };
  const unactivate = activate(context as unknown as PluginFrontendContext);
  const signal = new AbortController();
  const unmount = views.get("diagnostics")!.mount(container, signal.signal) as () => void;
  return {
    container, unactivate, unmount, registrations, disposed, actionEntries,
    openView: () => { actions.get("open-path-browser")?.({}); return orders.open; }, abort: () => signal.abort(),
    check: () => check!(), widgetDisposals: () => widgetDisposals,
  };
}

test("places a sidebar action, checks the reader, and can retry a failed request", async () => {
  let calls = 0;
  const view = setup(async () => {
    if (++calls === 1) throw new Error("internal backend details");
    return ready;
  });
  assert.equal(view.openView(), "paths");
  assert.deepEqual(view.actionEntries.get("open-path-browser")?.shortcut, { scope: "app", defaultBinding: "alt+u" });
  assert.equal(view.actionEntries.get("open-practice-plans")?.name, "Saved practice plans");
  assert.deepEqual(view.actionEntries.get("open-practice-plans")?.shortcut, { scope: "app", defaultBinding: "alt+shift+p" });
  assert.match(view.container.textContent ?? "", /Checking Learning Path/);
  await Promise.resolve();
  assert.match(view.container.textContent ?? "", /Could not reach the Ultrathinking backend/);
  assert.doesNotMatch(view.container.textContent ?? "", /internal backend details/);
  await view.check();
  assert.match(view.container.textContent ?? "", /Learning Path data is readable/);
  assert.match(view.container.textContent ?? "", /Saved paths: 1/);
  view.unmount();
  view.unactivate();
  assert.equal(view.widgetDisposals(), 1);
  assert.deepEqual(view.disposed, view.registrations.toReversed());
});

test("a late response cannot update a canceled view", async () => {
  let resolve!: (result: CompanionDiagnostics) => void;
  const response = new Promise<CompanionDiagnostics>((done) => { resolve = done; });
  const view = setup(() => response);
  view.abort();
  resolve(ready);
  await response;
  assert.doesNotMatch(view.container.textContent ?? "", /Saved paths/);
  view.unmount();
  assert.equal(view.container.textContent, "");
});
