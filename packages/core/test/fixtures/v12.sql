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
INSERT INTO "audit_log" VALUES(1,'2026-12-01T01:33:46.904Z','a75facd9-f10d-4c30-bb21-8f48a34ce529','Owner A','sale.void','sale','a8e56126-13f2-484b-af25-1f0509950dd9','Voided a sale (fixture)','{"reason":"fixture void"}');
INSERT INTO "audit_log" VALUES(2,'2026-12-01T01:33:46.906Z','a75facd9-f10d-4c30-bb21-8f48a34ce529','Owner A','sale.refund','sale','0581dfec-242c-458d-b916-fdd4f674c714','Refunded part of a sale (fixture)','{"reason":"fixture refund"}');
CREATE TABLE cash_movements (
        id           TEXT PRIMARY KEY,
        shift_id     TEXT NOT NULL REFERENCES shifts(id),
        user_id      TEXT NOT NULL REFERENCES users(id),
        amount_minor INTEGER NOT NULL CHECK (amount_minor <> 0),
        reason       TEXT NOT NULL,
        created_at   TEXT NOT NULL
      , ref_type TEXT, ref_id TEXT);
INSERT INTO "cash_movements" VALUES('352bf4f1-826c-4c99-aa86-2fda42bcd170','6337fc2b-237c-4a75-acbd-f3a4f8dada77','a75facd9-f10d-4c30-bb21-8f48a34ce529',-11000,'Refund on T1-000001: fixture refund','2026-12-01T01:33:46.902Z','refund','4edf874a-cf44-4e42-a7f9-c9c2cc93ccda');
CREATE TABLE categories (
        id   TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE
      );
CREATE TABLE counters (
        name  TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
INSERT INTO "counters" VALUES('receipt',3);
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
INSERT INTO "expense_categories" VALUES('22496066b7de25b24da0f4b9041897cc','Rent',1);
INSERT INTO "expense_categories" VALUES('c235f757830e584262dc1d660e9fd480','Electricity',1);
INSERT INTO "expense_categories" VALUES('3321312f9678e537980a1c16e59b7ab2','Gas',1);
INSERT INTO "expense_categories" VALUES('8a41ccca042c9124bdbd77b9f3b167de','Water',1);
INSERT INTO "expense_categories" VALUES('f857b0fa6edba9585c1513440bb5a10b','Internet and phone',1);
INSERT INTO "expense_categories" VALUES('168a9f147a0313eacd0d0337c2d8097d','Packaging',1);
INSERT INTO "expense_categories" VALUES('af8af0c3bf9ced71131fb23bc65e8eb6','Marketing',1);
INSERT INTO "expense_categories" VALUES('bd448b2ae62e949ef5e6a5988781c151','Repairs and maintenance',1);
INSERT INTO "expense_categories" VALUES('c762ca676eddbd8eae291e545e78e2f6','Transport and delivery',1);
INSERT INTO "expense_categories" VALUES('6467de7b4824a07fd637e642582da404','Cleaning',1);
INSERT INTO "expense_categories" VALUES('03743e0298a0bea9371bba85bbbeeded','Licenses and taxes',1);
INSERT INTO "expense_categories" VALUES('38a692b13634e36f99df6d122abc6437','Other',1);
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
CREATE TABLE modifiers (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
        price_minor     INTEGER NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
        ingredient_id   TEXT REFERENCES products(id),
        ingredient_qty  REAL NOT NULL DEFAULT 0 CHECK (ingredient_qty >= 0),
        active          INTEGER NOT NULL DEFAULT 1
      );
CREATE TABLE order_items (
        id            TEXT PRIMARY KEY,
        order_id      TEXT NOT NULL REFERENCES orders(id),
        product_id    TEXT NOT NULL REFERENCES products(id),
        qty           REAL NOT NULL CHECK (qty > 0),
        note          TEXT,
        modifiers     TEXT NOT NULL DEFAULT '[]',
        sent_at       TEXT
      );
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
INSERT INTO "payments" VALUES('4affb9ea-a87d-4ebc-8978-6822a7fd5344','0581dfec-242c-458d-b916-fdd4f674c714','cash',30000,NULL,NULL);
INSERT INTO "payments" VALUES('084ca19c-ee0d-4f2c-b663-0de52b6e3232','1dd06453-5839-4e83-a83f-69899b1d550f','bank_transfer',10450,'Bank transfer','REF-1');
INSERT INTO "payments" VALUES('dedf4f87-41c0-4fab-ae11-400e0b755283','a8e56126-13f2-484b-af25-1f0509950dd9','card',5000,NULL,NULL);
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
        CHECK (kind IN ('product', 'ingredient')), unit TEXT NOT NULL DEFAULT 'pcs', avg_cost REAL NOT NULL DEFAULT 0, is_system INTEGER NOT NULL DEFAULT 0);
INSERT INTO "products" VALUES('8ad76d12-c2a1-4d61-88d7-95f9b74279b0',NULL,NULL,'Item A',NULL,10000,0,1000,1,0.0,1,'2026-12-01T01:33:46.883Z','2026-12-01T01:33:46.883Z','product','pcs',0.0,0);
INSERT INTO "products" VALUES('5966e472-93b6-4b7a-9ef6-11fc4fd77832',NULL,NULL,'Item B',NULL,2500,0,0,0,0.0,1,'2026-12-01T01:33:46.885Z','2026-12-01T01:33:46.885Z','product','pcs',0.0,0);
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
INSERT INTO "refund_items" VALUES('a2e85323-220b-4c73-9c3d-a2a3c2370ff0','4edf874a-cf44-4e42-a7f9-c9c2cc93ccda','bba780d8-af50-44fb-90a0-3a21dc402fd0',1.0,11000,1000,0,1);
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
INSERT INTO "refunds" VALUES('4edf874a-cf44-4e42-a7f9-c9c2cc93ccda','0581dfec-242c-458d-b916-fdd4f674c714','6337fc2b-237c-4a75-acbd-f3a4f8dada77','a75facd9-f10d-4c30-bb21-8f48a34ce529','Owner A','fixture refund','cash',NULL,1,11000,1000,0,0,NULL,'2026-12-01T01:33:46.901Z');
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
      , cogs_minor INTEGER NOT NULL DEFAULT 0);
INSERT INTO "sale_items" VALUES('bba780d8-af50-44fb-90a0-3a21dc402fd0','0581dfec-242c-458d-b916-fdd4f674c714','8ad76d12-c2a1-4d61-88d7-95f9b74279b0','Item A',2.0,10000,0,1000,2000,22000,0);
INSERT INTO "sale_items" VALUES('34dce9c3-09af-4fc7-b72a-35f9b8a49dfa','0581dfec-242c-458d-b916-fdd4f674c714','5966e472-93b6-4b7a-9ef6-11fc4fd77832','Item B',1.0,2500,0,0,0,2500,0);
INSERT INTO "sale_items" VALUES('79b9bdfe-a3dc-4758-abab-06f8ab3a6c6a','1dd06453-5839-4e83-a83f-69899b1d550f','8ad76d12-c2a1-4d61-88d7-95f9b74279b0','Item A',1.0,10000,500,1000,950,10450,0);
INSERT INTO "sale_items" VALUES('01bc8ec6-de8c-4648-9b65-8cf49386584d','a8e56126-13f2-484b-af25-1f0509950dd9','5966e472-93b6-4b7a-9ef6-11fc4fd77832','Item B',2.0,2500,0,0,0,5000,0);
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
INSERT INTO "sales" VALUES('0581dfec-242c-458d-b916-fdd4f674c714','T1-000001','completed',22500,0,2000,24500,30000,5500,NULL,NULL,'2026-12-01T01:33:46.891Z',NULL,'6337fc2b-237c-4a75-acbd-f3a4f8dada77','a75facd9-f10d-4c30-bb21-8f48a34ce529',NULL,0,0,0,'fixture-req-0001',1);
INSERT INTO "sales" VALUES('1dd06453-5839-4e83-a83f-69899b1d550f','T1-000002','completed',10000,500,950,10450,10450,0,NULL,NULL,'2026-12-01T01:33:46.894Z',NULL,'6337fc2b-237c-4a75-acbd-f3a4f8dada77','a75facd9-f10d-4c30-bb21-8f48a34ce529',NULL,0,0,0,NULL,1);
INSERT INTO "sales" VALUES('a8e56126-13f2-484b-af25-1f0509950dd9','T1-000003','void',5000,0,0,5000,5000,0,NULL,'fixture void','2026-12-01T01:33:46.897Z','2026-12-01T01:33:46.899Z','6337fc2b-237c-4a75-acbd-f3a4f8dada77','a75facd9-f10d-4c30-bb21-8f48a34ce529',NULL,0,0,0,NULL,1);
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
INSERT INTO "shifts" VALUES('6337fc2b-237c-4a75-acbd-f3a4f8dada77','a75facd9-f10d-4c30-bb21-8f48a34ce529','2026-12-01T01:33:46.889Z',NULL,20000,NULL,NULL,NULL,NULL,'open');
CREATE TABLE stock_movements (
        id         TEXT PRIMARY KEY,
        product_id TEXT NOT NULL REFERENCES products(id),
        qty_delta  REAL NOT NULL,
        reason     TEXT NOT NULL,
        ref_type   TEXT,
        ref_id     TEXT,
        created_at TEXT NOT NULL
      , value_minor INTEGER NOT NULL DEFAULT 0, sale_item_id TEXT);
INSERT INTO "stock_movements" VALUES('6095da83-c89d-42ad-bd91-57605417e1e6','8ad76d12-c2a1-4d61-88d7-95f9b74279b0',50.0,'opening stock',NULL,NULL,'2026-12-01T01:33:46.887Z',0,NULL);
INSERT INTO "stock_movements" VALUES('39e22d24-1adc-4a2c-9293-bc3824907ec9','8ad76d12-c2a1-4d61-88d7-95f9b74279b0',-2.0,'sale','sale','0581dfec-242c-458d-b916-fdd4f674c714','2026-12-01T01:33:46.891Z',0,'bba780d8-af50-44fb-90a0-3a21dc402fd0');
INSERT INTO "stock_movements" VALUES('f200f649-6340-487d-9e1b-1bc2c5c38c7e','8ad76d12-c2a1-4d61-88d7-95f9b74279b0',-1.0,'sale','sale','1dd06453-5839-4e83-a83f-69899b1d550f','2026-12-01T01:33:46.894Z',0,'79b9bdfe-a3dc-4758-abab-06f8ab3a6c6a');
INSERT INTO "stock_movements" VALUES('21bac4fd-a3cf-479f-85c6-ee372b6e8c7f','8ad76d12-c2a1-4d61-88d7-95f9b74279b0',1.0,'refund','refund','4edf874a-cf44-4e42-a7f9-c9c2cc93ccda','2026-12-01T01:33:46.901Z',0,'bba780d8-af50-44fb-90a0-3a21dc402fd0');
CREATE TABLE users (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        role       TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'cashier')),
        pin_salt   TEXT NOT NULL,
        pin_hash   TEXT NOT NULL,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      , pin_length INTEGER);
INSERT INTO "users" VALUES('a75facd9-f10d-4c30-bb21-8f48a34ce529','Owner A','owner','667a74f0501ca1a2317b87b512221a33','86834bbf5674331e7f8349f3848900b5fbec570e8b36d5521beefabe7eb54ee5',1,'2026-12-01T01:33:46.880Z',4);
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
DELETE FROM "sqlite_sequence";
INSERT INTO "sqlite_sequence" VALUES('audit_log',2);
COMMIT;
