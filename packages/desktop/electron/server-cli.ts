import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AuditService, BackupManager, StationService, UserService, checkMyData, openDatabase, stationKinds, type StationKind } from "@tillbase/core";
import { DB_FILE, defaultDataDir, runningServer } from "./server-paths.js";
import { ServerAlreadyRunning, startServer, type RunningServer } from "./server-mode.js";
import { SERVICE_LABEL, serviceFiles, type ServicePlatform } from "./service-files.js";

/**
 * The command line of the headless server: `tillbase-server <command>`. Everything a shop needs to set the server up without a window.
 * `runCli` takes its surroundings as arguments so it is tested on any system without touching the real one.
 */
export interface CliEnv {
  argv: string[];
  env: Record<string, string | undefined>;
  platform: string;
  home: string;
  appVersion: string;
  /** What starts this program again: the program and the script, for the service files. */
  self: { command: string; script: string; electron: boolean };
  out: (line: string) => void;
  err: (line: string) => void;
  /** The first line of standard input, for a PIN that must not appear on the command line. */
  readLine: () => Promise<string>;
  uid?: number;
  /** Runs a system command for `service install`. */
  exec?: (cmd: string, args: string[]) => void;
  /** Called when the server is up; the real program wires signals to it. */
  onRunning?: (s: RunningServer) => void;
  now?: () => number;
  portalDir?: string;
}

const HELP = `Tillbase server (no window)

  tillbase-server [run]                      start the server (stays running; Ctrl+C or a service stop shuts it down cleanly)
  tillbase-server status                     where the data is and whether a server is running
  tillbase-server owner create --name NAME   make the first owner. The PIN is read from TILLBASE_OWNER_PIN or the first line of standard input
  tillbase-server stations on [--port N] [--local]   turn stations on (default: reachable on the shop network, port 8788)
  tillbase-server stations off
  tillbase-server stations list
  tillbase-server stations add --name NAME --kind counter|kitchen|bar|office    prints a 9-digit pairing code, valid for 5 minutes
  tillbase-server stations code --name NAME  a new pairing code for a station
  tillbase-server backup                     make a backup now
  tillbase-server check                      check my data
  tillbase-server service print|install|uninstall [--at-boot] [--system] [--apply]   start with the computer (without --apply it only shows what it would do)
  tillbase-server paths                      the folders in use

Options for every command:  --data-dir DIR   (or TILLBASE_DATA_DIR)   default: the same folder the desktop app uses
Exit codes: 0 done, 1 could not do it, 2 wrong use, 3 another server is already running`;

type Flags = Record<string, string | true>;
function parse(args: string[]): { words: string[]; flags: Flags } {
  const words: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      if (v !== undefined) flags[k] = v;
      else if (["lan", "local", "apply", "at-boot", "system", "help"].includes(k)) flags[k] = true;
      else { flags[k] = args[i + 1] ?? ""; i++; }
    } else words.push(a);
  }
  return { words, flags };
}

export async function runCli(c: CliEnv): Promise<number> {
  const { words, flags } = parse(c.argv);
  if (flags.help || words[0] === "help") { c.out(HELP); return 0; }
  const cmd = words[0] ?? "run";
  const dataDir = String(flags["data-dir"] || defaultDataDir(c.platform, c.env, c.home));
  const dbPath = join(dataDir, DB_FILE);
  const now = c.now ?? Date.now;
  const fail = (msg: string, code = 1) => { c.err(msg); return code; };

  /** Opens the database for a short command and always closes it. Safe next to a running server: SQLite locks, and each command writes once. */
  const withDb = async <T,>(fn: (db: ReturnType<typeof openDatabase>) => Promise<T> | T): Promise<T> => {
    mkdirSync(dataDir, { recursive: true });
    const db = openDatabase(dbPath);
    try { return await fn(db); } finally { db.close(); }
  };
  const ownerOf = (db: ReturnType<typeof openDatabase>) => new UserService(db, now).list().find((u) => u.role === "owner");
  const audit = (db: ReturnType<typeof openDatabase>, e: { action: string; entity: string; entityId?: string | null; summary: string; detail?: Record<string, unknown> | null }) =>
    new AuditService(db, () => new Date(now())).record({ ...e, userId: ownerOf(db)?.id ?? null, userName: "Command line" });

  try {
    switch (cmd) {
      case "run": {
        const server = await startServer({ dataDir, appVersion: c.appVersion, log: (l) => c.out(`${new Date(now()).toISOString()} ${l}`), ...(flags["portal-dir"] ? { portalDir: String(flags["portal-dir"]) } : c.portalDir ? { portalDir: c.portalDir } : {}), now });
        c.onRunning?.(server);
        return 0;
      }
      case "status": {
        const pid = runningServer(dataDir);
        c.out(`Data folder: ${dataDir}`);
        c.out(pid ? `A server is running (process ${pid}).` : "No server is running for this folder.");
        return 0;
      }
      case "paths": {
        c.out(`Data folder: ${dataDir}`);
        c.out(`Database:    ${dbPath}`);
        c.out(`Backups:     ${join(dataDir, "backups")}`);
        c.out(`Log file:    ${join(dataDir, "logs", "server.log")}`);
        return 0;
      }
      case "owner": {
        if (words[1] !== "create") return fail("Use: owner create --name NAME", 2);
        const name = String(flags.name ?? "").trim();
        if (!name) return fail("Give the owner's name: --name NAME", 2);
        const pin = (c.env.TILLBASE_OWNER_PIN ?? (await c.readLine())).trim();
        if (!/^\d{4,12}$/.test(pin)) return fail("The PIN must be 4 to 12 digits. Give it in TILLBASE_OWNER_PIN or on standard input, never on the command line.", 2);
        return await withDb((db) => {
          const users = new UserService(db, now);
          if (users.count() > 0) return fail("An owner already exists. Nothing was changed.");
          const u = users.create({ name, pin, role: "owner" });
          audit(db, { action: "user.create", entity: "user", entityId: u.id, summary: `Added ${u.name} as owner`, detail: { name: u.name, role: "owner" } });
          c.out(`Owner "${u.name}" created.`);
          return 0;
        });
      }
      case "stations": {
        const sub = words[1];
        return await withDb((db) => {
          const st = new StationService(db, now);
          if (sub === "on" || sub === "off") {
            const before = st.config();
            const port = flags.port ? Number(flags.port) : before.port;
            if (sub === "on" && (!Number.isInteger(port) || port < 1024 || port > 65535)) return fail("The port must be a number from 1024 to 65535.", 2);
            const after = st.setConfig({ enabled: sub === "on", port, lan: flags.local ? false : sub === "on" ? true : before.lan, tunnelHost: before.tunnelHost });
            audit(db, { action: "station.settings", entity: "station", summary: `Stations: ${after.enabled ? "on" : "off"}, port ${after.port}, ${after.lan ? "other devices on the shop's WiFi may connect" : "this computer only"}`, detail: { before, after } });
            c.out(after.enabled ? `Stations are on, port ${after.port}, ${after.lan ? "reachable from the shop network" : "this computer only"}. A running server picks this up within seconds.` : "Stations are off.");
            return 0;
          }
          if (sub === "list") {
            for (const s of st.list()) c.out(`${s.name}\t${s.kind}\t${s.status}`);
            return 0;
          }
          if (sub === "add" || sub === "code") {
            const owner = ownerOf(db);
            if (!owner) return fail("Make the owner first: owner create --name NAME");
            const name = String(flags.name ?? "").trim();
            if (!name) return fail("Give the station's name: --name NAME", 2);
            let station = st.list().find((s) => s.name.toLowerCase() === name.toLowerCase());
            if (sub === "add") {
              const kind = String(flags.kind ?? "");
              if (!stationKinds.includes(kind as StationKind)) return fail(`The kind must be one of: ${stationKinds.join(", ")}.`, 2);
              if (station) return fail(`A station called "${station.name}" already exists. Use: stations code --name "${station.name}"`);
              station = st.create({ name, kind: kind as StationKind }, owner.id);
              audit(db, { action: "station.add", entity: "station", entityId: station.id, summary: `Added station ${station.name} (${station.kind})`, detail: { kind: station.kind } });
            } else if (!station) return fail(`There is no station called "${name}".`);
            const r = st.createPairing(station.id, owner.id);
            audit(db, { action: "station.code", entity: "station", entityId: station.id, summary: `Made a pairing code for station ${station.name}` });
            c.out(`Station "${station.name}" pairing code: ${r.code}   (valid until ${r.expiresAt}). Enter it on that screen.`);
            return 0;
          }
          return fail("Use: stations on|off|list|add|code", 2);
        });
      }
      case "backup": {
        return await withDb(async (db) => { c.out(`Backup made: ${await new BackupManager(db, { dbPath }).backupNow()}`); return 0; });
      }
      case "check": {
        return await withDb((db) => {
          const r = checkMyData(db, now);
          c.out(r.summary);
          for (const f of r.findings) c.out(`${f.severity === "problem" ? "PROBLEM" : "note"}: ${f.message} (${f.count})`);
          return r.ok ? 0 : 1;
        });
      }
      case "service": {
        const action = words[1];
        if (action !== "print" && action !== "install" && action !== "uninstall") return fail("Use: service print|install|uninstall", 2);
        const platform = (c.platform === "win32" ? "win32" : c.platform === "darwin" ? "darwin" : "linux") as ServicePlatform;
        const spec = serviceFiles({
          platform, command: c.self.command, args: [c.self.script, "run", "--data-dir", dataDir],
          env: c.self.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}, dataDir, logFile: join(dataDir, "logs", "server.log"), home: c.home,
          ...(c.uid !== undefined ? { uid: c.uid } : {}), atBoot: flags["at-boot"] === true, system: flags.system === true,
        });
        const cmds = action === "uninstall" ? spec.uninstall : spec.install;
        if (action !== "uninstall") for (const f of spec.files) c.out(`# ${f.path}\n${typeof f.content === "string" ? f.content : "(binary file, written as UTF-16)"}`);
        for (const line of cmds) c.out(`$ ${line.join(" ")}`);
        for (const n of spec.notes) c.out(`Note: ${n}`);
        if (action === "print" || flags.apply !== true) {
          if (action !== "print") c.out("Nothing was changed. Add --apply to do this.");
          return 0;
        }
        const run = c.exec ?? ((x: string, a: string[]) => { execFileSync(x, a, { stdio: "inherit" }); });
        if (action === "install") for (const f of spec.files) { mkdirSync(dirname(f.path), { recursive: true }); writeFileSync(f.path, f.content); }
        mkdirSync(join(dataDir, "logs"), { recursive: true });
        for (const line of cmds) run(line[0]!, line.slice(1));
        c.out(`${SERVICE_LABEL} ${action === "install" ? "installed and started" : "removed"}.`);
        return 0;
      }
      default:
        c.err(`Unknown command "${cmd}".\n\n${HELP}`);
        return 2;
    }
  } catch (e) {
    if (e instanceof ServerAlreadyRunning) return fail(`${e.message} Use "status" to see it, or stop it first.`, 3);
    return fail(e instanceof Error ? e.message : String(e));
  }
}
