# Windows, macOS and Linux

What differs between the three systems and how Tillbase deals with it. The automatic tests run on all three (see `.github/workflows/ci.yml`: Ubuntu, Windows, macOS, Node 22 and 24). Items marked **manual** have no automatic test because they need real hardware or a real desktop; do them once on each system before a customer's go-live (docs/go-live-checklist.md).

| Area | Windows | macOS | Linux | How it is checked |
|---|---|---|---|---|
| **Where the data lives** | `%APPDATA%\Tillbase` | `~/Library/Application Support/Tillbase` | `~/.config/Tillbase` | `checkThisComputer()` flags cloud-synced folders (OneDrive, Dropbox, iCloud Drive, Google Drive, Box, Nextcloud), network shares and external disks, a full disk, a folder that cannot be written. `cross-os.test.ts` (all three) |
| **Folder names** | spaces, `&`, `'`, non-Latin letters | same | same | open, sell, back up and restore in folders called `My Shop (main)`, `دکان Café 店`, `a'b&c;d` (`cross-os.test.ts`) |
| **File names Windows refuses** | no `:` `*` `?` `"` `<` `>` `\|` | | | backup files are `tillbase-YYYY-MM-DD.sqlite`; `.partial` is renamed only when complete (`cross-os.test.ts`, `backup.test.ts`) |
| **Database durability** | WAL + `synchronous=FULL` | same | same | `cross-os.test.ts` and `durability.test.ts` check the settings on each system; the SIGKILL crash test runs on each runner |
| **Backups** | second folder can be a USB drive (`E:\`) or a mapped drive | `/Volumes/Name` | `/media/...`, `/mnt/...` | `backup.test.ts`; an unplugged drive gives a plain message. **manual:** a real USB stick |
| **Spreadsheets (CSV)** | Excel saves CRLF and often a byte-order mark | LF or old CR | LF | `cross-os.test.ts` imports all four forms and round-trips quotes, commas and non-Latin names |
| **USB / installed printer** | spooler RAW job through PowerShell (`WritePrinter`) | `lp -d name -o raw` | `lp -d name -o raw` | command shape per system in `system-print.test.ts` (fake runner). **manual:** a real printer |
| **Port/device printer** | `COM3` (made `\\.\COM3`) | `/dev/cu.Name` | `/dev/usb/lp0`, `/dev/rfcomm0`, `/dev/ttyUSB0` | path rules per system in `device-print.test.ts`; listing per system; **manual:** a real printer |
| **Network printer** | TCP 9100 | same | same | `printing.test.ts` with a local socket |
| **Bluetooth printer** | pair, then installed printer or outgoing COM port | pair, then `/dev/cu.*` or installed printer | `rfcomm bind` then `/dev/rfcomm0` | docs/printing.md. **manual** |
| **PDF fallback** | one-page PDF, no library, same bytes everywhere | same | same | `device-print.test.ts` (structure), `print-routing.test.ts` (saved file) |
| **Line endings in receipts** | printer gets LF/ESC/POS bytes; plain-text printers get CR LF | same | same | `device-print.test.ts` |
| **Stations over the network** | the firewall may ask to allow Tillbase on private networks: choose "Private". | the firewall may ask "accept incoming connections": Allow | `ufw`/`firewalld` may need the stations port open | docs/stations.md. **manual** |
| **Sleep** | set "never sleep" on the shop computer while open (Power options) | Energy Saver / Lock Screen | `systemd` sleep settings | docs/go-live-checklist.md. **manual** |
| **Installers** | NSIS `.exe` (x64) | `.dmg` (x64, arm64), unsigned unless a certificate is set | `.AppImage` / `.deb` | release workflow; **manual:** install and first run on each |

## "Check this computer"
`api.checkThisComputer()` (owner only, audited as `computer.check`) returns `{ ok, platform, findings: [{ severity: ok | warning | problem, code, message }], summary }`. Codes: `synced_folder`, `network_share`, `long_path`, `external_volume`, `writable`, `not_writable`, `disk_space`, `disk_nearly_full`, `disk_unknown`. It writes and removes one small test file in the data folder and changes nothing else. Needs a button in the app (W2).

## Known gaps
- No automatic test with a real printer, a real USB drive, a firewall prompt or an installer on any system.
- Unsigned macOS and Windows builds make the first-run warning screens appear; see docs/release.md.
- Linux needs the user to be in the group that owns a printer device (`lp`, `dialout`).
