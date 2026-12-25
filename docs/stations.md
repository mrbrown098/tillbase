# Stations (kitchen screens and more)

Design: [ADR 0001](adr/0001-stations.md). This page is how to use what is built and what is not.

**Built:** adding and pairing stations, the kitchen/bar screen feed (live stream with polling fallback), "ready/served" coming back, a built-in kitchen screen for any browser.
**Not built yet:** counter and office stations selling or reporting over the network (phase S5), a headless server (S6), renderer screens for managing stations (W2 builds those from the API below).

## For the shop owner (on the shop computer)
1. Settings, Stations: switch stations **on**. Choose "this computer only" or "other devices on the shop's WiFi". Off by default.
2. Add a station: give it a name ("Kitchen") and a kind (kitchen, bar, counter, office). A code like `123-456-789` appears. It works for 5 minutes, once.
3. On the kitchen tablet or any computer on the same WiFi, open `http://<shop computer address>:8788` in the browser and type the code. The screen then shows the kitchen queue by itself. Tap **Start**, **Ready**, **Served**.
4. A bar screen can be limited to categories (for example only Drinks). With none chosen a screen shows everything.
5. To remove a screen, remove the station: it stops working at once. Pair again with a new code if a tablet is lost or reset.

Please know:
- On the shop WiFi the traffic is **not encrypted**. Use a WiFi password, and do not give the pairing code to anyone.
- The shop computer must be on, and the Tillbase app open, for screens to work. If it is off they show "Not updating".
- Three things can lock a screen out, on purpose: a wrong code five times (wait 15 minutes), too many wrong tries from the tunnel (wait 5 minutes), and removing the station.
- Outside the shop: the same optional tunnel idea as the phone view (docs/owner-view.md). Set the tunnel host for stations separately; the tunnel must point at the stations port. It is optional, the shop computer must be on, and it is only as safe as your tunnel account.

## Behaviour a kitchen should know
- Every **line has its own status** (new, preparing, ready, served). A screen changes only the lines it can see: the bar marking its drinks "Ready" does not mark the kitchen's food ready. The order as a whole is as far along as its least advanced line, so it is "ready" only when every line is. Lines added later start as "new" while earlier ones keep their progress.
- **Bump** (served) takes a ticket off that screen. **Recent** lists what that screen served in the last 30 minutes, and **Recall** brings a ticket back as "ready". Both are per screen: the kitchen's bump does not hide the bar's lines. A cancelled order cannot be recalled. Repeating a bump or a recall (a double tap, a slow connection) is harmless.
- Adding items to a served order puts it back on the board as **new**.
- A cancelled or paid order disappears from the board at the next update.
- The board never shows customer names, phone numbers, addresses or prices.
- Times on the board come from the shop computer's clock, not the tablet's.

## HTTP interface (for W2 and other clients)
All calls: `POST /api/station/<op>` with `Content-Type: application/json`, small JSON body. The session goes in `Authorization: Bearer <session>`; a session in the body is ignored. Replies: `{ ok: true, data }` or `{ ok: false, code, message, retryAfterSec? }`. Status codes: 400 BAD_REQUEST, 401 UNAUTHORIZED / PAIRING_INVALID, 403 FORBIDDEN, 429 RATE_LIMITED (with `Retry-After`), 503 DISABLED.

| op | body | result |
|---|---|---|
| `pair` | `{ code }` | `{ token, station, apiVersion }`. Keep the token; it is shown once. |
| `connect` | `{ token }` | `{ session, expiresAt, station, apiVersion }`. A session lasts 12 hours, in memory only. On 401 here, the station was removed: go back to pairing. |
| `me` | | `{ station, apiVersion }` |
| `board` | | `{ cursor, serverTime, tickets: [{ orderId, token, type, tableLabel, note, sentAt, status, items: [{ name, qty, variant?, modifiers, options, components, note }] }] }` |
| `changes` | `{ since }` | `{ cursor, changed }` (cheap, for polling every 2 to 3 seconds) |
| `setStatus` | `{ orderId, status }` | `{ token, from, to }`. `status` is `new`, `preparing`, `ready` or `served`. Setting the same value again is safe. |

**Live stream:** `GET /api/station/events` with the same Bearer header (use `fetch` and read the body; a browser `EventSource` cannot send a header, and a session in the address would leak into logs). It sends `event: cursor` with `{"cursor":N}` at once and whenever the board changed (then call `board`), `: ping` every 15 seconds, and `event: end` when the station is removed or the server stops. If the stream drops, reconnect, and poll `changes` meanwhile. A cursor only moves forward; after any gap, just call `board`.

**Owner API (`TillbaseApi`, owner only, audited):** `listStations`, `addStation`, `newStationCode`, `renameStation`, `removeStation`, `getStationServer`, `setStationServer({ enabled, port, lan, tunnelHost? })`, `setStationCategories(stationId, categoryIds)`. `getStationServer()` also returns whether the listener is really up and why not, if it is not.

### Line and bump operations
`POST /api/station/<op>` with the session in the `Authorization: Bearer` header:
- `itemStatus` `{ orderId, itemIds[], status }` marks chosen lines (at most 200), all of which must be on this screen's board.
- `bump` `{ orderId }` marks every line this screen can see "served".
- `recent` `{}` returns the board shape for tickets this screen served lately.
- `recall` `{ orderId }` returns those lines to "ready".
Every board line now carries `id` and `status`. `setStatus` still works and sets every line the screen can see. Changes are audited as `kitchen.status`, `kitchen.bump` and `kitchen.recall` with the station's name.

### Threat notes (line status)
A station can only touch lines it can see (its categories), checked on the server for every call, so a bar cannot change kitchen lines by guessing ids. Ids are checked to belong to the order. Counters offices and unpaired devices get 403 or 401 as before. Bump and recall carry no personal data and no prices. The worst a stolen kitchen token can do is move tickets forward or back; it cannot read customer data, sell, refund or change settings. Revoking the station cuts it off at its next request.

## What is stored
Tables `stations`, `station_pairings`, `station_config`, `station_categories`, `kitchen_events` (migrations 23 and 24). Only hashes of the pairing code and the station token are stored. `kitchen_events` is a change counter (last 5,000 kept), written by database triggers on the order tables, so every way an order changes is covered.

## Limits and open items
- Not tested on a real kitchen tablet, and not through a real tunnel.
- Status is per line, and a bar and a kitchen each bump their own lines (above). There is no "undo" of a bump after 30 minutes; the order stays served.
- Printing a ticket when an order is sent is the print-routing change (docs/printing.md).
- No renderer screen yet for adding stations (W2).
