import type { Database } from "better-sqlite3";

interface Migration {
  version: number;
  sql: string;
}

/**
 * Ordered, append-only list of schema migrations. Never edit an old entry:
 * add a new one. IDs are UUID text so data can later be merged across
 * devices and branches without collisions.
 */
export const migrations: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE counters (
        name  TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );

      CREATE TABLE categories (
        id   TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE
      );

      CREATE TABLE products (
        id            TEXT PRIMARY KEY,
        sku           TEXT,
        barcode       TEXT,
        name          TEXT NOT NULL,
        category_id   TEXT REFERENCES categories(id),
        price_minor   INTEGER NOT NULL CHECK (price_minor >= 0),
        cost_minor    INTEGER NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
        tax_rate_bp   INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bp >= 0),
        track_stock   INTEGER NOT NULL DEFAULT 1,
        reorder_level REAL NOT NULL DEFAULT 0,
        active        INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_products_barcode ON products(barcode) WHERE barcode IS NOT NULL;
      CREATE UNIQUE INDEX idx_products_sku ON products(sku) WHERE sku IS NOT NULL;
      CREATE INDEX idx_products_name ON products(name);

      CREATE TABLE stock_movements (
        id         TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id),
        qty_delta  REAL NOT NULL,
        reason     TEXT NOT NULL,
        ref_type   TEXT,
        ref_id     TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_stock_product ON stock_movements(product_id);

      CREATE TABLE sales (
        id             TEXT PRIMARY KEY,
        receipt_no     TEXT NOT NULL UNIQUE,
        status         TEXT NOT NULL CHECK (status IN ('completed', 'void')),
        subtotal_minor INTEGER NOT NULL,
        discount_minor INTEGER NOT NULL,
        tax_minor      INTEGER NOT NULL,
        total_minor    INTEGER NOT NULL,
        paid_minor     INTEGER NOT NULL,
        change_minor   INTEGER NOT NULL,
        cashier        TEXT,
        void_reason    TEXT,
        created_at     TEXT NOT NULL,
        voided_at      TEXT
      );
      CREATE INDEX idx_sales_created ON sales(created_at);

      CREATE TABLE sale_items (
        id               TEXT PRIMARY KEY,
        sale_id          TEXT NOT NULL REFERENCES sales(id),
        product_id       TEXT NOT NULL REFERENCES products(id),
        name             TEXT NOT NULL,
        qty              REAL NOT NULL CHECK (qty > 0),
        unit_price_minor INTEGER NOT NULL,
        discount_minor   INTEGER NOT NULL,
        tax_rate_bp      INTEGER NOT NULL,
        tax_minor        INTEGER NOT NULL,
        total_minor      INTEGER NOT NULL
      );
      CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);

      CREATE TABLE payments (
        id           TEXT PRIMARY KEY,
        sale_id      TEXT NOT NULL REFERENCES sales(id),
        method       TEXT NOT NULL CHECK (method IN ('cash', 'card', 'other')),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0)
      );
      CREATE INDEX idx_payments_sale ON payments(sale_id);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE users (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        role       TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
        pin_salt   TEXT NOT NULL,
        pin_hash   TEXT NOT NULL,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_users_name ON users(lower(name));

      CREATE TABLE shifts (
        id                  TEXT PRIMARY KEY,
        user_id             TEXT NOT NULL REFERENCES users(id),
        opened_at           TEXT NOT NULL,
        closed_at           TEXT,
        opening_cash_minor  INTEGER NOT NULL CHECK (opening_cash_minor >= 0),
        counted_cash_minor  INTEGER,
        expected_cash_minor INTEGER,
        variance_minor      INTEGER,
        note                TEXT,
        status              TEXT NOT NULL CHECK (status IN ('open', 'closed'))
      );
      -- At most one open shift (one till). Multi-terminal support will scope this per terminal.
      CREATE UNIQUE INDEX idx_one_open_shift ON shifts(status) WHERE status = 'open';

      CREATE TABLE cash_movements (
        id           TEXT PRIMARY KEY,
        shift_id     TEXT NOT NULL REFERENCES shifts(id),
        user_id      TEXT NOT NULL REFERENCES users(id),
        amount_minor INTEGER NOT NULL CHECK (amount_minor <> 0),
        reason       TEXT NOT NULL,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX idx_cash_movements_shift ON cash_movements(shift_id);

      ALTER TABLE sales ADD COLUMN shift_id TEXT REFERENCES shifts(id);
      ALTER TABLE sales ADD COLUMN user_id TEXT REFERENCES users(id);
      CREATE INDEX idx_sales_shift ON sales(shift_id);
    `,
  },
  {
    version: 3,
    sql: `
      -- Costing: every item has a weighted-average cost per unit; ingredients are
      -- stock items that are not sold directly but consumed by recipes.
      ALTER TABLE products ADD COLUMN kind TEXT NOT NULL DEFAULT 'product'
        CHECK (kind IN ('product', 'ingredient'));
      ALTER TABLE products ADD COLUMN unit TEXT NOT NULL DEFAULT 'pcs';
      ALTER TABLE products ADD COLUMN avg_cost REAL NOT NULL DEFAULT 0;
      UPDATE products SET avg_cost = cost_minor;

      ALTER TABLE stock_movements ADD COLUMN value_minor INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sale_items ADD COLUMN cogs_minor INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE recipe_items (
        id            TEXT PRIMARY KEY,
        product_id    TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        ingredient_id TEXT NOT NULL REFERENCES products(id),
        qty           REAL NOT NULL CHECK (qty > 0),
        UNIQUE (product_id, ingredient_id)
      );
      CREATE INDEX idx_recipe_product ON recipe_items(product_id);

      -- Purchases and what we owe suppliers
      CREATE TABLE purchases (
        id          TEXT PRIMARY KEY,
        supplier    TEXT,
        reference   TEXT,
        note        TEXT,
        total_minor INTEGER NOT NULL CHECK (total_minor >= 0),
        paid_minor  INTEGER NOT NULL DEFAULT 0,
        user_id     TEXT REFERENCES users(id),
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_purchases_created ON purchases(created_at);
      CREATE TABLE purchase_items (
        id          TEXT PRIMARY KEY,
        purchase_id TEXT NOT NULL REFERENCES purchases(id),
        product_id  TEXT NOT NULL REFERENCES products(id),
        qty         REAL NOT NULL CHECK (qty > 0),
        cost_minor  INTEGER NOT NULL CHECK (cost_minor >= 0)
      );
      CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);
      CREATE TABLE purchase_payments (
        id           TEXT PRIMARY KEY,
        purchase_id  TEXT NOT NULL REFERENCES purchases(id),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        method       TEXT NOT NULL CHECK (method IN ('cash', 'card', 'other')),
        created_at   TEXT NOT NULL
      );

      -- Running costs
      CREATE TABLE expense_categories (
        id     TEXT PRIMARY KEY,
        name   TEXT NOT NULL UNIQUE COLLATE NOCASE,
        active INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO expense_categories (id, name) VALUES
        (lower(hex(randomblob(16))), 'Rent'),
        (lower(hex(randomblob(16))), 'Electricity'),
        (lower(hex(randomblob(16))), 'Gas'),
        (lower(hex(randomblob(16))), 'Water'),
        (lower(hex(randomblob(16))), 'Internet and phone'),
        (lower(hex(randomblob(16))), 'Packaging'),
        (lower(hex(randomblob(16))), 'Marketing'),
        (lower(hex(randomblob(16))), 'Repairs and maintenance'),
        (lower(hex(randomblob(16))), 'Transport and delivery'),
        (lower(hex(randomblob(16))), 'Cleaning'),
        (lower(hex(randomblob(16))), 'Licenses and taxes'),
        (lower(hex(randomblob(16))), 'Other');
      CREATE TABLE expenses (
        id           TEXT PRIMARY KEY,
        category_id  TEXT NOT NULL REFERENCES expense_categories(id),
        description  TEXT NOT NULL,
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        spent_on     TEXT NOT NULL,
        method       TEXT NOT NULL CHECK (method IN ('cash', 'card', 'other')),
        user_id      TEXT REFERENCES users(id),
        created_at   TEXT NOT NULL,
        voided_at    TEXT,
        void_reason  TEXT
      );
      CREATE INDEX idx_expenses_date ON expenses(spent_on);

      -- Labour
      CREATE TABLE employees (
        id                     TEXT PRIMARY KEY,
        name                   TEXT NOT NULL,
        phone                  TEXT,
        title                  TEXT,
        pay_type               TEXT NOT NULL CHECK (pay_type IN ('monthly', 'daily', 'hourly')),
        pay_rate_minor         INTEGER NOT NULL CHECK (pay_rate_minor >= 0),
        overtime_after_minutes INTEGER NOT NULL DEFAULT 0 CHECK (overtime_after_minutes >= 0),
        overtime_multiplier_bp INTEGER NOT NULL DEFAULT 15000 CHECK (overtime_multiplier_bp >= 10000),
        active                 INTEGER NOT NULL DEFAULT 1,
        created_at             TEXT NOT NULL
      );
      CREATE TABLE attendance (
        id          TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL REFERENCES employees(id),
        clock_in    TEXT NOT NULL,
        clock_out   TEXT,
        note        TEXT
      );
      CREATE INDEX idx_attendance_emp ON attendance(employee_id, clock_in);
      CREATE UNIQUE INDEX idx_attendance_open ON attendance(employee_id) WHERE clock_out IS NULL;
      CREATE TABLE advances (
        id              TEXT PRIMARY KEY,
        employee_id     TEXT NOT NULL REFERENCES employees(id),
        amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
        recovered_minor INTEGER NOT NULL DEFAULT 0,
        given_on        TEXT NOT NULL,
        note            TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE TABLE payroll_runs (
        id           TEXT PRIMARY KEY,
        period_start TEXT NOT NULL,
        period_end   TEXT NOT NULL,
        user_id      TEXT REFERENCES users(id),
        created_at   TEXT NOT NULL
      );
      CREATE TABLE payslips (
        id               TEXT PRIMARY KEY,
        run_id           TEXT NOT NULL REFERENCES payroll_runs(id),
        employee_id      TEXT NOT NULL REFERENCES employees(id),
        period_start     TEXT NOT NULL,
        period_end       TEXT NOT NULL,
        minutes          INTEGER NOT NULL,
        days             INTEGER NOT NULL,
        base_minor       INTEGER NOT NULL,
        overtime_minor   INTEGER NOT NULL,
        bonus_minor      INTEGER NOT NULL,
        deductions_minor INTEGER NOT NULL,
        advances_minor   INTEGER NOT NULL,
        net_minor        INTEGER NOT NULL,
        paid_minor       INTEGER NOT NULL DEFAULT 0,
        paid_at          TEXT,
        method           TEXT
      );
      CREATE INDEX idx_payslips_emp ON payslips(employee_id, period_end);
    `,
  },
  {
    version: 4,
    sql: `
      -- Fast-food orders: a token per day, an order type, held (open) orders,
      -- add-ons (modifiers) and a kitchen status.
      CREATE TABLE orders (
        id               TEXT PRIMARY KEY,
        token_date       TEXT NOT NULL,
        token            INTEGER NOT NULL,
        type             TEXT NOT NULL CHECK (type IN ('dine_in','takeaway','delivery')),
        table_label      TEXT,
        customer_name    TEXT,
        customer_phone   TEXT,
        delivery_address TEXT,
        note             TEXT,
        status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','cancelled')),
        kitchen_status   TEXT CHECK (kitchen_status IN ('new','preparing','ready','served')),
        user_id          TEXT REFERENCES users(id),
        sale_id          TEXT REFERENCES sales(id),
        cancel_reason    TEXT,
        created_at       TEXT NOT NULL,
        sent_at          TEXT,
        UNIQUE (token_date, token)
      );
      CREATE INDEX idx_orders_status ON orders(status, created_at);

      CREATE TABLE order_items (
        id            TEXT PRIMARY KEY,
        order_id      TEXT NOT NULL REFERENCES orders(id),
        product_id    TEXT NOT NULL REFERENCES products(id),
        qty           REAL NOT NULL CHECK (qty > 0),
        note          TEXT,
        modifiers     TEXT NOT NULL DEFAULT '[]',
        sent_at       TEXT
      );
      CREATE INDEX idx_order_items_order ON order_items(order_id);

      CREATE TABLE modifiers (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
        price_minor     INTEGER NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
        ingredient_id   TEXT REFERENCES products(id),
        ingredient_qty  REAL NOT NULL DEFAULT 0 CHECK (ingredient_qty >= 0),
        active          INTEGER NOT NULL DEFAULT 1
      );
    `,
  },
  {
    version: 5,
    sql: `
      -- Delivery fees, and bills split by items.
      -- is_system marks a product the app creates for itself (the delivery fee line on a sale).
      -- It is never listed, searched, exported, imported or counted as stock.
      ALTER TABLE products ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0;
      -- What a delivery order charges on top of its food, in minor units.
      ALTER TABLE orders ADD COLUMN delivery_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_minor >= 0);
      -- The order a bill was split from, if it was made by splitting.
      ALTER TABLE orders ADD COLUMN split_from TEXT REFERENCES orders(id);
    `,
  },
  {
    version: 6,
    sql: `
      -- Customers, loyalty points and a prepaid wallet.
      -- points and wallet_minor are never edited by hand: the triggers below keep them equal to the
      -- sum of the customer's ledger rows, and the ledger can only be added to.
      CREATE TABLE customers (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        phone        TEXT,
        address      TEXT,
        notes        TEXT,
        points       INTEGER NOT NULL DEFAULT 0,
        wallet_minor INTEGER NOT NULL DEFAULT 0 CHECK (wallet_minor >= 0),
        created_at   TEXT NOT NULL
      );
      -- A phone number belongs to one customer. Customers without a phone are allowed.
      CREATE UNIQUE INDEX idx_customers_phone ON customers(phone) WHERE phone IS NOT NULL;
      CREATE INDEX idx_customers_name ON customers(name COLLATE NOCASE);

      CREATE TABLE customer_ledger (
        id          TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers(id),
        account     TEXT NOT NULL CHECK (account IN ('points', 'wallet')),
        delta       INTEGER NOT NULL CHECK (delta <> 0),
        reason      TEXT NOT NULL CHECK (reason IN
                      ('earn', 'redeem', 'spend', 'topup', 'adjust', 'void_earn', 'void_redeem', 'void_spend')),
        sale_id     TEXT REFERENCES sales(id),
        user_id     TEXT,
        note        TEXT,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_ledger_customer ON customer_ledger(customer_id, created_at);
      CREATE INDEX idx_ledger_sale ON customer_ledger(sale_id);

      CREATE TRIGGER customer_ledger_no_update BEFORE UPDATE ON customer_ledger
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER customer_ledger_no_delete BEFORE DELETE ON customer_ledger
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER customer_ledger_balance AFTER INSERT ON customer_ledger
      BEGIN
        UPDATE customers
           SET points       = points       + CASE WHEN NEW.account = 'points' THEN NEW.delta ELSE 0 END,
               wallet_minor = wallet_minor + CASE WHEN NEW.account = 'wallet' THEN NEW.delta ELSE 0 END
         WHERE id = NEW.customer_id;
      END;

      ALTER TABLE orders ADD COLUMN customer_id TEXT REFERENCES customers(id);
      ALTER TABLE sales ADD COLUMN customer_id TEXT REFERENCES customers(id);
      -- Points the sale earned and used, kept on the sale so the receipt never has to guess.
      ALTER TABLE sales ADD COLUMN points_earned INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE sales ADD COLUMN points_redeemed INTEGER NOT NULL DEFAULT 0;
      -- 'other' payments can carry a name, e.g. 'wallet' for money taken from a customer's wallet.
      ALTER TABLE payments ADD COLUMN label TEXT;
      CREATE INDEX idx_sales_customer ON sales(customer_id);
    `,
  },
  // Versions 7 and 8 are reserved for work in progress elsewhere. They are empty on purpose: the upgrade
  // runner skips every version at or below the database's current one, so the numbers must stay in order
  // and nothing may be added later with a number below 9 once this has shipped. Fill the entry in before
  // release (never reorder, never reuse the number).
  {
    version: 7,
    // The sign-in screen shows one empty dot per digit of the person's own PIN.
    // Existing accounts learn their length the next time they sign in.
    sql: `
      ALTER TABLE users ADD COLUMN pin_length INTEGER;
      CREATE INDEX idx_stock_ref ON stock_movements(ref_id, created_at);
    `,
  },
  {
    version: 8,
    sql: `
      -- Supplier purchase orders: what was ordered, and what has arrived so far.
      -- Receiving goods does NOT touch stock here: each receipt is recorded through PurchaseService, which
      -- writes the purchase, the stock movements and the new average cost. purchase_order_receipts links a
      -- receipt to that purchase.
      CREATE TABLE purchase_orders (
        id            TEXT PRIMARY KEY,
        number        INTEGER NOT NULL UNIQUE,
        supplier      TEXT NOT NULL,
        reference     TEXT,
        note          TEXT,
        status        TEXT NOT NULL CHECK (status IN ('open', 'received', 'cancelled')),
        user_id       TEXT,
        created_at    TEXT NOT NULL,
        cancelled_at  TEXT,
        cancel_reason TEXT
      );
      CREATE INDEX idx_po_status ON purchase_orders(status, created_at);
      CREATE INDEX idx_po_supplier ON purchase_orders(supplier COLLATE NOCASE);

      CREATE TABLE purchase_order_lines (
        id             TEXT PRIMARY KEY,
        order_id       TEXT NOT NULL REFERENCES purchase_orders(id),
        product_id     TEXT NOT NULL REFERENCES products(id),
        qty_ordered    REAL NOT NULL CHECK (qty_ordered > 0),
        unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor >= 0),
        qty_received   REAL NOT NULL DEFAULT 0 CHECK (qty_received >= 0)
      );
      CREATE INDEX idx_po_lines_order ON purchase_order_lines(order_id);

      CREATE TABLE purchase_order_receipts (
        id          TEXT PRIMARY KEY,
        order_id    TEXT NOT NULL REFERENCES purchase_orders(id),
        purchase_id TEXT NOT NULL REFERENCES purchases(id),
        user_id     TEXT,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_po_receipts_order ON purchase_order_receipts(order_id);

      CREATE TABLE purchase_order_receipt_lines (
        id          TEXT PRIMARY KEY,
        receipt_id  TEXT NOT NULL REFERENCES purchase_order_receipts(id),
        line_id     TEXT NOT NULL REFERENCES purchase_order_lines(id),
        qty         REAL NOT NULL CHECK (qty > 0),
        cost_minor  INTEGER NOT NULL CHECK (cost_minor >= 0)
      );
      CREATE INDEX idx_po_receipt_lines_receipt ON purchase_order_receipt_lines(receipt_id);
    `,
  },
  {
    version: 9,
    sql: `
      -- Khata: customers can buy on account. The balance a customer owes is never stored: it is the sum of
      -- their 'credit' rows in the ledger (positive = owes the shop, negative = has paid ahead).
      -- The ledger's CHECK lists cannot be changed in place, so the table is rebuilt with the new kinds,
      -- keeping every row, in order. Its triggers are recreated exactly as before.
      CREATE TABLE customer_ledger_new (
        id          TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers(id),
        account     TEXT NOT NULL CHECK (account IN ('points', 'wallet', 'credit')),
        delta       INTEGER NOT NULL CHECK (delta <> 0),
        reason      TEXT NOT NULL CHECK (reason IN
                      ('earn', 'redeem', 'spend', 'topup', 'adjust', 'void_earn', 'void_redeem', 'void_spend',
                       'credit_sale', 'repayment', 'writeoff', 'void_credit_sale')),
        sale_id     TEXT REFERENCES sales(id),
        user_id     TEXT,
        note        TEXT,
        created_at  TEXT NOT NULL,
        method      TEXT CHECK (method IS NULL OR method IN ('cash', 'card'))
      );
      INSERT INTO customer_ledger_new (id, customer_id, account, delta, reason, sale_id, user_id, note, created_at)
        SELECT id, customer_id, account, delta, reason, sale_id, user_id, note, created_at
          FROM customer_ledger ORDER BY rowid;
      DROP TABLE customer_ledger;
      ALTER TABLE customer_ledger_new RENAME TO customer_ledger;
      CREATE INDEX idx_ledger_customer ON customer_ledger(customer_id, created_at);
      CREATE INDEX idx_ledger_sale ON customer_ledger(sale_id);
      CREATE INDEX idx_ledger_credit ON customer_ledger(customer_id) WHERE account = 'credit';

      CREATE TRIGGER customer_ledger_no_update BEFORE UPDATE ON customer_ledger
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER customer_ledger_no_delete BEFORE DELETE ON customer_ledger
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER customer_ledger_balance AFTER INSERT ON customer_ledger
      BEGIN
        UPDATE customers
           SET points       = points       + CASE WHEN NEW.account = 'points' THEN NEW.delta ELSE 0 END,
               wallet_minor = wallet_minor + CASE WHEN NEW.account = 'wallet' THEN NEW.delta ELSE 0 END
         WHERE id = NEW.customer_id;
      END;

      -- Optional limit on what a customer may owe (minor units). NULL means no limit.
      ALTER TABLE customers ADD COLUMN credit_limit_minor INTEGER
        CHECK (credit_limit_minor IS NULL OR credit_limit_minor >= 0);
      -- The part of a sale put on account. It is income, but it is not money received: it is not a payment row.
      ALTER TABLE sales ADD COLUMN on_account_minor INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 10,
    sql: `
      -- Bank transfer as a way to pay, with an optional reference (transaction number or note), and a
      -- request id on each sale so the same checkout sent twice (a double click) is only saved once.
      -- The CHECK list on payments.method cannot be changed in place, so the table is rebuilt with the
      -- new kind, keeping every row in order, as version 9 did for the ledger.
      CREATE TABLE payments_new (
        id           TEXT PRIMARY KEY,
        sale_id      TEXT NOT NULL REFERENCES sales(id),
        method       TEXT NOT NULL CHECK (method IN ('cash', 'card', 'bank_transfer', 'other')),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        label        TEXT,
        reference    TEXT
      );
      INSERT INTO payments_new (id, sale_id, method, amount_minor, label)
        SELECT id, sale_id, method, amount_minor, label FROM payments ORDER BY rowid;
      DROP TABLE payments;
      ALTER TABLE payments_new RENAME TO payments;
      CREATE INDEX idx_payments_sale ON payments(sale_id);

      ALTER TABLE sales ADD COLUMN request_id TEXT;
      CREATE UNIQUE INDEX idx_sales_request ON sales(request_id) WHERE request_id IS NOT NULL;
    `,
  },
  {
    version: 11,
    sql: `
      -- Refunds: part of a sale handed back, by line, with a reason. A refund never edits the sale, its shift or
      -- its stock movements: it is its own record, dated when it was made, and it cannot be changed or removed.
      CREATE TABLE refunds (
        id              TEXT PRIMARY KEY,
        sale_id         TEXT NOT NULL REFERENCES sales(id),
        shift_id        TEXT REFERENCES shifts(id),
        user_id         TEXT NOT NULL,
        user_name       TEXT NOT NULL,
        reason          TEXT NOT NULL CHECK (length(trim(reason)) > 0),
        method          TEXT NOT NULL CHECK (method IN ('cash', 'card', 'bank_transfer', 'other')),
        reference       TEXT,
        restock         INTEGER NOT NULL CHECK (restock IN (0, 1)),
        amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
        tax_minor       INTEGER NOT NULL CHECK (tax_minor >= 0),
        -- cost of the goods taken back into stock (0 when nothing was restocked)
        cogs_minor      INTEGER NOT NULL CHECK (cogs_minor >= 0),
        -- loyalty points taken back because of this refund
        points_reversed INTEGER NOT NULL DEFAULT 0,
        request_id      TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_refunds_sale ON refunds(sale_id);
      CREATE INDEX idx_refunds_created ON refunds(created_at);
      CREATE INDEX idx_refunds_shift ON refunds(shift_id);
      CREATE UNIQUE INDEX idx_refunds_request ON refunds(request_id) WHERE request_id IS NOT NULL;

      CREATE TABLE refund_items (
        id           TEXT PRIMARY KEY,
        refund_id    TEXT NOT NULL REFERENCES refunds(id),
        sale_item_id TEXT NOT NULL REFERENCES sale_items(id),
        qty          REAL NOT NULL CHECK (qty > 0),
        amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
        tax_minor    INTEGER NOT NULL CHECK (tax_minor >= 0),
        cogs_minor   INTEGER NOT NULL CHECK (cogs_minor >= 0),
        restocked    INTEGER NOT NULL CHECK (restocked IN (0, 1))
      );
      CREATE INDEX idx_refund_items_refund ON refund_items(refund_id);
      CREATE INDEX idx_refund_items_sale_item ON refund_items(sale_item_id);

      CREATE TRIGGER refunds_no_update BEFORE UPDATE ON refunds
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be changed.'); END;
      CREATE TRIGGER refunds_no_delete BEFORE DELETE ON refunds
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be removed.'); END;
      CREATE TRIGGER refund_items_no_update BEFORE UPDATE ON refund_items
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be changed.'); END;
      CREATE TRIGGER refund_items_no_delete BEFORE DELETE ON refund_items
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be removed.'); END;
      -- INSERT OR REPLACE would overwrite a refund without firing the delete trigger.
      CREATE TRIGGER refunds_no_replace BEFORE INSERT ON refunds
      WHEN EXISTS (SELECT 1 FROM refunds WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be changed.'); END;
      CREATE TRIGGER refund_items_no_replace BEFORE INSERT ON refund_items
      WHEN EXISTS (SELECT 1 FROM refund_items WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be changed.'); END;

      -- Which sale line a stock movement belongs to, so a refund can put back exactly what that line used.
      -- Sales made before this version have no link; they can still be refunded without restocking.
      ALTER TABLE stock_movements ADD COLUMN sale_item_id TEXT;
      CREATE INDEX idx_stock_sale_item ON stock_movements(sale_item_id) WHERE sale_item_id IS NOT NULL;

      -- What a cash movement was for (a refund or a void), so cash handed back is easy to find and total.
      -- 1 for sales whose stock movements are linked to their lines (every sale from this version on).
      ALTER TABLE sales ADD COLUMN items_linked INTEGER NOT NULL DEFAULT 0;

      ALTER TABLE cash_movements ADD COLUMN ref_type TEXT;
      ALTER TABLE cash_movements ADD COLUMN ref_id TEXT;
    `,
  },
  {
    version: 12,
    sql: `
      -- The audit trail: who did what and when. Entries are only ever added. The triggers refuse any change or
      -- removal, and AUTOINCREMENT means a sequence number is never used twice.
      CREATE TABLE audit_log (
        seq       INTEGER PRIMARY KEY AUTOINCREMENT,
        at        TEXT NOT NULL,
        user_id   TEXT,
        user_name TEXT,
        action    TEXT NOT NULL,
        entity    TEXT NOT NULL,
        entity_id TEXT,
        summary   TEXT NOT NULL,
        detail    TEXT
      );
      CREATE INDEX idx_audit_at ON audit_log(at);
      CREATE INDEX idx_audit_action ON audit_log(action, at);
      CREATE INDEX idx_audit_user ON audit_log(user_id, at);
      CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'The audit trail cannot be changed.'); END;
      CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'The audit trail cannot be changed.'); END;
      -- INSERT OR REPLACE would overwrite an entry without firing the delete trigger, so a second row with a
      -- number that is already used is refused outright.
      -- The customer ledger (version 9) has the same gap: INSERT OR REPLACE could overwrite a row silently.
      CREATE TRIGGER customer_ledger_no_replace BEFORE INSERT ON customer_ledger
      WHEN EXISTS (SELECT 1 FROM customer_ledger WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed.'); END;
      CREATE TRIGGER audit_log_no_replace BEFORE INSERT ON audit_log
      WHEN NEW.seq IS NOT NULL AND EXISTS (SELECT 1 FROM audit_log WHERE seq = NEW.seq)
      BEGIN SELECT RAISE(ABORT, 'The audit trail cannot be changed.'); END;
    `,
  },
  {
    version: 13,
    sql: `
      -- The catalogue grows from "one product, one price" to a general catalogue: nested categories, how an item
      -- is sold, option groups (size, extras), variants (every axis combination with its own price) and templates.
      -- Existing rows keep working unchanged: new columns have defaults that mean "as before".

      ALTER TABLE categories ADD COLUMN parent_id TEXT REFERENCES categories(id);
      ALTER TABLE categories ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1));
      ALTER TABLE categories ADD COLUMN sort INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_categories_parent ON categories(parent_id);

      ALTER TABLE products ADD COLUMN sell_type TEXT NOT NULL DEFAULT 'standard'
        CHECK (sell_type IN ('standard', 'made_to_order', 'service'));
      ALTER TABLE products ADD COLUMN has_variants INTEGER NOT NULL DEFAULT 0 CHECK (has_variants IN (0, 1));
      -- Temporarily not sellable (sold out today) without being archived (archived = active 0).
      ALTER TABLE products ADD COLUMN available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1));
      ALTER TABLE products ADD COLUMN attributes_json TEXT NOT NULL DEFAULT '{}';

      CREATE TABLE option_groups (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
        mode       TEXT NOT NULL CHECK (mode IN ('single', 'multiple')),
        required   INTEGER NOT NULL DEFAULT 0 CHECK (required IN (0, 1)),
        min_select INTEGER NOT NULL DEFAULT 0 CHECK (min_select >= 0),
        max_select INTEGER CHECK (max_select IS NULL OR max_select >= 1),
        sort       INTEGER NOT NULL DEFAULT 0,
        active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (max_select IS NULL OR max_select >= min_select),
        CHECK (mode = 'multiple' OR max_select = 1),
        CHECK (required = 0 OR min_select >= 1)
      );
      CREATE UNIQUE INDEX idx_option_groups_name ON option_groups(lower(name));

      CREATE TABLE option_values (
        id                TEXT PRIMARY KEY,
        group_id          TEXT NOT NULL REFERENCES option_groups(id),
        name              TEXT NOT NULL CHECK (length(trim(name)) > 0),
        price_delta_minor INTEGER NOT NULL DEFAULT 0,
        sort              INTEGER NOT NULL DEFAULT 0,
        active            INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        available         INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_option_values_name ON option_values(group_id, lower(name));

      -- Which option groups an item asks, and which a whole category asks (an item inherits its category's groups).
      CREATE TABLE item_option_groups (
        product_id TEXT NOT NULL REFERENCES products(id),
        group_id   TEXT NOT NULL REFERENCES option_groups(id),
        sort       INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (product_id, group_id)
      );
      CREATE INDEX idx_item_option_groups_group ON item_option_groups(group_id);
      CREATE TABLE category_option_groups (
        category_id TEXT NOT NULL REFERENCES categories(id),
        group_id    TEXT NOT NULL REFERENCES option_groups(id),
        sort        INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (category_id, group_id)
      );
      CREATE INDEX idx_category_option_groups_group ON category_option_groups(group_id);

      -- One row per sellable combination. axis_key is the combination in a fixed form (axes sorted by name, lower
      -- case), so the same combination cannot be added twice however it is typed.
      CREATE TABLE variants (
        id          TEXT PRIMARY KEY,
        product_id  TEXT NOT NULL REFERENCES products(id),
        name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
        sku         TEXT,
        barcode     TEXT,
        price_minor INTEGER NOT NULL CHECK (price_minor >= 0),
        cost_minor  INTEGER NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
        axis_key    TEXT NOT NULL,
        axes_json   TEXT NOT NULL,
        sort        INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        available   INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_variants_axes ON variants(product_id, axis_key);
      CREATE UNIQUE INDEX idx_variants_sku ON variants(sku) WHERE sku IS NOT NULL;
      CREATE UNIQUE INDEX idx_variants_barcode ON variants(barcode) WHERE barcode IS NOT NULL;
      CREATE INDEX idx_variants_product ON variants(product_id, sort);

      CREATE TABLE item_templates (
        id                    TEXT PRIMARY KEY,
        name                  TEXT NOT NULL CHECK (length(trim(name)) > 0),
        sell_type             TEXT NOT NULL DEFAULT 'standard' CHECK (sell_type IN ('standard', 'made_to_order', 'service')),
        axes_json             TEXT NOT NULL DEFAULT '[]',
        option_group_ids_json TEXT NOT NULL DEFAULT '[]',
        attributes_json       TEXT NOT NULL DEFAULT '{}',
        active                INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_item_templates_name ON item_templates(lower(name));
    `,
  },
  {
    version: 14,
    sql: `
      -- What was sold on a line, in full: which variant, which options, and how the price was built. Sales made
      -- before this version keep NULL / empty values here and are not touched.
      ALTER TABLE sale_items ADD COLUMN variant_id TEXT;
      ALTER TABLE sale_items ADD COLUMN variant_name TEXT;
      ALTER TABLE sale_items ADD COLUMN options_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE sale_items ADD COLUMN pricing_json TEXT;
      CREATE INDEX idx_sale_items_variant ON sale_items(variant_id) WHERE variant_id IS NOT NULL;

      -- The same for items on an open order (their choices are kept until the order is paid).
      ALTER TABLE order_items ADD COLUMN variant_id TEXT;
      ALTER TABLE order_items ADD COLUMN variant_name TEXT;
      ALTER TABLE order_items ADD COLUMN options_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE order_items ADD COLUMN pricing_json TEXT;
    `,
  },
  {
    version: 15,
    sql: `
      -- One row per catalogue CSV import that saved something, so the last one can be undone. The changes table
      -- holds, for every category, item and variant the import created or changed, what it looked like before and
      -- right after (after_json is how undo notices that someone edited the row since).
      CREATE TABLE menu_import_batches (
        id          TEXT PRIMARY KEY,
        created_at  TEXT NOT NULL,
        user_id     TEXT,
        user_name   TEXT,
        file_name   TEXT,
        rows_total  INTEGER NOT NULL DEFAULT 0,
        created     INTEGER NOT NULL DEFAULT 0,
        updated     INTEGER NOT NULL DEFAULT 0,
        skipped     INTEGER NOT NULL DEFAULT 0,
        backup_name TEXT,
        undone_at   TEXT
      );
      CREATE INDEX idx_menu_import_batches_at ON menu_import_batches(created_at);
      CREATE TABLE menu_import_changes (
        batch_id    TEXT NOT NULL REFERENCES menu_import_batches(id),
        seq         INTEGER NOT NULL,
        entity      TEXT NOT NULL CHECK (entity IN ('category', 'product', 'variant')),
        entity_id   TEXT NOT NULL,
        action      TEXT NOT NULL CHECK (action IN ('created', 'updated')),
        before_json TEXT,
        after_json  TEXT NOT NULL,
        PRIMARY KEY (batch_id, seq)
      );
    `,
  },
  {
    version: 16,
    sql: `
      -- An option value may use stock when it is sold. ingredient_id is the explicit link (NULL = consumes nothing).
      --   add:     uses ingredient_qty more of ingredient_id, per unit sold and per time the value is chosen.
      --   remove:  uses ingredient_qty less of ingredient_id than the item normally uses (never below zero).
      --   replace: uses replaces_qty less of replaces_id and ingredient_qty more of ingredient_id.
      -- Existing values keep consuming nothing.
      ALTER TABLE option_values ADD COLUMN ingredient_id TEXT REFERENCES products(id);
      ALTER TABLE option_values ADD COLUMN ingredient_qty REAL NOT NULL DEFAULT 0;
      ALTER TABLE option_values ADD COLUMN ingredient_mode TEXT NOT NULL DEFAULT 'add' CHECK (ingredient_mode IN ('add', 'replace', 'remove'));
      ALTER TABLE option_values ADD COLUMN replaces_id TEXT REFERENCES products(id);
      ALTER TABLE option_values ADD COLUMN replaces_qty REAL NOT NULL DEFAULT 0;
      CREATE INDEX idx_option_values_ingredient ON option_values(ingredient_id);
    `,
  },
  {
    version: 17,
    sql: `
      -- Bundles (deals). A bundle is an ordinary sellable item (is_bundle = 1) with a fixed price and one tax rate.
      -- It is made of slots; each slot has a quantity and the choices that can fill it (a component item or one of its
      -- variants, an optional upcharge, at most one default). Paid extras are the item's normal option groups.
      ALTER TABLE products ADD COLUMN is_bundle INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE bundle_slots (
        id        TEXT PRIMARY KEY,
        bundle_id TEXT NOT NULL REFERENCES products(id),
        name      TEXT NOT NULL,
        qty       INTEGER NOT NULL DEFAULT 1 CHECK (qty >= 1),
        sort      INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX idx_bundle_slots_name ON bundle_slots(bundle_id, lower(name));
      CREATE TABLE bundle_choices (
        id            TEXT PRIMARY KEY,
        slot_id       TEXT NOT NULL REFERENCES bundle_slots(id),
        product_id    TEXT NOT NULL REFERENCES products(id),
        variant_id    TEXT REFERENCES variants(id),
        upcharge_minor INTEGER NOT NULL DEFAULT 0 CHECK (upcharge_minor >= 0),
        is_default    INTEGER NOT NULL DEFAULT 0,
        sort          INTEGER NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX idx_bundle_choices_component ON bundle_choices(slot_id, product_id, COALESCE(variant_id, ''));
      CREATE INDEX idx_bundle_choices_product ON bundle_choices(product_id);
      -- What was chosen is kept on the order line, and what a sold bundle line was made of on the sale line.
      ALTER TABLE order_items ADD COLUMN components_json TEXT;
      CREATE TABLE sale_item_components (
        id           TEXT PRIMARY KEY,
        sale_item_id TEXT NOT NULL REFERENCES sale_items(id),
        seq          INTEGER NOT NULL,
        slot_id      TEXT,
        slot_name    TEXT NOT NULL,
        product_id   TEXT NOT NULL REFERENCES products(id),
        variant_id   TEXT,
        name         TEXT NOT NULL,
        variant_name TEXT,
        qty_per_unit REAL NOT NULL,
        qty          REAL NOT NULL,
        upcharge_minor INTEGER NOT NULL DEFAULT 0,
        net_minor    INTEGER NOT NULL DEFAULT 0,
        tax_minor    INTEGER NOT NULL DEFAULT 0,
        cogs_minor   INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_sale_item_components_item ON sale_item_components(sale_item_id);
    `,
  },
  {
    // Availability: "sold out today" (ends at midnight shop time) and day/time schedules, for items and variants.
    version: 18,
    sql: `
      ALTER TABLE products ADD COLUMN sold_out_on TEXT;
      ALTER TABLE variants ADD COLUMN sold_out_on TEXT;
      CREATE TABLE availability_rules (
        id         TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id),
        variant_id TEXT REFERENCES variants(id),
        weekdays   INTEGER NOT NULL CHECK (weekdays BETWEEN 1 AND 127),
        start_min  INTEGER NOT NULL CHECK (start_min BETWEEN 0 AND 1439),
        end_min    INTEGER NOT NULL CHECK (end_min BETWEEN 1 AND 1440),
        CHECK (start_min <> end_min)
      );
      CREATE INDEX idx_availability_rules_product ON availability_rules(product_id);
    `,
  },
  {
    // Owner phone view R1: read-only, off by default. Paired phones hold a device credential (only its hash is kept here).
    version: 19,
    sql: `
      CREATE TABLE owner_view_config (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        enabled    INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        updated_at TEXT
      );
      INSERT INTO owner_view_config (id, enabled) VALUES (1, 0);
      CREATE TABLE owner_view_devices (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        secret_salt  TEXT NOT NULL,
        secret_hash  TEXT NOT NULL,
        created_by   TEXT NOT NULL REFERENCES users(id),
        created_at   TEXT NOT NULL,
        last_used_at TEXT,
        revoked_at   TEXT
      );
      CREATE TABLE owner_view_pairings (
        id         TEXT PRIMARY KEY,
        code_salt  TEXT NOT NULL,
        code_hash  TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        expires_at TEXT NOT NULL,
        used_at    TEXT,
        fails      INTEGER NOT NULL DEFAULT 0
      );
    `,
  },
  {
    // Stock per variant (opt-in per item): movements can name the variant they belong to.
    version: 20,
    sql: `
      ALTER TABLE products ADD COLUMN variant_stock INTEGER NOT NULL DEFAULT 0 CHECK (variant_stock IN (0, 1));
      ALTER TABLE stock_movements ADD COLUMN variant_id TEXT;
      CREATE INDEX idx_stock_variant ON stock_movements(product_id, variant_id);
    `,
  },
  {
    // Owner phone view over HTTP: which port, and whether the shop's WiFi (not only this computer) may connect. Both off/default until the owner chooses.
    version: 21,
    sql: `
      ALTER TABLE owner_view_config ADD COLUMN port INTEGER NOT NULL DEFAULT 8787 CHECK (port BETWEEN 1024 AND 65535);
      ALTER TABLE owner_view_config ADD COLUMN lan INTEGER NOT NULL DEFAULT 0 CHECK (lan IN (0, 1));
    `,
  },
  {
    // Owner phone view from outside the shop (optional tunnel): tunnel_host NULL means tunnel mode is off. How long a phone stays signed in.
    version: 22,
    sql: `
      ALTER TABLE owner_view_config ADD COLUMN tunnel_host TEXT;
      ALTER TABLE owner_view_config ADD COLUMN session_hours INTEGER NOT NULL DEFAULT 8 CHECK (session_hours BETWEEN 1 AND 72);
      ALTER TABLE owner_view_config ADD COLUMN idle_minutes INTEGER NOT NULL DEFAULT 120 CHECK (idle_minutes = 0 OR idle_minutes BETWEEN 5 AND 1440);
    `,
  },
  {
    // Stations (ADR 0001): screens that connect to this computer. Additive; no station exists until the owner adds one.
    // A station is created by the owner (name + kind), then paired once with a one-time code; only the hash of its secret is kept.
    version: 23,
    sql: `
      CREATE TABLE stations (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
        kind         TEXT NOT NULL CHECK (kind IN ('counter', 'kitchen', 'bar', 'office')),
        secret_salt  TEXT,
        secret_hash  TEXT,
        created_by   TEXT NOT NULL REFERENCES users(id),
        created_at   TEXT NOT NULL,
        paired_at    TEXT,
        last_seen_at TEXT,
        removed_at   TEXT
      );
      CREATE UNIQUE INDEX idx_stations_name ON stations(name COLLATE NOCASE) WHERE removed_at IS NULL;
      CREATE TABLE station_pairings (
        id         TEXT PRIMARY KEY,
        station_id TEXT NOT NULL REFERENCES stations(id),
        code_salt  TEXT NOT NULL,
        code_hash  TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id),
        expires_at TEXT NOT NULL,
        used_at    TEXT,
        fails      INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE station_config (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        enabled    INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        port       INTEGER NOT NULL DEFAULT 8788 CHECK (port BETWEEN 1024 AND 65535),
        lan        INTEGER NOT NULL DEFAULT 0 CHECK (lan IN (0, 1)),
        updated_at TEXT
      );
      INSERT INTO station_config (id, enabled) VALUES (1, 0);
    `,
  },
  {
    // Kitchen display feed (ADR 0001): which categories a kitchen or bar station handles (none = everything), a change counter that
    // stations follow, and a tunnel host for stations. The counter is written by triggers, so every path that changes an order
    // (send, status, split, cancel, pay) is covered without touching the order code.
    version: 24,
    sql: `
      CREATE TABLE station_categories (
        station_id  TEXT NOT NULL REFERENCES stations(id),
        category_id TEXT NOT NULL REFERENCES categories(id),
        PRIMARY KEY (station_id, category_id)
      );
      CREATE TABLE kitchen_events (
        seq            INTEGER PRIMARY KEY AUTOINCREMENT,
        order_id       TEXT NOT NULL,
        kitchen_status TEXT,
        at             TEXT NOT NULL
      );
      CREATE TRIGGER trg_kitchen_events_order AFTER UPDATE OF kitchen_status, sent_at, status ON orders
      WHEN OLD.kitchen_status IS NOT NEW.kitchen_status OR OLD.sent_at IS NOT NEW.sent_at OR OLD.status IS NOT NEW.status
      BEGIN
        INSERT INTO kitchen_events (order_id, kitchen_status, at) VALUES (NEW.id, NEW.kitchen_status, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      END;
      CREATE TRIGGER trg_kitchen_events_items AFTER UPDATE OF sent_at ON order_items
      WHEN OLD.sent_at IS NOT NEW.sent_at
      BEGIN
        INSERT INTO kitchen_events (order_id, kitchen_status, at) VALUES (NEW.order_id, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      END;
      ALTER TABLE station_config ADD COLUMN tunnel_host TEXT;
    `,
  },
  {
    // Print routing (ADR 0001): several named printers, and which printer a kind of job goes to, by station and by category.
    // The single printer in the settings stays as the default, so a shop that does nothing prints exactly as before.
    version: 25,
    sql: `
      CREATE TABLE printers (
        id             TEXT PRIMARY KEY,
        name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
        transport      TEXT NOT NULL CHECK (transport IN ('network', 'system', 'device')),
        host           TEXT NOT NULL DEFAULT '',
        port           INTEGER NOT NULL DEFAULT 9100 CHECK (port BETWEEN 1 AND 65535),
        system_name    TEXT NOT NULL DEFAULT '',
        device_path    TEXT NOT NULL DEFAULT '',
        paper_mm       INTEGER CHECK (paper_mm IS NULL OR paper_mm IN (58, 80)),
        protocol       TEXT NOT NULL DEFAULT 'escpos' CHECK (protocol IN ('escpos', 'text')),
        open_drawer    INTEGER NOT NULL DEFAULT 0 CHECK (open_drawer IN (0, 1)),
        drawer_pin     INTEGER NOT NULL DEFAULT 2 CHECK (drawer_pin IN (2, 5)),
        drawer_pulse_ms INTEGER NOT NULL DEFAULT 50 CHECK (drawer_pulse_ms BETWEEN 20 AND 500),
        created_at     TEXT NOT NULL,
        removed_at     TEXT
      );
      CREATE UNIQUE INDEX idx_printers_name ON printers(name COLLATE NOCASE) WHERE removed_at IS NULL;
      CREATE TABLE print_routes (
        id          TEXT PRIMARY KEY,
        job_kind    TEXT NOT NULL CHECK (job_kind IN ('receipt', 'kitchen', 'report')),
        station_id  TEXT REFERENCES stations(id),
        category_id TEXT REFERENCES categories(id),
        printer_id  TEXT NOT NULL REFERENCES printers(id)
      );
      CREATE UNIQUE INDEX idx_print_routes_key ON print_routes(job_kind, COALESCE(station_id, ''), COALESCE(category_id, ''));
    `,
  },
  {
    // Kitchen status per item (ADR 0001, follow-up): a bar can finish its drinks while the kitchen is still cooking.
    // order_items.kitchen_status NULL means "follows the order", which is every row that exists today, so nothing changes for them.
    // The order's own kitchen_status is kept as the least advanced of its sent items. kitchen_changed_at lets a screen offer "recall".
    version: 26,
    sql: `
      ALTER TABLE order_items ADD COLUMN kitchen_status TEXT CHECK (kitchen_status IS NULL OR kitchen_status IN ('new','preparing','ready','served'));
      ALTER TABLE orders ADD COLUMN kitchen_changed_at TEXT;
      CREATE TRIGGER trg_kitchen_events_item_status AFTER UPDATE OF kitchen_status ON order_items
      WHEN OLD.kitchen_status IS NOT NEW.kitchen_status
      BEGIN
        INSERT INTO kitchen_events (order_id, kitchen_status, at) VALUES (NEW.order_id, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      END;
    `,
  },
  {
    // Installment / credit sales, phase 1 (docs/INSTALLMENTS.md). The customer's money stays in the one ledger, so the ledger gains three
    // reasons and a column that says which agreement a row belongs to. The CHECK list cannot be changed in place, so the table is rebuilt
    // with every row, in order, as versions 9 and 10 did, and its guards are put back exactly as they were.
    version: 27,
    sql: `
      CREATE TABLE customer_ledger_new (
        id          TEXT PRIMARY KEY,
        customer_id TEXT NOT NULL REFERENCES customers(id),
        account     TEXT NOT NULL CHECK (account IN ('points', 'wallet', 'credit')),
        delta       INTEGER NOT NULL CHECK (delta <> 0),
        reason      TEXT NOT NULL CHECK (reason IN
                      ('earn', 'redeem', 'spend', 'topup', 'adjust', 'void_earn', 'void_redeem', 'void_spend',
                       'credit_sale', 'repayment', 'writeoff', 'void_credit_sale',
                       'installment_charge', 'installment_fee', 'installment_fee_waiver', 'installment_void')),
        sale_id     TEXT REFERENCES sales(id),
        user_id     TEXT,
        note        TEXT,
        created_at  TEXT NOT NULL,
        method      TEXT CHECK (method IS NULL OR method IN ('cash', 'card')),
        agreement_id TEXT
      );
      INSERT INTO customer_ledger_new (id, customer_id, account, delta, reason, sale_id, user_id, note, created_at, method)
        SELECT id, customer_id, account, delta, reason, sale_id, user_id, note, created_at, method
          FROM customer_ledger ORDER BY rowid;
      DROP TABLE customer_ledger;
      ALTER TABLE customer_ledger_new RENAME TO customer_ledger;
      CREATE INDEX idx_ledger_customer ON customer_ledger(customer_id, created_at);
      CREATE INDEX idx_ledger_sale ON customer_ledger(sale_id);
      CREATE INDEX idx_ledger_credit ON customer_ledger(customer_id) WHERE account = 'credit';
      CREATE INDEX idx_ledger_agreement ON customer_ledger(agreement_id) WHERE agreement_id IS NOT NULL;
      CREATE TRIGGER customer_ledger_no_update BEFORE UPDATE ON customer_ledger
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER customer_ledger_no_delete BEFORE DELETE ON customer_ledger
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER customer_ledger_balance AFTER INSERT ON customer_ledger
      BEGIN
        UPDATE customers
           SET points       = points       + CASE WHEN NEW.account = 'points' THEN NEW.delta ELSE 0 END,
               wallet_minor = wallet_minor + CASE WHEN NEW.account = 'wallet' THEN NEW.delta ELSE 0 END
         WHERE id = NEW.customer_id;
      END;
      CREATE TRIGGER customer_ledger_no_replace BEFORE INSERT ON customer_ledger
      WHEN EXISTS (SELECT 1 FROM customer_ledger WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed.'); END;

      -- Reusable terms. The late-fee rule is kept as JSON and validated by the service, then copied into each agreement so a later change
      -- to the plan never changes an agreement that is already signed.
      CREATE TABLE installment_plans (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL,
        installments    INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 120),
        period          TEXT NOT NULL CHECK (period IN ('week', 'month', 'custom_days')),
        period_days     INTEGER CHECK (period_days IS NULL OR period_days BETWEEN 1 AND 366),
        advance_min_bp  INTEGER CHECK (advance_min_bp IS NULL OR advance_min_bp BETWEEN 0 AND 10000),
        charge_mode     TEXT NOT NULL DEFAULT 'none' CHECK (charge_mode IN ('none', 'flat', 'percent_of_financed')),
        charge_value    INTEGER NOT NULL DEFAULT 0 CHECK (charge_value >= 0),
        late_policy_json TEXT NOT NULL,
        allocation      TEXT NOT NULL DEFAULT 'fees_first' CHECK (allocation IN ('fees_first', 'dues_first')),
        active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        created_at      TEXT NOT NULL
      );
      CREATE UNIQUE INDEX idx_installment_plans_name ON installment_plans(name COLLATE NOCASE);

      CREATE TABLE installment_agreements (
        id              TEXT PRIMARY KEY,
        number          TEXT NOT NULL UNIQUE,
        sale_id         TEXT NOT NULL UNIQUE REFERENCES sales(id),
        customer_id     TEXT NOT NULL REFERENCES customers(id),
        plan_id         TEXT REFERENCES installment_plans(id),
        status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled', 'defaulted', 'repossessed', 'written_off')),
        total_minor     INTEGER NOT NULL CHECK (total_minor > 0),
        advance_minor   INTEGER NOT NULL CHECK (advance_minor >= 0),
        charge_minor    INTEGER NOT NULL DEFAULT 0 CHECK (charge_minor >= 0),
        financed_minor  INTEGER NOT NULL CHECK (financed_minor > 0),
        installments    INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 120),
        period          TEXT NOT NULL CHECK (period IN ('week', 'month', 'custom_days')),
        period_days     INTEGER,
        first_due_date  TEXT NOT NULL,
        late_policy_json TEXT NOT NULL,
        allocation      TEXT NOT NULL DEFAULT 'fees_first' CHECK (allocation IN ('fees_first', 'dues_first')),
        terms_text      TEXT,
        note            TEXT,
        user_id         TEXT,
        created_at      TEXT NOT NULL,
        closed_at       TEXT
      );
      CREATE INDEX idx_installment_agreements_customer ON installment_agreements(customer_id);
      CREATE INDEX idx_installment_agreements_status ON installment_agreements(status);

      CREATE TABLE installment_goods (
        id              TEXT PRIMARY KEY,
        agreement_id    TEXT NOT NULL REFERENCES installment_agreements(id),
        description     TEXT NOT NULL,
        quantity        INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
        identifier_kind TEXT CHECK (identifier_kind IS NULL OR identifier_kind IN ('serial', 'imei', 'chassis', 'engine', 'plate', 'other')),
        identifier      TEXT,
        agreed_value_minor INTEGER CHECK (agreed_value_minor IS NULL OR agreed_value_minor >= 0)
      );
      CREATE INDEX idx_installment_goods_agreement ON installment_goods(agreement_id);

      CREATE TABLE installment_dues (
        id              TEXT PRIMARY KEY,
        agreement_id    TEXT NOT NULL REFERENCES installment_agreements(id),
        seq             INTEGER NOT NULL CHECK (seq >= 1),
        due_date        TEXT NOT NULL,
        amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
        status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'paid', 'waived')),
        UNIQUE (agreement_id, seq)
      );
      CREATE INDEX idx_installment_dues_date ON installment_dues(due_date) WHERE status IN ('open', 'partial');

      CREATE TABLE installment_payments (
        id              TEXT PRIMARY KEY,
        agreement_id    TEXT NOT NULL REFERENCES installment_agreements(id),
        receipt_no      TEXT NOT NULL UNIQUE,
        amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
        method          TEXT NOT NULL CHECK (method IN ('cash', 'card')),
        received_at     TEXT NOT NULL,
        user_id         TEXT,
        ledger_entry_id TEXT NOT NULL,
        reference       TEXT,
        note            TEXT,
        request_id      TEXT UNIQUE
      );
      CREATE INDEX idx_installment_payments_agreement ON installment_payments(agreement_id);

      CREATE TABLE installment_fees (
        id              TEXT PRIMARY KEY,
        agreement_id    TEXT NOT NULL REFERENCES installment_agreements(id),
        due_id          TEXT REFERENCES installment_dues(id),
        kind            TEXT NOT NULL CHECK (kind IN ('late', 'other')),
        period_index    INTEGER NOT NULL DEFAULT 1,
        amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
        basis_date      TEXT NOT NULL,
        days_late       INTEGER,
        rule_note       TEXT,
        created_at      TEXT NOT NULL,
        user_id         TEXT,
        waived_at       TEXT,
        waived_reason   TEXT,
        waived_by       TEXT
      );
      CREATE UNIQUE INDEX idx_installment_fees_late ON installment_fees(due_id, period_index) WHERE kind = 'late';
      CREATE INDEX idx_installment_fees_agreement ON installment_fees(agreement_id);

      CREATE TABLE installment_allocations (
        id              TEXT PRIMARY KEY,
        payment_id      TEXT NOT NULL REFERENCES installment_payments(id),
        due_id          TEXT REFERENCES installment_dues(id),
        fee_id          TEXT REFERENCES installment_fees(id),
        amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
        CHECK ((due_id IS NULL) <> (fee_id IS NULL))
      );
      CREATE INDEX idx_installment_alloc_due ON installment_allocations(due_id);
      CREATE INDEX idx_installment_alloc_fee ON installment_allocations(fee_id);

      CREATE TABLE installment_people (
        id              TEXT PRIMARY KEY,
        agreement_id    TEXT NOT NULL REFERENCES installment_agreements(id),
        role            TEXT NOT NULL DEFAULT 'guarantor' CHECK (role IN ('guarantor')),
        name            TEXT NOT NULL,
        phone           TEXT,
        address         TEXT,
        id_number       TEXT,
        relation        TEXT,
        note            TEXT
      );
      CREATE INDEX idx_installment_people_agreement ON installment_people(agreement_id);

      CREATE TABLE installment_events (
        id              TEXT PRIMARY KEY,
        agreement_id    TEXT NOT NULL REFERENCES installment_agreements(id),
        kind            TEXT NOT NULL,
        payload_json    TEXT,
        user_id         TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_installment_events_agreement ON installment_events(agreement_id);

      -- Money records are never edited or removed: a mistake is corrected by a new row.
      CREATE TRIGGER installment_payments_no_update BEFORE UPDATE ON installment_payments
      BEGIN SELECT RAISE(ABORT, 'An installment payment cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER installment_payments_no_delete BEFORE DELETE ON installment_payments
      BEGIN SELECT RAISE(ABORT, 'An installment payment cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER installment_allocations_no_update BEFORE UPDATE ON installment_allocations
      BEGIN SELECT RAISE(ABORT, 'An installment payment cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER installment_allocations_no_delete BEFORE DELETE ON installment_allocations
      BEGIN SELECT RAISE(ABORT, 'An installment payment cannot be changed. Add a correcting entry instead.'); END;
      CREATE TRIGGER installment_events_no_update BEFORE UPDATE ON installment_events
      BEGIN SELECT RAISE(ABORT, 'The history of an agreement cannot be changed.'); END;
      CREATE TRIGGER installment_events_no_delete BEFORE DELETE ON installment_events
      BEGIN SELECT RAISE(ABORT, 'The history of an agreement cannot be changed.'); END;
      CREATE TRIGGER installment_fees_no_delete BEFORE DELETE ON installment_fees
      BEGIN SELECT RAISE(ABORT, 'A fee cannot be deleted. Waive it with a reason instead.'); END;
      -- A fee can only gain a waiver, once. Its amount, date and rule never change.
      CREATE TRIGGER installment_fees_waive_only BEFORE UPDATE ON installment_fees
      WHEN NEW.amount_minor IS NOT OLD.amount_minor OR NEW.agreement_id IS NOT OLD.agreement_id OR NEW.due_id IS NOT OLD.due_id
        OR NEW.kind IS NOT OLD.kind OR NEW.period_index IS NOT OLD.period_index OR NEW.basis_date IS NOT OLD.basis_date
        OR NEW.created_at IS NOT OLD.created_at OR OLD.waived_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'A fee cannot be changed. Waive it with a reason instead.'); END;
    `,
  },
  {
    version: 28,
    // Retail phase 1 (additive). Extra barcodes per item, items sold by weight, and stock counts (a sheet, counted quantities, then adjustments).
    sql: `
      ALTER TABLE products ADD COLUMN sold_by_weight INTEGER NOT NULL DEFAULT 0 CHECK (sold_by_weight IN (0, 1));

      -- Extra codes for one item (or one version of it). The item's own products.barcode / variants.barcode keep working as before.
      CREATE TABLE product_barcodes (
        barcode     TEXT PRIMARY KEY CHECK (length(trim(barcode)) > 0),
        product_id  TEXT NOT NULL REFERENCES products(id),
        variant_id  TEXT REFERENCES variants(id),
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_product_barcodes_product ON product_barcodes(product_id);
      -- A code can belong to one thing only, across all three places codes live.
      CREATE TRIGGER product_barcodes_unique BEFORE INSERT ON product_barcodes
      WHEN EXISTS (SELECT 1 FROM products WHERE barcode = NEW.barcode) OR EXISTS (SELECT 1 FROM variants WHERE barcode = NEW.barcode)
      BEGIN SELECT RAISE(ABORT, 'That barcode is already used by another item'); END;
      CREATE TRIGGER products_barcode_not_extra_ins BEFORE INSERT ON products
      WHEN NEW.barcode IS NOT NULL AND EXISTS (SELECT 1 FROM product_barcodes WHERE barcode = NEW.barcode)
      BEGIN SELECT RAISE(ABORT, 'That barcode is already used by another item'); END;
      CREATE TRIGGER products_barcode_not_extra_upd BEFORE UPDATE OF barcode ON products
      WHEN NEW.barcode IS NOT NULL AND EXISTS (SELECT 1 FROM product_barcodes WHERE barcode = NEW.barcode)
      BEGIN SELECT RAISE(ABORT, 'That barcode is already used by another item'); END;
      CREATE TRIGGER variants_barcode_not_extra_ins BEFORE INSERT ON variants
      WHEN NEW.barcode IS NOT NULL AND EXISTS (SELECT 1 FROM product_barcodes WHERE barcode = NEW.barcode)
      BEGIN SELECT RAISE(ABORT, 'That barcode is already used by another item'); END;
      CREATE TRIGGER variants_barcode_not_extra_upd BEFORE UPDATE OF barcode ON variants
      WHEN NEW.barcode IS NOT NULL AND EXISTS (SELECT 1 FROM product_barcodes WHERE barcode = NEW.barcode)
      BEGIN SELECT RAISE(ABORT, 'That barcode is already used by another item'); END;

      CREATE TABLE stock_counts (
        id          TEXT PRIMARY KEY,
        number      TEXT NOT NULL UNIQUE,
        name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
        status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'posted', 'cancelled')),
        note        TEXT,
        user_id     TEXT,
        created_at  TEXT NOT NULL,
        closed_at   TEXT,
        closed_by   TEXT
      );
      -- expected_qty is what the books said when the sheet was made. counted_qty stays NULL until someone counts it.
      CREATE TABLE stock_count_lines (
        id           TEXT PRIMARY KEY,
        count_id     TEXT NOT NULL REFERENCES stock_counts(id),
        product_id   TEXT NOT NULL REFERENCES products(id),
        variant_id   TEXT REFERENCES variants(id),
        name         TEXT NOT NULL,
        unit         TEXT NOT NULL,
        expected_qty REAL NOT NULL,
        counted_qty  REAL CHECK (counted_qty IS NULL OR counted_qty >= 0),
        counted_at   TEXT,
        counted_by   TEXT,
        adjusted_qty REAL
      );
      CREATE UNIQUE INDEX idx_stock_count_lines_key ON stock_count_lines(count_id, product_id, IFNULL(variant_id, ''));
      CREATE INDEX idx_stock_count_lines_count ON stock_count_lines(count_id);
      -- A posted or cancelled count is a record: lines stop changing and nothing is deleted.
      CREATE TRIGGER stock_count_lines_locked BEFORE UPDATE ON stock_count_lines
      WHEN (SELECT status FROM stock_counts WHERE id = OLD.count_id) <> 'open'
        AND NOT (OLD.adjusted_qty IS NULL AND NEW.adjusted_qty IS NOT NULL AND NEW.counted_qty IS OLD.counted_qty)
      BEGIN SELECT RAISE(ABORT, 'A closed stock count cannot be changed'); END;
      CREATE TRIGGER stock_count_lines_no_delete BEFORE DELETE ON stock_count_lines
      BEGIN SELECT RAISE(ABORT, 'A stock count cannot be deleted'); END;
      CREATE TRIGGER stock_counts_no_delete BEFORE DELETE ON stock_counts
      BEGIN SELECT RAISE(ABORT, 'A stock count cannot be deleted'); END;
      CREATE TRIGGER stock_counts_closed_final BEFORE UPDATE ON stock_counts
      WHEN OLD.status <> 'open'
      BEGIN SELECT RAISE(ABORT, 'A closed stock count cannot be changed'); END;
    `,
  },
];

/** Apply any migrations that have not run yet. Safe to call on every start. */
export function migrate(db: Database): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (const m of migrations) {
    if (m.version <= current) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    })();
  }
}
