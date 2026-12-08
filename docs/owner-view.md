# Owner phone view, release 1

A read-only window for the owner's phone. **Off by default**, runs in the same Electron process and database, no cloud, no tracking, no listener of its own.

## Turning it on
Owner only (`settings.manage`): `getOwnerView`, `setOwnerView(enabled)`, `createOwnerPairing()`, `revokeOwnerDevice(id)`. Each change is audited (`ownerview.enable`, `.disable`, `.code`, `.revoke`). Switching off ends every phone's session at once.

## Transport-neutral design
`OwnerViewGateway.handle(request, clientKey)` takes one JSON request and returns one JSON result; it never throws. The transport (decided by the owner) only carries those two things and says who is asking (`clientKey`: an IP, a relay id, a Bluetooth address). `createOwnerViewGateway(db)` in `electron/owner-view.ts` is the one line to wire it.

| request | result |
|---|---|
| `{op:"pair", code, deviceName}` | `{deviceToken}` |
| `{op:"signIn", deviceToken}` | `{session, expiresAt}` |
| `{op:"signOut", session}` | `{}` |
| `{op:"salesToday", session}` | takings so far today: counts, billed, refunded, net, by method (minor units) |
| `{op:"dayClose", session, date?}` | the day-close figures and shifts (no profit, no cost) |
| `{op:"topItems", session, date?, limit?}` | best sellers (limit 1-50) |
| `{op:"lowStock", session}` | tracked items at or below reorder level |

Results are `{ok:true,data}` or `{ok:false, code, message, retryAfterSec?}` with codes `DISABLED`, `BAD_REQUEST`, `RATE_LIMITED`, `UNAUTHORIZED`, `PAIRING_INVALID`. Wrong credentials never say which part was wrong.

## Credentials
- **Pairing code**: 9 digits made in the app, valid 5 minutes, one at a time, burned after 5 wrong tries, only a salted scrypt hash is stored.
- **Device credential** `tbov1.<id>.<secret>`: 256-bit secret, only a salted scrypt hash is stored, constant-time compare, up to 10 phones, removable at any time.
- **Session** `tbos.<random>`: 8 hours, memory only (gone on restart), tied to a device that must still be active on every call.

## Limits and audit
Failed pair or sign-in: 5 per client per 15 minutes locks that client 15 minutes; 30 across all clients locks everyone's unauthenticated steps for 5 minutes. Audit: pair, sign-in, every read, removal; refused attempts at most once a minute per client so guessing cannot flood the log.

## Not in R1
Writes of any kind, customer data, profit or cost, push notifications, any network listener or transport, TLS (the transport's job), remote revocation from the phone.
