import { join } from "node:path";

/**
 * Files that make the headless server start with the computer and restart if it stops, for each system, using only what the system has
 * (systemd, launchd, Task Scheduler). Pure functions: they return text and commands, and the command line decides whether to run them.
 * Nothing here is legal or security advice: the server runs as the user who installs it, with that user's files.
 */
export type ServicePlatform = "linux" | "darwin" | "win32";

export interface ServiceSpec {
  platform: ServicePlatform;
  /** The program, for example the Tillbase app or node. */
  command: string;
  /** Arguments: the script and then `run`. */
  args: string[];
  /** Environment the program needs (ELECTRON_RUN_AS_NODE=1 when the program is the packaged app). */
  env: Record<string, string>;
  dataDir: string;
  logFile: string;
  home: string;
  /** Linux/macOS: the numeric user id for launchd, from `process.getuid()`. */
  uid?: number;
  /** Windows: start when the computer starts (needs an administrator) instead of when this user signs in. */
  atBoot?: boolean;
  /** Linux: a system service (needs root) instead of a user service. */
  system?: boolean;
}

export interface ServiceFiles {
  label: string;
  files: { path: string; content: string | Buffer }[];
  install: string[][];
  uninstall: string[][];
  notes: string[];
}

export const SERVICE_LABEL = "tillbase-server";

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
/** systemd: inside double quotes, `\`, `"` and `%` are special. */
const sd = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%").replace(/\$/g, "$$$$")}"`;
/** One argument for a Windows command line (the rules CommandLineToArgvW reads back). */
const winArg = (s: string) => `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
/** PowerShell single-quoted string. */
const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;

export function serviceFiles(spec: ServiceSpec): ServiceFiles {
  if (spec.platform === "linux") return linux(spec);
  if (spec.platform === "darwin") return mac(spec);
  return windows(spec);
}

function linux(s: ServiceSpec): ServiceFiles {
  const unit = s.system ? `/etc/systemd/system/${SERVICE_LABEL}.service` : join(s.home, ".config", "systemd", "user", `${SERVICE_LABEL}.service`);
  const exec = [s.command, ...s.args].map(sd).join(" ");
  const envLines = Object.entries(s.env).map(([k, v]) => `Environment=${sd(`${k}=${v}`)}`).join("\n");
  const content = `[Unit]
Description=Tillbase server (shop database and stations)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${exec}
${envLines}
Restart=always
RestartSec=5
# A clean stop lets the database finish what it is writing.
TimeoutStopSec=30
KillSignal=SIGTERM

[Install]
WantedBy=${s.system ? "multi-user.target" : "default.target"}
`;
  const ctl = s.system ? ["systemctl"] : ["systemctl", "--user"];
  return {
    label: SERVICE_LABEL,
    files: [{ path: unit, content }],
    install: [[...ctl, "daemon-reload"], [...ctl, "enable", "--now", `${SERVICE_LABEL}.service`]],
    uninstall: [[...ctl, "disable", "--now", `${SERVICE_LABEL}.service`], [...ctl, "daemon-reload"]],
    notes: s.system ? ["Run these as root."] : ["A user service stops when the user signs out unless you also run: loginctl enable-linger $USER"],
  };
}

function mac(s: ServiceSpec): ServiceFiles {
  const label = "com.tillbase.server";
  const path = join(s.home, "Library", "LaunchAgents", `${label}.plist`);
  const strings = [s.command, ...s.args].map((a) => `    <string>${xml(a)}</string>`).join("\n");
  const env = Object.entries(s.env).map(([k, v]) => `    <key>${xml(k)}</key>\n    <string>${xml(v)}</string>`).join("\n");
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${strings}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>StandardOutPath</key>
  <string>${xml(s.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(s.logFile)}</string>
</dict>
</plist>
`;
  const domain = `gui/${s.uid ?? 501}`;
  return {
    label,
    files: [{ path, content }],
    install: [["launchctl", "bootstrap", domain, path]],
    uninstall: [["launchctl", "bootout", `${domain}/${label}`]],
    notes: ["This starts when you sign in to this Mac. A Mac that should serve a shop must be set to sign in automatically and never sleep."],
  };
}

function windows(s: ServiceSpec): ServiceFiles {
  const name = "Tillbase Server";
  const path = join(s.dataDir, "service", "tillbase-server-task.xml");
  // PowerShell sets the environment and starts the program, so nothing depends on how cmd.exe treats quotes.
  const sets = Object.entries(s.env).map(([k, v]) => `$env:${k}=${ps(v)};`).join(" ");
  const run = `${sets} & ${ps(s.command)} ${s.args.map(ps).join(" ")}`.trim();
  const trigger = s.atBoot ? "<BootTrigger><Enabled>true</Enabled></BootTrigger>" : "<LogonTrigger><Enabled>true</Enabled></LogonTrigger>";
  const principal = s.atBoot
    ? "<UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel>"
    : "<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>";
  const content = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Tillbase server (shop database and stations)</Description></RegistrationInfo>
  <Triggers>${trigger}</Triggers>
  <Principals><Principal id="Author">${principal}</Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
    <Hidden>true</Hidden>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>${xml(`-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command ${winArg(run)}`)}</Arguments>
    </Exec>
  </Actions>
</Task>
`;
  return {
    label: name,
    // schtasks reads the XML as UTF-16 with a byte-order mark, which also keeps folder names in any script intact.
    files: [{ path, content: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(content, "utf16le")]) }],
    install: [["schtasks", "/Create", "/TN", name, "/XML", path, "/F"], ["schtasks", "/Run", "/TN", name]],
    uninstall: [["schtasks", "/End", "/TN", name], ["schtasks", "/Delete", "/TN", name, "/F"]],
    notes: s.atBoot ? ["Run these in a Command Prompt opened as administrator."] : ["This starts when you sign in. For a start with the computer, use --at-boot as an administrator."],
  };
}
