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

> **Read this first.**
> - This is **optional**. Tillbase works fully without it, and if you do nothing, nothing is exposed.
> - **The shop computer must be switched on, awake, connected to the internet, and Tillbase must be open** (with the tunnel program running) for your phone to see anything. If the computer is off or asleep, the phone shows an error. Nothing is stored anywhere else; there is no copy online.
> - It is the **owner's decision**. Tillbase does not set it up, uses no online service of its own, and does not track anything. The tunnel programs below are separate products with their own accounts, terms and security. Their menus change, so follow their own instructions where these differ.
> - Do not do this if you are not comfortable keeping the computer's Windows or macOS updated and its login password private.

Two free options are described. **Tailscale is the safer one** (only your own devices can reach the computer). **Cloudflare Tunnel** gives a public web address that anyone could open, though they still need a paired phone to see numbers.

### Before you start (both options)

1. On the shop computer, sign in to Tillbase as the owner and open *Settings, Phone view*. Turn **Phone view** on.
2. Leave **Let phones on this WiFi connect** off unless you also want the phone to work on the shop WiFi. (For outside use it is not needed.)
3. Pair your phone **while you are in the shop** on the shop WiFi (steps 1 to 6 above) if you can. Then the phone already holds its key.

### Option 1: Tailscale (a private network for your own devices)

Only devices you sign in to your own Tailscale account can reach the computer.

1. Make a free account at tailscale.com. Install Tailscale on the shop computer and on your phone, and sign in with the **same account** on both.
2. On the shop computer, open a terminal (Windows: *Start*, type `PowerShell`, open it. Mac: *Terminal*) and run:
   `tailscale serve --bg 8787`
   Tailscale prints an address like `https://shop-pc.tail1234.ts.net`. That is your tunnel address. (If the command is not recognised, the Tailscale instructions for "Tailscale Serve" show the current form.)
3. In Tillbase, *Settings, Phone view, Tunnel*, type the name part of that address (`shop-pc.tail1234.ts.net`; pasting the whole `https://` address is fine) and press **Save**. Leave the two time limits as they are unless you want a phone signed out sooner.
4. On the phone, with Tailscale switched on, open the address in the browser. You should see the Tillbase page.
5. If you did not pair the phone in the shop: on the computer press **Make a code**, type it on the phone, name the phone and press **Connect**.

To stop: run `tailscale serve reset` on the computer, or switch Tailscale off. Also clear the Tunnel box in Tillbase.

### Option 2: Cloudflare Tunnel (a public web address that points to the computer)

This needs a free Cloudflare account **and a web domain you own** (a few dollars a year) for a stable address. Cloudflare's quick test address changes each time, and Tillbase must be told the address, so it is not practical for daily use.

1. Make a free Cloudflare account and add your domain to it (Cloudflare explains how).
2. Install `cloudflared` on the shop computer from Cloudflare's own site.
3. Follow Cloudflare's guide "Create a locally-managed tunnel" (or the dashboard's *Zero Trust, Networks, Tunnels*). Point a name such as `shop.yourdomain.com` at **`http://localhost:8787`**. Do **not** change the "Host header" setting; leave it as Cloudflare sets it.
4. Make the tunnel start with the computer if you want it always available (Cloudflare's guide calls this installing `cloudflared` as a service).
5. In Tillbase, *Settings, Phone view, Tunnel*, type `shop.yourdomain.com` and press **Save**.
6. On the phone, open `https://shop.yourdomain.com`. Pair it with a code from the computer if it has not been paired yet.

To stop: stop the `cloudflared` service on the computer and clear the Tunnel box in Tillbase.

### If the phone shows an error

- **"Not allowed" or nothing loads:** the name typed in Tillbase's Tunnel box must be exactly the address on the phone, without `https://` or a slash at the end. Check for a typo.
- **"This phone was removed. Connect it again."** The phone was removed in Tillbase, or its key was lost. Make a new code and pair again.
- **Works in the shop but not outside:** is the shop computer on, awake, online, with Tillbase and the tunnel program running? Power-saving "sleep" is the usual reason; set the computer not to sleep while plugged in.
- **"Too many tries":** wait a few minutes. A phone that is wrongly typing a code is locked on its own; other phones are not affected.

### Good habits

- Remove old phones in *Settings, Phone view*, and turn **Phone view** off when you do not need it.
- A phone is signed out after the number of hours you choose (default 8) and after being unused for a while (default 2 hours). It signs in again by itself using its key, so this does not bother you. Lower the numbers if you share the phone.
- A lost phone: remove it in *Settings, Phone view* straight away. It stops working immediately.
- Anyone guessing can still make the phone view refuse new sign-ins for a few minutes after many wrong tries from many places; they cannot get in by guessing. Phones already signed in keep working.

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
- Failed pair or sign-in: 5 per client per 15 minutes locks that client for 15 minutes; 30 across all clients locks unauthenticated steps for 5 minutes. Refused attempts are audited at most once a minute per client. Phones on the shop's WiFi and phones that come through the tunnel (lock-out keys starting `tunnel:`) each have their **own** shared limit of 30, so trouble on one side never pauses the other.

### Known limits
- Plain HTTP. TLS is not built in; use a trusted WiFi or a tunnel that adds it.
- Tunnel mode trusts the forwarded headers of anything that connects from this computer. A program on the same computer could therefore pick its own address; it already sits behind the owner's login to the machine, so this is accepted. Use a tunnel program that runs on this computer, not a proxy on another machine.
- The tunnel's shared limit (30 wrong tries across all tunnel clients) can still be tripped by a stranger, who then pauses **new** tunnel phones (pairing and first sign-in) for 5 minutes. It does not stop the shop-WiFi phones, and it does not stop a tunnel phone that paired or signed in properly in the last 7 days from the same network address: that phone is still held to its own 5-tries limit. The list of such phones lives in memory only, so right after the app starts nobody is on it until their next proper sign-in. If the phone's address changes (mobile data to WiFi), it counts as new until it signs in once.
- Read only. No writes, customer data, profit or cost, push notifications or remote revocation from the phone.
- Amounts are minor units; the page shows them with two decimals plus the currency code. A currency that does not use two decimals (such as JPY) would be shown wrongly, as everywhere else in the app today.
- The server stops when the app closes. There is no background service.
