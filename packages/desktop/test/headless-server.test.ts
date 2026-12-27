import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@tillbase/core";
import { acquireLock, defaultDataDir, runningServer } from "../electron/server-paths";
import { ServerAlreadyRunning, startServer, type RunningServer } from "../electron/server-mode";
import { runCli, type CliEnv } from "../electron/server-cli";
import { serviceFiles, type ServiceSpec } from "../electron/service-files";

let dir: string;
let running: RunningServer[] = [];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "tb-headless-")); });
afterEach(async () => { for (const s of running) await s.stop(); running = []; rmSync(dir, { recursive: true, force: true }); });

function cli(args: string[], extra: Partial<CliEnv> = {}, platform = "linux") {
  const out: string[] = [];
  const err: string[] = [];
  const env: CliEnv = { argv: ["--data-dir", dir, ...args], env: {}, platform, home: "/home/a", appVersion: "9.9.9", self: { command: "/usr/bin/node", script: "/opt/tb/headless.cjs", electron: false },
    out: (l) => out.push(l), err: (l) => err.push(l), readLine: async () => "", ...extra };
  return { run: () => runCli(env), out, err };
}
const http = (port: number, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => new Promise<{ status: number; text: string }>((ok, fail) => {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const req = request({ host: "127.0.0.1", port, method, path, headers: { ...(text ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) } : {}), ...headers } }, (res) => {
    const parts: Buffer[] = [];
    res.on("data", (c: Buffer) => parts.push(c));
    res.on("end", () => ok({ status: res.statusCode!, text: Buffer.concat(parts).toString("utf8") }));
  });
  req.on("error", fail);
  req.end(text);
});

describe("where the data lives, for every system", () => {
  it("matches the desktop app's folder, and TILLBASE_DATA_DIR wins", () => {
    expect(defaultDataDir("win32", { APPDATA: "C:\\Users\\A\\AppData\\Roaming" }, "C:\\Users\\A")).toMatch(/Tillbase$/);
    expect(defaultDataDir("win32", {}, "C:\\Users\\A")).toContain("AppData");
    expect(defaultDataDir("darwin", {}, "/Users/a")).toBe(join("/Users/a", "Library", "Application Support", "Tillbase"));
    expect(defaultDataDir("linux", {}, "/home/a")).toBe(join("/home/a", ".config", "Tillbase"));
    expect(defaultDataDir("linux", { XDG_CONFIG_HOME: "/x/cfg" }, "/home/a")).toBe(join("/x/cfg", "Tillbase"));
    expect(defaultDataDir("linux", { TILLBASE_DATA_DIR: "/srv/shop" }, "/home/a")).toBe("/srv/shop");
  });
});

describe("one server per data folder", () => {
  it("refuses a second server, takes over a stale lock, and lets go on release", () => {
    const a = acquireLock(dir, 111, () => true);
    expect(a.held).toBe(true);
    expect(acquireLock(dir, 222, (p) => p === 111)).toEqual({ held: false, pid: 111 });
    expect(runningServer(dir, (p) => p === 111)).toBe(111);
    if (a.held) a.release();
    expect(existsSync(join(dir, "server.lock"))).toBe(false);
    writeFileSync(join(dir, "server.lock"), "333"); // left behind by a crash: process 333 is gone
    const b = acquireLock(dir, 444, () => false);
    expect(b.held).toBe(true);
    expect(readFileSync(join(dir, "server.lock"), "utf8")).toBe("444");
    expect(runningServer(dir, () => false)).toBeNull();
  });
});

describe("the server without a window", () => {
  const start = async (extra: Partial<Parameters<typeof startServer>[0]> = {}) => {
    const lines: string[] = [];
    const s = await startServer({ dataDir: dir, appVersion: "9.9.9", log: (l) => lines.push(l), backupEveryMs: 0, watchEveryMs: 50, ...extra });
    running.push(s);
    return { s, lines };
  };

  it("opens the database, makes a backup, says what is off, and stops cleanly", async () => {
    const { s, lines } = await start();
    expect(existsSync(join(dir, "tillbase.sqlite"))).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(readdirSync(join(dir, "backups")).some((f) => f.endsWith(".sqlite"))).toBe(true);
    expect(lines.join("\n")).toMatch(/Stations is off/);
    await s.stop();
    running = [];
    expect(existsSync(join(dir, "server.lock"))).toBe(false);
    expect(lines.at(-1)).toBe("Tillbase server stopped.");
  });

  it("a second server on the same folder is refused, and the first is untouched", async () => {
    await start();
    // Another live process holds the folder (this test's parent stands in for it).
    writeFileSync(join(dir, "server.lock"), String(process.ppid));
    await expect(startServer({ dataDir: dir, appVersion: "9.9.9", backupEveryMs: 0 })).rejects.toBeInstanceOf(ServerAlreadyRunning);
    expect(runningServer(dir)).toBe(process.ppid);
    writeFileSync(join(dir, "server.lock"), String(process.pid)); // so stopping the first one releases it
  });

  it("serves stations once turned on from the command line, with no restart, and answers /healthz", async () => {
    const { s } = await start();
    expect(s.stations.address()).toBeNull();
    expect(await cli(["owner", "create", "--name", "Owner A"], { env: { TILLBASE_OWNER_PIN: "1234" } }).run()).toBe(0);
    expect(await cli(["stations", "on", "--port", "18791", "--local"]).run()).toBe(0);
    for (let i = 0; i < 60 && !s.stations.address(); i++) await new Promise((r) => setTimeout(r, 50));
    const port = s.stations.address()!.port;
    expect(port).toBe(18791);
    expect((await http(port, "GET", "/healthz")).text).toBe("ok");
    // pair a counter and sign in over HTTP: the whole path, as a tablet would do it
    const c = cli(["stations", "add", "--name", "Counter A", "--kind", "counter"]);
    expect(await c.run()).toBe(0);
    const code = /code: (\d{3}-\d{3}-\d{3})/.exec(c.out.join("\n"))![1]!;
    const pair = JSON.parse((await http(port, "POST", "/api/station/pair", { code })).text);
    const conn = JSON.parse((await http(port, "POST", "/api/station/connect", { token: pair.data.token })).text);
    const auth = { Authorization: `Bearer ${conn.data.session}` };
    const users = JSON.parse((await http(port, "POST", "/api/pos/loginUsers", {}, auth)).text).data;
    expect(users.map((u: { name: string }) => u.name)).toEqual(["Owner A"]);
    const login = JSON.parse((await http(port, "POST", "/api/pos/login", { args: [users[0].id, "1234"] }, auth)).text);
    expect(login.data.user.name).toBe("Owner A");
    // the changes made from the command line are in the audit trail
    const db = openDatabase(join(dir, "tillbase.sqlite"));
    const actions = (db.prepare("SELECT action, user_name FROM audit_log ORDER BY seq").all() as { action: string; user_name: string }[]).filter((a) => a.user_name === "Command line").map((a) => a.action);
    db.close();
    expect(actions).toEqual(["user.create", "station.settings", "station.add", "station.code"]);
  });

  it("makes a backup on a timer", async () => {
    await start({ backupEveryMs: 60 });
    await new Promise((r) => setTimeout(r, 400));
    expect(readdirSync(join(dir, "backups")).length).toBeGreaterThan(0);
  });

  it("restarts on the same data with everything still there", async () => {
    const first = await start();
    await cli(["owner", "create", "--name", "Owner A"], { env: { TILLBASE_OWNER_PIN: "1234" } }).run();
    await first.s.stop();
    running = [];
    await start();
    const db = openDatabase(join(dir, "tillbase.sqlite"));
    expect((db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n).toBe(1);
    db.close();
  });
});

describe("the command line", () => {
  it("makes one owner, refuses a second, and never takes the PIN from the command line", async () => {
    const bad = cli(["owner", "create", "--name", "Owner A", "--pin", "1234"]);
    expect(await bad.run()).toBe(2);
    const a = cli(["owner", "create", "--name", "Owner A"], { readLine: async () => "4321" });
    expect(await a.run()).toBe(0);
    const again = cli(["owner", "create", "--name", "Owner B"], { env: { TILLBASE_OWNER_PIN: "1234" } });
    expect(await again.run()).toBe(1);
    expect(again.err.join()).toMatch(/already exists/);
    expect(await cli(["owner", "create", "--name", "X"], { env: { TILLBASE_OWNER_PIN: "12" } }).run()).toBe(2);
  });

  it("stations: needs an owner first, checks kind and port, no duplicates, lists", async () => {
    expect(await cli(["stations", "add", "--name", "K", "--kind", "kitchen"]).run()).toBe(1);
    await cli(["owner", "create", "--name", "Owner A"], { env: { TILLBASE_OWNER_PIN: "1234" } }).run();
    expect(await cli(["stations", "add", "--name", "K", "--kind", "fryer"]).run()).toBe(2);
    expect(await cli(["stations", "on", "--port", "80"]).run()).toBe(2);
    expect(await cli(["stations", "add", "--name", "Kitchen A", "--kind", "kitchen"]).run()).toBe(0);
    expect(await cli(["stations", "add", "--name", "kitchen a", "--kind", "kitchen"]).run()).toBe(1);
    expect(await cli(["stations", "code", "--name", "nobody"]).run()).toBe(1);
    const l = cli(["stations", "list"]);
    await l.run();
    expect(l.out).toEqual(["Kitchen A\tkitchen\twaiting"]);
  });

  it("backup and check work, status tells, unknown commands say how to use it", async () => {
    await cli(["owner", "create", "--name", "Owner A"], { env: { TILLBASE_OWNER_PIN: "1234" } }).run();
    const b = cli(["backup"]);
    expect(await b.run()).toBe(0);
    expect(b.out.join()).toMatch(/Backup made/);
    expect(await cli(["check"]).run()).toBe(0);
    expect(await cli(["nonsense"]).run()).toBe(2);
    expect(await cli(["help"]).run()).toBe(0);
    const st = cli(["status"]);
    await st.run();
    expect(st.out.join()).toMatch(/No server is running/);
  });

  it("a command from the command line works in a folder with spaces and non-Latin letters", async () => {
    const odd = join(dir, "دکان Café 店 (main)");
    const c = cli(["owner", "create", "--name", "Owner A"], { env: { TILLBASE_OWNER_PIN: "1234" }, argv: ["--data-dir", odd, "owner", "create", "--name", "Owner A"] });
    expect(await c.run()).toBe(0);
    expect(existsSync(join(odd, "tillbase.sqlite"))).toBe(true);
  });
});

describe("service files", () => {
  const spec = (platform: ServiceSpec["platform"], over: Partial<ServiceSpec> = {}): ServiceSpec => ({
    platform, command: platform === "win32" ? "C:\\Program Files\\Tillbase\\Tillbase.exe" : "/opt/Tillbase App/tillbase", args: ["/opt/x/headless.cjs", "run", "--data-dir", "/srv/shop data/دکان \"A\" & 'B'"],
    env: { ELECTRON_RUN_AS_NODE: "1" }, dataDir: platform === "win32" ? "C:\\Users\\A\\AppData\\Roaming\\Tillbase" : "/srv/shop data", logFile: "/srv/shop data/logs/server.log", home: "/home/a", uid: 1000, ...over,
  });

  it("systemd: quoted arguments, restart on failure, user or system", () => {
    const u = serviceFiles(spec("linux"));
    const text = u.files[0]!.content as string;
    expect(u.files[0]!.path).toBe(join("/home/a", ".config", "systemd", "user", "tillbase-server.service"));
    expect(text).toContain('ExecStart="/opt/Tillbase App/tillbase" "/opt/x/headless.cjs" "run"');
    expect(text).toContain('\\"A\\"'); // the double quote in the folder name is escaped
    expect(text).toContain('Environment="ELECTRON_RUN_AS_NODE=1"');
    expect(text).toMatch(/Restart=always/);
    expect(text).toContain("WantedBy=default.target");
    expect(u.install[1]).toEqual(["systemctl", "--user", "enable", "--now", "tillbase-server.service"]);
    const sys = serviceFiles(spec("linux", { system: true }));
    expect(sys.files[0]!.path).toBe("/etc/systemd/system/tillbase-server.service");
    expect(sys.install[0]).toEqual(["systemctl", "daemon-reload"]);
    expect(serviceFiles(spec("linux", { args: ["a%b", "$HOME"] })).files[0]!.content).toContain('"a%%b" "$$HOME"');
  });

  it("launchd: XML-escaped plist, keep alive, user domain", () => {
    const m = serviceFiles(spec("darwin"));
    const text = m.files[0]!.content as string;
    expect(m.files[0]!.path).toBe(join("/home/a", "Library", "LaunchAgents", "com.tillbase.server.plist"));
    expect(text).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(text).toContain("&amp; &apos;B&apos;");
    expect(text).toContain("&quot;A&quot;");
    expect(text).not.toMatch(/ & /);
    expect(m.install).toEqual([["launchctl", "bootstrap", "gui/1000", m.files[0]!.path]]);
    expect(m.uninstall).toEqual([["launchctl", "bootout", "gui/1000/com.tillbase.server"]]);
  });

  it("Task Scheduler: UTF-16 XML with a byte-order mark, escaped, restarts, logon or boot", () => {
    const w = serviceFiles(spec("win32"));
    const buf = w.files[0]!.content as Buffer;
    expect([buf[0], buf[1]]).toEqual([0xff, 0xfe]);
    const text = buf.subarray(2).toString("utf16le");
    expect(text).toContain("<LogonTrigger>");
    expect(text).toContain("<RestartOnFailure>");
    expect(text).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
    expect(text).toContain("$env:ELECTRON_RUN_AS_NODE=&apos;1&apos;;");
    expect(text).toContain("C:\\Program Files\\Tillbase\\Tillbase.exe");
    expect(text).toContain("دکان");
    expect(text).toContain("&apos;&apos;B&apos;&apos;"); // a single quote inside a PowerShell string is doubled, then XML-escaped
    expect(w.install[0]).toEqual(["schtasks", "/Create", "/TN", "Tillbase Server", "/XML", w.files[0]!.path, "/F"]);
    const boot = serviceFiles(spec("win32", { atBoot: true }));
    expect((boot.files[0]!.content as Buffer).subarray(2).toString("utf16le")).toContain("<BootTrigger>");
  });

  it("the command only shows what it would do unless --apply, and applies with the system's own tools", async () => {
    const calls: string[][] = [];
    const show = cli(["service", "install"], { exec: (c, a) => calls.push([c, ...a]) });
    expect(await show.run()).toBe(0);
    expect(show.out.join("\n")).toMatch(/Nothing was changed/);
    expect(calls).toEqual([]);
    const home = mkdtempSync(join(tmpdir(), "tb-home-"));
    try {
      const apply = cli(["service", "install", "--apply"], { exec: (c, a) => calls.push([c, ...a]), home });
      expect(await apply.run()).toBe(0);
      expect(calls.map((c) => c.slice(0, 3).join(" "))).toEqual(["systemctl --user daemon-reload", "systemctl --user enable"]);
      expect(existsSync(join(home, ".config", "systemd", "user", "tillbase-server.service"))).toBe(true);
      calls.length = 0;
      expect(await cli(["service", "uninstall", "--apply"], { exec: (c, a) => calls.push([c, ...a]), home }).run()).toBe(0);
      expect(calls[0]).toEqual(["systemctl", "--user", "disable", "--now", "tillbase-server.service"]);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
