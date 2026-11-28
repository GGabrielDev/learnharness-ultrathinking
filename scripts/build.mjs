/** Build only the installable plugin package; never touch a sibling data directory. */
import fs from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const output = path.join(root, "dist");
const readStat = async (file) => fs.lstat(file).catch((error) => {
  if (error.code === "ENOENT") return undefined;
  throw error;
});
async function checkOutput() {
  const dist = await readStat(output);
  if (dist && !dist.isDirectory()) throw new Error("Refusing non-directory or symlinked dist.");
  if (await readStat(path.join(output, "data"))) throw new Error("Refusing to build over dist/data.");
}

await checkOutput();
const stage = await fs.mkdtemp(path.join(root, ".dist-build-"));
try {
  const common = { absWorkingDir: root, bundle: true, target: "es2022", legalComments: "inline" };
  await Promise.all([
    build({ ...common, entryPoints: ["src/backend.ts"], outfile: path.join(stage, "backend.cjs"), platform: "node", format: "cjs" }),
    build({ ...common, entryPoints: ["src/main.ts"], outfile: path.join(stage, "main.js"), platform: "browser", format: "esm" }),
  ]);
  for (const file of ["manifest.json", "LICENSE", "THIRD-PARTY.md"]) {
    await fs.copyFile(path.join(root, file), path.join(stage, file));
  }
  await fs.copyFile(path.join(root, "src/browser.css"), path.join(stage, "styles.css"));
  await checkOutput();
  await fs.rm(output, { recursive: true, force: true });
  await fs.rename(stage, output);
  console.log("Built Ultrathinking into dist/.");
} finally {
  await fs.rm(stage, { recursive: true, force: true });
}
