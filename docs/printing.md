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

## Several printers: kitchen, bar, receipt
The one printer in the printer settings stays the default. If you do nothing else, everything prints there, exactly as before.

To use more than one, add named printers (owner only: `savePrinter`) and say where each kind of slip goes (`setPrintRoute`):

| A printer is connected by | What to give | Typical use |
|---|---|---|
| **network** | address (like 192.168.1.50) and port (9100) | most Ethernet and WiFi printers |
| **installed on this computer** | the name the system lists | USB printers on Windows, macOS, Linux, and Bluetooth printers the system has paired |
| **port or device** | `COM3` (Windows), `/dev/usb/lp0` or `/dev/rfcomm0` (Linux), `/dev/cu.Name` (macOS) | USB-serial and Bluetooth-serial printers |

Kinds of slip: **receipt** (sales, refunds, statements), **kitchen** (tickets), **report** (day close). For kitchen tickets you can also choose a **category**, so drinks go to the bar printer and food to the kitchen printer; one order with both prints two slips, each headed with its printer's name ("BAR  #12"). A second counter's receipts can go to its own printer (by station; this takes effect when counter stations can sell, ADR phase S5).

The first matching route wins: kind + station + category, kind + category, kind + station, kind, then the default printer. A printer that is removed takes its routes with it, and those slips go to the next match.

**Test a printer:** `testPrinter(id)` prints a test slip on that one printer (and pulses its drawer if you ask). `"default"` is the printer from the printer settings.

**Language:** *ESC/POS* is what nearly every receipt printer speaks, including Epson, Xprinter, Rongta, Munbyn, Bixolon, and Star printers in their ESC/POS emulation (the factory setting on most). Choose *plain text* only for a printer that does not understand ESC/POS (a text-only or dot-matrix printer): it gets the words with no pictures, no cutter and no drawer. Star printers set to StarPRNT or Star Line mode, label printers (ZPL, TSPL) and receipts with Urdu, Arabic, Chinese or other non-Latin scripts are not supported by the printer path (the character table only has Latin letters).

### Bluetooth
Tillbase does not talk Bluetooth itself. It uses what the operating system has made of the pairing:
- **Windows:** pair the printer in Settings; Windows then makes either an installed printer (use *installed*) or a COM port (Settings, Bluetooth, More options, COM ports: use the *outgoing* port, like `COM5`, as a *port or device* printer).
- **macOS:** pair it; it appears as `/dev/cu.<name>` (use *port or device*) or as an installed printer.
- **Linux:** pair with `bluetoothctl`, then `sudo rfcomm bind 0 <printer address>` and use `/dev/rfcomm0`. The user running Tillbase must be in the group that owns the device (usually `dialout`).
Bluetooth printers can sleep and drop the connection; if a slip fails, switch the printer on and print again. Not tested on real Bluetooth printers.

### No printer at all: PDF copy
Switch on *save slips as PDF when there is no printer* (`setPrintPdfFallback(true)`, off by default). A slip that has nowhere to go, or whose printer failed, is also saved as a PDF in the `printouts` folder in the app's data folder (the newest 200 are kept), and the answer carries `savedTo`. The PDF is one page as wide as the paper, in a fixed-width font. Latin letters only: other scripts show as `?`. Screens that already open the system print window on `no_printer` keep doing so.

## For developers
- Sending to an installed printer: `sendToSystemPrinter(name, bytes)` in `packages/core/src/system-print.ts` (Windows: spooler `WritePrinter` with the RAW data type through PowerShell, the printer name and the job file passed in environment variables, never in the script text; others: `lp -d <name> -o raw`). `listInstalledPrinters()` lists names (`Get-Printer`, or `lpstat -e`).
- One test page for the app and the script: `printerTestJob(storeName, options)` in `packages/core/src/printer.ts`.
- Drawer pulse: `drawerKickBytes(pin, pulseMs)` = `ESC p m t1 t2` (`m` 0 for pin 2, 1 for pin 5; on for t1 x 2 ms; off 500 ms). Settings `printer.drawerPin` and `printer.drawerPulseMs`, validated in `PrinterConfigService`.
- API: `getPrinter`, `setPrinter({ transport, systemName, drawerPin, drawerPulseMs, ... })`, `listSystemPrinters`, `printTestPage(openDrawer?)`, `openCashDrawer`. A print never throws: it answers `printed`, `no_printer` or `failed` with a message.
- Routing: `PrintRouting` in `packages/core/src/print-routing.ts` (printers, routes, `resolve(kind, { stationId, categoryId })`, `splitTicket`). Tables `printers`, `print_routes` (migration 25). Device writes: `writeToDevice` / `normalizeDevicePath` / `listDevicePrinters` in `device-print.ts` (a path must match a short list of printer-device shapes, so the app can never write to an ordinary file). PDF: `textToPdf` in `pdf-text.ts` (no library).
- API (owner only, audited): `listPrinters`, `savePrinter`, `removePrinter`, `setPrintRoute`, `setPrintPdfFallback`, `testPrinter`, `listDevicePorts`.
