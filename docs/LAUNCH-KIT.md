# Launch kit

Copy-and-paste drafts for telling people about Tillbase. Every post links to both the website, <https://mrbrown098.github.io/tillbase/>, and the source, <https://github.com/mrbrown098/tillbase>.

**Read this before posting**

- These are drafts. Rewrite them in your own voice, especially the Hacker News comment: Hacker News asks that comments are written by the person posting. Several subreddits have rules about self-promotion and about AI-assisted projects. Read each community's current rules first and answer honestly if asked how the project was built.
- Post only after the version you are describing is a published release. The drafts below describe what the README lists as shipped in **v0.6**. If you publish v0.7.0, update the README "What it does" section first, then add the new features here. Do not describe anything the README or [ROADMAP](ROADMAP.md) still lists as planned.
- Keep the caveats in. They are what makes these posts believable: early but usable, installers not code-signed, no multi-terminal sync, no pharmacy features, **not approved for FBR, PRA or SRB tax integration**.
- Do not ask for upvotes or stars. Ask for feedback and bug reports.

Facts used throughout: MIT licence; Electron, React, TypeScript; one SQLite file on the shop's own computer; offline-first; money stored as whole minor units (paisa or cents); stock stored as an append-only log of movements; permissions checked in the Electron main process; every screen driven in a real Electron window on Windows, macOS and Linux in CI.

---

## 1. Hacker News (Show HN)

### Title options (pick one, 80 characters or fewer)

1. `Show HN: Tillbase – Free, offline-first POS and business suite (Electron/SQLite)`
2. `Show HN: Tillbase – An MIT-licensed point of sale that runs without internet`
3. `Show HN: Tillbase – Open-source POS for small shops and restaurants, no subscription`

Use the website or the repository as the submitted URL, and put the other one in the first comment.

### First comment

> Hi HN, I'm the author. Tillbase is a free point of sale and small-business suite for shops, restaurants and fast-food outlets. Website: https://mrbrown098.github.io/tillbase/ and source: https://github.com/mrbrown098/tillbase (MIT).
>
> Why I built it: in the market I'm looking at (Pakistan), commercial POS is sold as a monthly subscription per branch, with kitchen display, payroll and the useful reports behind higher tiers and extra seats billed on top. A corner shop or a small restaurant pays every month for a till and a few reports, and the data lives on the vendor's servers. I wanted the same daily tools with no subscription and the data on the shop's own computer.
>
> Technical choices I'd like feedback on:
>
> - **One SQLite file, offline-first.** No server to run. A sale is one database transaction, so a power cut cannot leave half a sale. Backups are daily plus one after each shift closes, with a second copy to a folder or USB drive the owner picks, and restore is checked.
> - **Money is whole minor units** (paisa/cents) and tax rates are basis points, so there are no floating-point decimals to drift.
> - **Stock is an append-only log of movements**, never an overwritten number. A void restores stock exactly, so stock and history stay explainable.
> - **Permissions are enforced in the Electron main process**, not hidden in the UI. Roles are owner, manager and cashier; PINs are salted hashes with a lockout.
> - **Real-app tests.** Besides unit tests, CI drives each screen in a real Electron window on Windows, macOS and Linux.
>
> Honest limits: it's early but usable. The installers aren't code-signed yet, there's no multi-terminal sync, no pharmacy features (batches/expiry), direct receipt printing is for network thermal printers (USB/Bluetooth go through the system print dialog), and it is **not** approved for FBR/PRA/SRB tax-authority integration, so don't rely on it for tax filing. There's an honest comparison with other free and paid systems in docs/COMPARISON.md.
>
> I'd love feedback on the data model, on what breaks in a real shop, and on anything that would stop you trusting it with your sales.

---

## 2. Reddit

### r/opensource

**Title:** `Tillbase: an MIT-licensed point of sale for shops and restaurants, with no paid tier`

**Body:**

I've been building Tillbase, a free point of sale and small-business suite for shops, restaurants and fast-food outlets. It is MIT licensed, and there is no paid tier, no per-terminal or per-user fee, and no feature held back for a "pro" plan.

The idea is that a small shop should be able to run its counter, kitchen, stock, staff wages and profit without a monthly bill. Your data is one SQLite file on your own computer, so you own it: no account, no cloud service, nobody else reading your sales.

What it does today (v0.6): checkout with barcode scanning and split payments, restaurant orders with a kitchen board, recipes and real food cost, purchases and supplier orders, customer credit (khata) and loyalty, staff shifts and payroll, profit and loss, menu CSV import/export, and backups. Windows, macOS and Linux installers are on the releases page.

What it doesn't do yet: pharmacy features, multi-terminal sync, signed installers, an Urdu interface, and it is not approved for tax-authority integration (FBR/PRA/SRB in Pakistan). The README and roadmap say so plainly.

Website: https://mrbrown098.github.io/tillbase/ · Source: https://github.com/mrbrown098/tillbase

I'd value contributions, translations (Urdu first) and, above all, people trying it in a real shop and telling me what breaks.

### r/selfhosted

**Title:** `Tillbase: a free, offline-first POS where the whole shop is one SQLite file (desktop, no server)`

**Body:**

Quick note first: this is a desktop app, not a web service you host. I'm posting because it was built around the same instincts as this sub: it works with no internet, there's no account or cloud, and your data is a single SQLite file you can copy, back up and inspect.

Tillbase is a point of sale and small-business suite (checkout, restaurant orders and kitchen board, stock and recipes, staff and payroll, profit and loss). MIT licensed.

Things that may interest you:

- **Offline-first:** an internet outage never stops a sale. There's nothing to host or keep updated.
- **Local network thermal printing:** receipts, kitchen tickets and statements go straight to a network ESC/POS printer (58/80 mm), with a cash drawer kick.
- **Backups you control:** a daily copy plus one after each shift closes, with a second copy to a folder or USB drive you choose (a synced folder works), and a checked restore.
- **No telemetry:** the app sends nothing about the shop anywhere.

Limits: no multi-terminal sync yet, installers aren't code-signed, USB/Bluetooth printers use the system print dialog for now, and it isn't approved for tax-authority integration. Design notes for optional encrypted online access are in docs/ONLINE-ACCESS.md, but that is a plan, not a feature.

Website: https://mrbrown098.github.io/tillbase/ · Source: https://github.com/mrbrown098/tillbase

### r/electronjs

**Title:** `How I test a POS app end to end in real Electron windows on Windows, macOS and Linux (and handle native SQLite)`

**Body:**

I maintain Tillbase, an open-source point of sale built with Electron, React and TypeScript, with better-sqlite3 for storage. Two parts of the setup took the most work, and I'd like feedback on both.

**Testing in a real window.** Unit tests cover the business logic, but screens break in ways unit tests don't see. CI launches the real built app and drives each screen, on Windows, macOS and Linux, for every change. Checks include "this button is reachable", "this total matches the database", and "the cashier role cannot open this screen and the main process refuses the call too".

**Native SQLite.** better-sqlite3 is a native module, and Electron and plain Node need different builds. A small script rebuilds it for Electron before the app runs and back for Node before tests. Forgetting the switch gives a confusing `NODE_MODULE_VERSION` error, so the contributor guide spells it out.

**Security boundaries.** Context isolation and sandbox are on, there is a content security policy, and every permission check lives in the main-process handlers rather than the renderer.

Source: https://github.com/mrbrown098/tillbase · Website: https://mrbrown098.github.io/tillbase/

Not yet done: code signing and in-app auto-update (installers are unsigned and updates are a notice that opens the download page). Happy to hear how others handle both.

---

## 3. DEV.to / Hashnode article

**Title:** Building Tillbase: An Offline-First Open-Source POS with Electron, React, and SQLite

**Tags:** `opensource`, `electron`, `typescript`, `sqlite`

> ![Tillbase checkout screen](PLACEHOLDER: embed docs/screenshots/checkout.png)

Small shops often pay a monthly subscription for a till and a few reports, and their sales data sits on someone else's server. I wanted to see how far a free, offline-first alternative could go, so I built **Tillbase**: an MIT-licensed point of sale and small-business suite that runs on Windows, macOS and Linux. The source is at https://github.com/mrbrown098/tillbase and the website is https://mrbrown098.github.io/tillbase/.

### The shape of it

The project is a monorepo with two packages. `@tillbase/core` holds all business logic and the SQLite schema in plain TypeScript with no UI, so it can be tested and even used from any Node program. `@tillbase/desktop` is the Electron and React app that calls it. The renderer talks to the main process through one typed API, and every permission check happens there.

### Decisions that mattered

**Money is integers.** Amounts are whole minor units (paisa or cents) and tax rates are basis points, so 1800 means 18.00%. A float drifting by a cent is the kind of bug a shop owner notices at closing time.

**Stock is a log.** Instead of overwriting a quantity, every change writes a movement row: purchase, sale, wastage, adjustment. A void restores stock exactly. Current stock comes from those movements, so the history explains the number.

**A sale is one transaction.** Checkout writes the sale, its lines, payments and stock movements inside one SQLite transaction. A crash or power cut leaves either the whole sale or none of it.

**Permissions live in the main process.** Hiding a button is not security. Roles (owner, manager, cashier) are enforced in the handlers, and profit and payroll are owner-only. PINs are salted hashes with a lockout.

> ![Kitchen board with new, preparing and ready orders](PLACEHOLDER: embed docs/screenshots/kitchen.png)

### Testing it for real

Unit tests cover the engine, but I also drive the built app in a real Electron window on all three operating systems in CI. This catches problems unit tests can't see, such as controls too small to tap on a touch screen.

SQLite is the awkward part: better-sqlite3 is native, and Electron and Node need different builds, so a small script switches between them.

### What the suite does

Checkout with barcode scanning and split payments, restaurant orders with a kitchen board, recipes that give each dish a real cost, purchases and supplier orders, customer credit and loyalty, shifts with a blind cash count, payroll, and a profit-and-loss screen that shows where each rupee of sales went.

> ![Money screen with profit and costs](PLACEHOLDER: embed docs/screenshots/money.png)

### Honest limits

It is early but usable. Installers aren't code-signed yet, there is no multi-terminal sync, no pharmacy features, and it is **not approved for FBR, PRA or SRB tax-authority integration**, so it should not be used for tax filing. The [roadmap](https://github.com/mrbrown098/tillbase/blob/main/docs/ROADMAP.md) separates what is built from what is planned.

If you run a shop, or write software for one, I'd like to hear what breaks. Issues and pull requests are welcome at https://github.com/mrbrown098/tillbase.

---

## 4. Software directory listings (AlternativeTo, OpenAlternative)

**Tagline (one sentence):** A free, open-source, offline-first point of sale and business suite for shops, restaurants and fast-food outlets, with your data kept on your own computer.

**Description (about 150 words):**

Tillbase is a free, open-source point of sale and small-business suite for retail shops, restaurants and fast-food outlets. It runs on Windows, macOS and Linux and works without internet, so an outage never stops a sale. All data lives in a single SQLite file on your own computer, with daily backups and a checked restore. There is no subscription, no per-user or per-terminal fee, and no feature locked behind a paid tier. Beyond the till, Tillbase handles restaurant orders with a kitchen board, recipes that give each dish a real cost, purchases and supplier orders, customer credit and loyalty, staff shifts and payroll, and a profit-and-loss screen that shows where each sale went. Money is stored in whole minor units, so totals never drift. It is early but usable, and it is not yet approved for tax-authority integration such as FBR, PRA or SRB in Pakistan.

**Features:**

- Checkout with barcode scanning, discounts, tax and split payments
- Receipts for 58 and 80 mm printers, direct printing to network thermal printers, cash drawer kick
- Restaurant and fast-food orders: tokens, dine-in, takeaway, delivery, add-ons, split bills
- Live kitchen board and kitchen tickets
- Recipes and real food cost per dish; low-stock warnings
- Purchases, supplier orders and what you owe
- Customers, loyalty points, prepaid wallet and credit (khata) with statements
- Staff PIN roles, shifts with blind cash count, attendance and payroll
- Profit and loss, break-even and per-item margins (owner only)
- Menu CSV import and export with a preview before anything is saved
- Daily backups, a second backup location and checked restore
- Windows, macOS and Linux; MIT licensed; works offline

**Alternatives it can replace (depending on the shop):** Square POS, Loyverse, Toast, Odoo POS. Tillbase is not a drop-in clone of any of them. Compare the features you actually use, and note it has no hosted cloud, it records card payments but does not process them, and it has no multi-terminal sync.

**Links:** https://mrbrown098.github.io/tillbase/ · https://github.com/mrbrown098/tillbase

---

## 5. Awesome-list pull request entries

Check each list's contribution rules and its current format before opening a pull request. Lists have different criteria, and some reject projects that don't fit.

**awesome-selfhosted.** Its entries are for self-hosted network services, and Tillbase is a desktop app, so it probably does not qualify. Do not open this pull request unless the maintainers' current rules allow desktop apps. If they do, the usual format is:

```markdown
- [Tillbase](https://github.com/mrbrown098/tillbase) - Offline-first point of sale and business suite for shops and restaurants. ([Demo](https://mrbrown098.github.io/tillbase/), [Source Code](https://github.com/mrbrown098/tillbase)) `MIT` `Nodejs`
```

**awesome-electron** (apps section, alphabetical):

```markdown
- [Tillbase](https://github.com/mrbrown098/tillbase) - Free, open-source, offline-first point of sale and business suite for shops and restaurants ([website](https://mrbrown098.github.io/tillbase/)).
```

**awesome-pos** (confirm the list exists and is active, and follow its format):

```markdown
- [Tillbase](https://github.com/mrbrown098/tillbase) - Free, MIT-licensed, offline-first desktop POS and business suite for retail and restaurants (Electron, React, SQLite).
```
