# Headless server (no window)

For a shop where one computer only serves the others (kitchen screens, counters, an office, the owner's phone) and nobody wants a Tillbase window open on it. Same database, same rules, same stations as the desktop app (ADR 0001, 0002). A shop can move between the two: the default data folder is the one the desktop app uses.

## Start it
The server is one file, `headless.cjs`, built with the app (`npm run build:main -w @tillbase/desktop`, in `packages/desktop/dist-electron/`).
- With Node 22 or newer installed: `node headless.cjs run`
- With the packaged app and no Node: run the app's own program with `ELECTRON_RUN_AS_NODE=1` and the path to `headless.cjs` (inside the app's resources). No display is needed, so this works on a Linux box without a screen.

`run` is the default command. It keeps running; Ctrl+C or a service stop shuts it down cleanly (the database log is flushed, the lock released).

## First set-up (all from the command line)
```
tillbase-server owner create --name "Owner A"     # PIN from TILLBASE_OWNER_PIN or the first line of standard input
tillbase-server stations on                       # reachable from the shop network, port 8788 (--port N, --local for this computer only)
tillbase-server stations add --name "Counter 1" --kind counter    # prints a pairing code, valid 5 minutes
tillbase-server stations add --name "Kitchen" --kind kitchen
```
(`tillbase-server` stands for the command that starts `headless.cjs`.) Type the code on the tablet or browser at `http://<this computer>:8788`. A running server notices `stations on/off` within seconds.
Other commands: `stations list`, `stations code --name NAME`, `backup`, `check` (check my data), `status`, `paths`, `service ...`. `--help` lists them. Commands that change things are written to the audit log as "Command line". They are safe while the server runs (SQLite locks the file; each writes once).

## What it does on its own
- **One server per data folder.** A lock file holds the process id; a second server exits with code 3; a lock left by a crash is taken over.
- **Safe updates.** Before opening a database that an update will change, it makes the same "before update" safety copy as the app. If that copy fails it stops and leaves the data as it was (nobody is there to click "continue").
- **Backups** at start, after each shift close, and every 24 hours, with the app's retention and "second folder" setting.
- **Logs** to `<data folder>/logs/server.log`, 1 MB, two older files kept; the service manager also gets standard output.
- **Health:** `GET /healthz` answers `ok` while stations are on. Use it from a monitor or a script.
- **Stations and owner phone view** as in docs/stations.md and docs/owner-view.md.

## Start with the computer
`tillbase-server service print` shows the files and commands; `service install --apply` writes and runs them; `service uninstall --apply` removes them. Without `--apply` nothing is changed.

| System | Uses | Starts | Notes |
|---|---|---|---|
| Linux | systemd user service (`--system` for a system service, as root) | at sign-in, or at boot with `loginctl enable-linger $USER` | restarts after a crash, 30 s to stop cleanly |
| macOS | launchd agent in `~/Library/LaunchAgents` | at sign-in | set the Mac to sign in automatically and never sleep |
| Windows | Task Scheduler task "Tillbase Server" | at sign-in; `--at-boot` as administrator for system start | restarts every minute if it stops; hidden; PowerShell sets the environment |

No extra program is installed. Folder names with spaces, quotes or non-Latin letters are quoted for each system (tested).

## Not included
- A Windows *service* in the Services list (that needs a wrapper program; Task Scheduler is used instead).
- A signed or notarised installer for the server; code signing is the same open item as the app.
- Remote administration: there is no settings screen over the network by design (ADR 0002). Settings change from the command line on the server computer, or from the desktop app on it.
- Tested here on Linux (real bundle, signals, health check) and in CI on all three systems for everything that does not need a service manager. Starting at boot on real Windows/macOS machines is untested.

## Threat model (headless server)
| Threat | Control |
|---|---|
| Two servers write one database | Lock file with process id; stale locks taken over only if the process is gone |
| A PIN on the command line leaks through process lists or shell history | `owner create` refuses `--pin`; the PIN comes from the environment or standard input only |
| Someone on the network changes settings | There is no settings API over HTTP; the station surface excludes settings, staff, backups and the audit log |
| Command-line changes without a trace | Each is audited as "Command line" with the same entries as the app |
| Service files run something unexpected | Generated from fixed templates with quoted arguments; nothing is run without `--apply`; a user service runs with that user's rights only |
| Silent data loss after a bad update | Safety copy first; a failure stops the server; WAL checkpoint on stop; backups on a timer |
| Server stays up with a full disk or a dead backup | The log says "Backup failed" with the reason; `check` and the app's "check this computer" report disk space |
| The port is open to the internet | Stations listen on the shop network only when asked (`--local` for this computer); a tunnel needs its own access control (docs/security/s5-station-api.md) |
