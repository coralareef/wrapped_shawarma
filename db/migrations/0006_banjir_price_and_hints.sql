-- Sauce Banjir costs B$1 per wrap (owner, 2026-12-26). Orders already placed keep the price they were placed at.
UPDATE modifiers SET price_delta_cents = 100 WHERE code = 'SAUCE_BANJIR' AND price_delta_cents = 0;

-- One plain sentence per option, shown to customers and on the kitchen screen so everyone means the same thing.
-- Editable in the Menu tab.
ALTER TABLE modifiers ADD COLUMN hint TEXT;
UPDATE modifiers SET hint = 'Double chicken' WHERE code = 'EXTRA_MEAT';
UPDATE modifiers SET hint = 'One extra line of white garlic sauce inside' WHERE code = 'EXTRA_GARLIC';
UPDATE modifiers SET hint = 'Flooded and messy: lots of white and red sauce inside' WHERE code = 'SAUCE_BANJIR';
