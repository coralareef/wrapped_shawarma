-- Wrapped ordering system: initial schema (Cloudflare D1 / SQLite).
-- Money is integer cents (500 = BND 5.00). Times are ISO-8601 strings.
--
-- Capacity safety: booked_wraps can never exceed capacity_wraps because of the
-- CHECK constraints below. Order creation adds wraps to the run AND the slot
-- inside one D1 batch (one transaction); if either would overflow, SQLite
-- rejects the statement and the whole batch (including the order insert) is
-- rolled back. No read-then-write race is possible.

CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    event_date TEXT NOT NULL,                 -- pickup day, YYYY-MM-DD (Brunei time)
    orders_open_at TEXT,                      -- optional ISO time; before this the shop says "opens at"
    orders_close_at TEXT,                     -- optional ISO time; after this new web orders are refused
    status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'OPEN', 'CLOSED', 'COMPLETED')),
    capacity_wraps INTEGER NOT NULL DEFAULT 200 CHECK (capacity_wraps >= 0),
    booked_wraps INTEGER NOT NULL DEFAULT 0,
    last_order_seq INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (booked_wraps >= 0 AND booked_wraps <= capacity_wraps)
);

CREATE TABLE run_slots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    label TEXT NOT NULL,                      -- e.g. "2:00 PM - 3:00 PM"
    start_time TEXT NOT NULL,                 -- HH:MM
    end_time TEXT NOT NULL,                   -- HH:MM
    capacity_wraps INTEGER NOT NULL DEFAULT 35 CHECK (capacity_wraps >= 0),
    booked_wraps INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    CHECK (booked_wraps >= 0 AND booked_wraps <= capacity_wraps)
);
CREATE INDEX idx_run_slots_run ON run_slots(run_id);

CREATE TABLE menu_items (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('SHAWARMA', 'RICE_BOWL', 'PARTY_SET', 'ADD_ON', 'DRINK')),
    description TEXT NOT NULL DEFAULT '',
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    wrap_units INTEGER NOT NULL DEFAULT 0 CHECK (wrap_units >= 0),
    allow_modifiers INTEGER NOT NULL DEFAULT 0,
    is_available INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE modifiers (
    code TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    price_delta_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_delta_cents >= 0),
    exclusive_group TEXT,                     -- at most one modifier per group per line (e.g. SPICE)
    is_available INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_no TEXT NOT NULL UNIQUE,            -- WR-YYYYMMDD-NNN
    public_token TEXT NOT NULL UNIQUE,        -- unguessable; the customer's order page is /o/<token>
    client_ref TEXT UNIQUE,                   -- idempotency key from the checkout (double-tap safe)
    run_id INTEGER NOT NULL REFERENCES runs(id),
    slot_id INTEGER NOT NULL REFERENCES run_slots(id),
    source TEXT NOT NULL CHECK (source IN ('WEB', 'ADMIN')),
    customer_name TEXT NOT NULL,
    customer_phone TEXT NOT NULL,             -- digits incl. country code, e.g. 6738123456
    total_wraps INTEGER NOT NULL CHECK (total_wraps >= 0),
    total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('BANK_TRANSFER', 'CASH')),
    payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PROOF_RECEIVED', 'PAID', 'REFUNDED')),
    paid_at TEXT,
    order_status TEXT NOT NULL DEFAULT 'PLACED' CHECK (order_status IN ('PLACED', 'READY', 'COLLECTED', 'CANCELLED')),
    capacity_released INTEGER NOT NULL DEFAULT 0,
    collector_type TEXT NOT NULL DEFAULT 'SELF' CHECK (collector_type IN ('SELF', 'FRIEND', 'DRIVER')),
    collector_name TEXT,
    collector_phone TEXT,
    pickup_code TEXT NOT NULL,                -- 4 digits, shown to customer only once paid (or cash)
    bag_count INTEGER NOT NULL DEFAULT 1 CHECK (bag_count BETWEEN 1 AND 26),
    customer_note TEXT,
    admin_note TEXT,
    cancel_reason TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ready_at TEXT,
    collected_at TEXT,
    cancelled_at TEXT
);
CREATE INDEX idx_orders_run ON orders(run_id);
CREATE INDEX idx_orders_phone ON orders(customer_phone);

CREATE TABLE order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    item_code TEXT NOT NULL,
    item_name TEXT NOT NULL,
    category TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price_cents INTEGER NOT NULL,        -- base price + modifier deltas, per unit
    wrap_units_each INTEGER NOT NULL,
    party_config TEXT CHECK (party_config IS NULL OR party_config IN ('CLASSIC', 'MEATY', 'MIXED')),
    modifiers_json TEXT NOT NULL DEFAULT '[]',
    modifiers_label TEXT NOT NULL DEFAULT '',
    comment TEXT,
    line_total_cents INTEGER NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_order_items_order ON order_items(order_id);

-- Payment screenshots, stored privately in D1 (compressed in the browser first).
CREATE TABLE payment_proofs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    content_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_payment_proofs_order ON payment_proofs(order_id);

-- Audit trail: every state change on an order.
CREATE TABLE order_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    actor TEXT NOT NULL CHECK (actor IN ('customer', 'admin', 'system')),
    action TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_order_events_order ON order_events(order_id);
