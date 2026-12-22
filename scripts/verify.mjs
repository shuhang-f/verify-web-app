#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { uptime } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

const ROOT = process.cwd();
const CONFIG = join(ROOT, "verify.config.json");
const RUN = join(ROOT, ".verify", "run");
const EVIDENCE = join(ROOT, ".verify", "evidence");
const STATE = join(RUN, "state.json");
const CDP_PORT = 9333;
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;
const WINDOWS = process.platform === "win32";

class UsageError extends Error {}

function fail(message) {
  throw new UsageError(message);
}

function readConfig() {
  if (!existsSync(CONFIG)) {
    fail(`No verify.config.json in ${ROOT}. Run this from the project root.`);
  }
  const config = JSON.parse(readFileSync(CONFIG, "utf8"));
  if (!config.baseUrl || !config.services?.length) {
    fail("verify.config.json needs a baseUrl and at least one service.");
  }
  return config;
}

// npm, npx, pnpm and yarn are .cmd files on Windows, which spawn cannot start directly.
function platformCommand([command, ...args]) {
  return WINDOWS && /^(npm|npx|pnpm|yarn)$/.test(command)
    ? ["cmd.exe", ["/d", "/c", command, ...args]]
    : [command, args];
}

function parseFlags(args) {
  const flags = { _: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      flags._.push(arg);
      continue;
    }
    const key = arg.slice(2);
    const next = args[index + 1];
    if (next === undefined || next.startsWith("--")) flags[key] = true;
    else {
      flags[key] = next;
      index += 1;
    }
  }
  return flags;
}

function readState() {
  return existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : null;
}

function writeState(state) {
  mkdirSync(RUN, { recursive: true });
  writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`);
}

function runSync(command, args, cwd, label) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.status !== 0) {
    fail(`${label} failed (exit ${result.status ?? result.signal}).`);
  }
}

function capture(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function gitRevision(dir) {
  const head = capture("git", ["rev-parse", "--short", "HEAD"], dir);
  const dirty = capture("git", ["status", "--porcelain"], dir);
  return head ? `${head}${dirty ? " (uncommitted changes)" : ""}` : "unknown";
}

function listenerPid(port) {
  if (WINDOWS) {
    const output = capture("netstat", ["-ano", "-p", "tcp"]) ?? "";
    for (const line of output.split(/\r?\n/)) {
      const columns = line.trim().split(/\s+/);
      if (
        columns[0] === "TCP" &&
        columns[3] === "LISTENING" &&
        columns[1].endsWith(`:${port}`)
      ) {
        return Number(columns[4]);
      }
    }
    return null;
  }
  const output = capture("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
  return output ? Number(output.split("\n")[0]) : null;
}

function parentMap() {
  const parents = new Map();
  if (WINDOWS) {
    const json = capture("powershell.exe", [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress",
    ]);
    for (const row of JSON.parse(json ?? "[]")) {
      parents.set(row.ProcessId, row.ParentProcessId);
    }
  } else {
    const output = capture("ps", ["-A", "-o", "pid=,ppid="]) ?? "";
    for (const line of output.split("\n")) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      if (pid) parents.set(pid, ppid);
    }
  }
  return parents;
}

function descendsFrom(pid, ancestor, parents) {
  for (let current = pid, hops = 0; current && hops < 32; hops += 1) {
    if (current === ancestor) return true;
    current = parents.get(current);
  }
  return false;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killTree(pid) {
  if (!pid || !alive(pid)) return;
  if (WINDOWS) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
    }
  }
}

function startProcess(name, command, args, cwd, env) {
  mkdirSync(join(RUN, "logs"), { recursive: true });
  const log = join(RUN, "logs", `${name}.log`);
  const output = openSync(log, "a");
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", output, output],
  });
  child.on("error", () => {});
  if (!child.pid) fail(`Could not start ${name}: "${command}" was not found.`);
  child.unref();
  return { pid: child.pid, log };
}

async function waitFor(name, check, processInfo, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    if (processInfo && !alive(processInfo.pid)) {
      fail(`${name} exited before it was ready. Read ${processInfo.log}`);
    }
    await new Promise((done) => setTimeout(done, 2000));
  }
  fail(
    `${name} was not ready within ${timeoutMs / 1000}s.${processInfo ? ` Read ${processInfo.log}` : ""}`,
  );
}

async function httpStatus(url, init) {
  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      ...init,
    });
    return response.status;
  } catch {
    return null;
  }
}

function browserExecutable() {
  const candidates = [
    process.env.VERIFY_BROWSER,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/microsoft-edge",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) {
    fail("No Edge or Chrome found. Set VERIFY_BROWSER to a Chromium executable.");
  }
  return found;
}

function requireState() {
  const state = readState();
  if (!state) fail("No run recorded. Run `up` first.");
  return state;
}

async function up() {
  if (readState()) {
    fail("A verification run is already recorded. Run `doctor`, or `down` first.");
  }
  const config = readConfig();
  for (const { name, port } of config.services) {
    const owner = listenerPid(port);
    if (owner) {
      fail(
        `Port ${port} (${name}) is already served by PID ${owner}. Never drive or stop an instance this run did not start; ask the user first.`,
      );
    }
  }
  const state = {
    startedAt: new Date().toISOString(),
    revision: gitRevision(ROOT),
    processes: {},
  };
  writeState(state);

  for (const step of config.setup ?? []) {
    const [command, args] = platformCommand(step);
    runSync(command, args, ROOT, `Setup step "${step.join(" ")}"`);
  }
  for (const service of config.services) {
    const [command, args] = platformCommand(service.command);
    const cwd = resolve(ROOT, service.cwd ?? ".");
    state.processes[service.name] = startProcess(service.name, command, args, cwd, process.env);
    writeState(state);
  }
  for (const service of config.services) {
    await waitFor(
      service.name,
      async () => (await httpStatus(service.health)) === 200,
      state.processes[service.name],
      (service.timeoutSeconds ?? 240) * 1000,
    );
    console.log(`${service.name} ready at ${service.health}`);
  }
  console.log(`Logs: ${join(RUN, "logs")}`);
}

async function doctor() {
  const state = requireState();
  const config = readConfig();
  let problems = 0;
  const report = (ok, line) => {
    console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
    if (!ok) problems += 1;
  };
  const parents = parentMap();
  for (const { name, port, health } of config.services) {
    const info = state.processes[name];
    report(Boolean(info) && alive(info.pid), `${name} process ${info?.pid ?? "not started"}`);
    const owner = listenerPid(port);
    const ours = Boolean(owner && info) && descendsFrom(owner, info.pid, parents);
    report(ours, `port ${port} served by ${owner ?? "nothing"}${ours ? " (this run)" : " (not this run)"}`);
    report((await httpStatus(health)) === 200, `${health} returns 200`);
  }
  if (state.processes.browser) {
    report((await httpStatus(`${CDP_URL}/json/version`)) === 200, `browser at ${CDP_URL}`);
  }
  const now = gitRevision(ROOT);
  console.log(`info revision ${now}${now === state.revision ? "" : ` (was ${state.revision} at up)`}`);
  console.log(problems ? `${problems} problem(s)` : "Instance is healthy.");
  if (problems) process.exitCode = 1;
}

async function startBrowser(state, flags) {
  if (state.processes.browser && alive(state.processes.browser.pid)) {
    console.log(`Browser already running (PID ${state.processes.browser.pid}).`);
    return;
  }
  if (listenerPid(CDP_PORT)) fail(`Port ${CDP_PORT} is in use by another process.`);
  const args = [
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${join(RUN, "browser-profile")}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,900",
    ...(flags.headed ? [] : ["--headless=new"]),
    "about:blank",
  ];
  state.processes.browser = startProcess("browser", browserExecutable(), args, ROOT, process.env);
  writeState(state);
  await waitFor(
    "Browser",
    async () => (await httpStatus(`${CDP_URL}/json/version`)) === 200,
    state.processes.browser,
    30_000,
  );
  console.log(`Browser ready (DevTools ${CDP_URL}).`);
}

function loadPlaywright() {
  try {
    return createRequire(join(ROOT, "package.json"))("playwright-core");
  } catch {
    fail("playwright-core is not installed. Run `npm install --save-dev playwright-core`.");
  }
}

async function withPage(action) {
  const { chromium } = loadPlaywright();
  let browser;
  try {
    browser = await chromium.connectOverCDP(CDP_URL);
  } catch {
    fail("No verification browser is running. Run `browser start` first.");
  }
  try {
    const context = browser.contexts()[0];
    const page = context.pages().find((candidate) => !candidate.url().startsWith("devtools:"))
      ?? (await context.newPage());
    page.setDefaultTimeout(15_000);
    return await action(page);
  } finally {
    await browser.close();
  }
}

function locate(page, flags) {
  const exact = Boolean(flags.exact);
  let locator;
  if (flags.role) {
    locator = page.getByRole(flags.role, flags.name ? { name: flags.name, exact } : {});
  } else if (flags.label) locator = page.getByLabel(flags.label, { exact });
  else if (flags.placeholder) locator = page.getByPlaceholder(flags.placeholder, { exact });
  else if (flags.testid) locator = page.getByTestId(flags.testid);
  else if (flags.text) locator = page.getByText(flags.text, { exact });
  else if (flags.css) locator = page.locator(flags.css);
  else fail("Locate with --role [--name], --label, --placeholder, --testid, --text or --css.");
  return flags.nth === undefined ? locator : locator.nth(Number(flags.nth));
}

function evidencePath(path) {
  if (typeof path !== "string") fail("Pass --path <file under the evidence folder>.");
  const target = isAbsolute(path) ? path : join(EVIDENCE, path);
  mkdirSync(dirname(target), { recursive: true });
  return target;
}

async function browserCommand(action, flags) {
  const state = requireState();
  const timeout = flags.timeout ? Number(flags.timeout) : undefined;
  switch (action) {
    case "start":
      return startBrowser(state, flags);
    case "stop":
      killTree(state.processes.browser?.pid);
      delete state.processes.browser;
      writeState(state);
      return console.log("Browser stopped.");
    case "goto":
      return withPage(async (page) => {
        const target = flags._[0] ?? "/";
        if (/^[a-z]:[\\/]/i.test(target)) {
          fail("Git Bash turned the path into a Windows folder. Leave out the leading slash, or pass no path for the home page.");
        }
        await page.goto(new URL(target, readConfig().baseUrl).href, { timeout: timeout ?? 120_000 });
        console.log(page.url());
      });
    case "url":
      return withPage(async (page) => console.log(page.url()));
    case "click":
      return withPage(async (page) => {
        const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
        await page.mouse.move(width - 4, height / 2);
        await page.waitForTimeout(400);
        await locate(page, flags).click({ timeout });
      });
    case "fill":
      return withPage(async (page) => {
        const value = flags["value-file"]
          ? readFileSync(flags["value-file"], "utf8").trim()
          : flags.value;
        if (typeof value !== "string") fail("Pass --value <text> or --value-file <path>.");
        await locate(page, flags).fill(value, { timeout });
      });
    case "press":
      return withPage(async (page) => {
        if (typeof flags.key !== "string") fail("Pass --key <Key>, for example --key Enter.");
        if (flags.role || flags.placeholder || flags.label || flags.testid || flags.text || flags.css) {
          await locate(page, flags).press(flags.key, { timeout });
        } else {
          await page.keyboard.press(flags.key);
        }
      });
    case "wait":
      return withPage(async (page) => {
        if (typeof flags.url === "string") {
          await page.waitForURL((url) => url.href.includes(flags.url), { timeout });
        } else {
          await locate(page, flags).waitFor({ state: flags.state ?? "visible", timeout });
        }
        console.log("ok");
      });
    case "text":
      return withPage(async (page) => console.log(await locate(page, flags).innerText({ timeout })));
    case "attr":
      return withPage(async (page) => {
        if (typeof flags.attr !== "string") fail("Pass --attr <attribute name>.");
        console.log(await locate(page, flags).getAttribute(flags.attr, { timeout }));
      });
    case "screenshot":
      return withPage(async (page) => {
        const target = evidencePath(flags.path);
        await page.screenshot({ path: target, fullPage: Boolean(flags.full) });
        console.log(target);
      });
    case "snapshot":
      return withPage(async (page) => {
        const snapshot = await page.locator("body").ariaSnapshot({ timeout });
        if (flags.path) {
          const target = evidencePath(flags.path);
          writeFileSync(target, `${page.url()}\n${snapshot}\n`);
          console.log(target);
        } else console.log(snapshot);
      });
    default:
      fail(`Unknown browser action "${action}".`);
  }
}

async function down() {
  const state = readState();
  if (!state) {
    console.log("No run recorded; nothing to stop.");
    return;
  }
  // After a reboot the recorded PIDs may belong to unrelated programs.
  const rebooted = Date.parse(state.startedAt) < Date.now() - uptime() * 1000;
  if (!rebooted) {
    for (const { pid } of Object.values(state.processes).reverse()) killTree(pid);
  }
  for (const step of readConfig().teardown ?? []) {
    const [command, args] = platformCommand(step);
    runSync(command, args, ROOT, `Teardown step "${step.join(" ")}"`);
  }
  rmSync(RUN, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  console.log(`Stopped. Evidence kept in ${EVIDENCE}`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  switch (command) {
    case "up":
      return up();
    case "doctor":
      return doctor();
    case "browser":
      return browserCommand(flags._.shift(), flags);
    case "down":
      return down();
    default:
      console.log("Usage: verify.mjs up | doctor | browser <action> [...] | down");
      process.exitCode = command ? 1 : 0;
  }
}

main().catch((error) => {
  console.error(error instanceof UsageError ? error.message : error);
  process.exitCode = 1;
});
