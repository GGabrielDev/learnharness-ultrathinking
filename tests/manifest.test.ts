import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

test("manifest declares API v1, minAppVersion 0.9.0 and a Lucide kebab-case icon", () => {
  const manifest = JSON.parse(read("manifest.json")) as Record<string, unknown>;
  assert.equal(manifest.apiVersion, 1);
  assert.equal(manifest.id, "learnharness-ultrathinking");
  assert.equal(manifest.minAppVersion, "0.9.0");
  assert.equal(manifest.main, "main.js");
  assert.equal(manifest.backend, "backend.cjs");
  assert.equal(manifest.styles, "styles.css");
  const icon = manifest.icon;
  assert.equal(typeof icon, "string");
  assert.match(icon as string, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok((icon as string).length <= 64);
  assert.ok((manifest.description as string).length > 0);
  assert.ok((manifest.name as string).length > 0);
  assert.match(manifest.version as string, /^\d+\.\d+\.\d+$/);
});

test("vendored SDK declarations and peer dependency pins match the 0.9.0 bundle", () => {
  const sdkManifest = JSON.parse(read("vendor/learnharness-sdk/package.json")) as {
    name: string; types: string; peerDependencies: Record<string, string>;
  };
  const project = JSON.parse(read("package.json")) as { devDependencies: Record<string, string> };
  assert.equal(sdkManifest.name, "learnharness-plugin-api");
  assert.equal(sdkManifest.types, "./index.d.ts");
  assert.equal(sdkManifest.peerDependencies["@earendil-works/pi-agent-core"], "1.10.0");
  assert.equal(sdkManifest.peerDependencies["@earendil-works/pi-ai"], "1.10.0");
  assert.equal(project.devDependencies["@earendil-works/pi-agent-core"], "1.10.0");
  assert.equal(project.devDependencies["@earendil-works/pi-ai"], "1.10.0");
  assert.ok(fs.existsSync(path.join(root, "vendor/learnharness-sdk/LICENSE")));
  const plugins = read("vendor/learnharness-sdk/src/core/plugins.d.ts");
  const ui = read("vendor/learnharness-sdk/src/core/plugin-ui.d.ts");
  for (const contract of [
    "registerSidePanel", "registerSelectionAction", "registerTopBarItem", "onResync", "iconOnly", "PluginSelection",
    "PluginSidePanelRegistration", "surfaceTarget",
  ]) assert.ok(plugins.includes(contract), `vendored plugins.d.ts is missing ${contract}`);
  for (const contract of [
    "mountButton", "mountBadge", "mountSelect", "mountSegmentedControl", "mountInput", "mountTextarea", "mountCheckbox",
    "mountConfidencePicker", "mountConfidenceReadout", "mountDisclosure", "mountDictation", "mountMarkdown", "highlightCode", "openPopover",
  ]) assert.ok(ui.includes(contract), `vendored plugin-ui.d.ts is missing ${contract}`);
  assert.ok(!read("package-lock.json").includes("pi-agent-core-1.5.2.tgz"), "lockfile still pins old SDK peer");
});
