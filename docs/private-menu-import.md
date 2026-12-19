# Loading a customer's own menu (private import)

A customer's real menu, product names and prices belong to the customer. They are **never** committed to this repository, put in a test, a screenshot, a demo seed or a pull request. Tests and demos use made-up data ("Burger A", "Size S"; see `scripts/seed-demo-fastfood.mjs`).

The rule is simple: **the CSV lives outside the repository, and the repository only ever sees the database file you load it into** (and `*.sqlite` is already ignored).

## Steps

1. **Keep the file outside the repository.** Make a folder in your home folder, for example `ShopData` (Windows: `C:\Users\<you>\ShopData`), and keep the customer's CSV there: `ShopData/menu.csv`. Do not save it inside the Tillbase source folder, even temporarily.
2. **Use the catalogue CSV format.** Get the empty template from the app (*Items, Import, Download template*) or see `docs/catalog-csv.md`: one row per sellable thing, columns `item`, `category`, `option1_name`/`option1_value`, `price`, `cost`, `tax_percent` and so on. Prices use a dot as the decimal point (or a comma in a semicolon-separated file). Check the file in a spreadsheet first.
3. **Close the Tillbase app** if you are loading into its own database file.
4. **Preview.** From the repository folder:

   ```
   npm run build -w @tillbase/core
   node scripts/import-private-menu.mjs --db <the database file> --csv ~/ShopData/menu.csv
   ```

   Nothing is written. It prints how many items, variants and categories would be created or changed, and the first rows with problems (with the row number, the header being row 1). Fix the file and preview again until there are no errors.
5. **Import.** Add `--apply`:

   ```
   node scripts/import-private-menu.mjs --db <the database file> --csv ~/ShopData/menu.csv --apply
   ```

   It refuses if the preview has any error row. A real import is recorded like one made in the app, so the app's import history can undo it. Unlike the app, this script does not make a backup first: **copy the database file before you use `--apply`**.
6. **Check in the app.** Open the till, look at a few items and prices, and make one test sale (then void it).

The same can be done inside the app (*Items, Import*) with the same file; the script is for preparing a computer from the command line.

## What protects the repository

- The script **refuses a CSV that is inside the repository** (the folder with `.git`), even for a preview, and tells you to move it.
- `.gitignore` lists `/private/`, `/ShopData/`, `/shop-data/`, `*.private.csv` and `*.private.xlsx` as a safety net. It is a net, not the plan: the plan is to keep the file elsewhere.
- Before you commit, look at `git status`. If a customer file shows up, do not commit it; move it out. If one was committed by mistake, tell the maintainer straight away: removing it needs more than a new commit.
- Do not paste the customer's menu into an issue, a pull request, a chat or a test. Describe the problem with made-up items instead ("Item A, price 1.50").
- Screenshots and demos use the synthetic seed, not the customer's database.

## First-run on a new laptop

`node scripts/first-run-setup.mjs` creates the database, the owner and PIN, the business-day cutoff and tests the receipt printer, before the menu is loaded. See the top of that file for the options.
