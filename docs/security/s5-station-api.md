# Threat model: the shop API over HTTP (S5)

Scope: `POST /api/pos/<method>` on the station server (ADR 0002). Status: written before the code; the PR that implements it must keep each "Control" true and has a test for each.

**Assets:** the sales, stock, customers and cash records; staff PINs; the ability to sell, refund, void, change prices, read reports.
**Who might attack:** someone on the shop wifi (a customer, a neighbour), a stolen or lost tablet, a former staff member, someone reaching the tunnel address, a malicious web page open in a browser on the shop network, an honest user on a bad connection.
**Not defended:** a person with the server computer or its disk, malware on it, an owner who exposes the port to the internet without a tunnel's own access control.

| # | Threat | Control (and the test) |
|---|---|---|
| 1 | Anyone on the network calls the API | Needs a station session from a paired station token; pairing needs a one-time code the owner makes (5 min, 5 tries). Without a session: 401, audited. |
| 2 | Guessing PINs through the API | Per-account lock-out shared by every session (not per connection), per station + address limiter, 429 with wait time, audited. Test: reconnecting does not reset the lock. |
| 3 | A counter does owner things (settings, staff, backup, audit) | Surface allow-list plus the station ceiling at `authorize`. Test: every non-listed channel is refused; every listed channel refused for a role/station that lacks the ability. |
| 4 | Office station sells, counter edits staff | Ceiling per kind (ADR 0001). Tested per kind. |
| 5 | A stolen tablet | Revoke the station: its session ends on the next request. Person sign-in ends after 15 idle minutes and when the session ends. The station token alone does not sell: a person must sign in with a PIN (counter, office). |
| 6 | Web page in another browser tab calls the API (CSRF / DNS rebinding) | Session only in `Authorization` header (never cookie, never query string); `Origin`/`Host` checks from ADR 0001; no CORS headers; JSON content type required. |
| 7 | Replay or double submit of a sale | `requestId` idempotency per session; checkout itself runs in one transaction. Test: same id returns the same answer and writes one sale. |
| 8 | Flooding the server so the shop's own till stalls | Per-session token bucket, 1 MB body cap, 100-session cap, failure limiter. Calls are synchronous and short; list calls keep their existing limits. |
| 9 | Data leaves in errors or logs | Errors are the plain messages handlers already give; no stack traces, no SQL, no paths over HTTP. PINs never logged or audited. `no-store` on all answers. |
| 10 | Path or file access through arguments | Methods that take a file path or open a dialog are not in the surface. |
| 11 | A station keeps working after removal or re-pairing | Stamp check per request (ADR 0001); test exists, extended to `/api/pos`. |
| 12 | Cleartext on the LAN | HTTP on a private network is readable by anyone on it. Documented; recommend a private/guest-isolated network or a tunnel with TLS; PINs are the only secret sent. A TLS option is future work. |
| 13 | Tunnel exposure | Same rules as the owner view: forwarded headers trusted only from this computer and only when a tunnel host is set; shared failure budget for tunnel clients. |
| 14 | Audit gaps | Every changing call is audited by the existing handlers with the person's name and now the station's; refused calls are audited at most once a minute per client. |

**Residual risk (owner's):** HTTP is not encrypted; wifi must be private; PINs should not be 4 digits of birth year; lost devices must be removed in the stations list.
**Cross-OS:** nothing here depends on the OS; the server runs the same on Windows, macOS and Linux (tests run on all three in CI).
