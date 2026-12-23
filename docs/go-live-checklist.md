# Go-live checklist

Two parts: what the rehearsal already proved (for the person setting up), and a plain checklist to follow on the customer's laptop after installing (for anyone).

---

## Part 1. Rehearsal result (2026-12-17)

`scripts/go-live-rehearsal.mjs` plays a whole fast-food day on a throw-away copy of the synthetic demo shop and checks every total. It never touches a real shop database. Run it yourself:

    npm run build -w @tillbase/core
    node scripts/go-live-rehearsal.mjs           # prints PASS or FAIL for each check; exit code 1 if any fail
    node scripts/go-live-rehearsal.mjs --sales 600   # a bigger day

**Result: 36 of 36 checks passed** on the default day (129 sales rung up, 0.6 s), on an empty extra day (0 extra sales) and on a busy one (600 tried). The same checks run in the test suite (`go-live-rehearsal.test.ts`, 4 tests), so a change that breaks a total fails the build.

What the day contained:

| Part of the day | What was done | What was checked |
|---|---|---|
| Opening | Demo shop, owner and cashier, open shift with a float, a first morning of sales | The seed itself, including a deal sold with its chosen parts |
| Selling | 120 ordinary sales: single items, sized drinks (stock kept per size), deals with a choice of main/side/drink, add-ons that use stock; paid in cash with change, by card, and split | Each sale's total equals a rolled-back quote of the same cart; paid - change = total; subtotal - discount + tax = total; lines add up to the total; every money column is a whole number |
| Running out | The demo's low-stock items run out during the day | A sale that cannot be covered is refused in full and leaves nothing behind (no sale, no stock movement, no payment) |
| Delivery | Every ingredient bought in before closing, on account | Stock goes up by exactly what was bought; the amount owed to the supplier goes up by the cost |
| Refund | One of two portions refunded in cash, food back in stock | Half the line paid back, stock restored by the exact quantity |
| Void | A sale voided | Marked void, ingredients back, counted once in the day close, never counted as cash taken |
| Day close | The report for the day | Billed = sum of sales; count; void counted once; net = billed - refunds; money by method adds up to net takings |
| Drawer | Expected cash, then closing with the counted cash | Expected = opening + cash sales + cash in - cash out; the day close agrees with the shift; no difference when counted correctly |
| Stock | All items | Nothing tracked below zero; sizes add up to the drink's total; no size negative; only per-size items have per-size movements; deals took stock from their parts |
| Safety copy | Backup on this computer and in a second place, then a late sale, then restore from the second place | No warning on the backup; after restoring every figure (day close, sales, stock, users, version) is exactly as at backup time and the late sale is gone; the shop opens and sells straight away |
| Always | After the day and after the restore | The database passes its own integrity and foreign-key checks |

No crash and no wrong total was found. The rehearsal did find one fault in the **demo seed itself**: the deal was sold with a field the till does not read (`bundle` instead of `components`), so its chosen parts were silently ignored. Fixed in this PR and covered by a test.

### What the rehearsal does not cover
Say these to the customer plainly; they are checked on site with Part 2.
- **A real receipt printer, cash drawer or barcode scanner.** No hardware here. The printer test page is sent over the network by the setup script (tested against a local socket, not a printer).
- **The screens.** It exercises the same engine the screens call, not the windows themselves.
- **Not played:** table/dine-in orders and tokens, delivery orders, customer accounts (khata), wallet and loyalty points, discounts that need a manager, multiple staff signing in and out, the phone view, a power cut in the middle of a sale.
- **Real data.** The customer's real menu, prices and tax rates are loaded separately (see `docs/private-menu-import.md`) and must be checked by a person.
- **One computer, one run.** Timings are for a laptop-class machine and say nothing about a slow disk.
- A rehearsal started just before midnight can straddle two days and report false differences; run it again.

---

## Part 2. Checklist for the customer's laptop

Follow in order. Tick each line. If something does not match, stop and ask; do not "fix" it by guessing. Nothing here needs technical knowledge unless it says "(helper)".

### A. Before you start
- [ ] The laptop is plugged in, the clock and date are right (shown at the bottom of the screen), and the time zone is the shop's.
- [ ] The receipt printer is switched on, has paper, and is on the same network as the laptop (or plugged in by USB). Write down its address if it has one (a printer usually prints it on a self-test page).
- [ ] You have the shop's menu file (a spreadsheet saved as CSV). **Keep it on the laptop's own folder, not inside the Tillbase program folder, and do not email or post it anywhere.**
- [ ] You know who the owner is and have chosen the owner's PIN with them: 4 to 8 digits, not a birthday, not 1234.

### B. First start (helper may do this with the owner)
- [ ] Install Tillbase and open it. On first run it asks for the owner's name and PIN. **Type the PIN yourself with the owner watching; do not write it on the laptop or send it in a message.** (Helper: the same can be done in a terminal with `node scripts/first-run-setup.mjs`.)
- [ ] **Business day cutoff.** If the shop stays open past midnight, choose the hour the new trading day starts (for example 4 means a sale at 1 a.m. still belongs to the day before). If the shop closes before midnight, leave it at midnight. Check it by asking: "What time do you count as a new day?"
- [ ] Shop name, currency and tax settings are right. Compare one price on the screen with the paper menu.

### C. Printer test
- [ ] **USB printer on a Windows laptop (no network):** follow `docs/printing.md`. Run `node scripts/first-run-setup.mjs --list-printers`, copy the printer's name exactly, then `--printer-only --system-printer "<name>" --drawer`. (A network printer: `--printer <address>` instead.)
- [ ] Press the printer test (in Settings, or with the setup command above). A page must come out, with the shop name, readable and not cut off at the sides. If it prints strange symbols, change the printer's driver to "Generic / Text Only" (see the printing guide).
- [ ] **Cash drawer:** the drawer's cable is in the printer. Press "Open drawer": it must click open. If it does not, try pin 5, then a longer pulse (printing guide). Ring a cash sale and a card sale: only the cash sale may open it.
- [ ] Ring one cheap item and print its receipt. Check the total, tax and the change on paper.
- [ ] Switch the printer off and ring another sale. **Note what the till does** (it should still let you sell; write down what message it shows). Switch the printer on and reprint the receipt. If the sale cannot be completed without the printer, tell the helper before opening.

### D. The menu
- [ ] Load the menu from the private file (the preview first; look at the number of items it says it will create). See `docs/private-menu-import.md`. **Copy the database file before the real import.**
- [ ] Open five items at random and compare name and price with the paper menu. Open each deal and check what is in it. Check one sized drink in each size.
- [ ] Items that must not be sold today are switched off or marked sold out.

### E. Staff
- [ ] Each cashier has their own account and PIN. Nobody shares the owner's PIN.
- [ ] Sign in as a cashier: they must not see reports, costs, settings or other staff.

### F. Safety copy (backup)
- [ ] In the backup screen, press "Back up now". It must say it worked.
- [ ] **Choose a second place**: a USB drive that stays plugged in, or a cloud-synced folder (Dropbox, Google Drive). Press "Back up now" again and check the file appears there.
- [ ] Write down where the second place is. Show the owner how to restore, but do not restore on the live shop unless something is really wrong.
- [ ] Run "check my data" (owner only, API `checkMyData`): it must say "Your data is healthy". A problem means take a backup, do not sell more than needed, and call the helper. Until the renderer has a button, the helper can run it from the developer console.
- [ ] Every evening the owner closes the day (see H) and checks that the backup message shows no warning.

- [ ] **Updating later:** install the newer version over the old one, then open Tillbase. Before it upgrades the data it saves a copy called "before update" in the backup list. Do not delete it. If the new version misbehaves, the helper can restore that copy (the backup screen, "before update") and reinstall the older version. If Tillbase says it could not make the copy, close it, free some space on the laptop, and open it again. Update at the end of a day, never in the middle of service.

### G. A practice day (before real customers)
- [ ] Open the shift with the opening cash. Count the drawer first.
- [ ] Ring: one single item paid in cash with change; one by card; one deal with a choice; one sized drink; one item with an add-on.
- [ ] Refund one item and void one sale. Check the receipts and that the stock changed.
- [ ] Close the shift: count the cash and enter it. The difference should be zero if you counted right.
- [ ] Open the day report: the total must equal the paper receipts you kept. If it does not, stop and ask.
- [ ] Close the program the normal way and open it again: the practice sales and the open shift are still there.
- [ ] **Before** the practice day, press "Back up now". **After** it, restore that backup (backup screen, choose the copy from before the practice) so the shop starts with clean books. This is also the restore rehearsal: afterwards the practice sales must be gone and the menu, staff and settings must still be there. Do this once, here, not on a live shop.
- [ ] Do not edit or delete anything in the database by hand.

### H. Every day
- [ ] Morning: sign in, open the shift, count the opening cash.
- [ ] Evening: close the shift, count the cash, read the difference. Print or keep the day report. Check the backup shows no warning.
- [ ] Weekly: check low stock and place supplier orders; look at what the owner's phone view shows if it is switched on (optional, `docs/owner-view.md`).

### I. If something goes wrong
- [ ] The till will not start: do not reinstall. Call the helper. The data is in the Tillbase data folder and in the backups.
- [ ] Wrong totals: stop selling on the till, write sales on paper, call the helper. Do not edit or delete anything.
- [ ] Laptop broken: install on another laptop, then restore the latest backup from the second place.

### J. Hand-over
- [ ] The owner can: open and close the shift, read the day report, refund, void, run a backup and say where the second copy is.
- [ ] The owner has the helper's contact and knows what to do in I.
- [ ] The owner's PIN has not been written anywhere the helper can see it afterwards.
