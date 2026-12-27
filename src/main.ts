import type { PluginFrontendContext, PluginView } from "learnharness-plugin-api";
import { BROWSER_VIEW, DIAGNOSTICS_VIEW } from "./browser.ts";
import { DIAGNOSTICS_OPERATION, storeStatusText } from "./diagnostics.ts";
import type { CompanionDiagnostics } from "./diagnostics.ts";
import { registerCompanionFrontend } from "./companion-panel.ts";
import { attachKeyboardTraversal } from "./keyboard.ts";
import { mountPathBrowser } from "./path-browser.ts";
import { createPlanHandoff } from "./plan-handoff.ts";
import { PRACTICE_VIEW } from "./practice.ts";
import { mountPracticePlans } from "./practice-view.ts";

const ACTION = "open-path-browser";
const PRACTICE_ACTION = "open-practice-plans";

function mountDiagnostics(ctx: PluginFrontendContext): PluginView["mount"] {
  return (container, signal) => {
    const document = container.ownerDocument;
    const body = document.createElement("section");
    body.className = "ultrathinking-diagnostics";
    body.setAttribute("aria-label", "Learning Path companion check");
    const description = document.createElement("p");
    description.textContent = "Check whether Ultrathinking can read Learning Path data. This check does not send anything to an AI provider or write any files.";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const details = document.createElement("ul");
    const buttonHost = document.createElement("div");
    body.append(description, buttonHost, status, details);
    container.append(body);
    const detachKeyboard = attachKeyboardTraversal(body);

    let disposed = false;
    let busy = false;
    const live = () => !disposed && !signal.aborted && !ctx.signal.aborted;
    const button = ctx.ui.mountButton(buttonHost, {
      label: "Check Learning Path", variant: "outline", onClick: check,
    }, { signal });

    async function check(): Promise<void> {
      if (!live() || busy) return;
      busy = true;
      button.update({ disabled: true });
      status.textContent = "Checking Learning Path…";
      details.replaceChildren();
      try {
        const result = await ctx.call<CompanionDiagnostics>(DIAGNOSTICS_OPERATION);
        if (!live()) return;
        status.textContent = storeStatusText[result.status];
        const lines = [
          `Companion API: v${result.apiVersion} (file-store reader)`,
          `Capabilities: ${result.capabilities.join(", ") || "none detected"}`,
        ];
        if (result.pathCount !== null) lines.push(`Saved paths: ${result.pathCount}`);
        for (const text of lines) {
          const item = document.createElement("li");
          item.textContent = text;
          details.append(item);
        }
      } catch {
        if (live()) status.textContent = "Could not reach the Ultrathinking backend. Try again.";
      } finally {
        busy = false;
        if (live()) button.update({ disabled: false });
      }
    }

    void check();
    return () => {
      if (disposed) return;
      disposed = true;
      detachKeyboard();
      button.dispose();
      body.remove();
    };
  };
}

export function activate(ctx: PluginFrontendContext): () => void {
  const handoff = createPlanHandoff();
  const disposers = [
    ctx.registerView({ id: BROWSER_VIEW, name: "Ultrathinking", mount: mountPathBrowser(ctx) }),
    ctx.registerView({ id: PRACTICE_VIEW, name: "Saved practice plans", mount: mountPracticePlans(ctx, handoff) }),
    ctx.registerView({ id: DIAGNOSTICS_VIEW, name: "Ultrathinking diagnostics", mount: mountDiagnostics(ctx) }),
    registerCompanionFrontend(ctx, handoff),
    ctx.registerAction({
      id: ACTION, name: "Ultrathinking",
      shortcut: { scope: "app", defaultBinding: "alt+u" },
      run: () => ctx.app.openView(BROWSER_VIEW),
    }),
    ctx.registerAction({
      id: PRACTICE_ACTION, name: "Saved practice plans",
      shortcut: { scope: "app", defaultBinding: "alt+shift+p" },
      run: () => ctx.app.openView(PRACTICE_VIEW),
    }),
    ctx.placeAction({ id: "ultrathinking-sidebar", actionId: ACTION, location: "sidebar" }),
  ];
  return () => {
    for (const dispose of disposers.splice(0).reverse()) dispose();
    handoff.clear();
  };
}
