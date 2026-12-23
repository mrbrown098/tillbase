# Receipt printer and cash drawer

Tillbase prints receipts, kitchen tickets and statements straight to a thermal receipt printer (the kind that speaks ESC/POS: Epson TM, Xprinter, Rongta, Star in its Epson mode and most others sold for shops). It can also open the cash drawer plugged into that printer. No internet is used. There are two ways to reach the printer:

| Way | When to use it |
|---|---|
| **Installed printer (USB)** | The printer is plugged into this computer with a USB cable. Works with no network at all. **This is the way for a Windows laptop.** |
| **Network printer** | The printer has a network cable or WiFi and an address like `192.168.1.50` (port 9100). |

Which one is used is a printer setting (`transport`: `system` for the installed printer, `network` for the address). If no printer is set up, Tillbase falls back to the normal print window, and a sale is never held up by a printer problem.

> **Not tested on real printers yet.** The code paths are tested with a stand-in for the print service, and the Windows raw-printing script has not been run on a real Windows machine and printer by the developers. Do the printer test in the go-live checklist on the customer's own laptop, with the owner watching, before opening day.

## A USB printer on Windows (no network)

1. **Plug in and switch on** the printer. Windows normally adds it by itself. If the printer came with a driver disc or download, install it (any ESC/POS or "Text Only" driver is fine; the next step shows the safe choice).
2. **If it does not show up** in *Settings, Bluetooth & devices, Printers & scanners*, add it by hand: *Add device*, then *Add manually*, *Add a local printer or network printer with manual settings*, *Use an existing port* **USB001** (the "Virtual printer port for USB"), manufacturer **Generic**, printer **Generic / Text Only**. Give it a short name without odd characters, such as `POS-80`.
3. **Find the exact name.** In a terminal in the Tillbase folder: `node scripts/first-run-setup.mjs --list-printers`. It prints the names of the installed printers, one per line. (The app's printer settings list the same names.) Copy the name exactly.
4. **Test it.** With Tillbase closed:
   `node scripts/first-run-setup.mjs --printer-only --db "%APPDATA%\Tillbase\tillbase.sqlite" --system-printer "POS-80" --drawer`
   A test page must come out with the shop name, the paper width and a line of digits that reaches both edges, and the drawer must click open. The setup script saves the printer for the app too. (On a brand new laptop the same options work in the first-run setup command: add `--system-printer "POS-80"` to it. The app's own printer settings have the same test button.)
5. **Why it works without a network:** Tillbase writes the receipt to the Windows print queue as a *raw* job, so the driver does not redraw it and the printer receives the ESC/POS commands as they are.

### If it prints strange text or symbols instead of a receipt
The queue is turning the commands into text. Change the printer's driver to **Generic / Text Only** (*Printer properties, Advanced, Driver, New driver*) or to the maker's ESC/POS driver, and test again.

### If nothing comes out
- **"Could not find a printer called ..."**: the name was typed differently from the Windows list, or the printer was renamed. List the names again and copy it exactly.
- **"The printer ... would not take the receipt"**: it is off, paused, out of paper, or the cover is open. Open *Printers & scanners*, open the printer's queue and check it is not paused or "offline".
- A stuck job in the queue blocks the next ones: open the queue and cancel all documents.

## The cash drawer
Plug the drawer's cable into the **printer** (the small RJ11/RJ12 socket marked "DK" or "Drawer"), not into the computer.
- *Settings, Printer*: switch on **open the drawer on cash sales**. The drawer then opens when a sale (or refund) paid in cash is printed. A card sale never opens it. The **Open drawer** button and the test page's "also open the drawer" open it on demand.
- **Pin and pulse:** almost every drawer is wired to the printer's pin 2 and needs a 50 ms pulse, which is the default. If the drawer does not open, try pin 5 (`drawerPin`, or `--drawer-pin 5` in the setup command) and then a longer pulse (`drawerPulseMs`, 20 to 500; try 100 to 200).
- A drawer that clicks but does not slide open is locked: turn its key to the unlocked position.

## macOS and Linux
Tillbase hands the bytes to the system's CUPS print queue with `lp -o raw`. Add the printer as a *Raw* queue (or the "Generic / Text Only" driver) and use `--list-printers` to see its name.

## What is not supported
Bluetooth and serial (COM) receipt printers, label printers, and printers that cannot take raw ESC/POS. For these use the print window (receipts then come out through the normal Windows driver, without the drawer pulse).

## For developers
- Sending to an installed printer: `sendToSystemPrinter(name, bytes)` in `packages/core/src/system-print.ts` (Windows: spooler `WritePrinter` with the RAW data type through PowerShell, the printer name and the job file passed in environment variables, never in the script text; others: `lp -d <name> -o raw`). `listInstalledPrinters()` lists names (`Get-Printer`, or `lpstat -e`).
- One test page for the app and the script: `printerTestJob(storeName, options)` in `packages/core/src/printer.ts`.
- Drawer pulse: `drawerKickBytes(pin, pulseMs)` = `ESC p m t1 t2` (`m` 0 for pin 2, 1 for pin 5; on for t1 x 2 ms; off 500 ms). Settings `printer.drawerPin` and `printer.drawerPulseMs`, validated in `PrinterConfigService`.
- API: `getPrinter`, `setPrinter({ transport, systemName, drawerPin, drawerPulseMs, ... })`, `listSystemPrinters`, `printTestPage(openDrawer?)`, `openCashDrawer`. A print never throws: it answers `printed`, `no_printer` or `failed` with a message.
