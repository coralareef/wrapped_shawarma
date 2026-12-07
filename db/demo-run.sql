-- LOCAL DEMO ONLY: an open sample Run with six pickup slots. Do not run against production.
INSERT INTO runs (name, event_date, orders_open_at, orders_close_at, status, capacity_wraps)
VALUES ('Demo Run', '2026-12-20', NULL, NULL, 'OPEN', 200);

INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
SELECT id, '2:00 PM - 3:00 PM', '14:00', '15:00', 35, 1 FROM runs WHERE name = 'Demo Run' ORDER BY id DESC LIMIT 1;
INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
SELECT id, '3:00 PM - 4:00 PM', '15:00', '16:00', 35, 2 FROM runs WHERE name = 'Demo Run' ORDER BY id DESC LIMIT 1;
INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
SELECT id, '4:00 PM - 5:00 PM', '16:00', '17:00', 35, 3 FROM runs WHERE name = 'Demo Run' ORDER BY id DESC LIMIT 1;
INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
SELECT id, '5:00 PM - 6:00 PM', '17:00', '18:00', 35, 4 FROM runs WHERE name = 'Demo Run' ORDER BY id DESC LIMIT 1;
INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
SELECT id, '6:00 PM - 7:00 PM', '18:00', '19:00', 30, 5 FROM runs WHERE name = 'Demo Run' ORDER BY id DESC LIMIT 1;
INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
SELECT id, '7:00 PM - 8:00 PM', '19:00', '20:00', 30, 6 FROM runs WHERE name = 'Demo Run' ORDER BY id DESC LIMIT 1;
