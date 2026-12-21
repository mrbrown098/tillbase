// First-run setup for a new laptop, from the command line: database, owner PIN, business-day cutoff, printer test.
// The app's own setup screens do the same in a window; use this when you want to prepare a computer before the shop opens,
// or to test the receipt printer on its own. Nothing here talks to the internet.
//
//   npm run build -w @tillbase/core
//   node scripts/first-run-setup.mjs                       asks for everything it needs
//   node scripts/first-run-setup.mjs --db "D:\\Shop\\tillbase.sqlite" --owner "Owner A" --timezone Asia/Karachi --cutoff 4 --printer 192.168.1.50
//   node scripts/first-run-setup.mjs --printer-only --db <file> --printer 192.168.1.50:9100 --paper 80
//   node scripts/first-run-setup.mjs --list-printers                        names of the printers installed on this computer
//   node scripts/first-run-setup.mjs --printer-only --db <file> --system-printer "POS-80" --drawer    USB printer, with the cash drawer
//
// Options (all optional; missing ones are asked for when run in a terminal):
//   --db <file>         The database file. Default: the file the installed app uses (see below). TILLBASE_DB also works.
//   --owner <name>      Name of the owner account.
//   --shop <name>       Shop name printed on receipts.
//   --type <type>       fastfood (default), restaurant, retail, pharmacy or custom.
//   --timezone <zone>   An IANA zone such as Asia/Karachi. Default: this computer's.
//   --cutoff <0-8>      Hour the trading day starts (a shop open past midnight uses 4, for example). Default 0 = midnight.
//   --printer <host[:port]>  Network receipt printer (port 9100 if left out). Saved, then a test page is printed.
//   --system-printer <name>  A printer installed on this computer (a USB printer, with no network). The name exactly as --list-printers or
//                       the Windows printer list shows it. Saved, then a test page is sent through the print queue as raw ESC/POS
//                       (see docs/printing.md). Use this OR --printer, not both.
//   --list-printers     Print the names of the installed printers and stop.
//   --drawer            Also pulse the cash drawer with the test page, and save "open the drawer on cash sales".
//   --drawer-pin <2|5>  The printer connector the drawer is wired to. Default 2 (nearly every drawer).
//   --paper <58|80>     Paper width in mm. Default 80.
//   --printer-only      Only save the printer and print the test page (the database must already exist).
//   --yes               Do not ask for confirmation.
//
// The owner PIN is never taken from the command line (it would stay in the shell history and the process list).
// It is asked for twice in the terminal, or read from the TILLBASE_OWNER_PIN environment variable for unattended use.
// Exit codes: 0 all done, 1 stopped with an error (nothing half-written), 3 set up, but the printer did not answer.
//
// The installed app keeps its data in: Windows %APPDATA%\Tillbase\tillbase.sqlite, macOS ~/Library/Application Support/Tillbase/tillbase.sqlite,
// Linux ~/.config/Tillbase/tillbase.sqlite. Close the app before running this against that file.
import { createConnection } from "node:net";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

export function defaultDatabasePath(env = process.env, platform = process.platform) {
  if (platform === "win32") return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Tillbase", "tillbase.sqlite");
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "Tillbase", "tillbase.sqlite");
  return join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "Tillbase", "tillbase.sqlite");
}

/** The name of an installed printer, as typed: not empty, no control characters, not absurdly long. */
export function checkSystemName(name) {
  const n = String(name ?? "").trim();
  // eslint-disable-next-line no-control-regex
  if (!n || n.length > 200 || /[\u0000-\u001f]/.test(n)) throw new Error("That printer name does not look right. Use --list-printers and copy the name exactly");
  return n;
}

/** "192.168.1.50", "192.168.1.50:9100" or "printer.local" -> { host, port }. Throws a plain message otherwise. */
export function parsePrinter(text) {
  const m = /^([A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]|[A-Za-z0-9])(?::(\d{1,5}))?$/.exec(String(text ?? "").trim());
  if (!m) throw new Error("That printer address does not look right. Use numbers like 192.168.1.50 or a name like printer.local, optionally with :9100");
  const port = m[2] === undefined ? 9100 : Number(m[2]);
  if (port < 1 || port > 65535) throw new Error("The printer port must be between 1 and 65535 (most printers use 9100)");
  return { host: m[1], port };
}

/** Raw printing on TCP: connect, hand over the bytes, done. Rejects with a sentence a person can act on. */
export function sendToPrinter(host, port, bytes, timeoutMs = 3000) {
  return new Promise((ok, fail) => {
    const socket = createConnection({ host, port });
    let done = false;
    const end = (err) => { if (done) return; done = true; clearTimeout(t); socket.destroy(); err ? fail(err) : ok(); };
    const t = setTimeout(() => end(new Error(`The printer at ${host} did not answer within ${timeoutMs / 1000} seconds. Check it is on, on the same network, and that the address is right.`)), timeoutMs);
    socket.once("error", (e) => end(new Error(`Could not reach the printer at ${host}:${port} (${e.code ?? e.message}). Check it is on, on the same network, and that the address is right.`)));
    socket.once("connect", () => socket.end(Buffer.from(bytes)));
    socket.once("finish", () => setTimeout(() => end(), 300));
  });
}

/**
 * The setup itself, with the core package and the printer sender passed in so it can be tested.
 * Returns { steps: [{ name, ok, message }], code }. Throws only for a problem that stops everything before anything is written.
 */
export async function runSetup(core, o, send = sendToPrinter, sendSystem = core.sendToSystemPrinter) {
  const { openDatabase, UserService, BusinessProfileService, SettingsService, PrinterConfigService, printerTestJob } = core;
  const steps = [];
  const step = (name, ok, message) => steps.push({ name, ok, message });
  const db = openDatabase(o.db);
  try {
    const users = new UserService(db);
    if (!o.printerOnly) {
      if (users.count() > 0) throw new Error("This database already has an owner, so setup has already been done. Nothing was changed. To test only the printer, add --printer-only.");
      const profile = new BusinessProfileService(db);
      // Check everything first, so a typo does not leave a half-finished setup behind.
      if (!o.ownerName?.trim()) throw new Error("The owner's name is needed");
      if (!/^\d{4,8}$/.test(o.pin ?? "")) throw new Error("The PIN must be 4 to 8 digits");
      if (!Number.isInteger(o.cutoff) || o.cutoff < 0 || o.cutoff > 8) throw new Error("The new day can start between midnight (0) and 8 in the morning");
      if (o.timezone) { try { new Intl.DateTimeFormat("en-US", { timeZone: o.timezone }); } catch { throw new Error("That time zone is not one this computer knows. Use a name like Asia/Karachi"); } }
      if (o.printer && o.systemPrinter) throw new Error("Give either --printer (network) or --system-printer (installed on this computer), not both");
      if (o.printer) parsePrinter(o.printer);
      if (o.systemPrinter) checkSystemName(o.systemPrinter);
      db.transaction(() => {
        users.create({ name: o.ownerName.trim(), pin: o.pin, role: "owner" });
        profile.save({ type: o.type, ...(o.timezone ? { timezone: o.timezone } : {}), dayCutoffHour: o.cutoff });
        if (o.shop?.trim()) new SettingsService(db).update({ storeName: o.shop.trim() });
        profile.finish(); // the app's own setup screens are skipped: everything they ask for was just answered
      })();
      step("database", true, `Database ready: ${o.db}`);
      step("owner", true, `Owner account "${o.ownerName.trim()}" created with the PIN you chose`);
      step("business day", true, `The trading day starts at ${String(o.cutoff).padStart(2, "0")}:00${o.timezone ? ` (${o.timezone})` : " (this computer's time zone)"}`);
    } else {
      step("database", true, `Using the existing database: ${o.db}`);
    }
    if (o.printer && o.systemPrinter) throw new Error("Give either --printer (network) or --system-printer (installed on this computer), not both");
    const drawer = o.drawer ? { openDrawer: true, drawerPin: o.drawerPin === 5 ? 5 : 2 } : {};
    if (o.systemPrinter) {
      const name = checkSystemName(o.systemPrinter);
      new PrinterConfigService(db).set({ transport: "system", systemName: name, ...drawer });
      const paper = o.paper === 58 ? 58 : 80;
      const shop = new SettingsService(db).get().storeName;
      const job = printerTestJob(shop, { paper, openDrawer: !!o.drawer, drawerPin: o.drawerPin === 5 ? 5 : 2 });
      try {
        await sendSystem(name, job);
        step("printer", true, `Printer "${name}" saved and a test page was sent${o.drawer ? " with a pulse for the cash drawer" : ""}. Check that it came out and is readable${o.drawer ? " and that the drawer opened" : ""}.`);
      } catch (e) {
        step("printer", false, `Printer "${name}" saved, but the test page did not print: ${e.message} Run again with --printer-only when it is ready.`);
      }
    } else if (o.printer) {
      const { host, port } = parsePrinter(o.printer);
      new PrinterConfigService(db).set({ transport: "network", host, port, ...drawer });
      const paper = o.paper === 58 ? 58 : 80;
      const shop = new SettingsService(db).get().storeName;
      const job = printerTestJob(shop, { paper, openDrawer: !!o.drawer, drawerPin: o.drawerPin === 5 ? 5 : 2 });
      try {
        await send(host, port, job);
        step("printer", true, `Printer saved (${host}:${port}) and a test page was sent. Check that it came out and is readable.`);
      } catch (e) {
        step("printer", false, `Printer saved (${host}:${port}), but the test page did not print: ${e.message} Run again with --printer-only when it is ready.`);
      }
    } else {
      step("printer", true, "No printer given, so no test page. Add --printer <address> (or set one up in the app, Settings).");
    }
  } finally {
    db.close();
  }
  return { steps, code: steps.every((s) => s.ok) ? 0 : 3 };
}

// ---- command line ---------------------------------------------------------
function parseArgs(argv) {
  const out = { yes: false, printerOnly: false };
  const takes = { "--db": "db", "--owner": "ownerName", "--shop": "shop", "--type": "type", "--timezone": "timezone", "--cutoff": "cutoff", "--printer": "printer", "--system-printer": "systemPrinter", "--drawer-pin": "drawerPin", "--paper": "paper" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--yes") out.yes = true;
    else if (a === "--printer-only") out.printerOnly = true;
    else if (a === "--drawer") out.drawer = true;
    else if (a === "--list-printers") out.listPrinters = true;
    else if (a === "--pin" || a === "--owner-pin") throw new Error("The PIN cannot be given on the command line. Type it when asked, or set TILLBASE_OWNER_PIN.");
    else if (takes[a]) { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); out[takes[a]] = argv[++i]; }
    else throw new Error(`Unknown option ${a}. See the top of scripts/first-run-setup.mjs for the options.`);
  }
  return out;
}

function ask(rl, question, { hidden = false } = {}) {
  return new Promise((ok) => {
    if (!hidden) return rl.question(question, ok);
    const muted = rl;
    process.stdout.write(question);
    const orig = muted._writeToOutput;
    muted._writeToOutput = () => {};
    rl.question("", (v) => { muted._writeToOutput = orig; process.stdout.write("\n"); ok(v); });
  });
}

const say0 = (t) => console.log(t);

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const root = resolve(fileURLToPath(import.meta.url), "..", "..");
  const core = await import(pathToFileURL(resolve(root, "packages/core/dist/index.js")).href);
  if (a.listPrinters) {
    const names = await core.listInstalledPrinters();
    say0(names.length ? names.join("\n") : "No installed printers were found (or this computer's print service could not be read). Check the printer is plugged in and shows in the system's printer list.");
    return 0;
  }
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  const rl = tty ? createInterface({ input: process.stdin, output: process.stdout, terminal: true }) : null;
  const say = (t) => console.log(t);
  try {
    const o = { printerOnly: a.printerOnly };
    o.db = resolve(a.db ?? process.env.TILLBASE_DB ?? (rl ? ((await ask(rl, `Database file [${defaultDatabasePath()}]: `)).trim() || defaultDatabasePath()) : defaultDatabasePath()));
    mkdirSync(dirname(o.db), { recursive: true });
    if (!a.printerOnly) {
      o.ownerName = a.ownerName ?? (rl ? (await ask(rl, "Owner's name: ")).trim() : "");
      o.shop = a.shop ?? (rl ? (await ask(rl, "Shop name for receipts (Enter to skip): ")).trim() : "");
      o.type = a.type ?? "fastfood";
      o.timezone = a.timezone ?? (rl ? (await ask(rl, `Time zone [${Intl.DateTimeFormat().resolvedOptions().timeZone}]: `)).trim() || "" : "");
      const cutoffText = a.cutoff ?? (rl ? (await ask(rl, "Hour the trading day starts, 0 to 8 (0 = midnight; 4 if you stay open past midnight) [0]: ")).trim() : "");
      o.cutoff = cutoffText === "" ? 0 : Number(cutoffText);
      if (process.env.TILLBASE_OWNER_PIN) o.pin = process.env.TILLBASE_OWNER_PIN;
      else if (rl) {
        const p1 = await ask(rl, "Owner PIN (4 to 8 digits): ", { hidden: true });
        const p2 = await ask(rl, "Type the PIN again: ", { hidden: true });
        if (p1 !== p2) throw new Error("The two PINs are not the same. Nothing was changed. Run it again.");
        o.pin = p1;
      } else throw new Error("No terminal to ask for the PIN. Set TILLBASE_OWNER_PIN for an unattended run.");
    }
    o.printer = a.printer ?? (rl && !a.printerOnly ? (await ask(rl, "Receipt printer address, like 192.168.1.50 (Enter to skip): ")).trim() : "");
    o.systemPrinter = a.systemPrinter ?? (rl && !a.printerOnly && !o.printer ? (await ask(rl, "Or the name of a USB/installed printer, as in --list-printers (Enter to skip): ")).trim() : "");
    if (a.printerOnly && !o.printer && !o.systemPrinter) throw new Error("--printer-only needs --printer <address> or --system-printer <name>");
    o.drawer = a.drawer === true;
    o.drawerPin = a.drawerPin === undefined ? 2 : Number(a.drawerPin);
    if (o.drawerPin !== 2 && o.drawerPin !== 5) throw new Error("--drawer-pin must be 2 or 5");
    o.paper = Number(a.paper ?? 80);
    if (rl && !a.yes) {
      say(`\nAbout to ${a.printerOnly ? "save the printer on" : "set up"}: ${o.db}`);
      if ((await ask(rl, "Continue? [y/N] ")).trim().toLowerCase() !== "y") { say("Stopped. Nothing was changed."); return 0; }
    }
    const r = await runSetup(core, o);
    for (const s of r.steps) say(`${s.ok ? "OK  " : "FAIL"} ${s.name}: ${s.message}`);
    if (r.code === 0 && !a.printerOnly) say("\nDone. Open Tillbase, sign in with the owner name and PIN, then add your menu (docs/private-menu-import.md).");
    return r.code;
  } finally {
    rl?.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => process.exit(c), (e) => { console.error(`Stopped: ${e.message}`); process.exit(1); });
}
