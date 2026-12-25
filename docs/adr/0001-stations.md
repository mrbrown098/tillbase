# ADR 0001: Stations

- Status: **Proposed** (the first parts are implemented in the Stage S pull requests; later parts are listed in "Phases")
- Date: 2026-12-23
- Builds on: [ARCHITECTURE.md](../ARCHITECTURE.md) (model B, phases 1 and 2), [DEPLOYMENT-MODES.md](../DEPLOYMENT-MODES.md), [owner-view.md](../owner-view.md)

## 1. Context

Tillbase today is one computer: the app, the database and the person at the counter are all in one place. Shops that grow need more screens looking at the same shop: a second counter, a kitchen screen, an office computer for stock and reports, and the owner's phone.

What must stay true, because it is why people choose Tillbase:
- It works with no internet and with no account. No cloud is required, ever.
- The data is a single SQLite file the shop owns.
- A shop with one computer must see no change, and must not be asked to do anything to upgrade.
- It has to be usable by an ordinary shop owner and run anywhere in the world: no assumption about country, currency, language, printer brand or network quality.

## 2. Decision

### 2.1 One server, many stations

- Exactly **one computer is the server**. It runs the Tillbase app (or later a headless build), holds the SQLite file, and is the **only process that ever writes to it**. Every other device is a **station**.
- A station is a screen, not a copy of the data. It shows what the server tells it and sends requests to the server. It stores nothing that matters if it is lost; removing a station never deletes shop data.
- A station is either the **packaged app** (a desktop app in "station" mode) or just a **browser** pointed at the server. Browser stations need no installation, which matters most for kitchen screens, tablets and phones.
- Where: the **shop network (LAN)** by default; **optionally** through the tunnel the owner already can set up for the owner view (a tunnel program on the server, see owner-view.md). There is no Tillbase-run relay and no mandatory cloud.
- The server computer is also a counter: the person at the server keeps using the app exactly as today.

### 2.2 Why a single writer, and what it costs

SQLite allows one writer at a time. We accept that and design around it instead of fighting it:
- One shop is a handful of stations and tens of writes per minute, far below what one SQLite writer in WAL mode handles (see performance-till.md).
- Because one process writes, there are **no write conflicts between stations** to merge. Two counters selling the last unit are serialised by the server: the second sale sees the stock the first one left, and the existing rule (stock may go negative, and the app says so) applies.
- The costs: the server computer must be on while the shop is open; if it is off, stations show "cannot reach the shop computer" and cannot sell. That is the honest behaviour for this model. Independent offline selling on several machines is a different design (sync, ARCHITECTURE.md model D) and is **not** part of this decision.
- The database file is **never** shared over a network drive. Only the server opens it.

### 2.3 Station kinds, names, permissions and screens

Each station has a **name** chosen by the owner ("Counter 2", "Kitchen", "Bar", "Office") and a **kind**. The kind decides the most the device may ever do (its ceiling), whoever is signed in on it:

| Kind | Typical device | Ceiling (what the device can do) | Screens it may open |
|---|---|---|---|
| `counter` | tablet or computer at a till | everything a cashier or manager may do: sell, orders, customers, shifts | checkout, orders, customers, shifts, receipts |
| `kitchen` | wall screen or tablet | read the kitchen queue; mark an order preparing, ready or served | kitchen board only |
| `bar` | wall screen or tablet | the same as kitchen, but only for the categories routed to this station | kitchen board only (filtered) |
| `office` | computer in the back | reports, stock, purchases, catalogue, customers, expenses; no selling | reports, stock, purchases, catalogue, customers |
| `owner_phone` | the owner's phone | read-only figures (the existing owner view) | owner view |

Rules:
1. **Two keys must both allow an action.** An action is allowed only if the station's ceiling allows it **and** the signed-in person's role allows it (`permissions.ts`). A cashier on an office station still cannot see profit; a manager on a kitchen station still cannot refund.
2. A **kitchen or bar station needs no person to sign in**: the device's pairing is its identity and its ceiling is tiny (see and update the queue). A wall screen with a PIN pad would be wrong. Every change it makes is audited with the station's name.
3. The **owner phone** is the existing owner view device. It is listed with the stations but stays in its own tables and its own read-only gateway. We do not give a phone more power by renaming it.
4. The server enforces all of this. A screen the renderer chooses to hide is a convenience, never the protection. The ceiling is a fixed table in core, not editable per station in this ADR (a per-station custom permission set is deferred until someone needs it, because "which of 30 switches" is a poor question for a shop owner).
5. Which **screens** a kind shows is data returned with the station's identity, so the renderer can build its menu from it. The renderer is the only place that draws screens.

### 2.4 Authentication

Two layers, because a device and a person are different things.

**Device pairing (the station is allowed to talk to the server).** Same as the owner view, on purpose, so the owner learns one thing:
1. In the app the owner chooses "Add a station", gives it a name and a kind. The server creates the station and a **one-time pairing code**: 6 digits, valid 5 minutes, burned after 5 wrong tries, stored only as a slow salted hash (scrypt).
2. On the new device the person opens the server's address (or the station app) and types the code.
3. The server answers once with a **station token** (random, 256 bits). Only its hash is stored. The device keeps the token (browser storage or the app's store). Losing the token means pairing again.
4. The owner can see all stations with "last seen", and **remove** any of them: the token stops working immediately.

**Person sign-in (a person at a counter or office station).** The same PIN login the app has today, over the station's connection. The session is held by the server, bound to the station, expires, and the person's role is **re-read on every request**, so a demoted or removed user loses access at once. Wrong PINs are limited per station and per person.

Transport security is stated honestly (see DEPLOYMENT-MODES.md "Security explanations"): plain HTTP on the shop WiFi is not encrypted and the app says so next to the control; through a tunnel the traffic is HTTPS. A browser cannot pin a certificate, so browser access is never described as secure unless a real certificate is in place. Tunnel traffic gets its own sign-in rate limit, separate from the shop network (already built for the owner view).

### 2.5 Reconnect

- Stations treat the connection as unreliable. Every request has a timeout and a clear message ("Cannot reach the shop computer. Check that it is on and on the same WiFi").
- A **kitchen board** keeps showing the last list it received, marked "not updating", and refreshes itself the moment the server answers again. It never invents or drops a ticket on its own.
- Live updates use **Server-Sent Events** with **polling as the fallback**. Both read the same cursor (a counter of changes). After any gap the station asks "has anything changed since cursor N?" (a cheap call) and then reloads the board, which is small. There is no replay of individual events, so nothing can be missed or applied twice. No update is lost and none is applied twice, because a status change is "set to X" (idempotent) and the cursor only moves forward.
- A station that is told its token was removed goes back to the pairing screen.

### 2.6 Conflicts

With a single writer there are no merge conflicts, only **races**, handled by rules rather than merging:
- **Same order, two people.** Kitchen status changes are "set to X". If two stations set different values, the last one the server received wins and both see the result at the next update. Every change is in the audit log with its station.
- **Order paid or cancelled while the kitchen is working on it.** The kitchen feed shows it as cancelled or paid; the server never loses the ticket silently.
- **Stock.** As in 2.2: serialised by the server; negative stock is allowed and flagged.
- **Edits in the app.** Editing an open order uses the existing checks (an item already sent needs permission). A station sending a stale edit gets a plain refusal ("This order changed. Reload"), not an overwrite.
- **Clocks.** Only the server's clock is used for anything stored. A station's clock is never trusted.

### 2.7 Printing across stations

Printers belong to the **server's world**, not to a station: the server (which can be the same computer a printer is plugged into) sends bytes to a printer. A station asks the server to print and the server **routes** the job: a kitchen ticket goes to the kitchen printer, bar items to the bar printer, the receipt to the receipt printer, by station and by category. With no printer set, there is a PDF fallback. Details in the print-routing PR and docs/printing.md. This keeps drivers, USB and Bluetooth pairing on one machine rather than every station.

### 2.8 Upgrade path for single-computer shops

1. **Additive migrations only.** New tables for stations, kitchen changes and printers; nothing existing is altered in a way that old data cannot survive. Every migration has a fixture test that upgrades a database from the previous version and checks that sales, stock and customer totals are identical.
2. **Off by default.** No server port opens, no station exists, nothing changes in the screens until the owner adds a station. A shop that never does so behaves exactly as before, including with its existing single printer (it becomes the default printer, with no setting changed).
3. **Backup first.** Turning the first station on takes a backup and says where it is (the existing pre-update/backup machinery).
4. **Version handshake.** A station reports its app and API version. A server refuses a station it does not understand with "Update this station to version X". A station never writes to a database it does not understand.
5. **Way back.** Turning stations off, or removing all of them, returns the shop to exactly today's behaviour. Data is never deleted by turning anything off.

## 3. Phases

| Phase | What | State |
|---|---|---|
| S0 | This ADR | this change |
| S1 | Stations data model and pairing | Stage S PR |
| S2 | Kitchen display feed (SSE + polling), ready/served back | Stage S PR |
| S3 | Print routing (kitchen / bar / receipt printers, USB, network, device path, PDF fallback) | Stage S PR |
| S4 | Cross-OS checks (Windows, macOS, Linux): printing, backups, paths | Stage S PR |
| S5 | Counter and office stations: the full `TillbaseApi` over HTTP, per-connection sessions (the `current`-user variable in `handlers.ts` and the fixed terminal prefix `"T1"` must go first, as DEPLOYMENT-MODES.md says) | **Not started** |
| S6 | Headless server build and station app mode | **Not started** |

S1 to S4 give a working kitchen screen and printer routing without S5: the kitchen and bar stations need only a tiny ceiling. S5 is the large step and is deliberately separate, because it changes how the whole handler layer holds sessions.

## 4. Alternatives considered

1. **Peer-to-peer sync between full copies (every till has its own database).** Best for long offline periods, but needs a conflict design, a sync log and clock handling (ARCHITECTURE.md model D). Rejected for now: far more risk for the common case of one shop with a working WiFi. Not excluded for later.
2. **A hosted Tillbase cloud.** Rejected: mandatory cloud and a subscription are against the product's promise, and shops with poor internet would stop working.
3. **PostgreSQL server.** Unneeded for one shop; recorded in ARCHITECTURE.md 6.3 as an option if a customer ever needs it.
4. **A shared database file on a network drive.** Rejected: SQLite file locking over network shares is unreliable and corrupts data.
5. **Per-station custom permission sets.** Deferred (2.3, rule 4).
6. **Kitchen screens with PIN login.** Rejected: wrong for a wall screen; a narrow device ceiling plus audit is the better trade.

## 5. Consequences

- Good: no cloud, no conflict engine, the data stays in one file, one-computer shops are untouched, and the kitchen screen and print routing arrive early.
- Costs: the server computer is a single point of failure for stations. The mitigation is the existing backups, the "check my data" command and a documented restore drill; a second machine is not kept in sync.
- Risks to watch: someone on the shop WiFi guessing at pairing (limited by 5-minute codes, burn-after-5-tries, and per-address limits); plain HTTP on the LAN (stated openly, tunnel recommended outside the shop); a sleeping server laptop (documented in the go-live checklist).
- Not claimed: this ADR makes no statement about legal, tax or regulatory requirements for any country.

## 6. Addendum (implementation notes, S1)

- **Station management and settings stay on the server computer.** No station kind can change settings, staff, the audit log or other stations; these abilities are not in any ceiling.
- **One live pairing code at a time**, shared in shape and limits with the owner phone view (9 digits, 5 minutes, 5 wrong tries, slow hash). A new code replaces the previous one, so a device never has to guess which code is meant. Pairing a paired station again replaces its token.
- Station tokens look like `tbst1.<station id>.<secret>`; owner phone credentials (`tbov1...`) are not accepted as station tokens, and the reverse.

> Update 2026-12-25: S5 is specified in [ADR 0002](0002-station-api-over-http.md).
