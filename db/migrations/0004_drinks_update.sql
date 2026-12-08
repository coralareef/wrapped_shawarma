-- 2026-12-08 owner: drinks on offer are Coca-Cola, 7-Up and Soya Bean Milk.
-- Sprite is swapped for 7-Up; Fanta, Suci Water and Heaven and Earth are switched off (not deleted, so past
-- orders and reports keep their names; switch them back on any time in the dashboard Menu tab).
INSERT OR IGNORE INTO menu_items (code, name, category, description, price_cents, wrap_units, allow_modifiers, is_available, sort_order) VALUES
('DRINK_7UP', '7-Up', 'DRINK', 'Chilled.', 100, 0, 0, 1, 65),
('DRINK_SOYA', 'Soya Bean Milk', 'DRINK', 'Chilled.', 100, 0, 0, 1, 67);

UPDATE menu_items SET is_available = 0
WHERE code IN ('DRINK_SPRITE', 'DRINK_FANTA', 'DRINK_SUCI', 'DRINK_HEAVEN_EARTH');
