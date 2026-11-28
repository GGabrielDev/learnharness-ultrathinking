/** The only module that knows the current file-store transport. */
import {
  IntegrationError,
  INTEGRATION_API_VERSION,
} from "../vendor/learning-path/src/integration/api.ts";
import {
  createFileStoreIntegration,
  discoverLearningPathDataDirectory,
} from "../vendor/learning-path/src/integration/reader.ts";
import type { CompanionDiagnostics } from "./diagnostics.ts";

export function openLearningPathBackend(pluginDirectory: string) {
  const integration = createFileStoreIntegration({
    dataDirectory: discoverLearningPathDataDirectory(pluginDirectory),
  });
  const base = { transport: "learning-path-file-store", apiVersion: INTEGRATION_API_VERSION } as const;
  const failure = (status: CompanionDiagnostics["status"]): CompanionDiagnostics => ({
    ...base, status, capabilities: [], pathCount: null,
  });

  return {
    diagnose(): CompanionDiagnostics {
      try {
        const capabilities = integration.getCapabilities();
        if (!capabilities.includes("paths")) return failure("missing");
        // The probe verifies path records as well as directory discovery. Upstream
        // v1 has no paginated listing; only the count (not the records) crosses RPC.
        const pathCount = integration.listPaths().length;
        return { ...base, status: pathCount === 0 ? "empty" : "ready", capabilities, pathCount };
      } catch (error) {
        if (error instanceof IntegrationError) {
          switch (error.code) {
            case "storeNotFound": return failure("missing");
            case "unsupportedVersion": return failure("incompatible");
            case "corruptRecord": return failure("corrupt");
          }
        }
        return failure("unavailable");
      }
    },
  };
}
