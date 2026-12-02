CREATE TABLE payment_schedules_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity_name TEXT NOT NULL CHECK (length(trim(entity_name, char(9,10,11,12,13,32))) BETWEEN 1 AND 80),
  entity_key TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('credit','credit_card')),
  cutoff_day INTEGER CHECK (cutoff_day BETWEEN 1 AND 31 OR cutoff_day IS NULL),
  payment_day INTEGER NOT NULL CHECK (payment_day BETWEEN 1 AND 31),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((payment_method = 'credit' AND cutoff_day IS NULL) OR (payment_method = 'credit_card' AND cutoff_day IS NOT NULL)),
  UNIQUE (user_id, entity_key, payment_method)
);
INSERT INTO payment_schedules_next (id, user_id, entity_name, entity_key, payment_method, cutoff_day, payment_day, created_at, updated_at)
  SELECT id, user_id, entity_name, entity_key, 'credit_card', cutoff_day, payment_day, created_at, updated_at FROM payment_schedules;
DROP TABLE payment_schedules;
ALTER TABLE payment_schedules_next RENAME TO payment_schedules;
CREATE INDEX idx_payment_schedules_user_entity_method ON payment_schedules(user_id, entity_key, payment_method);
