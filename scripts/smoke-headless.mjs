#!/usr/bin/env node
// Starts the built headless server (packages/desktop/dist-electron/headless.cjs) in a temporary folder, turns stations on, checks /healthz,
// stops it with a signal and checks it shut down cleanly. Works on Windows, macOS and Linux. Run `npm run build:main -w @tillbase/desktop` first.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "packages", "desktop", "dist-electron", "headless.cjs");
if (!existsSync(script)) { console.error("Build first: npm run build:main -w @tillbase/desktop"); process.exit(1); }
const dir = mkdtempSync(join(tmpdir(), "tb-smoke-headless-"));
const run = (...a) => spawnSync(process.execPath, [script, ...a, "--data-dir", dir], { encoding: "utf8", env: { ...process.env, TILLBASE_OWNER_PIN: "1234" } });
const fail = (m) => { console.error(`FAIL: ${m}`); process.exitCode = 1; };
const port = 18000 + Math.floor(Math.random() * 1000);
try {
  let r = run("owner", "create", "--name", "Owner A"); if (r.status !== 0) fail(`owner create: ${r.stderr}`);
  r = run("stations", "on", "--port", String(port), "--local"); if (r.status !== 0) fail(`stations on: ${r.stderr}`);
  const child = spawn(process.execPath, [script, "run", "--data-dir", dir], { stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; child.stdout.on("data", (d) => (log += d)); child.stderr.on("data", (d) => (log += d));
  let ok = false;
  for (let i = 0; i < 80 && !ok; i++) {
    await new Promise((s) => setTimeout(s, 250));
    try { ok = (await (await fetch(`http://127.0.0.1:${port}/healthz`)).text()) === "ok"; } catch { /* not up yet */ }
  }
  if (!ok) fail(`no /healthz answer. Log:\n${log}`);
  const second = spawnSync(process.execPath, [script, "run", "--data-dir", dir], { encoding: "utf8" });
  if (second.status !== 3) fail(`a second server should exit with 3, got ${second.status}`);
  const exited = new Promise((res) => child.once("exit", (code) => res(code)));
  child.kill(process.platform === "win32" ? "SIGTERM" : "SIGINT");
  const code = await Promise.race([exited, new Promise((s) => setTimeout(() => s("timeout"), 15000))]);
  if (process.platform !== "win32" && code !== 0) fail(`clean stop expected exit 0, got ${code}\n${log}`);
  if (process.platform !== "win32" && !/stopped/.test(log)) fail(`no "stopped" line in the log:\n${log}`);
  if (!process.exitCode) console.log("headless smoke OK");
} finally { rmSync(dir, { recursive: true, force: true }); }
