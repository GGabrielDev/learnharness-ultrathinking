import type { PluginFrontendContext, PluginView } from "learnharness-plugin-api";
import { BROWSER_OPERATION, DIAGNOSTICS_VIEW, PAGE_SIZE } from "./browser.ts";
import type { BrowserChoice, BrowserNode, BrowserRequest, BrowserResult, Preview } from "./browser.ts";
import { storeStatusText } from "./diagnostics.ts";
import { PRACTICE_OPERATION, PRACTICE_VIEW } from "./practice.ts";
import type { PlanResult, PlanUnit } from "./practice.ts";
import { planEditor } from "./practice-view.ts";

function label(value: string): string {
  return value.replaceAll("_", " ");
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
    const heading = element("h2", "Browse Learning Paths");
    const toolbar = element("div");
    toolbar.append(
      button("Reload paths", () => { void loadPaths(0); }),
      button("Check connection", () => ctx.app.openView(DIAGNOSTICS_VIEW)),
      button("Saved practice plans", () => ctx.app.openView(PRACTICE_VIEW)),
    );
    const status = element("p");
    status.setAttribute("role", "status");
    const paths = element("div");
    const modules = element("div");
    const nodes = element("div");
    const details = element("section");
    details.setAttribute("aria-label", "Selected unit");
    body.append(heading, element("p", "Read-only preview. To edit the curriculum or open the full path, use Learning Path in the sidebar."), toolbar, paths, modules, nodes, status, details);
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

    function picker(host: HTMLElement, name: string, page: Preview<BrowserChoice>, offset: number,
      load: (next: number) => void, select: (id: string) => void): void {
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

    function loadList(input: BrowserRequest, host: HTMLElement, name: string, offset: number, empty: string,
      load: (next: number) => void, select: (id: string) => void): Promise<void> {
      return request(input, (result) => {
        if (result.status !== "list") { explain(result); return; }
        picker(host, name, result.page, offset, load, select);
        status.textContent = result.page.total === 0 ? empty : result.page.items.length === 0
          ? "This page no longer has items. Go back a page or reload paths." : "";
      });
    }

    function clear(...areas: HTMLElement[]): void {
      ++revision;
      status.textContent = "";
      for (const area of areas) area.replaceChildren();
    }
    function loadPaths(offset: number): Promise<void> {
      clear(paths, modules, nodes, details);
      return loadList({ kind: "paths", offset }, paths, "Learning path", offset, storeStatusText.empty,
        loadPaths, (pathId) => pathId ? void loadModules(pathId, 0) : clear(modules, nodes, details));
    }
    function loadModules(pathId: string, offset: number): Promise<void> {
      clear(modules, nodes, details);
      return loadList({ kind: "modules", offset, pathId }, modules, "Module", offset, "This path has no modules.",
        (next) => void loadModules(pathId, next),
        (moduleId) => moduleId ? void loadNodes(pathId, moduleId, 0) : clear(nodes, details));
    }
    function loadNodes(pathId: string, moduleId: string, offset: number): Promise<void> {
      clear(nodes, details);
      return loadList({ kind: "nodes", offset, pathId, moduleId }, nodes, "Unit", offset, "This module has no units.",
        (next) => void loadNodes(pathId, moduleId, next),
        (nodeId) => nodeId ? void loadNode(pathId, moduleId, nodeId) : clear(details));
    }
    function loadNode(pathId: string, moduleId: string, nodeId: string): Promise<void> {
      clear(details);
      return request({ kind: "node", pathId, moduleId, nodeId }, (result) => {
        if (result.status !== "node") { explain(result); return; }
        renderNode(result.node, { pathId, moduleId, nodeId });
        status.textContent = "Unit details loaded.";
      });
    }

    function renderPreview<T>(name: string, list: Preview<T>, render: (value: T, item: HTMLLIElement) => void): void {
      details.append(element("h4", name));
      if (!list.total) {
        details.append(element("p", "None recorded."));
        return;
      }
      if (list.items.length < list.total) details.append(element("p", `Showing ${list.items.length} of ${list.total}.`));
      const items = element("ul");
      for (const value of list.items) {
        const item = element("li");
        render(value, item);
        items.append(item);
      }
      details.append(items);
    }

    function renderNode(node: BrowserNode, unit: PlanUnit): void {
      const anchor = node.sourceAnchor;
      const source = [anchor.reference];
      if (anchor.chapter) source.push(`Chapter ${anchor.chapter}`);
      if (anchor.section) source.push(`Section ${anchor.section}`);
      if (anchor.pages) source.push(`Pages ${anchor.pages}`);
      details.append(element("h3", node.title), element("p", node.goal),
        element("p", `Unit type: ${label(node.type)} · Progression: ${label(node.progression)}`),
        element("p", `Source anchor: ${source.join(" · ")}`));
      renderPreview("Open watchpoints", node.errors, (value, item) => {
        item.textContent = `${label(value.category)}: ${value.summary}`;
      });
      renderPreview("Pending advisory pivots", node.pivots, (value, item) => {
        item.textContent = `${value.title} (${label(value.proposalType)}): ${value.rationale}`;
      });
      renderPreview("Linked sessions", node.sessions, (value, item) => {
        const description = `${value.label} (${label(value.kind)}, added ${value.createdAt.slice(0, 10)})`;
        item.append(element("span", `${description} `));
        // Navigation is mediated by the host, and does not fetch a transcript here.
        if (/^[A-Za-z0-9_-]{1,128}$/.test(value.chatId)) {
          const open = button("Open session", () => {
            if (details.contains(item)) ctx.app.openSession(value.chatId);
          });
          open.setAttribute("aria-label", `Open session: ${value.label}`);
          item.append(open);
        }
      });
      if (node.sessions.total) details.append(element("p", "Linked sessions may have been removed from LearnHarness since they were linked."));
      const panel = element("div");
      const create = button("Create practice plan", () => {
        if (!details.contains(panel) || create.disabled) return;
        create.disabled = true;
        const form = planEditor(document, {
          initial: { objective: "", method: "retrieval", attemptStatus: "not_started", evidence: "", feedbackSource: "none", reflection: "" },
          submitLabel: "Save practice plan",
          live: () => live() && details.contains(form),
          save: (fields) => ctx.call<PlanResult>(PRACTICE_OPERATION, { kind: "create", unit, fields }),
          saved() {
            const feedback = element("p", "Practice plan saved.");
            feedback.setAttribute("role", "status");
            panel.replaceChildren(feedback, button("View saved practice plans", () => ctx.app.openView(PRACTICE_VIEW)));
            create.disabled = false;
            panel.querySelector("button")?.focus();
          },
          cancel() {
            panel.replaceChildren();
            create.disabled = false;
            create.focus();
          },
        });
        panel.replaceChildren(form);
        form.querySelector("textarea")?.focus();
      });
      details.append(create, panel);
    }

    void loadPaths(0);
    return () => {
      disposed = true;
      body.remove();
    };
  };
}
