// Makes sure Electron's program file is on disk after `npm install` / `npm ci`.
//
// Why: up to Electron 41 the electron package downloaded its program in a postinstall step. From Electron 42 it
// does not; it ships an `install-electron` command to run when you want the download. Without this script a plain
// `npm ci` would leave the app unable to start. Runs as the root package's postinstall.
//
// It never fails the install: when the download cannot happen (offline, blocked), it says so, and
// `node scripts/check-electron-installed.mjs` is the step that turns that into an error.
// Set ELECTRON_SKIP_BINARY_DOWNLOAD=1 to skip it on purpose (Electron's own switch, honoured here).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(import.meta.url), "..", "..");
let dir;
try {
  dir = dirname(createRequire(join(root, "packages", "desktop", "package.json")).resolve("electron/package.json"));
} catch {
  process.exit(0); // the desktop package is not installed (for example a docs-only checkout)
}
if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) process.exit(0);
if (existsSync(join(dir, "dist")) && existsSync(join(dir, "path.txt"))) process.exit(0);

const installer = join(dir, "install.js");
if (!existsSync(installer)) process.exit(0);
console.log("Downloading the Electron program file...");
const r = spawnSync(process.execPath, [installer], { cwd: dir, stdio: "inherit" });
if (r.status !== 0) console.warn("Could not download Electron now. Run `node scripts/ensure-electron.mjs` again when you are online.");
process.exit(0);
