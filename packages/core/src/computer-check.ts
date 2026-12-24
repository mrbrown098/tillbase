import { accessSync, constants, mkdirSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * "Check this computer": things about the machine that decide whether the shop's data is safe, said in plain words.
 * Read-only apart from one small test file it writes and removes in the data folder.
 *
 * The one that matters most: the database must not live in a folder that a cloud service syncs (OneDrive, Dropbox, iCloud Drive,
 * Google Drive, Box, Nextcloud) or on a network share. Those copy a half-written file or lock it, and the shop's data is damaged.
 */

export interface ComputerFinding {
  severity: "problem" | "warning" | "ok";
  code: string;
  message: string;
}
export interface ComputerCheck {
  ok: boolean;
  platform: string;
  findings: ComputerFinding[];
  summary: string;
}

const SYNCED = [
  ["OneDrive", /(^|[\\/])OneDrive( - [^\\/]+)?([\\/]|$)/i],
  ["Dropbox", /(^|[\\/])Dropbox( \([^)]*\))?([\\/]|$)/i],
  ["iCloud Drive", /(Mobile Documents|iCloud ?Drive|CloudDocs)/i],
  ["Google Drive", /(^|[\\/])(Google ?Drive|My Drive|GoogleDrive-[^\\/]+)([\\/]|$)/i],
  ["Box", /(^|[\\/])Box( Sync)?([\\/]|$)/i],
  ["Nextcloud", /(^|[\\/])(Nextcloud|ownCloud)([\\/]|$)/i],
  ["Sync.com", /(^|[\\/])Sync([\\/]|$)/],
] as const;

/** What is wrong with a folder as a home for the database, judged from its path alone (so it can be tested on any system). */
export function pathProblems(path: string, platform: string = process.platform): ComputerFinding[] {
  const out: ComputerFinding[] = [];
  for (const [name, re] of SYNCED) {
    if (re.test(path)) { out.push({ severity: "problem", code: "synced_folder", message: `The shop's data is in a folder that ${name} copies to the internet. That can damage the data. Move it to a normal folder such as C:\\TillbaseData (Windows) or a folder outside ${name}, and keep backups in a separate place.` }); break; }
  }
  if (platform === "win32") {
    if (/^\\\\/.test(path) && !/^\\\\[?.]\\/.test(path)) out.push({ severity: "problem", code: "network_share", message: "The shop's data is on a network share. A database file must be on this computer's own disk." });
    if (path.length > 200) out.push({ severity: "warning", code: "long_path", message: "The data folder's path is very long. Windows can refuse long paths; use a shorter folder." });
  } else if (platform === "darwin") {
    if (/^\/Volumes\/(?!Macintosh HD)/.test(path)) out.push({ severity: "warning", code: "external_volume", message: "The shop's data is on another disk or a network volume. Keep it on this Mac's own disk, and make sure that disk is always connected." });
  } else if (/^\/(mnt|media|run\/media)\//.test(path)) {
    out.push({ severity: "warning", code: "external_volume", message: "The shop's data is on a mounted disk or share. Keep it on this computer's own disk, and make sure that disk is always connected." });
  }
  return out;
}

const MIN_FREE_BYTES = 500 * 1024 * 1024;

export function checkComputer(opts: { dataDir: string; platform?: string; now?: () => number }): ComputerCheck {
  const platform = opts.platform ?? process.platform;
  const findings: ComputerFinding[] = [...pathProblems(opts.dataDir, platform)];
  const dir = opts.dataDir;
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.R_OK | constants.W_OK);
    const probe = join(dir, `.tillbase-check-${process.pid}-${(opts.now ?? Date.now)()}`);
    writeFileSync(probe, "x");
    rmSync(probe, { force: true });
    findings.push({ severity: "ok", code: "writable", message: "Tillbase can save to its data folder." });
  } catch {
    findings.push({ severity: "problem", code: "not_writable", message: "Tillbase cannot save to its data folder. Check that the disk is not full, not read-only and not locked by another program." });
  }
  try {
    const s = statfsSync(dirname(dir) === dir ? dir : existsParent(dir));
    const free = Number(s.bavail) * Number(s.bsize);
    if (free < MIN_FREE_BYTES) findings.push({ severity: "problem", code: "disk_nearly_full", message: `Only ${Math.max(0, Math.floor(free / 1024 / 1024))} MB is free on this disk. Free some space; a full disk stops sales from being saved.` });
    else findings.push({ severity: "ok", code: "disk_space", message: "There is enough free space on the disk." });
  } catch {
    findings.push({ severity: "warning", code: "disk_unknown", message: "Could not see how much space is free on this disk." });
  }
  const problems = findings.filter((f) => f.severity === "problem").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  const summary = problems > 0 ? `Found ${problems} problem${problems === 1 ? "" : "s"} with this computer. Fix ${problems === 1 ? "it" : "them"} before relying on Tillbase.`
    : warnings > 0 ? `This computer is fine for Tillbase. ${warnings} thing${warnings === 1 ? "" : "s"} to look at.`
    : "This computer is fine for Tillbase.";
  return { ok: problems === 0, platform, findings, summary };
}

function existsParent(p: string): string {
  let cur = p;
  for (let i = 0; i < 64; i++) {
    try { accessSync(cur); return cur; } catch { const up = dirname(cur); if (up === cur) return cur; cur = up; }
  }
  return cur;
}
