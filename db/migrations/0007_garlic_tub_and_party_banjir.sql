-- "Extra garlic" always means a tub on the side (owner, 2026-12-26). The old option is switched off so nobody has to
-- guess; the shop offers the Garlic Sauce Tub item in its place. The row stays: orders already placed still use its name.
UPDATE modifiers SET is_available = 0 WHERE code = 'EXTRA_GARLIC';

-- Paid options are refused on Party Sets unless marked here. The price is per wrap, so Banjir is B$10 for a set of 10.
ALTER TABLE modifiers ADD COLUMN party_ok INTEGER NOT NULL DEFAULT 0 CHECK (party_ok IN (0, 1));
UPDATE modifiers SET party_ok = 1 WHERE code = 'SAUCE_BANJIR';
UPDATE modifiers SET hint = 'Lots of white and red sauce inside' WHERE code = 'SAUCE_BANJIR' AND hint = 'Flooded and messy: lots of white and red sauce inside';
