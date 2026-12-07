-- Counter (walk-in) sales from the tablet till, and cash tendered for change on receipts.
--
-- Each run gets at most one hidden WALK_IN slot (is_active = 0, so the web shop never shows it).
-- Its own capacity is very large: walk-ins are limited by the run's total wraps (the run CHECK).
ALTER TABLE run_slots ADD COLUMN kind TEXT NOT NULL DEFAULT 'PICKUP' CHECK (kind IN ('PICKUP', 'WALK_IN'));
CREATE UNIQUE INDEX idx_run_slots_one_walk_in ON run_slots(run_id) WHERE kind = 'WALK_IN';

ALTER TABLE orders ADD COLUMN cash_tendered_cents INTEGER CHECK (cash_tendered_cents IS NULL OR cash_tendered_cents >= 0);
