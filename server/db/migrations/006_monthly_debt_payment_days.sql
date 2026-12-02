ALTER TABLE transactions ADD COLUMN debt_payment_day INTEGER CHECK (debt_payment_day BETWEEN 1 AND 31 OR debt_payment_day IS NULL);
ALTER TABLE debts ADD COLUMN payment_day INTEGER CHECK (payment_day BETWEEN 1 AND 31 OR payment_day IS NULL);

UPDATE transactions SET debt_payment_day = CAST(substr(debt_due_date, 9, 2) AS INTEGER)
  WHERE debt_payment_day IS NULL AND debt_due_date IS NOT NULL;
UPDATE debts SET payment_day = CAST(substr(due_date, 9, 2) AS INTEGER)
  WHERE payment_day IS NULL AND due_date IS NOT NULL;

DROP TRIGGER transactions_create_debt;
DROP TRIGGER transactions_sync_debt;

CREATE TRIGGER transactions_create_debt AFTER INSERT ON transactions
WHEN NEW.type = 'gasto' AND NEW.payment_method IN ('credit','credit_card')
BEGIN
  INSERT INTO debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note, payment_day)
  VALUES (NEW.user_id, NEW.id, NEW.payment_method, NEW.payment_entity, NEW.description, NEW.amount_cents, NEW.date, NEW.note, NEW.debt_payment_day);
END;

CREATE TRIGGER transactions_sync_debt
AFTER UPDATE OF type, payment_method, payment_entity, amount_cents, description, date, note, debt_payment_day ON transactions
BEGIN
  SELECT CASE
    WHEN NEW.type <> 'gasto' OR coalesce(NEW.payment_method, '') NOT IN ('credit','credit_card') THEN raise(ABORT, 'DEBT_HAS_PAYMENTS')
    WHEN NEW.amount_cents < paid_amount_cents THEN raise(ABORT, 'DEBT_AMOUNT_BELOW_PAID')
  END FROM debts WHERE expense_id = OLD.id AND paid_amount_cents > 0;

  DELETE FROM debts WHERE expense_id = OLD.id
    AND (NEW.type <> 'gasto' OR coalesce(NEW.payment_method, '') NOT IN ('credit','credit_card'));

  INSERT INTO debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note, payment_day)
  SELECT NEW.user_id, NEW.id, NEW.payment_method, NEW.payment_entity, NEW.description, NEW.amount_cents, NEW.date, NEW.note, NEW.debt_payment_day
  WHERE NEW.type = 'gasto' AND NEW.payment_method IN ('credit','credit_card')
  ON CONFLICT(expense_id) DO UPDATE SET
    payment_method = excluded.payment_method, entity_name = excluded.entity_name, description = excluded.description,
    original_amount_cents = excluded.original_amount_cents, occurred_on = excluded.occurred_on, note = excluded.note,
    payment_day = excluded.payment_day,
    status = CASE WHEN debts.paid_amount_cents = 0 THEN 'pending'
      WHEN debts.paid_amount_cents = excluded.original_amount_cents THEN 'paid' ELSE 'partial' END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;
