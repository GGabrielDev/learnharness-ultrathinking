import type { PluginBackendContext } from "learnharness-plugin-api";
import { DIAGNOSTICS_OPERATION } from "./diagnostics.ts";
import { openLearningPathBackend } from "./learning-path.ts";

export function activate(ctx: PluginBackendContext): () => void {
  const provider = openLearningPathBackend(ctx.directory);
  return ctx.handle(DIAGNOSTICS_OPERATION, (input) => {
    if (ctx.signal.aborted) throw new Error("Ultrathinking is no longer active.");
    if (input !== undefined && input !== null) throw new Error("Diagnostics takes no input.");
    return provider.diagnose();
  });
}
