'use strict';
const { getDb } = require('../db');
const { toCents, fromCents } = require('../utils/money');
const { debtConflict } = require('../services/debts');

const SELECT = `
  SELECT t.*, c.name AS category_name, c.emoji AS category_emoji, c.color AS category_color, c.is_ant AS category_is_ant,
         m.name AS member_name, m.emoji AS member_emoji, m.color AS member_color, m.avatar_json AS member_avatar_json,
         d.id AS debt_id, d.installment_count AS debt_installment_count, d.first_due_on
  FROM transactions t
  JOIN categories c ON c.id = t.category_id
  LEFT JOIN members m ON m.id = t.member_id
  LEFT JOIN debts d ON d.expense_id = t.id AND d.user_id = t.user_id`;

const toDto = (r) => ({
  id: r.id,
  type: r.type,
  amount: fromCents(r.amount_cents),
  description: r.description,
  note: r.note,
  date: r.date,
  categoryId: r.category_id,
  memberId: r.member_id,
  visibility: 'personal',
  paymentMethod: r.payment_method,
  paymentEntity: r.payment_entity,
  debtPaymentDay: r.debt_payment_day,
  debtId: r.debt_id,
  installmentCount: r.debt_installment_count ?? 1,
  firstInstallmentDueOn: r.first_due_on ?? null,
  category: { id: r.category_id, name: r.category_name, emoji: r.category_emoji, color: r.category_color },
  member: r.member_id
    ? {
        id: r.member_id,
        name: r.member_name,
        emoji: r.member_emoji,
        color: r.member_color,
        avatar: (() => {
          try {
            return JSON.parse(r.member_avatar_json || '{}');
          } catch {
            return {};
          }
        })(),
      }
    : null,
  isAnt: r.type === 'gasto' && !!r.category_is_ant,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

function find(userId, id, antLimitCents = 0) {
  const r = getDb().prepare(`${SELECT} WHERE t.id = ? AND t.user_id = ?`).get(id, userId);
  return r ? toDto(r, antLimitCents) : null;
}

function buildWhere(userId, f) {
  const where = ['t.user_id = ?'];
  if (!f.includeDebt) where.push("NOT (t.type = 'gasto' AND COALESCE(t.payment_method, '') IN ('credit', 'credit_card'))");
  const params = [userId];
  if (f.from) {
    where.push('t.date >= ?');
    params.push(f.from);
  }
  if (f.to) {
    where.push('t.date <= ?');
    params.push(f.to);
  }
  if (f.type) {
    where.push('t.type = ?');
    params.push(f.type);
  }
  if (f.categoryId) {
    where.push('t.category_id = ?');
    params.push(f.categoryId);
  }
  if (f.memberId === 'none') where.push('t.member_id IS NULL');
  else if (f.memberId) {
    where.push('t.member_id = ?');
    params.push(f.memberId);
  }
  if (f.q) {
    where.push("(t.description LIKE ? ESCAPE '\\' OR t.note LIKE ? ESCAPE '\\')");
    const like = `%${f.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    params.push(like, like);
  }
  if (f.minAmount !== undefined) {
    where.push('t.amount_cents >= ?');
    params.push(toCents(f.minAmount));
  }
  if (f.maxAmount !== undefined) {
    where.push('t.amount_cents <= ?');
    params.push(toCents(f.maxAmount));
  }
  return { sql: where.join(' AND '), params };
}

const SORTS = { date: 't.date', amount: 't.amount_cents', description: 't.description COLLATE NOCASE' };

function list(userId, f, antLimitCents = 0) {
  const db = getDb();
  const { sql, params } = buildWhere(userId, f);
  const sortCol = SORTS[f.sort] || SORTS.date;
  const dir = f.dir === 'asc' ? 'ASC' : 'DESC';
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN t.type='ingreso' THEN t.amount_cents END),0) AS income,
              COALESCE(SUM(CASE WHEN t.type='gasto' THEN t.amount_cents END),0) AS expense
       FROM transactions t WHERE ${sql}`
    )
    .get(...params);
  const limit = f.limit || 20;
  const page = f.page || 1;
  const rows = db.prepare(`${SELECT} WHERE ${sql} ORDER BY ${sortCol} ${dir}, t.id DESC LIMIT ? OFFSET ?`).all(...params, limit, (page - 1) * limit);
  return {
    items: rows.map((r) => toDto(r, antLimitCents)),
    total: totals.total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(totals.total / limit)),
    totals: { income: fromCents(totals.income), expense: fromCents(totals.expense) },
  };
}

function readAll(userId, f, select, sort = SORTS.date, dir = 'DESC') {
  const { sql, params } = buildWhere(userId, f);
  return getDb().prepare(`${select} WHERE ${sql} ORDER BY ${sort} ${dir}, t.id DESC`).all(...params);
}

function listAll(userId, f, antLimitCents = 0) {
  return readAll(userId, f, SELECT).map((r) => toDto(r, antLimitCents));
}

function listForReport(userId, filters) {
  const select = `SELECT t.type, CAST(t.amount_cents AS TEXT) AS export_cents, t.date, t.description, t.note,
    t.category_id, c.name AS category_name, c.is_ant, m.name AS member_name
    FROM transactions t JOIN categories c ON c.id = t.category_id LEFT JOIN members m ON m.id = t.member_id`;
  return readAll(userId, filters, select, SORTS[filters.sort], filters.dir === 'asc' ? 'ASC' : 'DESC')
    .map((row) => {
      const cents = BigInt(row.export_cents);
      return {
        type: row.type, date: row.date, description: row.description, note: row.note, cents,
        categoryId: row.category_id, category: { name: row.category_name },
        member: row.member_name ? { name: row.member_name } : null,
        isAnt: row.type === 'gasto' && Boolean(row.is_ant),
      };
    });
}

function create(userId, t) {
  const info = getDb()
    .prepare(`INSERT INTO transactions (user_id, category_id, member_id, type, amount_cents, description, note, date,
      payment_method, payment_entity, debt_payment_day) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(userId, t.categoryId, t.memberId ?? null, t.type, toCents(t.amount), t.description, t.note || '', t.date,
      t.paymentMethod ?? null, t.paymentEntity ?? null, t.debtPaymentDay ?? null);
  return info.lastInsertRowid;
}

function update(userId, id, t) {
  const hasPaymentDetails = t.paymentMethod !== undefined;
  const keepPaymentDetails = !hasPaymentDetails
    ? "NOT (type = 'gasto' AND :type = 'ingreso' AND coalesce(payment_method, '') IN ('credit','credit_card'))"
    : '0';
  try {
    getDb().prepare(`UPDATE transactions SET category_id = :categoryId, member_id = :memberId, type = :type,
      amount_cents = :amount, description = :description, note = :note, date = :date,
      payment_method = CASE WHEN ${keepPaymentDetails} THEN payment_method ELSE :method END,
      payment_entity = CASE WHEN ${keepPaymentDetails} THEN payment_entity ELSE :entity END,
      debt_payment_day = CASE WHEN ${keepPaymentDetails} THEN debt_payment_day ELSE :paymentDay END,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = :id AND user_id = :userId`).run({
      categoryId: t.categoryId, memberId: t.memberId ?? null, type: t.type, amount: toCents(t.amount),
      description: t.description, note: t.note || '', date: t.date, method: t.paymentMethod ?? null,
      entity: t.paymentEntity ?? null, paymentDay: t.debtPaymentDay ?? null, id, userId,
    });
  } catch (error) {
    throw debtConflict(error.message) || error;
  }
}

const remove = (userId, id) => getDb().prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').run(id, userId).changes;
const removeAll = (userId) => getDb().prepare('DELETE FROM transactions WHERE user_id = ?').run(userId).changes;
const count = (userId) => getDb().prepare('SELECT COUNT(*) c FROM transactions WHERE user_id = ?').get(userId).c;

module.exports = { find, list, listAll, listForReport, create, update, remove, removeAll, count };
