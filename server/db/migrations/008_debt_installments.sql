ALTER TABLE transactions ADD COLUMN installment_count INTEGER NOT NULL DEFAULT 1 CHECK (installment_count BETWEEN 1 AND 360);
ALTER TABLE debts ADD COLUMN installment_count INTEGER NOT NULL DEFAULT 1 CHECK (installment_count BETWEEN 1 AND 360);
ALTER TABLE debts ADD COLUMN first_due_on TEXT;

CREATE TABLE debt_installments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  debt_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  installment_number INTEGER NOT NULL CHECK (installment_number > 0),
  due_on TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_cents BETWEEN 0 AND amount_cents),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','partial','paid')),
  UNIQUE (debt_id, installment_number),
  FOREIGN KEY (debt_id, user_id) REFERENCES debts(id, user_id) ON DELETE CASCADE
);
CREATE TABLE debt_payment_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payment_id INTEGER NOT NULL REFERENCES debt_payments(id) ON DELETE CASCADE,
  installment_id INTEGER NOT NULL REFERENCES debt_installments(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  UNIQUE (payment_id, installment_id)
);
CREATE INDEX idx_debt_installments_due ON debt_installments(user_id, due_on, debt_id);
CREATE INDEX idx_debt_payment_allocations_payment ON debt_payment_allocations(payment_id);

-- Las deudas existentes conservan el importe y el historial como una única cuota.
INSERT INTO debt_installments (debt_id, user_id, installment_number, due_on, amount_cents, paid_amount_cents, status)
SELECT id, user_id, 1, COALESCE(due_date, occurred_on), original_amount_cents, paid_amount_cents, status
FROM debts;
