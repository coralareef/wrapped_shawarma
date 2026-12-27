-- The rice in the bowl isn't basmati, so the menu just says rice (owner, 2026-12-27).
UPDATE menu_items SET description = REPLACE(REPLACE(description, 'Basmati rice', 'Rice'), 'basmati rice', 'rice')
WHERE description LIKE '%basmati%';
