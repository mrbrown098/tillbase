BEGIN TRANSACTION;
CREATE TABLE advances (
        id              TEXT PRIMARY KEY,
        employee_id     TEXT NOT NULL REFERENCES employees(id),
        amount_minor    INTEGER NOT NULL CHECK (amount_minor > 0),
        recovered_minor INTEGER NOT NULL DEFAULT 0,
        given_on        TEXT NOT NULL,
        note            TEXT,
        created_at      TEXT NOT NULL
      );
CREATE TABLE attendance (
        id          TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL REFERENCES employees(id),
        clock_in    TEXT NOT NULL,
        clock_out   TEXT,
        note        TEXT
      );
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
INSERT INTO "audit_log" VALUES(1,'2026-12-06T07:10:52.705Z','7da3fbd5-b9f5-475f-83f9-526f68c71b0d','Owner A','sale.discount','sale','28ebca36-2b69-4e6e-a54b-06325688f8de','Synthetic audit row',NULL);
CREATE TABLE cash_movements (
        id           TEXT PRIMARY KEY,
        shift_id     TEXT NOT NULL REFERENCES shifts(id),
        user_id      TEXT NOT NULL REFERENCES users(id),
        amount_minor INTEGER NOT NULL CHECK (amount_minor <> 0),
        reason       TEXT NOT NULL,
        created_at   TEXT NOT NULL
      , ref_type TEXT, ref_id TEXT);
INSERT INTO "cash_movements" VALUES('25a4c15a-d837-4bec-823f-8e95c5d2b248','140b9a07-6110-43fd-b2c8-91474c4d0a37','7da3fbd5-b9f5-475f-83f9-526f68c71b0d',-1100,'Refund on T-000001: synthetic','2026-12-06T07:10:52.703Z','refund','ff3ee801-9e0e-4111-971a-fbda42a4ab36');
CREATE TABLE categories (
        id   TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE
      , parent_id TEXT REFERENCES categories(id), active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)), sort INTEGER NOT NULL DEFAULT 0);
CREATE TABLE category_option_groups (
        category_id TEXT NOT NULL REFERENCES categories(id),
        group_id    TEXT NOT NULL REFERENCES option_groups(id),
        sort        INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (category_id, group_id)
      );
CREATE TABLE counters (
        name  TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
INSERT INTO "counters" VALUES('receipt',1);
CREATE TABLE "customer_ledger" (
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
CREATE TABLE customers (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        phone        TEXT,
        address      TEXT,
        notes        TEXT,
        points       INTEGER NOT NULL DEFAULT 0,
        wallet_minor INTEGER NOT NULL DEFAULT 0 CHECK (wallet_minor >= 0),
        created_at   TEXT NOT NULL
      , credit_limit_minor INTEGER
        CHECK (credit_limit_minor IS NULL OR credit_limit_minor >= 0));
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
CREATE TABLE expense_categories (
        id     TEXT PRIMARY KEY,
        name   TEXT NOT NULL UNIQUE COLLATE NOCASE,
        active INTEGER NOT NULL DEFAULT 1
      );
INSERT INTO "expense_categories" VALUES('7cc1ad67a64036edb1b4fc21688fb87d','Rent',1);
INSERT INTO "expense_categories" VALUES('68cf3b68d8d63e9e9b3bb59902243623','Electricity',1);
INSERT INTO "expense_categories" VALUES('05c1552d41d97bdbcaff2d55324d3f9f','Gas',1);
INSERT INTO "expense_categories" VALUES('bd13854793218a1155c873f385f00182','Water',1);
INSERT INTO "expense_categories" VALUES('a4fab13ca865652ebeed333c2bd192ca','Internet and phone',1);
INSERT INTO "expense_categories" VALUES('92300ebd04ad08c93bae82a6fb865146','Packaging',1);
INSERT INTO "expense_categories" VALUES('f3e62e7ff5a36111962c80a634eb9b04','Marketing',1);
INSERT INTO "expense_categories" VALUES('15d01d99dfefd93d332242909682ee2e','Repairs and maintenance',1);
INSERT INTO "expense_categories" VALUES('2cea0a54adca35f4530a7ce1fd97bc1b','Transport and delivery',1);
INSERT INTO "expense_categories" VALUES('4cdabc539f4d55f4c2e8e16bc178d026','Cleaning',1);
INSERT INTO "expense_categories" VALUES('73471e9ef5c6b8bdad12e549bfc82e0a','Licenses and taxes',1);
INSERT INTO "expense_categories" VALUES('b6ca54557c24c78a5852e1bb4b2f71b2','Other',1);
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
CREATE TABLE item_option_groups (
        product_id TEXT NOT NULL REFERENCES products(id),
        group_id   TEXT NOT NULL REFERENCES option_groups(id),
        sort       INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (product_id, group_id)
      );
INSERT INTO "item_option_groups" VALUES('a6600389-eb97-4022-8690-d3d0a2ecf52c','g1',0);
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
CREATE TABLE modifiers (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
        price_minor     INTEGER NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
        ingredient_id   TEXT REFERENCES products(id),
        ingredient_qty  REAL NOT NULL DEFAULT 0 CHECK (ingredient_qty >= 0),
        active          INTEGER NOT NULL DEFAULT 1
      );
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
INSERT INTO "option_groups" VALUES('g1','Extras','multiple',0,0,NULL,0,1,'2026-01-01','2026-01-01');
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
INSERT INTO "option_values" VALUES('v1','g1','Extra A',100,0,1,1,'2026-01-01','2026-01-01');
CREATE TABLE order_items (
        id            TEXT PRIMARY KEY,
        order_id      TEXT NOT NULL REFERENCES orders(id),
        product_id    TEXT NOT NULL REFERENCES products(id),
        qty           REAL NOT NULL CHECK (qty > 0),
        note          TEXT,
        modifiers     TEXT NOT NULL DEFAULT '[]',
        sent_at       TEXT
      , variant_id TEXT, variant_name TEXT, options_json TEXT NOT NULL DEFAULT '[]', pricing_json TEXT);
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
        sent_at          TEXT, delivery_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_minor >= 0), split_from TEXT REFERENCES orders(id), customer_id TEXT REFERENCES customers(id),
        UNIQUE (token_date, token)
      );
CREATE TABLE "payments" (
        id           TEXT PRIMARY KEY,
        sale_id      TEXT NOT NULL REFERENCES sales(id),
        method       TEXT NOT NULL CHECK (method IN ('cash', 'card', 'bank_transfer', 'other')),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        label        TEXT,
        reference    TEXT
      );
INSERT INTO "payments" VALUES('e241e45b-e9a2-429a-9743-74f0ea30c1a3','28ebca36-2b69-4e6e-a54b-06325688f8de','cash',5000,NULL,NULL);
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
      , kind TEXT NOT NULL DEFAULT 'product'
        CHECK (kind IN ('product', 'ingredient')), unit TEXT NOT NULL DEFAULT 'pcs', avg_cost REAL NOT NULL DEFAULT 0, is_system INTEGER NOT NULL DEFAULT 0, sell_type TEXT NOT NULL DEFAULT 'standard'
        CHECK (sell_type IN ('standard', 'made_to_order', 'service')), has_variants INTEGER NOT NULL DEFAULT 0 CHECK (has_variants IN (0, 1)), available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)), attributes_json TEXT NOT NULL DEFAULT '{}');
INSERT INTO "products" VALUES('a6600389-eb97-4022-8690-d3d0a2ecf52c',NULL,NULL,'Item A',NULL,1000,0,1000,0,0.0,1,'2026-12-06T07:10:52.685Z','2026-12-06T07:10:52.685Z','product','pcs',0.0,0,'standard',0,1,'{}');
CREATE TABLE purchase_items (
        id          TEXT PRIMARY KEY,
        purchase_id TEXT NOT NULL REFERENCES purchases(id),
        product_id  TEXT NOT NULL REFERENCES products(id),
        qty         REAL NOT NULL CHECK (qty > 0),
        cost_minor  INTEGER NOT NULL CHECK (cost_minor >= 0)
      );
CREATE TABLE purchase_order_lines (
        id             TEXT PRIMARY KEY,
        order_id       TEXT NOT NULL REFERENCES purchase_orders(id),
        product_id     TEXT NOT NULL REFERENCES products(id),
        qty_ordered    REAL NOT NULL CHECK (qty_ordered > 0),
        unit_cost_minor INTEGER NOT NULL CHECK (unit_cost_minor >= 0),
        qty_received   REAL NOT NULL DEFAULT 0 CHECK (qty_received >= 0)
      );
CREATE TABLE purchase_order_receipt_lines (
        id          TEXT PRIMARY KEY,
        receipt_id  TEXT NOT NULL REFERENCES purchase_order_receipts(id),
        line_id     TEXT NOT NULL REFERENCES purchase_order_lines(id),
        qty         REAL NOT NULL CHECK (qty > 0),
        cost_minor  INTEGER NOT NULL CHECK (cost_minor >= 0)
      );
CREATE TABLE purchase_order_receipts (
        id          TEXT PRIMARY KEY,
        order_id    TEXT NOT NULL REFERENCES purchase_orders(id),
        purchase_id TEXT NOT NULL REFERENCES purchases(id),
        user_id     TEXT,
        created_at  TEXT NOT NULL
      );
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
CREATE TABLE purchase_payments (
        id           TEXT PRIMARY KEY,
        purchase_id  TEXT NOT NULL REFERENCES purchases(id),
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        method       TEXT NOT NULL CHECK (method IN ('cash', 'card', 'other')),
        created_at   TEXT NOT NULL
      );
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
CREATE TABLE recipe_items (
        id            TEXT PRIMARY KEY,
        product_id    TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        ingredient_id TEXT NOT NULL REFERENCES products(id),
        qty           REAL NOT NULL CHECK (qty > 0),
        UNIQUE (product_id, ingredient_id)
      );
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
INSERT INTO "refund_items" VALUES('182c420a-b25d-4787-af05-745812408592','ff3ee801-9e0e-4111-971a-fbda42a4ab36','46c4d56a-5afd-4d77-91c2-34e7d2fe5109',1.0,1100,100,0,1);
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
INSERT INTO "refunds" VALUES('ff3ee801-9e0e-4111-971a-fbda42a4ab36','28ebca36-2b69-4e6e-a54b-06325688f8de','140b9a07-6110-43fd-b2c8-91474c4d0a37','7da3fbd5-b9f5-475f-83f9-526f68c71b0d','Owner A','synthetic','cash',NULL,1,1100,100,0,0,NULL,'2026-12-06T07:10:52.702Z');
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
      , cogs_minor INTEGER NOT NULL DEFAULT 0, variant_id TEXT, variant_name TEXT, options_json TEXT NOT NULL DEFAULT '[]', pricing_json TEXT);
INSERT INTO "sale_items" VALUES('46c4d56a-5afd-4d77-91c2-34e7d2fe5109','28ebca36-2b69-4e6e-a54b-06325688f8de','a6600389-eb97-4022-8690-d3d0a2ecf52c','Item A',3.0,1000,0,1000,300,3300,0,NULL,NULL,'[{"groupId":"g1","group":"Extras","valueId":"v1","name":"Extra A","priceDeltaMinor":100,"qty":1}]','{"unitBaseMinor":1000,"optionsPerUnitMinor":0,"quotedUnitPriceMinor":1000,"soldUnitPriceMinor":1000,"override":null}');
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
      , shift_id TEXT REFERENCES shifts(id), user_id TEXT REFERENCES users(id), customer_id TEXT REFERENCES customers(id), points_earned INTEGER NOT NULL DEFAULT 0, points_redeemed INTEGER NOT NULL DEFAULT 0, on_account_minor INTEGER NOT NULL DEFAULT 0, request_id TEXT, items_linked INTEGER NOT NULL DEFAULT 0);
INSERT INTO "sales" VALUES('28ebca36-2b69-4e6e-a54b-06325688f8de','T-000001','completed',3000,0,300,3300,5000,1700,NULL,NULL,'2026-12-06T07:10:52.689Z',NULL,'140b9a07-6110-43fd-b2c8-91474c4d0a37','7da3fbd5-b9f5-475f-83f9-526f68c71b0d',NULL,0,0,0,NULL,1);
CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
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
INSERT INTO "shifts" VALUES('140b9a07-6110-43fd-b2c8-91474c4d0a37','7da3fbd5-b9f5-475f-83f9-526f68c71b0d','2026-12-06T07:10:52.683Z',NULL,10000,NULL,NULL,NULL,NULL,'open');
CREATE TABLE stock_movements (
        id         TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id),
        qty_delta  REAL NOT NULL,
        reason     TEXT NOT NULL,
        ref_type   TEXT,
        ref_id     TEXT,
        created_at TEXT NOT NULL
      , value_minor INTEGER NOT NULL DEFAULT 0, sale_item_id TEXT);
CREATE TABLE users (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        role       TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
        pin_salt   TEXT NOT NULL,
        pin_hash   TEXT NOT NULL,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      , pin_length INTEGER);
INSERT INTO "users" VALUES('7da3fbd5-b9f5-475f-83f9-526f68c71b0d','Owner A','owner','a97a2036b881b0bf887f5d648f1d2742','283d686a65a3a51ac20a669356f2ec5ce1d839b026e6a85173bb7170d22a590b',1,'2026-12-06T07:10:52.679Z',4);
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
CREATE UNIQUE INDEX idx_products_barcode ON products(barcode) WHERE barcode IS NOT NULL;
CREATE UNIQUE INDEX idx_products_sku ON products(sku) WHERE sku IS NOT NULL;
CREATE INDEX idx_products_name ON products(name);
CREATE INDEX idx_stock_product ON stock_movements(product_id);
CREATE INDEX idx_sales_created ON sales(created_at);
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE UNIQUE INDEX idx_users_name ON users(lower(name));
CREATE UNIQUE INDEX idx_one_open_shift ON shifts(status) WHERE status = 'open';
CREATE INDEX idx_cash_movements_shift ON cash_movements(shift_id);
CREATE INDEX idx_sales_shift ON sales(shift_id);
CREATE INDEX idx_recipe_product ON recipe_items(product_id);
CREATE INDEX idx_purchases_created ON purchases(created_at);
CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);
CREATE INDEX idx_expenses_date ON expenses(spent_on);
CREATE INDEX idx_attendance_emp ON attendance(employee_id, clock_in);
CREATE UNIQUE INDEX idx_attendance_open ON attendance(employee_id) WHERE clock_out IS NULL;
CREATE INDEX idx_payslips_emp ON payslips(employee_id, period_end);
CREATE INDEX idx_orders_status ON orders(status, created_at);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE UNIQUE INDEX idx_customers_phone ON customers(phone) WHERE phone IS NOT NULL;
CREATE INDEX idx_customers_name ON customers(name COLLATE NOCASE);
CREATE INDEX idx_sales_customer ON sales(customer_id);
CREATE INDEX idx_stock_ref ON stock_movements(ref_id, created_at);
CREATE INDEX idx_po_status ON purchase_orders(status, created_at);
CREATE INDEX idx_po_supplier ON purchase_orders(supplier COLLATE NOCASE);
CREATE INDEX idx_po_lines_order ON purchase_order_lines(order_id);
CREATE INDEX idx_po_receipts_order ON purchase_order_receipts(order_id);
CREATE INDEX idx_po_receipt_lines_receipt ON purchase_order_receipt_lines(receipt_id);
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
CREATE INDEX idx_payments_sale ON payments(sale_id);
CREATE UNIQUE INDEX idx_sales_request ON sales(request_id) WHERE request_id IS NOT NULL;
CREATE INDEX idx_refunds_sale ON refunds(sale_id);
CREATE INDEX idx_refunds_created ON refunds(created_at);
CREATE INDEX idx_refunds_shift ON refunds(shift_id);
CREATE UNIQUE INDEX idx_refunds_request ON refunds(request_id) WHERE request_id IS NOT NULL;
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
CREATE TRIGGER refunds_no_replace BEFORE INSERT ON refunds
      WHEN EXISTS (SELECT 1 FROM refunds WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be changed.'); END;
CREATE TRIGGER refund_items_no_replace BEFORE INSERT ON refund_items
      WHEN EXISTS (SELECT 1 FROM refund_items WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'A refund cannot be changed.'); END;
CREATE INDEX idx_stock_sale_item ON stock_movements(sale_item_id) WHERE sale_item_id IS NOT NULL;
CREATE INDEX idx_audit_at ON audit_log(at);
CREATE INDEX idx_audit_action ON audit_log(action, at);
CREATE INDEX idx_audit_user ON audit_log(user_id, at);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'The audit trail cannot be changed.'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'The audit trail cannot be changed.'); END;
CREATE TRIGGER customer_ledger_no_replace BEFORE INSERT ON customer_ledger
      WHEN EXISTS (SELECT 1 FROM customer_ledger WHERE id = NEW.id)
      BEGIN SELECT RAISE(ABORT, 'The customer ledger cannot be changed.'); END;
CREATE TRIGGER audit_log_no_replace BEFORE INSERT ON audit_log
      WHEN NEW.seq IS NOT NULL AND EXISTS (SELECT 1 FROM audit_log WHERE seq = NEW.seq)
      BEGIN SELECT RAISE(ABORT, 'The audit trail cannot be changed.'); END;
CREATE INDEX idx_categories_parent ON categories(parent_id);
CREATE UNIQUE INDEX idx_option_groups_name ON option_groups(lower(name));
CREATE UNIQUE INDEX idx_option_values_name ON option_values(group_id, lower(name));
CREATE INDEX idx_item_option_groups_group ON item_option_groups(group_id);
CREATE INDEX idx_category_option_groups_group ON category_option_groups(group_id);
CREATE UNIQUE INDEX idx_variants_axes ON variants(product_id, axis_key);
CREATE UNIQUE INDEX idx_variants_sku ON variants(sku) WHERE sku IS NOT NULL;
CREATE UNIQUE INDEX idx_variants_barcode ON variants(barcode) WHERE barcode IS NOT NULL;
CREATE INDEX idx_variants_product ON variants(product_id, sort);
CREATE UNIQUE INDEX idx_item_templates_name ON item_templates(lower(name));
CREATE INDEX idx_sale_items_variant ON sale_items(variant_id) WHERE variant_id IS NOT NULL;
CREATE INDEX idx_menu_import_batches_at ON menu_import_batches(created_at);
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('audit_log',1);
COMMIT;
