import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

/** The name the desktop app uses for its data folder, so a shop that moves to the headless server keeps its data. */
export const APP_DIR_NAME = "Tillbase";
export const DB_FILE = "tillbase.sqlite";

/**
 * Where the data lives when nothing says otherwise: the same folder the desktop app uses (`userData`).
 * `TILLBASE_DATA_DIR` or `--data-dir` wins. Pure, so it is tested for all three systems on any system.
 */
export function defaultDataDir(platform: string, env: Record<string, string | undefined>, home: string): string {
  if (env.TILLBASE_DATA_DIR) return env.TILLBASE_DATA_DIR;
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), APP_DIR_NAME);
  if (platform === "darwin") return join(home, "Library", "Application Support", APP_DIR_NAME);
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), APP_DIR_NAME);
}

export const isAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

export type Lock = { held: true; release: () => void } | { held: false; pid: number };

/**
 * One server per data folder. The lock is a file made with "fail if it exists" and holds the process id. A file left behind by a crashed
 * server (its process is gone) is taken over. Two servers on one database would both be writers, which the design forbids.
 */
export function acquireLock(dir: string, pid: number = process.pid, alive: (pid: number) => boolean = isAlive): Lock {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "server.lock");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(pid));
      closeSync(fd);
      return { held: true, release: () => { try { if (readFileSync(file, "utf8").trim() === String(pid)) rmSync(file, { force: true }); } catch { /* already gone */ } } };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const other = Number.parseInt(readLock(file), 10);
      if (Number.isInteger(other) && other > 0 && other !== pid && alive(other)) return { held: false, pid: other };
      rmSync(file, { force: true }); // stale: the server that made it is gone
    }
  }
  throw new Error("Could not take the server lock. Remove server.lock from the data folder if no server is running");
}

export function readLock(file: string): string {
  try { return readFileSync(file, "utf8"); } catch { return ""; }
}

/** The running server's process id, or null if none is running. */
export function runningServer(dir: string, alive: (pid: number) => boolean = isAlive): number | null {
  const pid = Number.parseInt(readLock(join(dir, "server.lock")), 10);
  return Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : null;
}
