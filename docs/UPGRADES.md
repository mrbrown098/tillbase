# Platform upgrades

How Tillbase's platform pieces (Electron, better-sqlite3, Vite, TypeScript) are moved forward, and what each step changed or broke. One small pull request per step; each is checked with the full CI and the real-app scripts before it is merged.

## How a step is checked
1. `npm run typecheck`, `npm test` (core and desktop), run by CI on Linux, Windows and macOS.
2. The SQLite native module is prepared for the new Electron (`npm run rebuild -w @tillbase/desktop`, prebuilt first, compiled if needed).
3. The real app is started and driven by Playwright: `scripts/smoke.mjs` (first run), `scripts/e2e-reports.mjs`, `scripts/e2e-purchase-orders.mjs`, `scripts/e2e-checkout.mjs`, and the other `scripts/e2e-*.mjs`.
4. CI's Installers job builds the installers for each OS, and `scripts/smoke-installer.mjs` launches the built app.

Checked in a Linux container with a virtual display only. Real Windows and macOS machines are covered by CI runners, not by hand.

## Electron (from 33 to the current stable)
Electron supports the latest three major versions, so each step goes up exactly one major.

| Step | Electron | What changed in Tillbase | What broke |
|---|---|---|---|
| 1 | 33 → 34 (34.5.8) | `package.json` range; lockfile. npm now keeps Electron in `packages/desktop/node_modules` (its `@types/node` differs from the root one). Scripts that assumed Electron at the top of `node_modules` (`check-electron-installed.mjs`, the Playwright launchers in `scripts/`) now ask Node where the desktop package loads it from. | Nothing in the app. The script assumption above. |
| 2 | 34 → 35 (35.7.5) | Package range and lockfile only. The printers e2e script now clicks the PDF-copy checkbox and reads the saved value, instead of check()/uncheck(). | Nothing in the app. The e2e script assumed the controlled checkbox flips instantly; it changes after the save returns, and Chromium 134 exposed that timing. |
| 3 | 35 → 36 (36.9.5) | Package range and lockfile. New `electron/default-printer.ts`: the default printer is now asked from the operating system (`lpstat -d` on macOS and Linux, PowerShell on Windows), because Electron 36 removed `PrinterInfo.isDefault`. The printer list API keeps its shape. | `PrinterInfo.isDefault` and `status` are gone in Electron 36 (typecheck caught it; the e2e scripts did not). Without the change every installed printer would have shown as not default. |
| 4 | 36 → 37 (37.10.3) | Package range and lockfile only. | Nothing found by typecheck or the real-app scripts. |
| 5 | 37 → 38 (38.8.6) | Package range and lockfile only. | Nothing found by typecheck or the real-app scripts. Operating system support: Electron 38 no longer runs on macOS 11 (macOS 12 or later). Linux Wayland sessions now run natively by default (the `ELECTRON_OZONE_PLATFORM_HINT` variable was removed). |
| 6 | 38 → 39 (39.8.10) | Package range and lockfile only. | Nothing found by typecheck or the real-app scripts. Listed by Electron: popups opened with `window.open` are always resizable; the `--host-rules` switch is deprecated (not used here). |
| 7 | 39 → 40 (40.10.6) | Package range and lockfile only. | Nothing found by typecheck or the real-app scripts. Listed by Electron: direct `clipboard` use from renderers is deprecated (the renderer does not use it). |
| 8 | 40 → 41 (41.10.7) | Package range and lockfile only. | Nothing found by typecheck or the real-app scripts. Listed by Electron: PDFs shown in a window now render in the same WebContents instead of a separate guest (reports are made with printToPDF, not shown in a viewer). |
| 9 | 41 → 42 (42.11.18) | Package range and lockfile. New `scripts/ensure-electron.mjs`, run as the root `postinstall`: downloads the Electron program file when it is missing. `ELECTRON_SKIP_BINARY_DOWNLOAD=1` still skips it. | From Electron 42 the electron package no longer downloads its program file when installed (it has an `install-electron` command instead), so a plain `npm ci` would have left the app unable to start and CI's `check-electron-installed` step failing. Also listed: macOS notifications use UNNotification and need a signed app (the app does not use system notifications); offscreen rendering default scale factor is 1.0 (not used). |

## better-sqlite3 (12.11.1 → 13.2.0)
Needed by Electron 43: the 12.x line has no prebuilt binary for its native interface, so `npm run rebuild` had nothing to download and would have compiled from source.

| What changed | What broke |
|---|---|
| Version 13 ships one prebuilt **Node-API** binary per system and CPU inside the package (`prebuilds/`: Windows x64 and arm64, macOS Intel and Apple Silicon, Linux x64 and arm64, and the musl Linux variants). Node-API binaries load unchanged in Node and in every Electron version, so there is no longer an "Electron build" and a "Node build" to switch between. `prebuild-install` is gone from the dependency tree (371 lines out of the lockfile). Needs Node 22 or newer (the app already did). | `scripts/rebuild-native.mjs` now exits straight away when the shipped binary exists; its source-build fallback had a latent bug with newer `@electron/rebuild` (it resolved `package.json`, which is no longer exported) and is fixed. `electron-builder.yml`: `npmRebuild: false` (rebuilding would try to compile from source), and each installer leaves out the other systems' binaries (Linux x64 build holds only `linux-x64.node`). `scripts/verify-native.mjs` looked for `build/Release/better_sqlite3.node`; it now checks `prebuilds/<system>-<cpu>.node` for the build's own system. Root `allowScripts` for better-sqlite3 is now `false`: it has no install step any more, and allowing scripts could make npm try an implicit `node-gyp rebuild` (seen in a container that could not download Node headers). Docs: DEVELOPMENT.md and TROUBLESHOOTING.md. |

Checked: 751 core and 466 desktop tests on Node 22; the real-app scripts on Electron 42; the unpacked Linux app built with `dist:dir`, `verify-native` and `smoke.mjs --exe` on it; `smoke-headless`. Windows and macOS installers are built and checked by CI.
| 10 | 42 → 43 (43.10.1) | Package range and lockfile only (needs the better-sqlite3 13 PR below it). | Nothing found by typecheck or the real-app scripts. Listed by Electron: dialogs without a `defaultPath` now open in Downloads; `NativeImage.toBitmap()` is normalised to sRGB; frameless-window corners on Linux changed. |
| 11 | 43 → 44 (44.13.3) | Package range and lockfile. `docs/RELEASING.md` now says the macOS installers need macOS 13 or newer. | Nothing found by typecheck or the real-app scripts. **Operating system support:** Electron 44 no longer runs on macOS 12 (macOS 13 or later), and drops 32-bit Windows and 32-bit ARM Linux (no installer for those was ever built). Also listed: the `clipboard` module is removed from renderers (the renderer does not use it), `app.isUnityRunning()` removed, `openAsHidden` login item option removed (not used). |
| 12 | 44 → 45 (45.8.2) | Package range and lockfile only. | Nothing found by typecheck or the real-app scripts (the preload script does not use the removed shims). Listed by Electron: sandboxed preload scripts lose the `events`, `timers` and `url` shims plus `Buffer`, `setImmediate` and `clearImmediate`; the synchronous `safeStorage` methods are deprecated for removal in 46 (not used); `contentTracing` JSON output removed (not used). Electron 45.8.2 is the latest stable; 46 is still in beta. |

## Vite and TypeScript
One major at a time, after the Electron steps. The React 19 move of the renderer is separate work and is not part of these steps; only the build tools change here.

| Step | Change | What changed in Tillbase | What broke |
|---|---|---|---|
| V1 | Vite 5.4 → 6.4 (6.4.6), `@vitejs/plugin-react` 4.3 → 4.7 | `packages/desktop/package.json` and lockfile (one Vite in the tree; Vitest 3 accepts Vite 6). | Nothing found. Full typecheck, 751 core and 466 desktop tests, renderer and Electron builds, and seven real-app scripts (smoke, reports, purchase orders, checkout, refund, printers, responsive layout) pass. |
| V2 | Vite 6 → 7 (7.3.8) | `packages/desktop/package.json`, lockfile. Root `engines.node` is now `>=22.12` (Vite 7 needs Node 20.19 or 22.12 or newer). | Nothing found. Same checks as V1 pass. |
| V3 | Vitest 3.2 → 4.1 (4.1.12), needed before Vite 8 | `package.json` of core and desktop, lockfile. No test or config changes were needed. The lockfile was written with npm 12 because npm 10.9.9 crashes while resolving Vitest 4's peer set (`Cannot read properties of null (reading 'edgesOut')`); `npm ci` with npm 10 reads it fine. | Nothing found. Same checks as V1 pass. |
| V4 | Vite 7 → 8 (8.4.6), `@vitejs/plugin-react` 4.7 → 6.4 (the line that supports Vite 8) | `packages/desktop/package.json`, lockfile (one Vite in the tree after `npm dedupe`). `vite.config.ts` needed no change. | Nothing found. Same checks as V1 pass. Vite 8 builds with Rolldown instead of Rollup; the renderer build output works in the real app. |
| T1 | TypeScript 5.9 → 6.0 (6.0.3) | `typescript` range in core and desktop, lockfile. `packages/desktop/tsconfig.json`: `types` now also lists `vite/client`. | TypeScript 6 reports `import './x.css'` (side-effect import with no type declaration) as error TS2882; four renderer imports tripped it. `vite/client` declares the CSS modules, so no renderer file was touched. Everything else compiled unchanged; same checks as V1 pass. |
| T2 | TypeScript 6 → 7 (7.1.2, the native compiler) | `typescript` range in core and desktop, lockfile. | Nothing found: `tsc` 7.1.2 type-checks and builds the whole repository unchanged; same checks as V1 pass. |
