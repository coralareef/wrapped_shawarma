-- The bowl always comes with lettuce and red sauce, so the menu says so (owner, 2026-12-27).
UPDATE menu_items SET description = 'Basmati rice topped with shaved shawarma, lettuce, pickles, garlic sauce and red sauce.'
WHERE code = 'SHAWARMA_OVER_RICE' AND description = 'Basmati rice topped with shaved shawarma, garlic sauce and pickles.';
