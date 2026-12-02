'use strict';
const { getDb } = require('../db');
const { toCents } = require('../utils/money');
const { debtConflict, debtNotFound, paymentNotFound, entityKey, installmentPlan } = require('../services/debts');

function forUser(userId) {
  const db = getDb();
  const find = (id) => {
    const debt = db.prepare('SELECT * FROM debts WHERE id = ? AND user_id = ?').get(id, userId);
    if (!debt) throw debtNotFound();
    return debt;
  };
  const updatePaid = (id, paid, original) => {
    const status = paid === 0 ? 'pending' : paid === original ? 'paid' : 'partial';
    return db.prepare(`UPDATE debts SET paid_amount_cents = ?, status = ?,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ? RETURNING *`)
      .get(paid, status, id, userId);
  };
  const write = (fn) => db.transaction(fn, { immediate: true });
  const installments = (debtId) => db.prepare(`SELECT * FROM debt_installments WHERE debt_id = ? AND user_id = ?
    ORDER BY due_on, installment_number`).all(debtId, userId);
  const applyPaidToInstallments = (debtId, paid) => {
    let remaining = paid;
    for (const installment of installments(debtId)) {
      const applied = Math.min(Number(installment.amount_cents), remaining);
      const status = applied === 0 ? 'pending' : applied === Number(installment.amount_cents) ? 'paid' : 'partial';
      db.prepare(`UPDATE debt_installments SET paid_amount_cents = ?, status = ? WHERE id = ? AND user_id = ?`)
        .run(applied, status, installment.id, userId);
      remaining -= applied;
    }
  };
  const replaceInstallments = (debt, count, firstDueOn) => {
    if (debt.paid_amount_cents > 0) throw debtConflict('DEBT_HAS_PAYMENTS');
    const plan = installmentPlan(debt.original_amount_cents, count, firstDueOn);
    db.prepare('DELETE FROM debt_installments WHERE debt_id = ? AND user_id = ?').run(debt.id, userId);
    const insert = db.prepare(`INSERT INTO debt_installments (debt_id, user_id, installment_number, due_on, amount_cents)
      VALUES (?,?,?,?,?)`);
    for (const installment of plan) insert.run(debt.id, userId, installment.installmentNumber, installment.dueOn, installment.amountCents);
    db.prepare(`UPDATE debts SET installment_count = ?, first_due_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ? AND user_id = ?`).run(count, firstDueOn, debt.id, userId);
  };

  return {
    list: () => db.prepare('SELECT * FROM debts WHERE user_id = ? ORDER BY occurred_on DESC, id DESC').all(userId),
    installments: (id) => id === undefined ? db.prepare('SELECT * FROM debt_installments WHERE user_id = ? ORDER BY due_on, installment_number').all(userId) : installments(id),
    entities: () => db.prepare(`SELECT payment_entity AS name FROM transactions WHERE user_id = ? AND payment_entity IS NOT NULL
      UNION SELECT entity_name FROM debts WHERE user_id = ?`).all(userId, userId).map(({ name }) => name),
    schedules: () => db.prepare('SELECT * FROM payment_schedules WHERE user_id = ? ORDER BY entity_name COLLATE NOCASE').all(userId),
    saveSchedule: (body) => db.prepare(`INSERT INTO payment_schedules (user_id, entity_name, entity_key, payment_method, cutoff_day, payment_day)
      VALUES (?,?,?,?,?,?) ON CONFLICT(user_id, entity_key, payment_method) DO UPDATE SET entity_name = excluded.entity_name,
      cutoff_day = excluded.cutoff_day, payment_day = excluded.payment_day, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') RETURNING *`)
      .get(userId, body.entityName, entityKey(body.entityName), body.paymentMethod, body.cutoffDay ?? null, body.paymentDay),
    removeSchedule: (name) => db.prepare('DELETE FROM payment_schedules WHERE user_id = ? AND entity_key = ?').run(userId, entityKey(name)),
    create: write((body) => {
      const debt = db.prepare(`INSERT INTO debts
        (user_id, description, entity_name, payment_method, original_amount_cents, occurred_on, note, payment_day)
        VALUES (?,?,?,?,?,?,?,?) RETURNING *`)
        .get(userId, body.description, body.entityName, body.paymentMethod, toCents(body.amount), body.occurredOn, body.note, body.paymentDay);
      if (body.firstInstallmentDueOn) replaceInstallments(debt, body.installmentCount, body.firstInstallmentDueOn);
      return find(debt.id);
    }),
    configureForExpense: write((expenseId, count, firstDueOn) => {
      const debt = db.prepare('SELECT * FROM debts WHERE expense_id = ? AND user_id = ?').get(expenseId, userId);
      if (!debt) return null;
      replaceInstallments(debt, count, firstDueOn);
      return find(debt.id);
    }),
    updatePaymentDay: (id, paymentDay) => {
      const debt = find(id);
      if (debt.payment_method !== 'credit' && debt.expense_id !== null) throw debtConflict('DEBT_LINKED_EXPENSE');
      return db.prepare(`UPDATE debts SET payment_day = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ? AND user_id = ? RETURNING *`).get(paymentDay, id, userId);
    },
    payments(id) {
      find(id);
      return db.prepare('SELECT * FROM debt_payments WHERE debt_id = ? AND user_id = ? ORDER BY paid_on DESC, id DESC')
        .all(id, userId);
    },
    installmentCalendar(id) {
      find(id);
      return installments(id);
    },
    recordPayment: write((id, body) => {
      const debt = find(id);
      const amount = toCents(body.amount);
      const remaining = debt.original_amount_cents - debt.paid_amount_cents;
      if (body.full && amount !== remaining) throw debtConflict('DEBT_BALANCE_CHANGED');
      if (amount > remaining) throw debtConflict('DEBT_PAYMENT_EXCEEDS_BALANCE');
      const payment = db.prepare(`INSERT INTO debt_payments (debt_id, user_id, amount_cents, paid_on, payment_method, note)
        VALUES (?,?,?,?,?,?) RETURNING id`).get(id, userId, amount, body.paidOn, body.paymentMethod, body.note);
      let left = amount;
      for (const installment of installments(id)) {
        const pending = installment.amount_cents - installment.paid_amount_cents;
        const allocated = Math.min(pending, left);
        if (allocated > 0) db.prepare(`INSERT INTO debt_payment_allocations (payment_id, installment_id, amount_cents) VALUES (?,?,?)`)
          .run(payment.id, installment.id, allocated);
        left -= allocated;
        if (!left) break;
      }
      applyPaidToInstallments(id, debt.paid_amount_cents + amount);
      return updatePaid(id, debt.paid_amount_cents + amount, debt.original_amount_cents);
    }),
    removePayment: write((id, paymentId) => {
      const debt = find(id);
      const payment = db.prepare('DELETE FROM debt_payments WHERE debt_id = ? AND id = ? AND user_id = ? RETURNING amount_cents')
        .get(id, paymentId, userId);
      if (!payment) throw paymentNotFound();
      applyPaidToInstallments(id, debt.paid_amount_cents - payment.amount_cents);
      return updatePaid(id, debt.paid_amount_cents - payment.amount_cents, debt.original_amount_cents);
    }),
    remove: write((id) => {
      if (find(id).expense_id !== null) throw debtConflict('DEBT_LINKED_EXPENSE');
      db.prepare('DELETE FROM debts WHERE id = ? AND user_id = ? AND expense_id IS NULL').run(id, userId);
    }),
  };
}

module.exports = { forUser };
