ALTER TABLE transactions ADD COLUMN debt_due_date TEXT;
ALTER TABLE debts ADD COLUMN due_date TEXT;

CREATE TABLE payment_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity_name TEXT NOT NULL CHECK (length(trim(entity_name, char(9,10,11,12,13,32))) BETWEEN 1 AND 80),
  entity_key TEXT NOT NULL,
  cutoff_day INTEGER NOT NULL CHECK (cutoff_day BETWEEN 1 AND 31),
  payment_day INTEGER NOT NULL CHECK (payment_day BETWEEN 1 AND 31),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, entity_key)
);
CREATE INDEX idx_payment_schedules_user_entity ON payment_schedules(user_id, entity_key);

DROP TRIGGER transactions_create_debt;
DROP TRIGGER transactions_sync_debt;

CREATE TRIGGER transactions_create_debt AFTER INSERT ON transactions
WHEN NEW.type = 'gasto' AND NEW.payment_method IN ('credit','credit_card')
BEGIN
  INSERT INTO debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note, due_date)
  VALUES (NEW.user_id, NEW.id, NEW.payment_method, NEW.payment_entity, NEW.description, NEW.amount_cents, NEW.date, NEW.note, NEW.debt_due_date);
END;

CREATE TRIGGER transactions_sync_debt
AFTER UPDATE OF type, payment_method, payment_entity, amount_cents, description, date, note, debt_due_date ON transactions
BEGIN
  SELECT CASE
    WHEN NEW.type <> 'gasto' OR coalesce(NEW.payment_method, '') NOT IN ('credit','credit_card')
      THEN raise(ABORT, 'DEBT_HAS_PAYMENTS')
    WHEN NEW.amount_cents < paid_amount_cents THEN raise(ABORT, 'DEBT_AMOUNT_BELOW_PAID')
  END FROM debts WHERE expense_id = OLD.id AND paid_amount_cents > 0;

  DELETE FROM debts WHERE expense_id = OLD.id
    AND (NEW.type <> 'gasto' OR coalesce(NEW.payment_method, '') NOT IN ('credit','credit_card'));

  INSERT INTO debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note, due_date)
  SELECT NEW.user_id, NEW.id, NEW.payment_method, NEW.payment_entity, NEW.description, NEW.amount_cents, NEW.date, NEW.note, NEW.debt_due_date
  WHERE NEW.type = 'gasto' AND NEW.payment_method IN ('credit','credit_card')
  ON CONFLICT(expense_id) DO UPDATE SET
    payment_method = excluded.payment_method, entity_name = excluded.entity_name,
    description = excluded.description, original_amount_cents = excluded.original_amount_cents,
    occurred_on = excluded.occurred_on, note = excluded.note, due_date = excluded.due_date,
    status = CASE WHEN debts.paid_amount_cents = 0 THEN 'pending'
      WHEN debts.paid_amount_cents = excluded.original_amount_cents THEN 'paid' ELSE 'partial' END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
