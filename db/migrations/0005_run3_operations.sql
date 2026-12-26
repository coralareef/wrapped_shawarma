-- Run 3 improvements (see docs/wrapped-run2-review.md). Only adds columns and tables: nothing existing is
-- renamed, dropped or re-priced, so older code keeps working if the worker is rolled back.

-- Chicken is limited separately from wraps: Extra Meat uses a second portion. NULL = no chicken limit set.
ALTER TABLE runs ADD COLUMN capacity_portions INTEGER CHECK (capacity_portions IS NULL OR capacity_portions >= 0);
ALTER TABLE runs ADD COLUMN booked_portions INTEGER NOT NULL DEFAULT 0
  CHECK (booked_portions >= 0 AND (capacity_portions IS NULL OR booked_portions <= capacity_portions));

-- How many extra chicken portions an option adds to each wrap/bowl.
ALTER TABLE modifiers ADD COLUMN extra_portions INTEGER NOT NULL DEFAULT 0 CHECK (extra_portions >= 0);
UPDATE modifiers SET extra_portions = 1 WHERE code = 'EXTRA_MEAT';

-- Cooked chicken in one portion of this item. 80 g is the team's working figure for wraps; rice was never weighed.
ALTER TABLE menu_items ADD COLUMN cooked_grams INTEGER CHECK (cooked_grams IS NULL OR cooked_grams > 0);
UPDATE menu_items SET cooked_grams = 80 WHERE code IN ('CLASSIC_SHAWARMA', 'MEATY_SHAWARMA', 'PARTY_SHAWARMA');

ALTER TABLE order_items ADD COLUMN portions_each INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN gift_reason TEXT CHECK (gift_reason IS NULL OR gift_reason IN ('COMPLIMENTARY', 'LOYALTY'));
-- Staff-confirmed split of a line for the kitchen, e.g. 4 as ordered + 1 without pickles. NULL = make as ordered.
ALTER TABLE order_items ADD COLUMN kitchen_plan_json TEXT;
ALTER TABLE order_items ADD COLUMN packed_at TEXT;

ALTER TABLE orders ADD COLUMN chicken_portions INTEGER NOT NULL DEFAULT 0;
-- payment_method = what the customer chose at checkout; paid_method = how the money actually came in.
-- Orders paid before this column existed stay NULL ("not recorded"), because nobody wrote it down.
ALTER TABLE orders ADD COLUMN paid_method TEXT CHECK (paid_method IS NULL OR paid_method IN ('BANK_TRANSFER', 'CASH'));
-- When staff have read the customer's notes and told the kitchen what they mean.
ALTER TABLE orders ADD COLUMN notes_checked_at TEXT;
-- Two orders from one person combined into one: the emptied order points at the one that was kept.
ALTER TABLE orders ADD COLUMN merged_into INTEGER;

-- Which person tapped (typed once per device). A label for the history, not a login.
ALTER TABLE order_events ADD COLUMN staff TEXT;

CREATE TABLE kitchen_progress (
    order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
    part INTEGER NOT NULL,
    made INTEGER NOT NULL DEFAULT 0 CHECK (made >= 0),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (order_item_id, part)
);

CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Entrance photo for customers whose pickup details are released. Kept here, not in public/, so the house is never public.
CREATE TABLE site_images (
    key TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    data BLOB NOT NULL,
    updated_at TEXT NOT NULL
);

-- Work out chicken portions for orders already in the database.
UPDATE order_items SET portions_each = wrap_units_each * (CASE WHEN modifiers_json LIKE '%"EXTRA_MEAT"%' THEN 2 ELSE 1 END);
UPDATE orders SET chicken_portions = COALESCE((SELECT SUM(i.quantity * i.portions_each) FROM order_items i WHERE i.order_id = orders.id), 0);
UPDATE runs SET booked_portions = COALESCE((SELECT SUM(o.chicken_portions) FROM orders o WHERE o.run_id = runs.id AND o.capacity_released = 0), 0);
