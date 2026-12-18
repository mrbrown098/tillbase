# Owner phone view

A read-only window for the owner's phone: today's sales, the day close, best sellers and low stock. It **cannot change anything** (no sales, prices, stock or staff) and does not show profit, cost, customers or PINs.

- **Off by default.** Nothing listens on the network until the owner switches it on.
- It runs inside the Tillbase app on the shop computer and reads the shop's own data. There is no cloud service, no account and no tracking.
- The shop computer must be on, with Tillbase open, for the phone to see anything.

The first half of this page is for the owner (plain steps). The second half is for whoever sets it up or builds on it.

---

## For the owner

### Open it on your phone, on the shop's WiFi

You need: the shop computer with Tillbase open, and a phone connected to **the same WiFi** as that computer.

1. **Switch it on.** On the shop computer, sign in as the owner and open *Settings, Phone view*. Turn **Phone view** on.
2. **Allow the shop's WiFi.** In the same place, turn on **Let phones on this WiFi connect**. (If it stays off, only the computer itself can open the page. That is the safest setting and is right if you only plan to use a tunnel, see below.) The port number can stay as it is (8787).
3. **Find the computer's address.** The page on the phone needs the computer's address on your WiFi, something like `192.168.1.20`.
   - Windows: open *Settings, Network & internet, Wi-Fi*, click your network, and look for **IPv4 address**.
   - Mac: open *System Settings, Network, Wi-Fi, Details* and look for **IP address**.
4. **Allow it through the firewall, once.** The first time, Windows or macOS may ask whether Tillbase may accept connections. Allow it on **private networks** only (not public ones).
5. **Open the page on the phone.** In the phone's browser, type `http://` then the address, then `:8787`, for example `http://192.168.1.20:8787`. You should see the Tillbase page asking for a code.
6. **Pair the phone.** On the computer, in *Settings, Phone view*, press **Make a code**. Type that code on the phone, give the phone a name ("My phone") and press **Connect**. The code works for 5 minutes and only once.
7. **Done.** The phone now shows today's sales. Pressing **Refresh** updates it. You can save the page to the phone's home screen.

To stop a phone: *Settings, Phone view*, press **Remove** next to it. To stop everything: turn **Phone view** off.

### Things to know

- **Use it on a WiFi you trust.** On the shop's WiFi the page is plain `http`, so the numbers are not encrypted between the computer and the phone. Anyone who can join that WiFi could, with effort, watch them. Do not turn it on for a shared or public WiFi, and keep the shop WiFi password private.
- The computer's address can change (after a router restart, for example). If the page stops opening, check the address again, or ask your router's settings to always give the computer the same address.
- Five wrong tries in a row (a wrong code or an unknown phone) lock that device out for a while. This is on purpose.
- Every pairing, sign-in and look at the numbers is written to the audit log, so you can see what happened.
- If a phone is lost, remove it in *Settings, Phone view* straight away.

---

## Optional, owner's decision: use it away from the shop

By default the phone view works only on the shop's WiFi. Seeing the numbers from outside the shop needs a way to reach the shop computer from the internet. **This is optional and is the owner's decision.** Tillbase does not set it up, does not use any online service of its own, and does not need it. If you do nothing, nothing is exposed.

Two free options that other people use are below. They are separate products with their own terms, accounts and security; read their own instructions first, because the steps and menus change.

**Whichever you choose:**
- Turning on a tunnel makes the page reachable from outside the shop. The sign-in still needs a paired phone, but you are now relying on that and on the tunnel provider. If you are not sure, leave it off.
- Remove old phones, and turn **Phone view** off when you do not need it.
- With the tunnel switched on in Tillbase's settings (see "Tunnel mode" below), each phone gets its own wrong-code lock-out. Anyone guessing can still make the whole phone view refuse new sign-ins for a few minutes after 30 wrong tries across all phones; they cannot get in by guessing.

### Option 1: Tailscale (a private network for your own devices)

Only devices you sign in to your own Tailscale account can reach the computer. Nothing is open to the whole internet.

1. Install Tailscale on the shop computer and on your phone, and sign in with the same account on both.
2. In Tillbase, *Settings, Phone view*: turn **Phone view** on. Leave **Let phones on this WiFi connect** off if you use Tailscale's `serve` feature (step 3, option A), or turn it on for step 3, option B.
3. Either
   - **A (recommended):** on the shop computer run `tailscale serve --bg 8787`. Tailscale then gives your devices a private `https://` address ending in `.ts.net`; open that on the phone. Check `tailscale serve --help` if the command has changed.
   - **B:** turn on **Let phones on this WiFi connect**, and on the phone open `http://` followed by the computer's Tailscale address (shown in the Tailscale app, starts with `100.`) and `:8787`.
4. Pair the phone as in the WiFi steps above.

### Option 2: Cloudflare Tunnel (a public web address that points to the computer)

This gives the page a web address anyone on the internet can open (they still need a paired phone to see numbers). Prefer Option 1 if you are unsure.

1. Install Cloudflare's `cloudflared` on the shop computer (from Cloudflare's own site).
2. In Tillbase, *Settings, Phone view*: turn **Phone view** on and leave **Let phones on this WiFi connect** off.
3. For a quick, temporary test, run `cloudflared tunnel --url http://localhost:8787`. It prints an `https://` address; open it on the phone. The address changes each time. For a permanent address, follow Cloudflare's instructions for a named tunnel, which needs a free Cloudflare account and a domain.
4. Pair the phone as above. When you finish, stop the `cloudflared` program: the tunnel closes.

---

## For developers

### Pieces
- `packages/core/src/owner-view.ts`: `OwnerViewService` (switches, devices, pairing), `OwnerViewGateway` (one JSON request in, one result out, never throws), `FailureLimiter`.
- `packages/desktop/electron/owner-view-server.ts`: `OwnerViewServer`, the HTTP transport (plain `node:http`). `sync()` makes the listener match the settings; `close()` stops it. `main.ts` creates it, calls `sync()` at start-up and whenever the owner changes a setting (`ownerViewChanged` hook), and closes it on quit.
- `packages/desktop/electron/owner-view-page.ts`: the small built-in page, used only when the portal's built folder is not there. Its folder is `TILLBASE_PORTAL_DIR`, else `resources/portal` (installed) or `packages/portal/dist` (development).

### Settings (owner only, `settings.manage`, all audited)
`getOwnerView()` returns `{enabled, port, lan, devices, listening, problem, urls}`: `listening` says whether the listener is really up, `problem` says in plain words why not (for example the port is taken), and `urls` are the addresses to type on the phone (this computer's only, or each of its network addresses when the shop-network option is on). The set calls return the same status after the listener has been brought up or stopped. `getOwnerView()` also returns `tunnelHost` (null while tunnel mode is off), `sessionHours` and `idleMinutes`. `setOwnerView(enabled)`, `setOwnerViewTunnel(host, sessionHours, idleMinutes)` (see "Tunnel mode"), `setOwnerViewNetwork(port, lan)` (port 1024 to 65535, default 8787; `lan` false binds `127.0.0.1`, true binds `0.0.0.0`), `createOwnerPairing()`, `revokeOwnerDevice(id)`. Audit actions: `ownerview.enable`, `.disable`, `.network`, `.tunnel`, `.code`, `.pair`, `.signin`, `.read`, `.denied`, `.revoke`. Switching off ends every session and stops the listener.

### Tunnel mode
Off by default (`tunnelHost` null). The owner's tunnel program (Cloudflare Tunnel or Tailscale) runs on the same computer and connects to the listener from `127.0.0.1`. Tunnel mode changes how a request is read, and only when all of these hold: a tunnel host is set, the connection comes from loopback, and the request carries `X-Forwarded-For`. Otherwise no forwarded header is read at all (a forged `X-Forwarded-For` with tunnel mode off changes nothing).

- **Phone address / lock-out key:** the last `X-Forwarded-For` entry (the one the tunnel wrote itself; anything the caller put before it is ignored). IPv6 is reduced to its /64, because a phone's IPv6 address changes within it. Each phone therefore has its own failed-attempt count.
- **Public host:** `X-Forwarded-Host`, else `Host`, must equal the owner's tunnel host, else 421.
- **https only:** `X-Forwarded-Proto` must be `https`, else 403.
- **Origin:** if present it must be exactly `https://<tunnel host>`, else 403.
- Direct access from this computer (no `X-Forwarded-For`) behaves as before.
- **Host name rules** (`setOwnerViewTunnel`): a pasted `https://Shop.Example.com/` is cleaned to `shop.example.com`; `http://`, IP addresses, ports, paths and credentials are refused.
- **Sessions:** `sessionHours` (1 to 72, default 8) is the most a phone stays signed in; `idleMinutes` (0 for no limit, else 5 to 1440, default 120) signs out a phone that has not been used for that long. These apply with or without tunnel mode. A session that ran out gives 401 "Sign in again", which the page answers by signing in again with the stored credential; it does not count as a wrong guess.

### HTTP interface
`POST /api/owner/<op>`, `Content-Type: application/json`, body up to 4 KB. A session goes in `Authorization: Bearer <session>` or in the body as `session`.

| op | body | data |
|---|---|---|
| `pair` | `{code, deviceName}` | `{deviceToken}` |
| `signIn` | `{deviceToken}` | `{session, expiresAt}` |
| `signOut` | `{}` | `{}` |
| `salesToday` | `{}` | `currency` (the shop's code from settings, such as `USD`), counts, billed, refunded, net, by method (minor units) |
| `dayClose` | `{date?}` | `currency` and the day-close figures and shifts (no profit or cost) |
| `topItems` | `{date?, limit?}` | `currency` and best sellers (limit 1 to 50) |
| `lowStock` | `{}` | tracked items at or below reorder level |

Replies are `{ok:true,data}` or `{ok:false, code, message, retryAfterSec?}`. Status codes: 200; 400 `BAD_REQUEST`; 401 `UNAUTHORIZED` or `PAIRING_INVALID`; 429 `RATE_LIMITED` (with `Retry-After`); 503 `DISABLED`; and 403 (foreign `Origin`), 404, 405, 413, 415 for malformed requests. Wrong credentials never say which part was wrong.

`GET /` and its files serve the portal build (single-page app: unknown paths without a file extension get `index.html`; only known file types are sent; paths cannot leave the folder).

### Security measures in place
- Off by default; loopback unless the owner chooses the shop network.
- No CORS headers, ever; a request carrying an `Origin` that is not the page's own is refused; preflight refused.
- Headers on every response: a content-security policy (`default-src 'self'`, `frame-ancestors 'none'`), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, same-origin resource and opener policies; `Cache-Control: no-store` on the API.
- Header and request time-outs, a 4 KB body limit, at most 50 connections.
- Credentials: pairing code of 9 digits (5 minutes, burned after 5 wrong tries), device credential `tbov1.<id>.<secret>` (256-bit secret, salted scrypt hash stored, up to 10 phones), session `tbos.<random>` (8 hours by default, set by the owner; also ends after the idle limit; memory only, tied to a device that must still be active on every call).
- Failed pair or sign-in: 5 per client per 15 minutes locks that client for 15 minutes; 30 across all clients locks unauthenticated steps for 5 minutes. Refused attempts are audited at most once a minute per client.

### Known limits
- Plain HTTP. TLS is not built in; use a trusted WiFi or a tunnel that adds it.
- Tunnel mode trusts the forwarded headers of anything that connects from this computer. A program on the same computer could therefore pick its own address; it already sits behind the owner's login to the machine, so this is accepted. Use a tunnel program that runs on this computer, not a proxy on another machine.
- The 30-failures limit across all phones is still shared: a stranger who guesses can block new sign-ins for 5 minutes (phones already signed in keep working).
- Read only. No writes, customer data, profit or cost, push notifications or remote revocation from the phone.
- Amounts are minor units; the page shows them with two decimals plus the currency code. A currency that does not use two decimals (such as JPY) would be shown wrongly, as everywhere else in the app today.
- The server stops when the app closes. There is no background service.
