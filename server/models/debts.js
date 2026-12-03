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
  const rebuildAllocations = (id) => {
    const payments = db.prepare('SELECT id, amount_cents FROM debt_payments WHERE debt_id = ? AND user_id = ? ORDER BY id').all(id, userId);
    const calendar = installments(id);
    db.prepare('DELETE FROM debt_payment_allocations WHERE installment_id IN (SELECT id FROM debt_installments WHERE debt_id = ? AND user_id = ?)')
      .run(id, userId);
    const addAllocation = db.prepare('INSERT INTO debt_payment_allocations (payment_id, installment_id, amount_cents) VALUES (?,?,?)');
    let index = 0;
    let pending = calendar[0]?.amount_cents ?? 0;
    for (const payment of payments) {
      let left = payment.amount_cents;
      while (left > 0 && index < calendar.length) {
        const applied = Math.min(left, pending);
        addAllocation.run(payment.id, calendar[index].id, applied);
        left -= applied;
        pending -= applied;
        if (pending === 0) pending = calendar[++index]?.amount_cents ?? 0;
      }
    }
  };
  const replaceInstallments = (debt, plan) => {
    const current = installments(debt.id);
    if (!plan) {
      if (debt.first_due_on) throw debtConflict('DEBT_BALANCE_CHANGED');
      if (current.length === 1 && current[0].amount_cents !== debt.original_amount_cents) {
        db.prepare('UPDATE debt_installments SET amount_cents = ?, status = ? WHERE id = ? AND user_id = ?')
          .run(debt.original_amount_cents, debt.status, current[0].id, userId);
      }
      return;
    }
    if (debt.first_due_on && plan.length === current.length && plan.every((item, index) =>
      item.installmentNumber === current[index].installment_number && item.dueOn === current[index].due_on
      && item.amountCents === current[index].amount_cents)) return;
    if (debt.paid_amount_cents > 0) throw debtConflict('DEBT_HAS_PAYMENTS');
    db.prepare('DELETE FROM debt_installments WHERE debt_id = ? AND user_id = ?').run(debt.id, userId);
    const insert = db.prepare(`INSERT INTO debt_installments (debt_id, user_id, installment_number, due_on, amount_cents)
      VALUES (?,?,?,?,?)`);
    for (const installment of plan) insert.run(debt.id, userId, installment.installmentNumber, installment.dueOn, installment.amountCents);
    db.prepare(`UPDATE debts SET installment_count = ?, first_due_on = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ? AND user_id = ?`).run(plan.length, plan[0].dueOn, debt.id, userId);
  };
  const recordCardPayment = write((body) => {
    const amount = toCents(body.amount);
    const entity = entityKey(body.entityName);
    const debts = db.prepare(`SELECT * FROM debts WHERE user_id = ? AND payment_method = 'credit_card'
      AND paid_amount_cents < original_amount_cents ORDER BY occurred_on, id`).all(userId).filter((debt) => entityKey(debt.entity_name) === entity);
    const totalRemaining = debts.reduce((total, debt) => total + BigInt(debt.original_amount_cents) - BigInt(debt.paid_amount_cents), 0n);
    if (!debts.length || BigInt(amount) > totalRemaining) throw debtConflict('DEBT_PAYMENT_EXCEEDS_BALANCE');
    if (body.full && BigInt(amount) !== totalRemaining) throw debtConflict('DEBT_BALANCE_CHANGED');
    const debtById = new Map(debts.map((debt) => [debt.id, debt]));
    const installmentsForCard = db.prepare(`SELECT i.*, d.occurred_on FROM debt_installments i JOIN debts d ON d.id = i.debt_id
      WHERE i.user_id = ? AND d.payment_method = 'credit_card'
        AND i.paid_amount_cents < i.amount_cents`).all(userId).filter((item) => debtById.has(item.debt_id));
    const withInstallments = new Set(installmentsForCard.map((installment) => Number(installment.debt_id)));
    const targets = [...installmentsForCard, ...debts.filter((debt) => !withInstallments.has(Number(debt.id))).map((debt) => ({
      debt_id: debt.id, id: null, due_on: debt.first_due_on || debt.due_date || debt.occurred_on, amount_cents: debt.original_amount_cents,
      paid_amount_cents: debt.paid_amount_cents, installment_number: 1, occurred_on: debt.occurred_on,
    }))].sort((left, right) => left.due_on.localeCompare(right.due_on)
      || left.occurred_on.localeCompare(right.occurred_on) || left.debt_id - right.debt_id || left.installment_number - right.installment_number);
    const appliedByDebt = new Map(); let left = amount;
    for (const target of targets) {
      if (!left) break;
      const pending = Number(target.amount_cents) - Number(target.paid_amount_cents);
      const applied = Math.min(pending, left); if (!applied) continue;
      const entry = appliedByDebt.get(Number(target.debt_id)) ?? { debt: debtById.get(Number(target.debt_id)), amount: 0, installments: [] };
      entry.amount += applied; if (target.id) entry.installments.push({ id: target.id, applied });
      appliedByDebt.set(Number(target.debt_id), entry); left -= applied;
    }
    if (left) throw debtConflict('DEBT_PAYMENT_EXCEEDS_BALANCE');
    const inserted = [];
    for (const { debt, amount: applied, installments: allocated } of appliedByDebt.values()) {
      const payment = db.prepare(`INSERT INTO debt_payments (debt_id, user_id, amount_cents, paid_on, payment_method, note)
        VALUES (?,?,?,?,?,?) RETURNING id`).get(debt.id, userId, applied, body.paidOn, body.paymentMethod, body.note);
      for (const installment of allocated) {
        db.prepare(`UPDATE debt_installments SET paid_amount_cents = paid_amount_cents + ?,
          status = CASE WHEN paid_amount_cents + ? = amount_cents THEN 'paid' ELSE 'partial' END WHERE id = ? AND user_id = ?`)
          .run(installment.applied, installment.applied, installment.id, userId);
        db.prepare('INSERT INTO debt_payment_allocations (payment_id, installment_id, amount_cents) VALUES (?,?,?)')
          .run(payment.id, installment.id, installment.applied);
      }
      inserted.push(updatePaid(debt.id, Number(debt.paid_amount_cents) + applied, Number(debt.original_amount_cents)));
    }
    return inserted;
  });

  const saveSchedule = (body) => db.prepare(`INSERT INTO payment_schedules (user_id, entity_name, entity_key, payment_method, cutoff_day, payment_day)
    VALUES (?,?,?,?,?,?) ON CONFLICT(user_id, entity_key, payment_method) DO UPDATE SET entity_name = excluded.entity_name,
    cutoff_day = excluded.cutoff_day, payment_day = excluded.payment_day, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') RETURNING *`)
    .get(userId, body.entityName, entityKey(body.entityName), body.paymentMethod, body.cutoffDay ?? null, body.paymentDay);
  return {
    list: () => db.prepare('SELECT * FROM debts WHERE user_id = ? ORDER BY occurred_on DESC, id DESC').all(userId),
    installments: (id) => id === undefined ? db.prepare('SELECT * FROM debt_installments WHERE user_id = ? ORDER BY due_on, installment_number').all(userId) : installments(id),
    entities: () => db.prepare(`SELECT payment_entity AS name FROM transactions WHERE user_id = ? AND payment_entity IS NOT NULL
      UNION SELECT entity_name FROM debts WHERE user_id = ?`).all(userId, userId).map(({ name }) => name),
    schedules: () => db.prepare('SELECT * FROM payment_schedules WHERE user_id = ? ORDER BY entity_name COLLATE NOCASE').all(userId),
    saveSchedule,
    removeSchedule: (name, method) => db.prepare('DELETE FROM payment_schedules WHERE user_id = ? AND entity_key = ? AND payment_method = ?').run(userId, entityKey(name), method),
    create: write((body) => {
      const debt = db.prepare(`INSERT INTO debts
        (user_id, description, entity_name, payment_method, original_amount_cents, occurred_on, note, payment_day)
        VALUES (?,?,?,?,?,?,?,?) RETURNING *`)
        .get(userId, body.description, body.entityName, body.paymentMethod, toCents(body.amount), body.occurredOn, body.note, body.paymentDay);
      if (body.firstInstallmentDueOn) replaceInstallments(debt, installmentPlan(debt.original_amount_cents, body.installmentCount, body.firstInstallmentDueOn));
      if (body.newPaymentSchedule) saveSchedule({ ...body.newPaymentSchedule, entityName: body.entityName, paymentMethod: body.paymentMethod });
      return find(debt.id);
    }),
    configureForExpense(expenseId, plan) {
      const debt = db.prepare('SELECT * FROM debts WHERE expense_id = ? AND user_id = ?').get(expenseId, userId);
      if (!debt) return null;
      replaceInstallments(debt, plan);
    },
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
    recordCardPayment,
    removePayment: write((id, paymentId) => {
      const debt = find(id);
      const payment = db.prepare('DELETE FROM debt_payments WHERE debt_id = ? AND id = ? AND user_id = ? RETURNING amount_cents')
        .get(id, paymentId, userId);
      if (!payment) throw paymentNotFound();
      rebuildAllocations(id);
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
