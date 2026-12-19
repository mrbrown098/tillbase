import Database from "better-sqlite3";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { copyBackupToFolder, preUpdateNamePattern, readBackupConfig } from "./backup.js";
import { migrations } from "./migrations.js";

/**
 * A safety copy of the shop's data, made automatically before an update changes it.
 *
 * Tillbase has no auto-updater: the owner installs the newer version over the old one, and the first time the new
 * version opens the data it upgrades it. That upgrade is the one step that cannot simply be repeated, so the copy is made
 * at start-up BEFORE the data is opened for upgrading:
 *
 *   const r = await prepareForUpdate({ dbPath, appVersion });   // before openDatabase()
 *   const db = openDatabase(dbPath);
 *   markVersion(dbPath, appVersion);                            // after the new version opened it
 *
 * A copy is made when the data would be upgraded (it is older than this version's), or when this version is not the
 * one that last opened the data. Nothing is done for a first start, or when nothing changes. The copy is checked before it
 * counts, lives in the backups folder (and the second place, if there is one), and shows in the backup list so it can be
 * restored with the usual Restore button. The newest three are kept.
 */
export type PreUpdateResult =
  | { status: "not-needed" }
  | { status: "made"; file: string; name: string; from: string; to: string; reused: boolean }
  /** `reason` is plain words for the owner. The live data has not been touched. */
  | { status: "failed"; reason: string };

export interface PrepareForUpdateOptions {
  dbPath: string;
  /** The version of the app that is starting, for example "0.7.0". */
  appVersion: string;
  /** How many before-update copies to keep. Default 3. */
  keep?: number;
  now?: () => Date;
}

const MARKER = "last-version.json";
const markerPath = (dbPath: string) => join(dirname(dbPath), MARKER);
const safe = (v: string) => (String(v).replace(/[^A-Za-z0-9.]/g, "").slice(0, 18) || "unknown");
const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** The version of the app that last opened this data, or null (never recorded). */
export function lastRunVersion(dbPath: string): string | null {
  try {
    const v = (JSON.parse(readFileSync(markerPath(dbPath), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && v ? v : null;
  } catch {
    return null;
  }
}

/** Record that this version has opened the data. Call it after the data opened successfully. Never throws. */
export function markVersion(dbPath: string, appVersion: string): void {
  if (dbPath === ":memory:") return;
  try {
    const file = markerPath(dbPath);
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: appVersion }), "utf8");
    renameSync(tmp, file);
  } catch {
    // The only cost of a missed note is one more copy next time.
  }
}

export async function prepareForUpdate(opts: PrepareForUpdateOptions): Promise<PreUpdateResult> {
  const { dbPath } = opts;
  if (dbPath === ":memory:" || !existsSync(dbPath)) return { status: "not-needed" };
  const latest = migrations[migrations.length - 1]?.version ?? 0;
  const last = lastRunVersion(dbPath);
  const to = safe(opts.appVersion);
  let raw: InstanceType<typeof Database> | undefined;
  try {
    // Opened as it is: no upgrade, no change.
    raw = new Database(dbPath, { fileMustExist: true });
    const schema = raw.pragma("user_version", { simple: true }) as number;
    const upgrade = schema < latest;
    const newVersion = last !== null && last !== opts.appVersion;
    if (schema === 0 || (!upgrade && !newVersion)) return { status: "not-needed" };

    const from = last ? safe(last) : `data${schema}`;
    const dir = join(dirname(dbPath), "backups");
    mkdirSync(dir, { recursive: true });
    const prefix = `tillbase-before-update-${from}_to_${to}-`;
    // The same step already has a good copy (an earlier start that did not get as far as noting the version): keep that one, it is older.
    const existing = readdirSync(dir).filter((f) => f.startsWith(prefix) && preUpdateNamePattern.test(f)).sort().reverse()[0];
    if (existing && statSync(join(dir, existing)).size > 0) {
      return { status: "made", file: join(dir, existing), name: existing, from, to, reused: true };
    }
    const name = `${prefix}${stamp((opts.now ?? (() => new Date()))())}.sqlite`;
    const file = join(dir, name);
    const tmp = `${file}.partial`;
    rmSync(tmp, { force: true });
    await raw.backup(tmp);
    check(tmp, schema);
    renameSync(tmp, file);
    raw.close();
    raw = undefined;
    prune(dir, Math.max(1, opts.keep ?? 3));
    try {
      const { secondFolder } = readBackupConfig(dirname(dbPath));
      if (secondFolder) await copyBackupToFolder(file, secondFolder);
    } catch {
      // The second place is a bonus; the copy on this computer is made.
    }
    return { status: "made", file, name, from, to, reused: false };
  } catch (e) {
    return { status: "failed", reason: explain(e) };
  } finally {
    try {
      raw?.close();
    } catch {
      // Already closed.
    }
  }
}

/** The copy must open, pass SQLite's own check and be at the version it was copied from, or it does not count. */
function check(file: string, schema: number): void {
  const copy = new Database(file, { fileMustExist: true });
  try {
    const ok = copy.pragma("integrity_check") as { integrity_check: string }[];
    if (ok.length !== 1 || ok[0]?.integrity_check !== "ok") throw new Error("The copy did not pass the check");
    if ((copy.pragma("user_version", { simple: true }) as number) !== schema) throw new Error("The copy is not the same version as the data");
  } finally {
    copy.close();
  }
}

function prune(dir: string, keep: number): void {
  const old = readdirSync(dir)
    .filter((f) => preUpdateNamePattern.test(f))
    .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t || b.f.localeCompare(a.f))
    .slice(keep);
  for (const { f } of old) rmSync(join(dir, f), { force: true });
}

function explain(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOSPC") return "This computer has no free space left for the copy. Free some space (for example, empty the Recycle Bin or delete old downloads) and start Tillbase again.";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "Tillbase is not allowed to write in its backup folder.";
  if (code === "ENOTDIR" || code === "EEXIST") return "Tillbase's backup folder is not usable (a file is where the folder should be).";
  return "Something went wrong while copying the data.";
}
