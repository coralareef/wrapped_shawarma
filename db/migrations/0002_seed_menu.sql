-- Wrapped menu and modifiers. Later price changes are made in the admin Menu tab.
-- Source: context/business-profile.json

INSERT INTO menu_items (code, name, category, description, price_cents, wrap_units, allow_modifiers, is_available, sort_order) VALUES
('CLASSIC_SHAWARMA', 'Classic Shawarma', 'SHAWARMA', 'Chicken charred in house spices, wrapped with fries, pickles, white and red sauce.', 500, 1, 1, 1, 10),
('MEATY_SHAWARMA', 'Meaty Shawarma', 'SHAWARMA', 'Same as Classic but no veggies.', 500, 1, 1, 1, 20),
('SHAWARMA_OVER_RICE', 'Shawarma Over Rice', 'RICE_BOWL', 'Basmati rice topped with shaved shawarma, garlic sauce and pickles.', 700, 1, 1, 1, 30),
('PARTY_SHAWARMA', 'Party Set', 'PARTY_SET', '10 shawarma wraps + 1 white sauce tub. Choose 10 Classic, 10 Meaty or Mixed (5 + 5).', 4500, 10, 1, 1, 40),
('GARLIC_SAUCE_TUB', 'Garlic Sauce Tub', 'ADD_ON', 'Extra tub of our creamy white garlic sauce.', 100, 0, 0, 1, 50),
('DRINK_COCA_COLA', 'Coca-Cola', 'DRINK', 'Chilled.', 100, 0, 0, 1, 60),
('DRINK_SPRITE', 'Sprite', 'DRINK', 'Chilled.', 100, 0, 0, 1, 70),
('DRINK_FANTA', 'Fanta', 'DRINK', 'Chilled.', 100, 0, 0, 1, 80),
('DRINK_SUCI', 'Suci Water', 'DRINK', 'Bottled mineral water.', 100, 0, 0, 1, 90),
('DRINK_HEAVEN_EARTH', 'Heaven and Earth', 'DRINK', 'Ice lemon tea.', 100, 0, 0, 1, 100)
ON CONFLICT(code) DO UPDATE SET
  name = excluded.name, category = excluded.category, description = excluded.description,
  price_cents = excluded.price_cents, wrap_units = excluded.wrap_units,
  allow_modifiers = excluded.allow_modifiers, sort_order = excluded.sort_order;

INSERT INTO modifiers (code, label, price_delta_cents, exclusive_group, is_available, sort_order) VALUES
('EXTRA_MEAT', 'Extra Meat', 200, NULL, 1, 10),
('EXTRA_GARLIC', 'Extra Garlic Sauce', 100, NULL, 1, 20),
('NO_PICKLES', 'No Pickles', 0, NULL, 1, 30),
('NO_VEGGIES', 'No Veggies', 0, NULL, 1, 40),
('NO_SPICY', 'No Spicy', 0, 'SPICE', 1, 50),
('LESS_SPICY', 'Less Spicy', 0, 'SPICE', 1, 60),
('EXTRA_SPICY', 'Extra Spicy', 0, 'SPICE', 1, 70),
('SAUCE_BANJIR', 'Sauce Banjir', 0, NULL, 1, 80)
ON CONFLICT(code) DO UPDATE SET
  label = excluded.label, price_delta_cents = excluded.price_delta_cents,
  exclusive_group = excluded.exclusive_group, sort_order = excluded.sort_order;
