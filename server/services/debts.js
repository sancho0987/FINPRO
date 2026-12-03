'use strict';
const { badRequest, conflict, notFound } = require('../utils/errors');
const { toCents } = require('../utils/money');

const conflictMessages = {
  DEBT_HAS_PAYMENTS: 'Esta compra ya tiene abonos registrados en Deudas. Elimina los abonos primero.',
  DEBT_AMOUNT_BELOW_PAID: 'El monto de la compra no puede ser inferior a lo que ya abonaste.',
  DEBT_PAYMENT_EXCEEDS_BALANCE: 'El abono no puede superar el saldo pendiente.',
  DEBT_BALANCE_CHANGED: 'El saldo pendiente cambió. Vuelve a abrir el pago total para confirmar el nuevo saldo.',
  DEBT_LINKED_EXPENSE: 'Esta deuda está vinculada a una compra. Edita o elimina el movimiento de origen.',
};

const debtConflict = (code) => Object.hasOwn(conflictMessages, code) ? conflict(conflictMessages[code]) : null;
const debtNotFound = () => notFound('Deuda no encontrada.');
const paymentNotFound = () => notFound('Abono no encontrado.');

const entityKey = (value) => String(value || '').trim().toLocaleLowerCase('es');
const daysInMonth = (year, month) => month === 2
  ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28)
  : [4, 6, 9, 11].includes(month) ? 30 : 31;
const dateParts = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!match) throw new TypeError('Fecha inválida.');
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
};
const dateString = ({ year, month, day }) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const monthShift = ({ year, month }, amount) => {
  const zero = year * 12 + month - 1 + amount;
  return { year: Math.floor(zero / 12), month: zero % 12 + 1 };
};
const dayInMonth = (year, month, day) => ({ year, month, day: Math.min(day, daysInMonth(year, month)) });
const addMonths = (date, amount) => {
  const target = monthShift(dateParts(date), amount);
  return dateString(dayInMonth(target.year, target.month, dateParts(date).day));
};

function installmentPlan(totalCents, count, firstDueOn) {
  if (!Number.isInteger(count) || count < 1 || count > 360) throw new TypeError('Número de cuotas inválido.');
  if (!Number.isSafeInteger(totalCents) || totalCents < count) {
    throw badRequest('Cada cuota debe tener al menos un centavo.', { installmentCount: 'Reduce el número de cuotas.' });
  }
  dateParts(firstDueOn);
  const base = Math.floor(Number(totalCents) / count);
  const last = Number(totalCents) - base * (count - 1);
  return Array.from({ length: count }, (_, index) => ({ installmentNumber: index + 1,
    dueOn: addMonths(firstDueOn, index), amountCents: index === count - 1 ? last : base }));
}

function computeCardCycleDates(occurredOn, cutoffDay, paymentDay) {
  const occurred = dateParts(occurredOn);
  const cutoffThisMonth = dayInMonth(occurred.year, occurred.month, cutoffDay);
  const cutoffMonth = occurred.day <= cutoffThisMonth.day
    ? cutoffThisMonth : dayInMonth(monthShift(occurred, 1).year, monthShift(occurred, 1).month, cutoffDay);
  const dueMonth = paymentDay > cutoffDay
    ? dayInMonth(cutoffMonth.year, cutoffMonth.month, paymentDay)
    : dayInMonth(monthShift(cutoffMonth, 1).year, monthShift(cutoffMonth, 1).month, paymentDay);
  return { cutoffDate: dateString(cutoffMonth), dueDate: dateString(dueMonth) };
}

const ordinal = (value) => {
  const { year, month, day } = dateParts(value);
  return Date.UTC(year, month - 1, day);
};
const daysUntil = (from, to) => Math.round((ordinal(to) - ordinal(from)) / 86400000);
const todayLocal = () => {
  const now = new Date();
  return dateString({ year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() });
};
const dueStatus = (dueDate, status, today) => {
  if (!dueDate || status === 'paid') return null;
  const remaining = daysUntil(today, dueDate);
  return remaining < 0 ? 'overdue' : remaining <= 5 ? 'soon' : 'upcoming';
};
const monthlyPaymentDate = (today, paymentDay) => {
  if (!paymentDay) return null;
  const { year, month } = dateParts(today);
  return dateString(dayInMonth(year, month, paymentDay));
};

function firstMonthlyPaymentDate(occurredOn, paymentDay) {
  const due = monthlyPaymentDate(occurredOn, paymentDay);
  if (!due || due >= occurredOn) return due;
  const { year, month } = monthShift(dateParts(occurredOn), 1);
  return dateString(dayInMonth(year, month, paymentDay));
}

function purchaseInstallmentPlan(body, existing, schedules) {
  const method = body.paymentMethod === undefined ? existing?.paymentMethod : body.paymentMethod;
  if (body.type !== 'gasto' || !['credit', 'credit_card'].includes(method)) return null;
  const entity = body.paymentMethod === undefined ? existing?.paymentEntity : body.paymentEntity;
  const sameEntity = method === existing?.paymentMethod && entityKey(entity) === entityKey(existing.paymentEntity);
  const count = body.installmentCount ?? existing?.installmentCount ?? 1;
  const schedule = body.newPaymentSchedule || schedules.find((item) => scheduleKey(item.entity_name, item.payment_method) === scheduleKey(entity, method));
  const previousDate = sameEntity ? existing.firstInstallmentDueOn : null;
  const cutoffDay = schedule?.cutoffDay ?? schedule?.cutoff_day;
  const paymentDay = body.debtPaymentDay ?? (sameEntity ? existing.debtPaymentDay : null) ?? schedule?.paymentDay ?? schedule?.payment_day;
  const firstDueOn = body.firstInstallmentDueOn || previousDate || (method === 'credit_card' && cutoffDay
    ? computeCardCycleDates(body.date, cutoffDay, paymentDay).dueDate
    : firstMonthlyPaymentDate(body.date, paymentDay)) || existing?.firstInstallmentDueOn;
  if (!firstDueOn && count > 1) {
    throw badRequest('Configura el día de pago o indica la fecha de la primera cuota.', { firstInstallmentDueOn: 'Indica la fecha de la primera cuota.' });
  }
  return firstDueOn ? installmentPlan(toCents(body.amount), count, firstDueOn) : null;
}

function debtDto(row) {
  const original = BigInt(row.original_amount_cents);
  const paid = BigInt(row.paid_amount_cents);
  return {
    id: row.id, expenseId: row.expense_id, description: row.description, entityName: row.entity_name,
    paymentMethod: row.payment_method, status: row.status, occurredOn: row.occurred_on, note: row.note,
    paymentDay: row.payment_day == null ? null : Number(row.payment_day),
    installmentCount: Number(row.installment_count ?? 1),
    originalAmountCents: Number(original), paidAmountCents: Number(paid), remainingAmountCents: Number(original - paid),
  };
}

const installmentDto = (row) => ({ id: row.id, debtId: row.debt_id, installmentNumber: Number(row.installment_number), dueOn: row.due_on,
  amountCents: Number(row.amount_cents), paidAmountCents: Number(row.paid_amount_cents),
  remainingAmountCents: Number(row.amount_cents) - Number(row.paid_amount_cents), status: row.status });

const paymentDto = (row) => ({
  id: row.id, amountCents: Number(row.amount_cents), paidOn: row.paid_on,
  paymentMethod: row.payment_method, note: row.note,
});
const fold = (value) => value.toLocaleLowerCase('es');
const emptyTotals = () => ({ original: 0n, paid: 0n, pendingCount: 0, paidCount: 0 });
function addDebt(totals, row) {
  totals.original += BigInt(row.original_amount_cents);
  totals.paid += BigInt(row.paid_amount_cents);
  totals[row.status === 'paid' ? 'paidCount' : 'pendingCount']++;
}
const summarize = ({ original, paid, pendingCount, paidCount }) => ({
  totalOriginal: Number(original) / 100, totalPaid: Number(paid) / 100, totalRemaining: Number(original - paid) / 100,
  pendingCount, paidCount,
});

const scheduleDto = (row) => ({ id: row.id, entityName: row.entity_name, paymentMethod: row.payment_method,
  cutoffDay: row.cutoff_day == null ? null : Number(row.cutoff_day), paymentDay: Number(row.payment_day) });
const scheduleKey = (entity, method) => `${entityKey(entity)}:${method}`;

function listDebts(rows, filters, scheduleRows = [], installmentRows = []) {
  const total = emptyTotals();
  const entities = new Map();
  const items = [];
  const schedules = scheduleRows.map(scheduleDto);
  const schedulesByEntity = new Map(schedules.map((schedule) => [scheduleKey(schedule.entityName, schedule.paymentMethod), schedule]));
  const installmentsByDebt = new Map();
  for (const installment of installmentRows.map(installmentDto)) {
    const list = installmentsByDebt.get(String(installment.debtId)) ?? [];
    list.push(installment); installmentsByDebt.set(String(installment.debtId), list);
  }
  const currentDay = filters.today || todayLocal();
  const currentMonth = currentDay.slice(0, 7);
  const debtsById = new Map(rows.map((row) => [String(row.id), row]));
  const dueThisMonthByEntity = new Map();
  const byEntityMethod = new Map();
  let monthDue = 0n;
  let overdue = 0n;
  const datedInstallments = new Set();
  const methodSummary = (row) => {
    const key = `${entityKey(row.entity_name)}:${row.payment_method}`;
    const entry = byEntityMethod.get(key) ?? { entityName: row.entity_name, paymentMethod: row.payment_method,
      dueThisMonth: 0n, overdueFromPreviousMonths: 0n, withoutPaymentDate: 0n, ...emptyTotals() };
    byEntityMethod.set(key, entry);
    return entry;
  };
  const addDueThisMonth = (row, remaining) => {
    monthDue += remaining;
    const key = scheduleKey(row.entity_name, row.payment_method);
    const entry = dueThisMonthByEntity.get(key) ?? { entityName: row.entity_name, paymentMethod: row.payment_method, amount: 0n };
    entry.amount += remaining; dueThisMonthByEntity.set(key, entry);
    methodSummary(row).dueThisMonth += remaining;
  };
  const addPreviousMonth = (row, remaining) => {
    overdue += remaining;
    methodSummary(row).overdueFromPreviousMonths += remaining;
  };
  const search = fold(filters.q || '');
  const entityFilter = fold(filters.entity || '');
  for (const row of rows) {
    const entity = fold(row.entity_name);
    addDebt(total, row);
    if (!entities.has(entity)) entities.set(entity, { entityName: row.entity_name, schedules: schedules.filter((schedule) => entityKey(schedule.entityName) === entity), dueDates: [], dueAmounts: [], ...emptyTotals() });
    addDebt(entities.get(entity), row);
    addDebt(methodSummary(row), row);
    const calendar = (installmentsByDebt.get(String(row.id)) ?? []).sort((a, b) => a.installmentNumber - b.installmentNumber);
    const calendarEnabled = Boolean(row.first_due_on) || Number(row.installment_count ?? 1) > 1;
    const hasCalendar = calendarEnabled && calendar.length > 0;
    const schedule = schedulesByEntity.get(scheduleKey(row.entity_name, row.payment_method));
    if (hasCalendar) datedInstallments.add(String(row.id));
    const cycle = row.payment_method === 'credit_card' && schedule?.cutoffDay
      ? computeCardCycleDates(row.occurred_on, schedule.cutoffDay, schedule.paymentDay) : null;
    const originalDue = row.due_date;
    const legacyDue = originalDue && (row.payment_day == null || Number(originalDue.slice(8)) === Number(row.payment_day))
      ? originalDue : cycle?.dueDate ?? (row.payment_method === 'credit' ? monthlyPaymentDate(currentDay, row.payment_day ?? schedule?.paymentDay) : null);
    if (row.status !== 'paid' && !hasCalendar) {
      const remaining = BigInt(row.original_amount_cents) - BigInt(row.paid_amount_cents);
      if (remaining > 0n && legacyDue?.slice(0, 7) === currentMonth) addDueThisMonth(row, remaining);
      if (remaining > 0n && legacyDue && legacyDue < `${currentMonth}-01`) addPreviousMonth(row, remaining);
      if (remaining > 0n && !legacyDue) methodSummary(row).withoutPaymentDate += remaining;
    }
    if (filters.status === 'active' ? row.status === 'paid' : filters.status && row.status !== filters.status) continue;
    if (entityFilter && entity !== entityFilter) continue;
    if (filters.paymentMethod && row.payment_method !== filters.paymentMethod) continue;
    if (search && !entity.includes(search) && !fold(row.description).includes(search)) continue;
    const debt = debtDto(row);
    if (calendarEnabled) {
      debt.firstDueOn = row.first_due_on;
      debt.installments = calendar;
    }
    const nextInstallment = calendar.find((installment) => installment.status !== 'paid');
    if (nextInstallment && hasCalendar) {
      debt.dueDate = nextInstallment.dueOn;
      debt.nextPaymentAmountCents = nextInstallment.remainingAmountCents;
      debt.nextInstallmentNumber = nextInstallment.installmentNumber;
      if (row.payment_method === 'credit_card' && schedule?.cutoffDay) {
        debt.cutoffDate = computeCardCycleDates(row.occurred_on, schedule.cutoffDay, schedule.paymentDay).cutoffDate;
      }
    } else if (legacyDue) {
      if (cycle) debt.cutoffDate = cycle.cutoffDate;
      debt.dueDate = legacyDue;
    }
    debt.dueStatus = dueStatus(debt.dueDate, row.status, currentDay);
    if (debt.dueDate && row.status !== 'paid') {
      entities.get(entity).dueDates.push(debt.dueDate);
      entities.get(entity).dueAmounts.push({ dueDate: debt.dueDate, remaining: BigInt(row.original_amount_cents) - BigInt(row.paid_amount_cents) });
    }
    items.push(debt);
  }
  if (filters.sort === 'due') items.sort((a, b) => {
    const rank = { overdue: 0, soon: 1, upcoming: 2, null: 3 };
    const left = rank[a.dueStatus || 'null']; const right = rank[b.dueStatus || 'null'];
    return left - right || String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31'));
  });
  const byEntity = [...entities.values()].sort((a, b) => {
    const left = a.original - a.paid;
    const right = b.original - b.paid;
    return left === right ? a.entityName.localeCompare(b.entityName, 'es') : left > right ? -1 : 1;
  }).map((entity) => {
    const nextDueDate = entity.dueDates.sort()[0] || null;
    const cutoffRemaining = nextDueDate ? entity.dueAmounts.filter((item) => item.dueDate === nextDueDate)
      .reduce((sum, item) => sum + item.remaining, 0n) : 0n;
    const laterRemaining = nextDueDate ? entity.dueAmounts.filter((item) => item.dueDate > nextDueDate)
      .reduce((sum, item) => sum + item.remaining, 0n) : 0n;
    return { entityName: entity.entityName, schedules: entity.schedules, nextDueDate,
      cutoffRemaining: Number(cutoffRemaining) / 100, laterRemaining: Number(laterRemaining) / 100, ...summarize(entity) };
  });
  for (const installment of installmentRows) {
    const remaining = BigInt(installment.amount_cents) - BigInt(installment.paid_amount_cents);
    if (remaining <= 0n) continue;
    const key = String(installment.debt_id);
    if (!datedInstallments.has(key)) continue;
    const debt = debtsById.get(key);
    if (installment.due_on?.slice(0, 7) === currentMonth) addDueThisMonth(debt, remaining);
    else if (installment.due_on < `${currentMonth}-01`) addPreviousMonth(debt, remaining);
  }
  return { items, schedules, summary: { ...summarize(total), byEntity,
    dueThisMonth: Number(monthDue) / 100, overdueFromPreviousMonths: Number(overdue) / 100,
    dueThisMonthByEntity: [...dueThisMonthByEntity.values()].map((entry) => ({ ...entry, amount: Number(entry.amount) / 100 })),
    byEntityMethod: [...byEntityMethod.values()].map((entry) => ({ ...summarize(entry), entityName: entry.entityName, paymentMethod: entry.paymentMethod,
      dueThisMonth: Number(entry.dueThisMonth) / 100, overdueFromPreviousMonths: Number(entry.overdueFromPreviousMonths) / 100,
      withoutPaymentDate: Number(entry.withoutPaymentDate) / 100 })) } };
}

function sortEntities(entities) {
  const unique = new Map();
  for (const name of entities) if (name && !unique.has(fold(name))) unique.set(fold(name), name);
  return [...unique.values()].sort((a, b) => a.localeCompare(b, 'es'));
}

module.exports = { debtConflict, debtNotFound, paymentNotFound, debtDto, paymentDto, installmentDto, scheduleDto, listDebts, sortEntities, entityKey, scheduleKey, computeCardCycleDates, monthlyPaymentDate, dueStatus, installmentPlan, purchaseInstallmentPlan, addMonths };
