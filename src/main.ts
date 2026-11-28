import type { PluginFrontendContext, PluginView } from "learnharness-plugin-api";
import { DIAGNOSTICS_OPERATION } from "./diagnostics.ts";
import type { CompanionDiagnostics } from "./diagnostics.ts";

const VIEW = "diagnostics";
const ACTION = "open-diagnostics";

const statusText: Record<CompanionDiagnostics["status"], string> = {
  ready: "Learning Path data is readable.",
  empty: "No saved paths were found. Create a path in Learning Path, then check again.",
  missing: "No readable Learning Path store was found. Install Learning Path alongside Ultrathinking, open it once, then check again.",
  incompatible: "This Learning Path store uses an unsupported schema. Check which Ultrathinking version supports it; no data was changed.",
  corrupt: "Learning Path contains an invalid path record. Review it in Learning Path; no data was changed.",
  unavailable: "The Learning Path store could not be read. Check the installation and try again.",
};

function mountDiagnostics(ctx: PluginFrontendContext): PluginView["mount"] {
  return (container, signal) => {
    const document = container.ownerDocument;
    const body = document.createElement("section");
    body.setAttribute("aria-label", "Learning Path companion check");
    const description = document.createElement("p");
    description.textContent = "Check whether Ultrathinking can read Learning Path data. This check does not send anything to an AI provider or write any files.";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const details = document.createElement("ul");
    const buttonHost = document.createElement("div");
    body.append(description, buttonHost, status, details);
    container.append(body);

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
        status.textContent = statusText[result.status];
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
      button.dispose();
      body.remove();
    };
  };
}

export function activate(ctx: PluginFrontendContext): () => void {
  const disposers = [
    ctx.registerView({ id: VIEW, name: "Ultrathinking", mount: mountDiagnostics(ctx) }),
    ctx.registerAction({ id: ACTION, name: "Ultrathinking", run: () => ctx.app.openView(VIEW) }),
    ctx.placeAction({ id: "ultrathinking-sidebar", actionId: ACTION, location: "sidebar" }),
  ];
  return () => { for (const dispose of disposers.splice(0).reverse()) dispose(); };
}
