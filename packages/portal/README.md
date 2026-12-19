# Owner phone page

The page the owner opens on a phone to see the shop: **today's sales, the day close, top items and low stock**. It is read-only and has no cloud part: the shop computer computes every figure and serves this page (when the owner has switched the phone view on). The page only lays the figures out.

Plain files, no framework, no bundler, no dependencies:

| file | what |
|---|---|
| `src/index.html`, `src/app.css`, `src/app.js` | the page |
| `src/lib.mjs` | pure helpers (money, days, code, error words), also used by the tests |
| `build.mjs` | copies `src/` to `dist/` (`node packages/portal/build.mjs`) |
| `test/lib.test.mjs` | logic tests: `node --test packages/portal/test/lib.test.mjs` |
| `../../scripts/e2e-portal.mjs` | real-browser check at 360 px and 1366x768 against the core's owner-view gateway |

`dist/` is what the shop's phone-view server serves (`packages/portal/dist` when developing, `TILLBASE_PORTAL_DIR` to point elsewhere, a `portal` folder next to the app when installed).

## How it talks to the shop computer
Only `POST /api/owner/<op>` with JSON, as in `docs/owner-view.md`: `pair`, `signIn`, `signOut`, `salesToday`, `dayClose`, `topItems`, `lowStock`. The session goes in `Authorization: Bearer`. Nothing else is requested, from this origin only.

- **Pairing:** the owner makes a 9-digit code in the app (valid 5 minutes) and types it on the phone. The phone keeps the device credential in `localStorage` and signs in again by itself when a session (8 hours) ends. If the owner removes the phone, the next read sends it back to the code screen.
- **"Today" is the shop's today.** The page asks the shop computer for the business date and never uses the phone's clock for it, so the previous/next-day buttons agree with the shop's cut-off hour and time zone.
- **No polling.** Every read is written to the shop's audit trail, so the page reads when opened, when a tab or day is chosen, and when Refresh is pressed.
- **Money** arrives in minor units and is shown with two decimals. The currency label is typed by the owner when connecting (stored on the phone only) because the API does not send one.

## Page rules (the server enforces them)
No inline script or style, no external fonts, scripts or trackers, no cookies. Everything from the shop is written with `textContent`, never as HTML. Controls are at least 44 px, focus is visible, colours meet AA in light and dark, and nothing scrolls sideways at 360 px.

## Not in this package yet
A `package.json` so `npm run build` makes `dist/` by itself and the app's packaging copies it to `resources/portal`. Adding a workspace changes the lockfile, which is outside this change, so it is left to the maintainer: a `package.json` named `@tillbase/portal` with `"build": "node build.mjs"` and `"test": "node --test test/lib.test.mjs"` is all it needs.
