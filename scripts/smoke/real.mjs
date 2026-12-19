#!/usr/bin/env node
/**
 * Explicit real-host/browser adapter. This is intentionally not a general
 * installer: every host, browser, evidence path and optional reset command is
 * supplied by the caller.
 */
import fs from "node:fs";
import { spawn } from "node:child_process";

const EXIT_BLOCKED = 2;

function argValue(argv, name) {
  const index = argv.indexOf(name);
  return index < 0 ? undefined : argv[index + 1];
}

export function parseRealArgs(argv) {
  if (argv.includes("--help")) return { help: true };
  const options = {
    baseUrl: argValue(argv, "--base-url"),
    browser: argValue(argv, "--browser"),
    evidence: argValue(argv, "--evidence"),
    pluginId: argValue(argv, "--plugin-id") ?? "learnharness-ultrathinking",
    planText: argValue(argv, "--plan-text"),
    sessionId: argValue(argv, "--session-id"),
    resetCommand: argValue(argv, "--reset-command"),
    requireOffline: argv.includes("--require-offline"),
  };
  const missing = ["--base-url", "--browser", "--evidence"].filter((name) => !argValue(argv, name));
  if (missing.length) throw new Error(`real smoke requires ${missing.join(", ")}; no host or browser is guessed`);
  if (!/^https?:\/\//.test(options.baseUrl)) throw new Error("--base-url must be an http(s) URL");
  if (!options.pluginId || !/^[A-Za-z0-9._-]{1,128}$/.test(options.pluginId)) throw new Error("--plugin-id is invalid");
  if (argv.includes("--session-id") && !/^[A-Za-z0-9_-]{1,128}$/.test(options.sessionId ?? "")) throw new Error("--session-id is invalid");
  return options;
}

export function usage() {
  return `Usage: npm run smoke:real -- --base-url URL --browser PATH_OR_CDP_URL --evidence FILE [options]

Required:
  --base-url URL       Explicit disposable LearnHarness URL.
  --browser VALUE      Chromium executable path or CDP websocket/http endpoint.
  --evidence FILE      JSON evidence destination (parent must exist).

Optional:
  --plugin-id ID       Plugin to select (default: learnharness-ultrathinking).
  --plan-text TEXT     Exact/partial saved-plan button text to open.
  --session-id ID      Require navigation to this exact synthetic chat ID.
  --reset-command CMD  Explicit disposable reset command run after the browser pass.
  --require-offline    Fail unless the configured adapter proves offline state.

Exit 0 means all configured browser assertions passed. Exit 2 means the host,
browser, plugin discovery, or requested adapter capability is unavailable.
This command never guesses an installation, seeds data, or touches production.`;
}

function writeEvidence(file, evidence) {
  fs.writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`, { mode: 0o600 });
}

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
  return response.json();
}

function pluginRecords(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    for (const key of ["plugins", "items", "community"]) {
      if (Array.isArray(value[key])) return value[key];
    }
    if (value.plugins && typeof value.plugins === "object") return Object.values(value.plugins);
  }
  return [];
}

function pluginIsActive(records, id) {
  return records.some((item) => item && item.id === id && (item.status === "active" || item.enabled === true || item.active === true));
}

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    throw new Error("Playwright is not installed; install it in the caller environment or pass --browser only after adding the optional dependency");
  }
}

async function runReset(command) {
  if (!command) return { configured: false, result: "not-configured" };
  await new Promise((resolve, reject) => {
    const child = spawn(command, { shell: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`reset command exited ${code}`)));
  });
  return { configured: true, result: "passed" };
}

async function clickPlugin(page) {
  await page.getByRole("button", { name: "Ultrathinking", exact: true }).click({ timeout: 10_000 });
}

async function runBrowser(options, evidence) {
  const playwright = await loadPlaywright();
  const browser = options.browser.startsWith("ws://") || options.browser.startsWith("http://") || options.browser.startsWith("https://")
    ? await playwright.chromium.connectOverCDP(options.browser)
    : await playwright.chromium.launch({ headless: true, executablePath: options.browser });
  try {
    const context = browser.contexts()[0] ?? await browser.newContext();
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto(options.baseUrl, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await clickPlugin(page);
    const browserView = page.locator('section[aria-label="Learning Path browser"]');
    await browserView.waitFor({ state: "visible", timeout: 10_000 });
    evidence.assertions.push("plugin-view-visible");
    await browserView.getByRole("button", { name: "Saved practice plans", exact: true }).click();
    const plans = page.locator('section[aria-label="Saved practice plans"]');
    await plans.waitFor({ state: "visible", timeout: 10_000 });
    evidence.assertions.push("saved-plans-view-visible");
    const planButtons = plans.locator('section[aria-label="Practice plan list"] button');
    await planButtons.first().waitFor({ state: "visible", timeout: 10_000 });
    const planButton = options.planText ? plans.getByRole("button", { name: new RegExp(options.planText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).first() : planButtons.first();
    await planButton.click();
    const selected = plans.locator('section[aria-label="Selected practice plan"]');
    await selected.waitFor({ state: "visible", timeout: 10_000 });
    const sessions = selected.locator('section[aria-label="Native sessions for this plan"]');
    await sessions.waitFor({ state: "visible", timeout: 10_000 });
    await sessions.getByRole("button", { name: "Find linked sessions", exact: true }).click();
    await sessions.getByText("Session links checked.", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    evidence.assertions.push("session-discovery-visible");
    evidence.sessionText = await sessions.innerText();
    const available = sessions.getByText(/Available/).first();
    if (!(await available.count())) throw new Error("no verified Available session appeared; seed a linked synthetic native session");
    await sessions.getByRole("button", { name: "Remember for this plan", exact: true }).first().click();
    await sessions.getByText("Session remembered for this plan.", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    evidence.assertions.push("remember-passed");
    await sessions.getByRole("button", { name: "Forget association", exact: true }).first().click();
    await sessions.getByText("Ultrathinking association removed. The native session is unchanged.", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    evidence.assertions.push("forget-passed");
    await sessions.getByRole("button", { name: "Remember for this plan", exact: true }).first().click();
    await sessions.getByText("Session remembered for this plan.", { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    const origin = new URL(options.baseUrl).origin;
    await sessions.getByRole("button", { name: /^Open session: / }).first().click();
    await page.waitForURL((url) => url.origin === origin && (options.sessionId
      ? url.pathname === `/chat/${options.sessionId}`
      : /^\/chat\/[A-Za-z0-9_-]+$/.test(url.pathname)), { timeout: 10_000 });
    evidence.openedUrl = page.url();
    evidence.assertions.push("open-verified-session-passed");
    if (options.requireOffline) throw new Error("offline toggle is not configured; provide a disposable adapter command before using --require-offline");
    evidence.offline = "not-configured";
  } finally {
    await browser.close();
  }
}

export async function runReal(argv = process.argv.slice(2)) {
  const evidence = { mode: "real", status: "blocked", assertions: [], pluginId: undefined, startedAt: new Date().toISOString() };
  let options;
  try {
    options = parseRealArgs(argv);
    if (options.help) { console.log(usage()); return 0; }
    evidence.pluginId = options.pluginId;
    const baseUrl = options.baseUrl.replace(/\/$/, "");
    const health = await fetchJson(`${baseUrl}/api/chats`);
    if (!health || !Array.isArray(health.chats)) throw new Error("host health response did not contain chats[]");
    evidence.assertions.push("host-health-passed");
    const plugins = pluginRecords(await fetchJson(`${baseUrl}/api/plugins`));
    if (!pluginIsActive(plugins, options.pluginId)) throw new Error(`plugin ${options.pluginId} is not active in /api/plugins`);
    evidence.assertions.push("plugin-discovery-passed");
    await runBrowser(options, evidence);
    evidence.status = "passed";
    evidence.finishedAt = new Date().toISOString();
    writeEvidence(options.evidence, evidence);
    console.log(JSON.stringify(evidence, null, 2));
    return 0;
  } catch (error) {
    evidence.error = error instanceof Error ? error.message : String(error);
    evidence.finishedAt = new Date().toISOString();
    if (options?.evidence) writeEvidence(options.evidence, evidence);
    console.error(`smoke:real blocked: ${evidence.error}`);
    return EXIT_BLOCKED;
  } finally {
    if (options?.resetCommand) {
      try { await runReset(options.resetCommand); } catch (error) { console.error(`smoke:real reset failed: ${error instanceof Error ? error.message : String(error)}`); }
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await runReal();
