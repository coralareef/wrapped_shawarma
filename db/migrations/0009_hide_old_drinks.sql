-- Drinks no longer sold were still listed in the shop as "Sold out" (owner, 2026-12-27: hide them).
-- An item marked is_retired is left out of the customer menu while it is switched off. Items that are only sold out for
-- today still show "Sold out". The rows stay, so past orders keep their names; switching one on in the Menu tab shows it again.
ALTER TABLE menu_items ADD COLUMN is_retired INTEGER NOT NULL DEFAULT 0 CHECK (is_retired IN (0, 1));
UPDATE menu_items SET is_retired = 1 WHERE code IN ('DRINK_SPRITE', 'DRINK_FANTA', 'DRINK_SUCI', 'DRINK_HEAVEN_EARTH');
