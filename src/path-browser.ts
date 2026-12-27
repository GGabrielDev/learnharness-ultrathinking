import type { PluginFrontendContext, PluginView } from "learnharness-plugin-api";
import { BROWSER_OPERATION, DIAGNOSTICS_VIEW, PAGE_SIZE } from "./browser.ts";
import type { BrowserChoice, BrowserNode, BrowserRequest, BrowserResult, Preview } from "./browser.ts";
import { storeStatusText } from "./diagnostics.ts";
import { createFieldDictation, mountDictationHost } from "./field-dictation.ts";
import { attachKeyboardTraversal, captureFocus, focusClaimable, focusFirstKeyboard, focusStillOwned, restoreFocusIfOwned, type FocusSnapshot } from "./keyboard.ts";
import { createSplitPane } from "./layout.ts";
import { PRACTICE_OPERATION, PRACTICE_VIEW } from "./practice.ts";
import type { PlanResult, PlanUnit } from "./practice.ts";
import { planEditor } from "./practice-view.ts";
import { isNativeChatId } from "./sessions.ts";

function label(value: string): string {
  return value.replaceAll("_", " ");
}

interface BrowserListOptions {
  readonly host: HTMLElement;
  readonly name: string;
  readonly offset: number;
  readonly empty: string;
  readonly load: (next: number) => void;
  readonly select: (id: string) => void;
}

export function mountPathBrowser(ctx: PluginFrontendContext): PluginView["mount"] {
  return (container, signal) => {
    const document = container.ownerDocument;
    function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
      const node = document.createElement(tag);
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function button(text: string, onClick: () => void): HTMLButtonElement {
      const control = element("button", text);
      control.type = "button";
      control.addEventListener("click", () => { if (live()) onClick(); });
      return control;
    }

    let disposed = false;
    let revision = 0;
    const live = () => !disposed && !signal.aborted && !ctx.signal.aborted;
    const body = element("section");
    body.className = "ultrathinking-browser";
    body.setAttribute("aria-label", "Learning Path browser");
    const header = element("header");
    header.append(
      element("h2", "Browse Learning Paths"),
      element("p", "Read-only preview. To edit the curriculum or open the full path, use Learning Path in the sidebar."),
    );
    const pane = createSplitPane(document);
    body.append(header, pane.root);
    const controls = pane.controls;
    const details = pane.details;
    controls.setAttribute("aria-label", "Browse controls");
    details.setAttribute("aria-label", "Read-only lesson details");
    const dictation = createFieldDictation(ctx, { root: body, signal });
    let cancelCreateForm: (() => void) | undefined;
    const detachKeyboard = attachKeyboardTraversal(body, {
      onEscape(event) {
        const target = event.target;
        if (cancelCreateForm && target && typeof target === "object" && createPlanHost.contains(target as Node)) {
          cancelCreateForm();
          return true;
        }
        return false;
      },
    });

    const toolbar = element("div");
    toolbar.append(
      button("Reload paths", () => { void loadPaths(0); }),
      button("Check connection", () => ctx.app.openView(DIAGNOSTICS_VIEW)),
      button("Saved practice plans", () => ctx.app.openView(PRACTICE_VIEW)),
    );
    mountDictationHost(dictation, toolbar);
    const status = element("p");
    status.setAttribute("role", "status");
    const paths = element("div");
    const modules = element("div");
    const nodes = element("div");
    const linkedHost = element("section");
    linkedHost.setAttribute("aria-label", "Linked session actions");
    const createPlanHost = element("section");
    createPlanHost.setAttribute("aria-label", "Practice plan creation");
    const detailHint = element("p", "Choose a path, module, and unit to see its read-only details.");
    const selectedUnit = element("section");
    selectedUnit.setAttribute("aria-label", "Selected unit");
    details.append(detailHint, selectedUnit);
    controls.append(toolbar, paths, modules, nodes, status, linkedHost, createPlanHost);
    container.append(body);

    async function request(input: BrowserRequest, receive: (result: BrowserResult) => void): Promise<void> {
      if (!live()) return;
      const current = ++revision;
      status.textContent = "Reading Learning Path…";
      try {
        const result = await ctx.call<BrowserResult>(BROWSER_OPERATION, input);
        if (live() && revision === current) receive(result);
      } catch {
        if (live() && revision === current) status.textContent = "Could not load this view. Reload paths to try again.";
      }
    }

    function explain(result: BrowserResult): void {
      if (result.status === "stale") {
        status.textContent = "This selection is no longer available. Choose another item or reload paths.";
      } else if (result.status !== "list" && result.status !== "node") {
        status.textContent = storeStatusText[result.status];
      }
    }

    let pendingFocus: FocusSnapshot | null = null;

    function picker(options: BrowserListOptions, page: Preview<BrowserChoice>): void {
      const { host, name, offset, load, select } = options;
      const active = document.activeElement as HTMLElement | null;
      const activeInHost = !!active && host.contains(active);
      const pending = pendingFocus;
      pendingFocus = null;
      const snapshot = pending ?? (activeInHost ? captureFocus(body) : null);
      const caption = element("label", `${name} `);
      const field = element("select");
      const placeholder = element("option", `Choose a ${name.toLowerCase()}`);
      placeholder.value = "";
      placeholder.selected = true;
      field.append(placeholder);
      field.disabled = page.items.length === 0;
      for (const item of page.items) {
        const option = element("option", item.title);
        option.value = item.id;
        field.append(option);
      }
      field.addEventListener("change", () => {
        if (live() && host.contains(field)) select(field.value || "");
      });
      caption.append(field);
      host.replaceChildren(caption);
      if (snapshot && focusStillOwned(body, snapshot)) {
        if (!field.disabled) field.focus();
        else focusFirstKeyboard(body);
      }
      if (offset > 0 || page.total > PAGE_SIZE) {
        const paging = element("div");
        const previous = button(`Previous ${name.toLowerCase()} page`, () => load(Math.max(0, offset - PAGE_SIZE)));
        const next = button(`Next ${name.toLowerCase()} page`, () => load(offset + PAGE_SIZE));
        previous.disabled = offset === 0;
        next.disabled = offset + PAGE_SIZE >= page.total;
        const summary = page.items.length > 0
          ? `${offset + 1}–${offset + page.items.length} of ${page.total}`
          : `No items on this page (${page.total} total)`;
        paging.append(previous, element("span", ` ${summary} `), next);
        host.append(paging);
      }
    }

    function loadList(input: BrowserRequest, options: BrowserListOptions): Promise<void> {
      return request(input, (result) => {
        if (result.status !== "list") {
          explain(result);
          const snapshot = pendingFocus;
          pendingFocus = null;
          if (snapshot && focusStillOwned(body, snapshot)) focusFirstKeyboard(body);
          return;
        }
        picker(options, result.page);
        if (result.page.total === 0) status.textContent = options.empty;
        else if (result.page.items.length === 0) status.textContent = "This page no longer has items. Go back a page or reload paths.";
        else status.textContent = "";
      });
    }

    function clear(...areas: HTMLElement[]): void {
      const active = document.activeElement;
      if (active && areas.some((area) => area.contains(active))) pendingFocus = captureFocus(body);
      ++revision;
      status.textContent = "";
      for (const area of areas) area.replaceChildren();
    }
    function clearUnit(): void {
      clear(linkedHost, createPlanHost, selectedUnit);
      cancelCreateForm = undefined;
      detailHint.hidden = false;
    }
    function loadPaths(offset: number): Promise<void> {
      clear(paths, modules, nodes);
      clearUnit();
      return loadList({ kind: "paths", offset }, {
        host: paths, name: "Learning path", offset, empty: storeStatusText.empty, load: loadPaths,
        select: (pathId) => pathId ? void loadModules(pathId, 0) : (clear(modules, nodes), clearUnit()),
      });
    }
    function loadModules(pathId: string, offset: number): Promise<void> {
      clear(modules, nodes);
      clearUnit();
      return loadList({ kind: "modules", offset, pathId }, {
        host: modules, name: "Module", offset, empty: "This path has no modules.",
        load: (next) => void loadModules(pathId, next),
        select: (moduleId) => moduleId ? void loadNodes(pathId, moduleId, 0) : (clear(nodes), clearUnit()),
      });
    }
    function loadNodes(pathId: string, moduleId: string, offset: number): Promise<void> {
      clear(nodes);
      clearUnit();
      return loadList({ kind: "nodes", offset, pathId, moduleId }, {
        host: nodes, name: "Unit", offset, empty: "This module has no units.",
        load: (next) => void loadNodes(pathId, moduleId, next),
        select: (nodeId) => nodeId ? void loadNode(pathId, moduleId, nodeId) : clearUnit(),
      });
    }
    function loadNode(pathId: string, moduleId: string, nodeId: string): Promise<void> {
      clearUnit();
      return request({ kind: "node", pathId, moduleId, nodeId }, (result) => {
        if (result.status !== "node") { explain(result); return; }
        renderNode(result.node, { pathId, moduleId, nodeId });
        status.textContent = "Unit details loaded.";
      });
    }

    function renderPreview<T>(host: HTMLElement, name: string, list: Preview<T>, render: (value: T, item: HTMLLIElement) => void): void {
      host.append(element("h4", name));
      if (!list.total) {
        host.append(element("p", "None recorded."));
        return;
      }
      if (list.items.length < list.total) host.append(element("p", `Showing ${list.items.length} of ${list.total}.`));
      const items = element("ul");
      for (const value of list.items) {
        const item = element("li");
        render(value, item);
        items.append(item);
      }
      host.append(items);
    }

    function renderLinkedSessions(node: BrowserNode): void {
      renderPreview(selectedUnit, "Linked sessions", node.sessions, (value, item) => {
        if (isNativeChatId(value.chatId)) item.setAttribute("data-session-id", value.chatId);
        item.append(element("span", `${value.label} (${label(value.kind)}, added ${value.createdAt.slice(0, 10)})`));
      });
      if (node.sessions.total) {
        selectedUnit.append(element("p", "Linked sessions may have been removed from LearnHarness since they were linked. Opening a session uses host navigation only."));
      }
      const actions = element("ul");
      for (const value of node.sessions.items) {
        if (!isNativeChatId(value.chatId)) continue;
        const item = element("li");
        item.setAttribute("data-session-id", value.chatId);
        item.append(element("span", `${value.label} `));
        // Navigation is mediated by the host, and does not fetch a transcript here.
        const open = button("Open session", () => {
          if (linkedHost.contains(item)) ctx.app.openSession(value.chatId);
        });
        open.setAttribute("aria-label", `Open session: ${value.label}`);
        item.append(open);
        actions.append(item);
      }
      if (actions.childElementCount > 0) {
        linkedHost.append(element("h4", "Linked session actions"), actions);
      }
    }

    function renderNode(node: BrowserNode, unit: PlanUnit): void {
      detailHint.hidden = true;
      const anchor = node.sourceAnchor;
      const source = [anchor.reference];
      if (anchor.chapter) source.push(`Chapter ${anchor.chapter}`);
      if (anchor.section) source.push(`Section ${anchor.section}`);
      if (anchor.pages) source.push(`Pages ${anchor.pages}`);
      selectedUnit.append(
        element("h3", node.title), element("p", node.goal),
        element("p", `Unit type: ${label(node.type)} · Progression: ${label(node.progression)}`),
        element("p", `Source anchor: ${source.join(" · ")}`),
      );
      renderPreview(selectedUnit, "Open watchpoints", node.errors, (value, item) => {
        item.textContent = `${label(value.category)}: ${value.summary}`;
      });
      renderPreview(selectedUnit, "Pending advisory pivots", node.pivots, (value, item) => {
        item.textContent = `${value.title} (${label(value.proposalType)}): ${value.rationale}`;
      });

      renderLinkedSessions(node);

      const create = button("Create practice plan", () => {
        if (!createPlanHost.contains(create) || create.disabled) return;
        const focus = captureFocus(body);
        create.disabled = true;
        const close = () => {
          cancelCreateForm = undefined;
          createPlanHost.replaceChildren(create);
          create.disabled = false;
          create.focus();
        };
        cancelCreateForm = close;
        const panel = element("div");
        const form = planEditor(document, {
          initial: { objective: "", method: "retrieval", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "" },
          submitLabel: "Save practice plan",
          dictation,
          live: () => live() && createPlanHost.contains(form),
          save: (fields) => ctx.call<PlanResult>(PRACTICE_OPERATION, { kind: "create", unit, fields }),
          saved(_saved, saveFocus) {
            const focusOwned = focusClaimable(body, saveFocus);
            cancelCreateForm = undefined;
            const feedback = element("p", "Practice plan saved.");
            feedback.setAttribute("role", "status");
            createPlanHost.replaceChildren(feedback, button("View saved practice plans", () => ctx.app.openView(PRACTICE_VIEW)));
            create.disabled = false;
            if (focusOwned) createPlanHost.querySelector("button")?.focus();
          },
          cancel: close,
        });
        panel.replaceChildren(form);
        createPlanHost.replaceChildren(create, panel);
        const active = document.activeElement as HTMLElement | null;
        const triggerOwnsFocus = focus.element === create
          || (focus.element !== null && createPlanHost.contains(focus.element))
          || (focus.element === null && (!active || active === document.body || active === document.documentElement));
        if (triggerOwnsFocus) form.querySelector<HTMLElement>("textarea")?.focus();
        else restoreFocusIfOwned(body, focus);
      });
      createPlanHost.append(create);
    }

    void loadPaths(0);
    return () => {
      disposed = true;
      cancelCreateForm = undefined;
      detachKeyboard();
      dictation.dispose();
      body.remove();
    };
  };
}
