import type { PluginFrontendContext } from "learnharness-plugin-api";
import { createSplitPane } from "./layout.ts";
import { SESSION_OPERATION, SESSION_PAGE_SIZE } from "./sessions.ts";
import type { SessionRequest, SessionResult, SessionRow, SessionAvailability } from "./sessions.ts";

const availability = {
  available: "Available", missing: "Not found in LearnHarness", unlinked: "No longer linked to this unit",
  kind_changed: "Session type no longer matches", unverified: "Could not verify this link",
} satisfies Record<SessionAvailability, string>;

const messages = {
  saved: "Session remembered for this plan.", removed: "Ultrathinking association removed. The native session is unchanged.",
  invalid: "Invalid session request.", plan_unavailable: "Cannot read this saved practice plan.",
  unit_missing: "The unit or path is no longer available in Learning Path.",
  provider_unavailable: "Cannot read Learning Path right now.", host_unavailable: "Cannot check the LearnHarness session list right now.",
  missing: "This session was not found in LearnHarness.", unlinked: "This session is no longer linked to the unit.",
  kind_changed: "The session type no longer matches. Forget the old association before remembering a new one.",
  corrupt: "The saved session associations are invalid and have not been changed.",
  incompatible: "The session associations were saved by a newer version and have not been changed.",
  unavailable: "Could not access session associations. Try again.", limit: "This plan has reached the limit of remembered sessions. Forget one to add another.",
} satisfies Record<Exclude<SessionResult["status"], "list" | "open">, string>;

export function sessionPanel(ctx: PluginFrontendContext, document: Document, planId: string, live: () => boolean): HTMLElement {
  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const pane = createSplitPane(document, {
    tag: "section", label: "Native sessions for this plan", className: "ultrathinking-sessions",
  });
  const panel = pane.root;
  const controlsCell = pane.controls;
  const detailsCell = pane.details;
  const controls = element("fieldset");
  const status = element("p");
  status.setAttribute("role", "status");
  const actionRows = element("div");
  let busy = false;
  let offset = 0;
  function button(text: string, action: () => void): HTMLButtonElement {
    const control = element("button", text);
    control.type = "button";
    control.addEventListener("click", () => { if (live() && !busy && panel.contains(control)) action(); });
    return control;
  }
  const discover = button("Find linked sessions", () => { void load(0); });
  controls.append(element("legend", "Teaching and Practice"), discover, actionRows);
  controlsCell.append(element("h4", "Native sessions"), element("p",
    "To start or attach a session, use Learning Path in the sidebar and open this unit there. To return from a chat, choose Ultrathinking → Saved practice plans. Nothing is sent or changed in a chat from this panel."),
    controls, status);
  const detailsBody = element("section");
  detailsBody.setAttribute("aria-label", "Linked session metadata");
  detailsCell.append(element("p", "Linked lesson and session metadata comes from Learning Path. Opening or remembering a session uses host navigation or Ultrathinking-owned associations; no transcript is stored here and native sessions are not changed."), detailsBody);

  const call = (request: SessionRequest) => ctx.call<SessionResult>(SESSION_OPERATION, request);
  function sessionLabel(row: SessionRow): string {
    return row.label || row.chatId;
  }
  function sessionKind(row: SessionRow): string {
    return row.kind === "teaching" ? "Teaching" : "Practice";
  }
  function sessionDescription(row: SessionRow): string {
    const remembered = row.rememberedAt ? ` Remembered for this plan on ${row.rememberedAt.slice(0, 10)}.` : "";
    return `${sessionLabel(row)} (${sessionKind(row)}) — ${availability[row.availability]}.${remembered}`;
  }
  function actionItem(row: SessionRow): HTMLElement | null {
    const label = sessionLabel(row);
    const item = element("li");
    item.setAttribute("data-session-id", row.chatId);
    item.append(element("span", `${label} `));
    let hasAction = false;
    if (row.availability === "available") {
      const open = button("Open session", () => { void act("open", row.chatId); });
      open.setAttribute("aria-label", `Open session: ${label}`);
      item.append(open);
      hasAction = true;
      if (!row.rememberedAt) {
        const remember = button("Remember for this plan", () => { void act("remember", row.chatId); });
        remember.setAttribute("aria-label", `Remember for this plan: ${label}`);
        item.append(remember);
      }
    }
    if (row.rememberedAt) {
      const forget = button("Forget association", () => { void act("forget", row.chatId); });
      forget.setAttribute("aria-label", `Forget association: ${label}`);
      item.append(forget);
      hasAction = true;
    }
    return hasAction ? item : null;
  }
  function appendActions(host: HTMLElement, sessions: readonly SessionRow[]): void {
    for (const row of sessions) {
      const item = actionItem(row);
      if (item) host.append(item);
    }
  }
  function renderMetadata(title: string, sessions: readonly SessionRow[], empty: string, total = sessions.length): void {
    detailsBody.append(element("h5", `${title} (${total})`));
    if (!sessions.length) { detailsBody.append(element("p", empty)); return; }
    const items = element("ul");
    for (const row of sessions) {
      const item = element("li");
      item.setAttribute("data-session-id", row.chatId);
      item.textContent = sessionDescription(row);
      items.append(item);
    }
    detailsBody.append(items);
  }

  function render(result: Extract<SessionResult, { status: "list" }>, page: number): void {
    offset = page;
    actionRows.replaceChildren();
    detailsBody.replaceChildren();
    discover.textContent = "Refresh linked sessions";
    if (result.discovery !== "ready") {
      detailsBody.append(element("p", `${messages[result.discovery]} Remembered associations are kept; only verified sessions can open.`));
    }
    renderMetadata("Remembered for this plan", result.remembered, "No remembered sessions.");
    const showCandidates = result.discovery !== "unit_missing" && result.discovery !== "provider_unavailable";
    const actions = element("ul");
    appendActions(actions, result.remembered);
    if (showCandidates) {
      renderMetadata("Other Learning Path links", result.candidates,
        page > 0 ? "No linked sessions on this page." : "No other sessions are linked to this unit.", result.total);
      appendActions(actions, result.candidates);
      if (page > 0 || result.total > SESSION_PAGE_SIZE) {
        const first = page + 1;
        const last = page + result.candidates.length;
        const showing = last > first ? `Showing ${first}–${last}` : `Showing ${first}`;
        detailsBody.append(element("p", result.candidates.length > 0
          ? `${showing} of ${result.total} other links.`
          : `No linked sessions on this page. ${result.total} other links total.`));
      }
    }
    if (actions.childElementCount > 0) {
      actionRows.append(element("h5", "Session actions"), actions);
    }
    if (showCandidates && (page > 0 || result.total > SESSION_PAGE_SIZE)) {
      const pager = element("div");
      const previous = button("Previous session page", () => { void load(Math.max(0, page - SESSION_PAGE_SIZE)); });
      const next = button("Next session page", () => { void load(page + SESSION_PAGE_SIZE); });
      previous.disabled = page === 0;
      next.disabled = page + SESSION_PAGE_SIZE >= result.total;
      pager.append(previous, next);
      actionRows.append(pager);
    }
  }

  async function read(page: number): Promise<boolean> {
    actionRows.replaceChildren();
    detailsBody.replaceChildren();
    const result = await call({ kind: "list", planId, offset: page });
    if (!live()) return false;
    if (result.status !== "list") {
      status.textContent = messages[result.status === "open" ? "unavailable" : result.status];
      return false;
    }
    render(result, page);
    return true;
  }

  async function run(progress: string, work: () => Promise<void>): Promise<void> {
    if (!live() || busy) return;
    busy = true;
    controls.disabled = true;
    status.textContent = progress;
    try { await work(); }
    catch { if (live()) status.textContent = messages.unavailable; }
    finally {
      busy = false;
      if (live()) controls.disabled = false;
    }
  }

  async function load(page: number): Promise<void> {
    const restoreFocus = actionRows.contains(document.activeElement);
    await run("Checking linked sessions…", async () => {
      if (await read(page)) status.textContent = "Session links checked.";
    });
    if (restoreFocus && live()) discover.focus();
  }

  async function act(kind: "open" | "remember" | "forget", id: string): Promise<void> {
    await run(kind === "open" ? "Verifying this session…" : "Updating the plan’s session associations…", async () => {
      const result = await call({ kind, planId, chatId: id });
      if (!live()) return;
      if (kind === "open" && result.status === "open" && result.chatId === id) {
        status.textContent = "Opening native session…";
        ctx.app.openSession(result.chatId);
      } else if (result.status === "saved" || result.status === "removed") {
        if (await read(0)) status.textContent = messages[result.status];
      } else {
        const text = messages[result.status === "open" || result.status === "list" ? "unavailable" : result.status];
        if (await read(offset)) status.textContent = text;
      }
    });
    if (live() && kind !== "open") discover.focus();
  }
  return panel;
}
