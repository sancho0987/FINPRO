'use strict';
const transactions = require('../models/transactions');
const categories = require('../models/categories');
const members = require('../models/members');
const settings = require('../models/settings');
const auditLogs = require('../models/auditLogs');
const { getDb } = require('../db');
const { toCents } = require('../utils/money');
const { notFound, badRequest } = require('../utils/errors');
const { id } = require('../validators/common');
const debts = require('../models/debts');
const { purchaseInstallmentPlan } = require('../services/debts');

const pid = (req) => {
  const r = id.safeParse(req.params.id);
  if (!r.success) throw notFound('Movimiento no encontrado.');
  return r.data;
};
const antLimit = (uid) => toCents(settings.get(uid).antLimit);

function checkRefs(uid, body) {
  if (!categories.find(uid, body.categoryId)) throw badRequest('La categoría elegida no existe.', { categoryId: 'La categoría elegida no existe.' });
  if (body.memberId && !members.find(uid, body.memberId)) throw badRequest('El miembro elegido no existe.', { memberId: 'El miembro elegido no existe.' });
}

exports.list = (req, res) => res.json(transactions.list(req.user.id, req.valid.query, antLimit(req.user.id)));

exports.get = (req, res) => {
  const t = transactions.find(req.user.id, pid(req), antLimit(req.user.id));
  if (!t) throw notFound('Movimiento no encontrado.');
  res.json({ transaction: t });
};

exports.create = (req, res) => {
  const uid = req.user.id;
  const body = req.valid.body;
  const created = getDb().transaction(() => {
    checkRefs(uid, body);
    const store = debts.forUser(uid);
    const plan = purchaseInstallmentPlan(body, null, store.schedules());
    const newId = transactions.create(uid, body);
    store.configureForExpense(newId, plan);
    if (body.newPaymentSchedule) store.saveSchedule({ ...body.newPaymentSchedule, entityName: body.paymentEntity, paymentMethod: body.paymentMethod });
    return transactions.find(uid, newId, antLimit(uid));
  }, { immediate: true })();
  res.status(201).json({ transaction: created });
};

exports.update = (req, res) => {
  const uid = req.user.id;
  const tid = pid(req);
  const updated = getDb().transaction(() => {
    const existing = transactions.find(uid, tid);
    if (!existing) throw notFound('Movimiento no encontrado.');
    const body = { ...req.valid.body };
    if (body.paymentMethod === 'credit' && body.debtPaymentDay === undefined && existing.paymentMethod === 'credit') {
      body.debtPaymentDay = existing.debtPaymentDay;
    }
    checkRefs(uid, body);
    const store = debts.forUser(uid);
    const plan = purchaseInstallmentPlan(body, existing, store.schedules());
    transactions.update(uid, tid, body);
    store.configureForExpense(tid, plan);
    if (body.newPaymentSchedule) store.saveSchedule({ ...body.newPaymentSchedule, entityName: body.paymentEntity, paymentMethod: body.paymentMethod });
    return transactions.find(uid, tid, antLimit(uid));
  }, { immediate: true })();
  res.json({ transaction: updated });
};

exports.remove = (req, res) => {
  const tid = pid(req);
  let changes;
  getDb().transaction(() => {
    changes = transactions.remove(req.user.id, tid);
    if (changes) auditLogs.record({ userId: req.user.id, action: 'transaction.delete', targetType: 'transaction', targetId: tid });
  })();
  if (!changes) throw notFound('Movimiento no encontrado.');
  res.json({ ok: true });
};

// Protege contra inyección de fórmulas al abrir el CSV en Excel/Sheets
const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

exports.exportCsv = (req, res) => {
  const rows = transactions.listAll(req.user.id, req.valid.query, antLimit(req.user.id));
  const header = ['Fecha', 'Tipo', 'Descripción', 'Categoría', 'Miembro', 'Monto', 'Nota'];
  const lines = rows.map((t) =>
    [t.date, t.type, t.description, t.category.name, t.member ? t.member.name : '', t.amount.toFixed(2), t.note].map(csvCell).join(',')
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="finpro-movimientos.csv"');
  res.send('﻿' + [header.join(','), ...lines].join('\r\n'));
};
