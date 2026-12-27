import { join } from "node:path";
import { existsSync } from "node:fs";
import { BackupManager, OwnerViewService, StationGateway, StationService, UserService, flushPendingAudit, markVersion, openDatabase, prepareForUpdate, type Db } from "@tillbase/core";
import { createHandlers } from "./handlers.js";
import { createOwnerViewGateway } from "./owner-view.js";
import { OwnerViewServer } from "./owner-view-server.js";
import { StationPosHub } from "./station-pos.js";
import { StationServer } from "./station-server.js";
import { DB_FILE, acquireLock } from "./server-paths.js";

/**
 * The shop server without a window (ADR 0001, phase S6). It does what the desktop app does when it starts, minus the window: take the data
 * folder (one server per folder), keep a safety copy before an update, open the database, make backups every day, and serve the owner phone
 * view and the stations. The screens are browsers (kitchen, counter, office, owner phone). Runs under Node or under the packaged app's own runtime
 * (ELECTRON_RUN_AS_NODE), so it needs no display on Linux and no logged-in desktop session beyond what the service manager gives it.
 */
export interface ServerOptions {
  dataDir: string;
  appVersion: string;
  log?: (line: string) => void;
  /** Folder with the owner view's built files; without it the built-in page is served. */
  portalDir?: string;
  now?: () => number;
  /** How often to make a backup while running. Default one day. 0 turns the timer off. */
  backupEveryMs?: number;
  /** How often to look for changed station/owner-view settings. Default 5 seconds. */
  watchEveryMs?: number;
}

export interface RunningServer {
  db: Db;
  dbPath: string;
  stations: StationServer;
  ownerView: OwnerViewServer;
  backupNow(): Promise<string>;
  stop(): Promise<void>;
}

export class ServerAlreadyRunning extends Error {
  constructor(public readonly pid: number) {
    super(`Another Tillbase server is already running for this data folder (process ${pid}).`);
    this.name = "ServerAlreadyRunning";
  }
}

export async function startServer(o: ServerOptions): Promise<RunningServer> {
  const log = o.log ?? (() => undefined);
  const now = o.now ?? Date.now;
  const dbPath = join(o.dataDir, DB_FILE);
  const lock = acquireLock(o.dataDir);
  if (!lock.held) throw new ServerAlreadyRunning(lock.pid);
  let db: Db | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  const servers: { close: () => Promise<void> }[] = [];
  try {
    const before = await prepareForUpdate({ dbPath, appVersion: o.appVersion });
    if (before.status === "made") log(`Safety copy before the update: ${before.name}${before.reused ? " (made earlier)" : ""}`);
    // Unlike the window, there is nobody to ask: a failed safety copy stops the server and leaves the data as it was.
    if (before.status === "failed") throw new Error(`Could not make a safety copy before updating: ${before.reason}. The data has not been changed.`);
    db = openDatabase(dbPath);
    markVersion(dbPath, o.appVersion);
    flushPendingAudit(db, dbPath);

    const backups = new BackupManager(db, { dbPath });
    const backupNow = () => backups.backupNow();
    const quiet = () => { backupNow().then((f) => log(`Backup made: ${f}`)).catch((e) => log(`Backup failed: ${e instanceof Error ? e.message : String(e)}`)); };
    quiet();
    const every = o.backupEveryMs ?? 24 * 3_600_000;
    if (every > 0) { timer = setInterval(quiet, every); timer.unref?.(); }

    const ownerSettings = new OwnerViewService(db);
    const ownerView = new OwnerViewServer({
      gateway: createOwnerViewGateway(db, now),
      config: () => ({ enabled: ownerSettings.isEnabled(), tunnelHost: ownerSettings.tunnel().host, ...ownerSettings.network() }),
      portalDir: () => o.portalDir && existsSync(o.portalDir) ? o.portalDir : undefined,
      log,
    });
    const stationSettings = new StationService(db, now);
    const gateway = new StationGateway(db, now);
    const users = new UserService(db, now);
    let stations!: StationServer;
    const hooks = () => ({
      backups, dbPath, afterShiftClose: quiet, appVersion: o.appVersion, users,
      ownerViewChanged: () => ownerView.sync(), stationsChanged: () => stations.sync(),
      stationServerState: () => ({ listening: stations.address(), problem: stations.problem() }),
      ownerViewState: () => ({ listening: ownerView.address(), problem: ownerView.problem() }),
    });
    const pos = new StationPosHub({ gateway, now, makeHandlers: (station) => createHandlers(db!, "T1", now, { ...hooks(), station }) });
    stations = new StationServer({ gateway, pos, config: () => stationSettings.config(), log });
    servers.push(ownerView, stations);
    await Promise.all([ownerView.sync(), stations.sync()]);

    const where = (s: { address(): { host: string; port: number } | null; problem(): string | null }, what: string, off: string) => {
      const a = s.address();
      log(a ? `${what} listening on ${a.host}:${a.port}` : s.problem() ? `${what} could not start: ${s.problem()}` : `${what} is off. ${off}`);
    };
    // Settings changed from the command line (or another program) while the server runs take effect within seconds.
    let seen = JSON.stringify([stationSettings.config(), ownerSettings.network(), ownerSettings.isEnabled(), ownerSettings.tunnel().host]);
    const watch = setInterval(() => {
      try {
        const now2 = JSON.stringify([stationSettings.config(), ownerSettings.network(), ownerSettings.isEnabled(), ownerSettings.tunnel().host]);
        if (now2 !== seen) { seen = now2; void ownerView.sync(); void stations.sync(); }
      } catch { /* the database is closing */ }
    }, o.watchEveryMs ?? 5_000);
    watch.unref?.();
    servers.push({ close: async () => clearInterval(watch) });
    log(`Tillbase server ${o.appVersion} started. Data: ${dbPath}`);
    where(stations, "Stations", "Turn them on with: tillbase-server stations on --lan");
    where(ownerView, "Owner phone view", "Turn it on from the app on another computer, or leave it off.");

    const database = db;
    let stopping: Promise<void> | null = null;
    return {
      db: database, dbPath, stations, ownerView, backupNow,
      stop: () => (stopping ??= (async () => {
        if (timer) clearInterval(timer);
        for (const s of servers) { try { await s.close(); } catch { /* closing anyway */ } }
        try { database.pragma("wal_checkpoint(TRUNCATE)"); } catch { /* the next start recovers the log */ }
        try { database.close(); } catch { /* already closed */ }
        lock.release();
        log("Tillbase server stopped.");
      })()),
    };
  } catch (e) {
    if (timer) clearInterval(timer);
    for (const s of servers) { try { await s.close(); } catch { /* ignore */ } }
    try { db?.close(); } catch { /* ignore */ }
    lock.release();
    throw e;
  }
}
