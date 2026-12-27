# ADR 0002: The shop API over HTTP for counter and office stations (S5)

- Status: **Proposed** (implemented in the PR that follows this one)
- Date: 2026-12-25
- Builds on: [ADR 0001 Stations](0001-stations.md) phase S5, [stations.md](../stations.md), [REMOTE-API.md](../REMOTE-API.md)
- Threat model: [security/s5-station-api.md](../security/s5-station-api.md)

## 1. Context
ADR 0001 gave kitchen and bar screens a small HTTP API. A second counter or an office computer needs the real shop API: catalogue, quote, orders, checkout, refund, reports. That API already exists and already enforces permissions: it is `TillbaseApi` (`shared/api.ts`), implemented by `createHandlers` (`electron/handlers.ts`) and carried to the window over Electron IPC by channel name (`channels`). The window never touches the database.

Two things in `createHandlers` assume one person on one computer: the signed-in user is a single closure variable (`current`), and each handler calls `authorize(permission)` against that user alone.

## 2. Decision
### 2.1 One contract, two transports
`TillbaseApi` stays the only contract. A *transport* carries `(method, args)` and returns `{ ok, data }` or `{ ok: false, error }`.
- **IPC** (today): the preload bridge, unchanged.
- **HTTP** (new): `POST /api/pos/<method>` on the station server with a JSON body `{ "args": [...], "requestId": "..." }`, the station session in `Authorization: Bearer`, the answer as JSON `{ ok: true, data }` or `{ ok: false, code, message }`.
- **Typed client**: `createRemoteApi(transport)` in `shared/api.ts` returns a `TillbaseApi` whose every method calls the transport. A browser/PWA client (W2) gets the same typed object the window gets, so screens do not care which transport is under them. Methods are not generated code that can drift: the client is a Proxy over the same `channels` list the preload uses, and a test asserts the HTTP surface is a subset of `channels`.

### 2.2 A handler set per connection
Instead of rewriting 2000 lines to thread a user through every call, **each connected station session gets its own `createHandlers` instance**. Its `current` user is private to that connection, so one counter signing out does not sign out another, and the person at the server window is untouched. Services are stateless over the database, so instances share one SQLite file and, because the server is one process and SQLite calls are synchronous, no two calls interleave inside a transaction.
Two pieces of per-instance state must be shared or they become bypasses, and are passed in: the PIN lock-out (`UserService.attempts`) and the idempotency cache (2.5).
The receipt prefix stays `T1`: numbers come from one database counter, so there are no collisions and a shop's numbering is unchanged.

### 2.3 Two keys, again
Every call must pass both:
1. **The person's role** (`can(role, permission)`, as today).
2. **The station's ceiling** (`stationAllows(kind, role, permission)` from ADR 0001): a counter is at most manager-level and never settings, staff, audit or stations; an office never sells.
The ceiling is enforced at the one choke point every protected handler already goes through, `authorize(permission)`, through a hook given only to station instances. A method added later is therefore covered without anyone remembering to list it.
On top of that, an explicit **surface allow-list** (`stationApiSurface` in `shared/api.ts`) names the methods that can be called over HTTP at all. Everything not listed answers "not available on a station". Excluded for good: settings, staff and PIN reset, backup and restore, audit log, stations and printer management, owner-view pairing, updates, onboarding, "check this computer", anything that opens a file dialog or needs a path on the server.

### 2.4 Sign-in on a station
A station session is the *device*; signing in is the *person*, as on the server computer: `loginUsers`, `login(userId, pin)`, `logout`, `session`, `changeOwnPin` go through the instance. A signed-in person is signed out after 15 idle minutes (a constant, shown to the owner later) and when the station session ends. A wrong PIN counts against the account (shared lock-out) and against the station and network address (the existing limiter), and is audited as today.

### 2.5 A bad network must not double-charge
A tablet on bad wifi can lose the answer to `checkout` after the server committed it. A retry would sell twice. So every call may carry a `requestId` (the typed client adds one to each mutating call and keeps it across its own retries). The server remembers the last 200 answers per session for 10 minutes and returns the stored answer for a repeated id instead of running the call again. Reads are not cached.
There is **no offline queue**: if the server cannot be reached, nothing is sold, and the client says so in words (`SERVER_UNREACHABLE`: "Cannot reach the shop computer. Check it is on and on the same network."). A stale queue of sales replayed later would break stock, shifts and cash counts, and "the till says it sold" while the server disagrees is worse than a clear stop. The server computer keeps selling. (Kitchen screens already show "Not updating" and keep the last board.)

### 2.6 Limits
- Per session: a token bucket (20 requests per second, burst 60). Over it: `429 RATE_LIMITED` with `retryAfterSec`.
- Bodies: 1 MB. Answers: no limit, but list calls keep their own limits.
- Sessions: 100 at once (existing), 12 hours, ended at once when the station is removed or paired again.
- Same-origin and header rules of ADR 0001 apply (no wildcard CORS, `Bearer` header only, `Cache-Control: no-store`).

### 2.7 Audit
Existing handlers already audit every change under the person's name. On a station the entry also names the station ("Cashier A, at Counter 2") in its detail and summary, so a shop can tell which counter did what. Refused calls (surface, ceiling, wrong session) are audited as `station.denied`, at most once a minute per client, as now.

### 2.8 Printing and the cash drawer
A station can print to the shop's routed printers (receipt, kitchen, report) through the server: `printReceipt`, `printKitchenTicket`, `printDayClose`, `openCashDrawer` stay in the surface and pass the station id, so routing by station (ADR 0001 §print routing) applies. The paper comes out where the printer is, which is on the server's network.

## 3. What is not decided here (and why)
- **Offline stations / local queue:** rejected, see 2.5.
- **Push of every change to counters** (a live "stock changed" feed): stations poll the calls they show; the kitchen change counter exists already. A general feed is a later, separate change.
- **Browser app shell and PWA install:** screens are W2's. This work supplies the contract and the client.
- **Per-station language/currency:** the shop's settings apply to all stations.

## 4. Upgrade path
Off by default (the station server's switch). With no station made, nothing about the app changes. Existing single-computer shops see no migration (this stage adds no table) and no new prompt. A shop that turns stations on keeps its data file, receipt numbers and users.

## 5. Consequences
- Memory: one handler set per active counter/office session (measured in the PR; the cap of 100 sessions bounds it).
- A new way in to the shop's data exists whenever stations are on; the threat model lists what is done about it and what is left to the owner (a private network, a tunnel with its own access control, strong PINs).
- The same instance model is what the headless server (S6) needs, so S6 is a packaging step, not another rewrite.
