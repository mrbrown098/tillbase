import { defaultPrinterName } from "./default-printer.js";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { BackupManager, flushPendingAudit, markVersion, openDatabase, prepareForUpdate, SettingsService } from "@tillbase/core";
import { channels, type IpcResult, type TillbaseApi } from "../shared/api.js";
import { createAdService } from "./ads.js";
import { createFileDialogs } from "./files.js";
import { createReportOutput } from "./report-output.js";
import { createUpdateChecker } from "./updates.js";
import { createHandlers } from "./handlers.js";
import { createOwnerViewGateway } from "./owner-view.js";
import { OwnerViewServer } from "./owner-view-server.js";
import { StationServer } from "./station-server.js";
import { StationPosHub } from "./station-pos.js";
import { OwnerViewService, StationGateway, StationService, UserService } from "@tillbase/core";

const devServerUrl = process.env.VITE_DEV_SERVER_URL;

function databasePath(): string {
  // TILLBASE_DB lets you point the app at another file, e.g. for testing.
  const path = process.env.TILLBASE_DB ?? join(app.getPath("userData"), "tillbase.sqlite");
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return path;
}

function registerIpc(api: TillbaseApi): void {
  for (const name of channels) {
    ipcMain.handle(name, async (_event, ...args: unknown[]): Promise<IpcResult<unknown>> => {
      try {
        const fn = api[name] as (...a: unknown[]) => Promise<unknown>;
        return { ok: true, data: await fn(...args) };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    });
  }
}

/** The window icon for Linux and for running from source. Installed apps carry their own icon. */
function windowIcon(): string | undefined {
  const file = join(__dirname, "..", "build", "icon.png");
  return existsSync(file) ? file : undefined;
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    icon: windowIcon(),
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    title: "Tillbase",
    backgroundColor: "#f4f5f7",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // Never let the app window navigate away or open new windows inside itself.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!devServerUrl || !url.startsWith(devServerUrl)) event.preventDefault();
  });

  if (devServerUrl) void win.loadURL(devServerUrl);
  else void win.loadFile(join(__dirname, "..", "dist", "index.html"));
  return win;
}

void app.whenReady().then(async () => {
  const path = databasePath();
  console.log(`Tillbase data file: ${path}`);
  // After the owner installs a newer version, the data is upgraded the first time it is opened. Keep a checked copy first.
  const before = await prepareForUpdate({ dbPath: path, appVersion: app.getVersion() });
  if (before.status === "made") console.log(`Safety copy before the update: ${before.name}${before.reused ? " (made earlier)" : ""}`);
  if (before.status === "failed") {
    const choice = dialog.showMessageBoxSync({
      type: "warning",
      title: "Tillbase",
      message: "Tillbase could not make a safety copy of your shop data before updating.",
      detail: `${before.reason}\n\nYour data has not been changed. It is safest to close Tillbase, fix this, and open it again.`,
      buttons: ["Close Tillbase (recommended)", "Update without a copy"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 0) { app.exit(0); return; }
  }
  const db = openDatabase(path);
  markVersion(path, app.getVersion());
  // A restore leaves a note for the restored data; write it now that the restored file is open.
  if (path !== ":memory:") flushPendingAudit(db, path);
  // Daily copies of the shop's data, kept next to it and, if the owner chose one, in a second place too.
  // Skipped for in-memory test databases.
  const backups = new BackupManager(db, { dbPath: path });
  const backup = () => backups.backupNow();
  const quietBackup = () => {
    if (path !== ":memory:") backup().catch((e) => console.error("Backup failed:", e));
  };
  quietBackup();
  const files = createFileDialogs(() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null);
  const reportOutput = createReportOutput(() => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null);
  const afterRestore = () => {
    // The old connection is closed and the files are swapped: start again on the restored data.
    app.relaunch();
    app.exit(0);
  };
  // Only ever open https links, and only ones the sponsor list or the release check produced.
  const openExternal = (url: string) => (url.startsWith("https://") ? shell.openExternal(url) : undefined);
  const settingsReader = new SettingsService(db);
  const ads = createAdService({ openExternal, enabled: () => settingsReader.get().showSponsors });
  const updates = createUpdateChecker({ currentVersion: app.getVersion(), openExternal });
  // The printers this computer has, as Electron sees them. Used by the printer settings to pick a USB or installed printer.
  const listSystem = async () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return [];
    // Electron 36 removed PrinterInfo.isDefault, so ask the operating system which one is the default.
    const [list, def] = await Promise.all([win.webContents.getPrintersAsync(), defaultPrinterName()]);
    return list.map((p) => ({ name: p.name, isDefault: def !== null && p.name === def }));
  };
  // The owner phone view: nothing listens until the owner switches it on in settings.
  const ownerViewSettings = new OwnerViewService(db);
  const ownerViewServer = new OwnerViewServer({
    gateway: createOwnerViewGateway(db),
    config: () => ({ enabled: ownerViewSettings.isEnabled(), tunnelHost: ownerViewSettings.tunnel().host, ...ownerViewSettings.network() }),
    // The portal's built folder: next to the app when installed, in the repository when developing, or where TILLBASE_PORTAL_DIR says.
    portalDir: () => process.env.TILLBASE_PORTAL_DIR || (app.isPackaged ? join(process.resourcesPath, "portal") : join(__dirname, "..", "..", "portal", "dist")),
    log: (line) => console.log(line),
  });
  void ownerViewServer.sync();
  // Stations (kitchen screens, counters, offices): nothing listens until the owner switches it on in settings.
  const stationSettings = new StationService(db);
  const stationGateway = new StationGateway(db);
  const sharedUsers = new UserService(db, Date.now); // one lock-out table for the window and every station connection
  let stationServer: StationServer;
  const handlerHooks = () => ({ backup, backups, afterRestore, dbPath: path, afterShiftClose: quietBackup, files, reportOutput, ads, updates, appVersion: app.getVersion(), printing: { listSystem, fallbackDir: join(app.getPath("userData"), "printouts") }, ownerViewChanged: () => ownerViewServer.sync(), stationsChanged: () => stationServer.sync(), stationServerState: () => ({ listening: stationServer.address(), problem: stationServer.problem() }), ownerViewState: () => ({ listening: ownerViewServer.address(), problem: ownerViewServer.problem() }), users: sharedUsers });
  const pos = new StationPosHub({
    gateway: stationGateway,
    // A station connection gets the same handlers as the window, narrowed by the station's ceiling (ADR 0002). It cannot reach the file dialogs, the updater or the backup folder picker.
    makeHandlers: (station) => createHandlers(db, "T1", Date.now, { ...handlerHooks(), files: undefined, reportOutput: undefined, ads: undefined, updates: undefined, afterRestore: undefined, station }),
  });
  stationServer = new StationServer({
    gateway: stationGateway,
    pos,
    config: () => stationSettings.config(),
    log: (line) => console.log(line),
  });
  void stationServer.sync();
  registerIpc(createHandlers(db, "T1", Date.now, handlerHooks()));
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
  app.on("before-quit", () => { void ownerViewServer.close(); void stationServer.close(); db.close(); });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
