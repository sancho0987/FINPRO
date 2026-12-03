'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { agent, newUser, categoryId, PASSWORD } = require('./helpers');
const { supabaseTransaction } = require('../server/validators/schemas');
const { computeCardCycleDates, monthlyPaymentDate, listDebts, installmentPlan } = require('../server/services/debts');

async function setup() {
  const { a } = await newUser();
  const category = await categoryId(a);
  const movement = {
    type: 'gasto', amount: 100.05, description: 'Compra personal', date: '2026-10-05',
    categoryId: category, paymentMethod: 'credit_card', paymentEntity: '  Nu  ',
  };
  return { a, movement };
}

const manual = { amount: 70, description: 'Saldo anterior', occurredOn: '2026-09-30', paymentMethod: 'credit', entityName: 'Addi' };
const payment = { paidOn: '2026-10-06', amount: 30.01, paymentMethod: 'cash', note: 'Primer abono' };
const movementsUrl = '/api/transactions';
const debtsUrl = '/api/debts';
const reportsUrl = '/api/reports/summary?year=2026&month=9';

test('calcula ciclos de tarjeta en calendario puro, incluidos febrero y cambio de año', () => {
  assert.deepEqual(computeCardCycleDates('2026-12-10', 15, 5), { cutoffDate: '2026-12-15', dueDate: '2027-01-05' });
  assert.deepEqual(computeCardCycleDates('2026-12-20', 15, 5), { cutoffDate: '2027-01-15', dueDate: '2027-02-05' });
  assert.deepEqual(computeCardCycleDates('2028-02-29', 31, 31), { cutoffDate: '2028-02-29', dueDate: '2028-03-31' });
  assert.deepEqual(computeCardCycleDates('2027-04-30', 31, 31), { cutoffDate: '2027-04-30', dueDate: '2027-05-31' });
  assert.equal(monthlyPaymentDate('2027-02-01', 31), '2027-02-28');
  const listed = listDebts([{ id: 1, expense_id: null, entity_name: 'Nu', payment_method: 'credit', description: 'Préstamo',
    original_amount_cents: 10000, paid_amount_cents: 0, status: 'pending', occurred_on: '2026-11-01', payment_day: 30, note: '' }],
  { sort: 'due', today: '2026-12-31' });
  assert.equal(listed.items[0].dueStatus, 'overdue');
  assert.equal(listed.summary.dueThisMonth, 100);
});

test('distribuye cuotas sin perder centavos y separa lo exigible este mes del saldo total', () => {
  assert.deepEqual(installmentPlan(10000, 3, '2027-01-31').map((item) => [item.dueOn, item.amountCents]), [
    ['2027-01-31', 3333], ['2027-02-28', 3333], ['2027-03-31', 3334],
  ]);
  const row = { id: 99, expense_id: 55, entity_name: 'Nu', payment_method: 'credit_card', description: 'Computador',
    original_amount_cents: 30000000, paid_amount_cents: 4000000, status: 'partial', occurred_on: '2026-12-01', note: '',
    installment_count: 3, first_due_on: '2026-12-05', payment_day: null };
  const installments = [1, 2, 3].map((installment_number, index) => ({ debt_id: 99, id: index + 1, installment_number,
    due_on: `202${index === 0 ? '6-12' : `7-0${index}`}-05`, amount_cents: 10000000,
    paid_amount_cents: index === 0 ? 4000000 : 0, status: index === 0 ? 'partial' : 'pending' }));
  const listed = listDebts([row], { today: '2026-12-02' }, [], installments);
  assert.equal(listed.summary.dueThisMonth, 60000);
  assert.equal(listed.summary.totalRemaining, 260000);
  const cardTotals = listed.summary.byEntityMethod.find((entry) => entry.entityName === 'Nu' && entry.paymentMethod === 'credit_card');
  assert.deepEqual(cardTotals && {
    dueThisMonth: cardTotals.dueThisMonth,
    overdueFromPreviousMonths: cardTotals.overdueFromPreviousMonths,
    totalRemaining: cardTotals.totalRemaining,
  }, { dueThisMonth: 60000, overdueFromPreviousMonths: 0, totalRemaining: 260000 });
  assert.equal(listed.items[0].nextPaymentAmountCents, 6000000);
});

test('separa por entidad y medio los saldos de las cuotas de este mes', () => {
  const debts = [
    { id: 1, expense_id: null, entity_name: 'Bancolombia', payment_method: 'credit', description: 'Crédito',
      original_amount_cents: 12000000, paid_amount_cents: 2000000, status: 'partial', occurred_on: '2026-12-01',
      installment_count: 1, first_due_on: '2026-12-10', payment_day: 10, note: '' },
    { id: 2, expense_id: null, entity_name: 'Bancolombia', payment_method: 'credit_card', description: 'Tarjeta',
      original_amount_cents: 8000000, paid_amount_cents: 3000000, status: 'partial', occurred_on: '2026-12-01',
      installment_count: 1, first_due_on: '2026-12-15', payment_day: 15, note: '' },
  ];
  const installments = [
    { id: 1, debt_id: 1, installment_number: 1, due_on: '2026-12-10', amount_cents: 12000000, paid_amount_cents: 2000000, status: 'partial' },
    { id: 2, debt_id: 2, installment_number: 1, due_on: '2026-12-15', amount_cents: 8000000, paid_amount_cents: 3000000, status: 'partial' },
  ];
  const listed = listDebts(debts, { today: '2026-12-02' }, [], installments);
  const totals = Object.fromEntries(listed.summary.byEntityMethod.map((entry) => [entry.paymentMethod, entry]));
  assert.deepEqual(
    { due: totals.credit.dueThisMonth, pending: totals.credit.totalRemaining },
    { due: 100000, pending: 100000 },
  );
  assert.deepEqual(
    { due: totals.credit_card.dueThisMonth, pending: totals.credit_card.totalRemaining },
    { due: 50000, pending: 50000 },
  );
});

test('valida medios y entidades y crea deudas únicamente para gastos personales a crédito', async () => {
  const { a, movement } = await setup();
  for (const [override, field] of [
    [{ paymentMethod: 'invalid' }, 'paymentMethod'],
    [{ paymentEntity: ' \t ' }, 'paymentEntity'],
    [{ paymentEntity: 'x'.repeat(81) }, 'paymentEntity'],
    [{ paymentMethod: 'transfer', paymentEntity: null }, 'paymentEntity'],
    [{ type: 'ingreso', paymentMethod: 'credit' }, 'paymentMethod'],
    [{ type: 'ingreso', paymentMethod: 'credit_card' }, 'paymentMethod'],
  ]) {
    const response = await a.post(movementsUrl).send({ ...movement, ...override }).expect(400);
    assert.ok(response.body.error.fields[field], JSON.stringify(response.body));
  }

  const shared = supabaseTransaction.safeParse({ ...movement, visibility: 'shared' });
  assert.ok(!shared.success && shared.error.issues.some((issue) => issue.path[0] === 'paymentMethod'));
  const personal = supabaseTransaction.parse({ ...movement, visibility: 'personal', categoryId: undefined });
  assert.equal(personal.paymentEntity, 'Nu');
  const { body: { transaction: cash } } = await a.post(movementsUrl)
    .send({ ...movement, paymentMethod: 'cash', paymentEntity: 'x'.repeat(81) }).expect(201);
  assert.equal(cash.paymentEntity, null);
  await a.post(movementsUrl).send({ ...movement, paymentMethod: 'transfer', paymentEntity: 'Mi cooperativa' }).expect(201);
  await a.post(movementsUrl).send({ ...movement, type: 'ingreso', paymentMethod: 'transfer', paymentEntity: 'Nequi' }).expect(201);
  await a.post(movementsUrl).send({ ...movement, type: 'ingreso', paymentMethod: 'cash' }).expect(201);
  assert.deepEqual((await a.get(debtsUrl).expect(200)).body.items, []);

  const registered = [];
  for (const paymentMethod of ['credit', 'credit_card']) {
    const { body: { transaction } } = await a.post(movementsUrl).send({ ...movement, paymentMethod }).expect(201);
    registered.push(transaction.id);
    assert.equal(transaction.paymentMethod, paymentMethod);
    assert.equal(transaction.paymentEntity, 'Nu');
    assert.ok(transaction.debtId);
  }
  const { body: { items, summary } } = await a.get(debtsUrl).expect(200);
  assert.deepEqual(items.map(({ expenseId }) => expenseId).sort(), registered.sort());
  const { body: { items: transactions } } = await a.get(movementsUrl).expect(200);
  assert.ok(items.every(({ id, expenseId }) => transactions.find((t) => t.id === expenseId)?.debtId === id));
  assert.ok(items.every((debt) => debt.status === 'pending' && debt.originalAmountCents === 10005 && debt.paidAmountCents === 0));
  assert.equal(summary.totalRemaining, 200.1);
  assert.equal(summary.byEntity.length, 1);
  assert.equal(summary.pendingCount, 2);
  assert.deepEqual((await a.get(`${debtsUrl}/entities`).expect(200)).body.entities, ['Mi cooperativa', 'Nequi', 'Nu']);
  const filtered = await a.get(debtsUrl).query({ entity: 'nu', q: 'PERSONAL', status: 'active', paymentMethod: 'credit_card' }).expect(200);
  assert.equal(filtered.body.items.length, 1);
  assert.equal(filtered.body.items[0].paymentMethod, 'credit_card');
});

test('registra abonos en centavos, evita sobrepagos concurrentes y mantiene el gasto original en reportes', async () => {
  const { a, movement } = await setup();
  await a.post(movementsUrl).send(movement).expect(201);
  const { body: { items: [debt] } } = await a.get(debtsUrl).expect(200);
  const url = `${debtsUrl}/${debt.id}/payments`;
  const before = (await a.get(reportsUrl).expect(200)).body;
  assert.equal(before.spent, 100.05);

  await a.post(url).send({ ...payment, amount: 0 }).expect(400);
  await a.post(url).send({ ...payment, paymentMethod: 'credit' }).expect(400);
  const { body: { debt: partial } } = await a.post(url).send(payment).expect(201);
  assert.equal(partial.status, 'partial');
  assert.equal(partial.remainingAmountCents, 7004);
  await a.post(url).send({ ...payment, amount: 70.05 }).expect(409);
  await a.post(url).send({ ...payment, amount: 70.03, full: true }).expect(409);

  const outcomes = await Promise.all([
    a.post(url).send({ ...payment, amount: 70.04, full: true, paymentMethod: 'transfer', note: 'Saldo' }),
    a.post(url).send({ ...payment, amount: 70.04, full: true, paymentMethod: 'transfer', note: 'Saldo' }),
  ]);
  assert.deepEqual(outcomes.map(({ status }) => status).sort(), [201, 409]);
  const settled = outcomes.find(({ status }) => status === 201).body.debt;
  assert.equal(settled.status, 'paid');
  assert.equal(settled.paidAmountCents, 10005);
  assert.equal(settled.remainingAmountCents, 0);
  assert.deepEqual((await a.get(reportsUrl).expect(200)).body, before);
  assert.equal((await a.get(movementsUrl).expect(200)).body.total, 1);
  const { body: { payments } } = await a.get(url).expect(200);
  assert.deepEqual(payments.map(({ amountCents, paymentMethod, note }) => [amountCents, paymentMethod, note]),
    [[7004, 'transfer', 'Saldo'], [3001, 'cash', 'Primer abono']]);
  assert.equal((await a.get(debtsUrl).query({ status: 'paid' }).expect(200)).body.items.length, 1);
  assert.equal((await a.delete(`${url}/${payments[0].id}`).expect(200)).body.debt.paidAmountCents, 3001);
  assert.equal((await a.delete(`${url}/${payments[1].id}`).expect(200)).body.debt.status, 'pending');
  await a.delete(`${url}/${payments[1].id}`).expect(404);
});

test('guarda el calendario de cuotas y aplica un abono a la cuota más antigua', async () => {
  const { a, movement } = await setup();
  const { body: { transaction } } = await a.post(movementsUrl).send({ ...movement, amount: 300000, date: '2026-12-01',
    paymentMethod: 'credit', debtPaymentDay: 5, installmentCount: 3, firstInstallmentDueOn: '2026-12-05' }).expect(201);
  const { body: { items } } = await a.get(debtsUrl).expect(200);
  const debt = items.find((item) => item.expenseId === transaction.id);
  assert.equal(debt.installmentCount, 3);
  assert.equal(debt.nextPaymentAmountCents, 10000000);
  const calendarUrl = `${debtsUrl}/${debt.id}/installments`;
  let calendar = await a.get(calendarUrl).expect(200);
  assert.deepEqual(calendar.body.installments.map((item) => [item.dueOn, item.amountCents, item.status]), [
    ['2026-12-05', 10000000, 'pending'], ['2027-01-05', 10000000, 'pending'], ['2027-02-05', 10000000, 'pending'],
  ]);
  await a.post(`${debtsUrl}/${debt.id}/payments`).send({ ...payment, amount: 40000 }).expect(201);
  calendar = await a.get(calendarUrl).expect(200);
  assert.deepEqual(calendar.body.installments[0], { id: calendar.body.installments[0].id, debtId: debt.id, installmentNumber: 1,
    dueOn: '2026-12-05', amountCents: 10000000, paidAmountCents: 4000000, remainingAmountCents: 6000000, status: 'partial' });
});

test('aplica un abono de tarjeta al total de la entidad y lo distribuye por cuota', async () => {
  const { a } = await setup();
  const create = (description, amount) => a.post(debtsUrl).send({ description, amount, occurredOn: '2026-12-01', entityName: 'Bancolombia',
    paymentMethod: 'credit_card', installmentCount: 1, firstInstallmentDueOn: '2026-12-15' }).expect(201);
  const { body: { debt: first } } = await create('Compra uno', 100);
  const { body: { debt: second } } = await create('Compra dos', 80);
  await a.post(`${debtsUrl}/card-payments`).send({ entityName: 'Bancolombia', amount: 120, paidOn: '2026-12-02', paymentMethod: 'transfer', note: 'Pago tarjeta' }).expect(201);
  const { body: { items } } = await a.get(debtsUrl).expect(200);
  const paid = Object.fromEntries(items.map((debt) => [debt.id, debt.paidAmountCents]));
  assert.equal(paid[first.id], 10000);
  assert.equal(paid[second.id], 2000);
  assert.equal((await a.get(`${debtsUrl}/${first.id}/installments`).expect(200)).body.installments[0].status, 'paid');
  assert.equal((await a.get(`${debtsUrl}/${second.id}/installments`).expect(200)).body.installments[0].remainingAmountCents, 6000);
});

test('sincroniza monto, datos, medio, tipo y eliminación de la compra de origen', async () => {
  const { a, movement } = await setup();
  const { body: { transaction } } = await a.post(movementsUrl).send({ ...movement, paymentMethod: 'cash' }).expect(201);
  const url = `${movementsUrl}/${transaction.id}`;
  const getDebts = async () => (await a.get(debtsUrl).expect(200)).body.items;
  await a.put(url).send(movement).expect(200);
  const [original] = await getDebts();
  const history = `${debtsUrl}/${original.id}/payments`;
  await a.post(history).send(payment).expect(201);
  const smaller = await a.put(url).send({ ...movement, amount: 30 }).expect(409);
  assert.match(smaller.body.error.message, /inferior a lo que ya abonaste/);
  await a.put(url).send({ ...movement, paymentMethod: 'cash' }).expect(409);
  const incomeCategory = await categoryId(a, 'Ingresos');
  const income = { ...movement, type: 'ingreso', categoryId: incomeCategory, paymentMethod: 'cash' };
  await a.put(url).send(income).expect(409);
  await a.delete(`${debtsUrl}/${original.id}`).expect(409);
  assert.deepEqual(await getDebts(), [{ ...original, paidAmountCents: 3001, remainingAmountCents: 7004, status: 'partial' }]);

  await a.put(url).send({ ...movement, amount: 30.01, description: 'Descripción corregida', date: '2026-10-07',
    note: 'Detalle', paymentMethod: 'credit', paymentEntity: 'Addi' }).expect(200);
  let [edited] = await getDebts();
  assert.deepEqual(edited, { ...original, description: 'Descripción corregida', entityName: 'Addi', note: 'Detalle',
    occurredOn: '2026-10-07', originalAmountCents: 3001, paidAmountCents: 3001, remainingAmountCents: 0, status: 'paid', paymentMethod: 'credit' });
  await a.put(url).send({ ...movement, paymentMethod: undefined, paymentEntity: undefined }).expect(200);
  [edited] = await getDebts();
  assert.equal(edited.status, 'partial');
  assert.equal(edited.paymentMethod, 'credit');

  const { body: { payments: [first] } } = await a.get(history).expect(200);
  await a.delete(`${history}/${first.id}`).expect(200);
  await a.put(url).send({ ...movement, paymentMethod: 'transfer' }).expect(200);
  assert.deepEqual(await getDebts(), []);
  await a.put(url).send(movement).expect(200);
  await a.put(url).send(income).expect(200);
  assert.deepEqual(await getDebts(), []);
  await a.put(url).send(movement).expect(200);
  const [linked] = await getDebts();
  const linkedHistory = `${debtsUrl}/${linked.id}/payments`;
  await a.post(linkedHistory).send(payment).expect(201);
  await a.delete(url).expect(200);
  assert.deepEqual(await getDebts(), []);
  await a.get(linkedHistory).expect(404);
});

test('limita deudas manuales, sugerencias e historial de abonos al dueño de la cuenta', async () => {
  const { a } = await setup();
  const { a: other } = await newUser();
  await agent().get(debtsUrl).expect(401);
  await a.post(debtsUrl).send({ ...manual, entityName: ' ' }).expect(400);
  const { body: { debt } } = await a.post(debtsUrl).send(manual).expect(201);
  assert.equal(debt.expenseId, null);
  assert.equal(debt.originalAmountCents, 7000);
  assert.equal((await a.get(movementsUrl).expect(200)).body.total, 0);
  const url = `${debtsUrl}/${debt.id}`;
  await a.post(`${url}/payments`).send(payment).expect(201);
  const { body: { payments: [first] } } = await a.get(`${url}/payments`).expect(200);

  assert.deepEqual((await other.get(debtsUrl).expect(200)).body.items, []);
  assert.deepEqual((await other.get(`${debtsUrl}/entities`).expect(200)).body.entities, []);
  await other.get(`${url}/payments`).expect(404);
  await other.post(`${url}/payments`).send(payment).expect(404);
  await other.delete(`${url}/payments/${first.id}`).expect(404);
  await other.delete(url).expect(404);
  const { body: { debt: second } } = await a.post(debtsUrl).send({ ...manual, description: 'Otra deuda' }).expect(201);
  await a.delete(`${debtsUrl}/${second.id}/payments/${first.id}`).expect(404);
  await a.delete(url).expect(200);
  await a.get(`${url}/payments`).expect(404);
  await a.post('/api/data/wipe').send({ password: PASSWORD }).expect(200);
  assert.deepEqual((await a.get(debtsUrl).expect(200)).body.items, []);
});

test('guarda fechas por entidad, calcula la tarjeta y permite fecha opcional de crédito sin exponerla a otra cuenta', async () => {
  const { a, movement } = await setup();
  const { a: other } = await newUser();
  await a.put(`${debtsUrl}/schedules`).send({ entityName: 'Nu', paymentMethod: 'credit_card', cutoffDay: 15, paymentDay: 5 }).expect(200);
  await a.put(`${debtsUrl}/schedules`).send({ entityName: 'Nu', paymentMethod: 'credit', paymentDay: 20 }).expect(200);
  const schedules = await a.get(`${debtsUrl}/schedules`).expect(200);
  assert.deepEqual(schedules.body.schedules.map(({ entityName, paymentMethod, cutoffDay, paymentDay }) => ({ entityName, paymentMethod, cutoffDay, paymentDay })),
    [{ entityName: 'Nu', paymentMethod: 'credit', cutoffDay: null, paymentDay: 20 }, { entityName: 'Nu', paymentMethod: 'credit_card', cutoffDay: 15, paymentDay: 5 }]);
  assert.deepEqual((await other.get(`${debtsUrl}/schedules`).expect(200)).body.schedules, []);

  await a.post(movementsUrl).send({ ...movement, date: '2026-12-20', paymentMethod: 'credit_card' }).expect(201);
  const { body: { items: [card] } } = await a.get(debtsUrl).expect(200);
  assert.equal(card.cutoffDate, '2027-01-15');
  assert.equal(card.dueDate, '2027-02-05');

  const { body: { transaction } } = await a.post(movementsUrl)
    .send({ ...movement, paymentMethod: 'credit', debtPaymentDay: 10 }).expect(201);
  assert.equal(transaction.debtPaymentDay, 10);
  const { body: { items } } = await a.get(debtsUrl).expect(200);
  const credit = items.find((item) => item.expenseId === transaction.id);
  assert.equal(credit.paymentDay, 10);
  await a.patch(`${debtsUrl}/${credit.id}`).send({ paymentDay: 15 }).expect(200);
  assert.equal((await a.get(debtsUrl).expect(200)).body.items.find((item) => item.id === credit.id).paymentDay, 15);
  await other.patch(`${debtsUrl}/${credit.id}`).send({ paymentDay: 20 }).expect(404);
});

test('una compra inválida revierte movimiento, deuda y configuración de entidad', async () => {
  const { a, movement } = await setup();
  await a.post(movementsUrl).send({ ...movement, installmentCount: 2 }).expect(400);
  await a.post(movementsUrl).send({ ...movement, amount: 0.01, installmentCount: 2,
    newPaymentSchedule: { cutoffDay: 15, paymentDay: 20 } }).expect(400);
  await a.post(debtsUrl).send({ ...manual, amount: 0.01, installmentCount: 2, firstInstallmentDueOn: '2026-10-10' }).expect(400);
  assert.equal((await a.get(movementsUrl).expect(200)).body.total, 0);
  assert.deepEqual((await a.get(debtsUrl).expect(200)).body.items, []);
  assert.deepEqual((await a.get(debtsUrl + '/schedules').expect(200)).body.schedules, []);
});

test('edición con abonos conserva monto y calendario si el cambio es incompatible', async () => {
  const { a, movement } = await setup();
  const planned = { ...movement, installmentCount: 3, firstInstallmentDueOn: '2026-10-10' };
  const { body: { transaction } } = await a.post(movementsUrl).send(planned).expect(201);
  assert.equal(transaction.installmentCount, 3);
  assert.equal(transaction.firstInstallmentDueOn, '2026-10-10');
  const url = debtsUrl + '/' + transaction.debtId;
  await a.post(url + '/payments').send(payment).expect(201);
  const before = (await a.get(url + '/installments').expect(200)).body;
  await a.put(movementsUrl + '/' + transaction.id).send({ ...planned, amount: 150.99 }).expect(409);
  assert.deepEqual((await a.get(url + '/installments').expect(200)).body, before);
  assert.equal((await a.get(movementsUrl + '/' + transaction.id).expect(200)).body.transaction.amount, movement.amount);
  await a.put(movementsUrl + '/' + transaction.id).send({ ...planned, description: 'Aclaración' }).expect(200);
  assert.deepEqual((await a.get(url + '/installments').expect(200)).body, before);
});

test('el resumen cuenta una vez el vencimiento de una deuda histórica', () => {
  const debt = { id: 1, original_amount_cents: 10000, paid_amount_cents: 0, occurred_on: '2026-10-03',
    due_date: '2026-11-10', payment_day: 10, entity_name: 'Histórica', payment_method: 'credit', status: 'pending' };
  const row = { debt_id: 1, installment_number: 1, due_on: '2026-11-10', amount_cents: 10000, paid_amount_cents: 0, status: 'pending' };
  const current = listDebts([debt], { today: '2026-11-01' }, [], [row]).summary;
  assert.equal(current.dueThisMonth, 100);
  assert.equal(current.dueThisMonthByEntity[0].amount, 100);
  assert.equal(listDebts([debt], { today: '2026-12-01' }, [], [row]).summary.overdueFromPreviousMonths, 100);
});

test('abono de tarjeta reconoce una entidad con acentos y conserva la asignación al revertir', async () => {
  const { a, movement } = await setup();
  const { getDb } = require('../server/db');
  const { body: { transaction } } = await a.post(movementsUrl)
    .send({ ...movement, paymentEntity: 'Águila', installmentCount: 2, firstInstallmentDueOn: '2026-10-20' }).expect(201);
  for (const amount of [60, 5]) {
    await a.post(debtsUrl + '/card-payments').send({ ...payment, entityName: 'águila', amount }).expect(201);
  }
  const url = debtsUrl + '/' + transaction.debtId + '/payments';
  const { body: { payments } } = await a.get(url).expect(200);
  assert.equal(payments.length, 2);
  const first = payments.find((item) => item.amountCents === 6000);
  await a.delete(url + '/' + first.id).expect(200);
  const other = payments.find((item) => item.amountCents === 500);
  const allocations = getDb().prepare(`SELECT i.installment_number, a.amount_cents FROM debt_payment_allocations a
    JOIN debt_installments i ON i.id = a.installment_id WHERE a.payment_id = ?`).all(other.id);
  assert.deepEqual(allocations.map((row) => [row.installment_number, row.amount_cents]), [[1, 500]]);
});

test('borrar el calendario de un medio conserva el otro medio de la entidad', async () => {
  const { a } = await setup();
  const url = debtsUrl + '/schedules';
  await a.put(url).send({ entityName: 'Entidad', paymentMethod: 'credit', paymentDay: 10 }).expect(200);
  await a.put(url).send({ entityName: 'Entidad', paymentMethod: 'credit_card', cutoffDay: 3, paymentDay: 15 }).expect(200);
  await a.delete(url + '/Entidad').expect(400);
  await a.delete(url + '/Entidad?paymentMethod=credit').expect(200);
  const { body: { schedules } } = await a.get(url).expect(200);
  assert.deepEqual(schedules.map((item) => item.paymentMethod), ['credit_card']);
});

test('la primera cuota automática de crédito cae después del día de compra cuando corresponde', async () => {
  const { a, movement } = await setup();
  const { body: { transaction } } = await a.post(movementsUrl).send({ ...movement, date: '2027-01-20',
    paymentMethod: 'credit', debtPaymentDay: 10, installmentCount: 2 }).expect(201);
  assert.equal(transaction.firstInstallmentDueOn, '2027-02-10');
});
