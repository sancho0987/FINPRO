ALTER TABLE transactions ADD COLUMN payment_method TEXT CHECK (
  payment_method IS NULL OR payment_method IN ('cash','transfer') OR
  (type = 'gasto' AND payment_method IN ('credit','credit_card'))
);
ALTER TABLE transactions ADD COLUMN payment_entity TEXT CHECK (
  CASE WHEN payment_method IS NULL OR payment_method = 'cash' THEN payment_entity IS NULL
  ELSE payment_entity IS NOT NULL AND length(trim(payment_entity, char(9,10,11,12,13,32))) BETWEEN 1 AND 80 END
);

CREATE TABLE debts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expense_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE CASCADE,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('credit','credit_card')),
  entity_name TEXT NOT NULL CHECK (length(trim(entity_name, char(9,10,11,12,13,32))) BETWEEN 1 AND 80),
  description TEXT NOT NULL,
  original_amount_cents INTEGER NOT NULL CHECK (typeof(original_amount_cents) = 'integer' AND original_amount_cents > 0),
  paid_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (
    typeof(paid_amount_cents) = 'integer' AND paid_amount_cents BETWEEN 0 AND original_amount_cents
  ),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status = CASE
    WHEN paid_amount_cents = 0 THEN 'pending' WHEN paid_amount_cents = original_amount_cents THEN 'paid' ELSE 'partial' END),
  occurred_on TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (id, user_id)
);

CREATE TABLE debt_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  debt_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  paid_on TEXT NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'transfer' CHECK (payment_method IN ('cash','transfer')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY (debt_id, user_id) REFERENCES debts(id, user_id) ON DELETE CASCADE
);

CREATE INDEX idx_debts_user_date ON debts(user_id, occurred_on DESC, id DESC);
CREATE INDEX idx_debt_payments_debt_date ON debt_payments(debt_id, user_id, paid_on DESC, id DESC);
CREATE INDEX idx_debt_payments_user ON debt_payments(user_id);

CREATE TRIGGER transactions_create_debt AFTER INSERT ON transactions
WHEN NEW.type = 'gasto' AND NEW.payment_method IN ('credit','credit_card')
BEGIN
  INSERT INTO debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note)
  VALUES (NEW.user_id, NEW.id, NEW.payment_method, NEW.payment_entity, NEW.description, NEW.amount_cents, NEW.date, NEW.note);
END;

CREATE TRIGGER transactions_sync_debt
AFTER UPDATE OF type, payment_method, payment_entity, amount_cents, description, date, note ON transactions
BEGIN
  SELECT CASE
    WHEN NEW.type <> 'gasto' OR coalesce(NEW.payment_method, '') NOT IN ('credit','credit_card')
      THEN raise(ABORT, 'DEBT_HAS_PAYMENTS')
    WHEN NEW.amount_cents < paid_amount_cents THEN raise(ABORT, 'DEBT_AMOUNT_BELOW_PAID')
  END FROM debts WHERE expense_id = OLD.id AND paid_amount_cents > 0;

  DELETE FROM debts WHERE expense_id = OLD.id
    AND (NEW.type <> 'gasto' OR coalesce(NEW.payment_method, '') NOT IN ('credit','credit_card'));

  INSERT INTO debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note)
  SELECT NEW.user_id, NEW.id, NEW.payment_method, NEW.payment_entity, NEW.description, NEW.amount_cents, NEW.date, NEW.note
  WHERE NEW.type = 'gasto' AND NEW.payment_method IN ('credit','credit_card')
  ON CONFLICT(expense_id) DO UPDATE SET
    payment_method = excluded.payment_method, entity_name = excluded.entity_name, description = excluded.description,
    original_amount_cents = excluded.original_amount_cents, occurred_on = excluded.occurred_on, note = excluded.note,
    status = CASE WHEN debts.paid_amount_cents = 0 THEN 'pending'
      WHEN debts.paid_amount_cents = excluded.original_amount_cents THEN 'paid' ELSE 'partial' END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
