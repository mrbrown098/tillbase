import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { runCli } from "./server-cli.js";
import { DB_FILE, defaultDataDir } from "./server-paths.js";

/**
 * Entry point of the window-less server. Start it with `node headless.cjs` (a server with Node installed) or with the packaged app's own
 * runtime: `ELECTRON_RUN_AS_NODE=1 <Tillbase program> <path to headless.cjs>`. Wires logging to a rotating file, and Ctrl+C / service stop to a clean shutdown.
 */
declare const __TILLBASE_VERSION__: string | undefined;
const argv = process.argv.slice(2);
const dataFlag = argv.findIndex((a) => a === "--data-dir");
const dataDir = (dataFlag >= 0 ? argv[dataFlag + 1] : argv.find((a) => a.startsWith("--data-dir="))?.slice(11)) || defaultDataDir(process.platform, process.env, homedir());
const logFile = join(dataDir, "logs", "server.log");
const MAX_LOG = 1_000_000;

function writeLog(line: string): void {
  console.log(line);
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    try { if (statSync(logFile).size > MAX_LOG) { rmSync(`${logFile}.2`, { force: true }); try { renameSync(`${logFile}.1`, `${logFile}.2`); } catch { /* none yet */ } renameSync(logFile, `${logFile}.1`); } } catch { /* no log yet */ }
    appendFileSync(logFile, `${line}\n`);
  } catch { /* the console line above is still there */ }
}

void runCli({
  argv, env: process.env, platform: process.platform, home: homedir(),
  appVersion: (typeof __TILLBASE_VERSION__ === "string" ? __TILLBASE_VERSION__ : process.env.npm_package_version) ?? "0.0.0",
  self: { command: process.execPath, script: process.argv[1] ?? "headless.cjs", electron: Boolean((process.versions as Record<string, string>).electron) },
  out: (l) => (argv[0] === undefined || argv[0] === "run" ? writeLog(l) : console.log(l)),
  err: (l) => console.error(l),
  readLine: () => new Promise((ok) => { const rl = createInterface({ input: process.stdin }); rl.once("line", (l) => { rl.close(); ok(l); }); rl.once("close", () => ok("")); }),
  uid: typeof process.getuid === "function" ? process.getuid() : undefined,
  portalDir: process.env.TILLBASE_PORTAL_DIR || join(dirname(process.argv[1] ?? "."), "..", "..", "portal", "dist"),
  onRunning: (server) => {
    const stop = (sig: string) => { writeLog(`Received ${sig}, stopping.`); void server.stop().then(() => process.exit(0)); };
    process.on("SIGINT", () => stop("SIGINT"));
    process.on("SIGTERM", () => stop("SIGTERM"));
    process.on("SIGBREAK", () => stop("SIGBREAK"));
    process.on("uncaughtException", (e) => { writeLog(`Unexpected error: ${e.message}`); void server.stop().then(() => process.exit(1)); });
  },
}).then((code) => { if (argv[0] !== undefined && argv[0] !== "run" || code !== 0) process.exit(code); });

export { DB_FILE };
