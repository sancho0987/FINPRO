'use strict';
const reports = require('../services/reportService');
const { buildReport, sendReport } = require('../services/reportExport');
const { listForReport } = require('../models/transactions');
const settings = require('../models/settings');
const { toCents } = require('../utils/money');
const { conflict } = require('../utils/errors');
const familyUnavailable = () => { throw conflict('Los hogares compartidos están disponibles con Supabase.'); };
function personalOnly(query) {
  if (query.visibility === 'shared' || query.householdId) familyUnavailable();
}
exports.requirePersonalScope = (req, _res, next) => {
  personalOnly(req.valid.query);
  next();
};
exports.summary = (req, res) => {
  personalOnly(req.valid.query);
  res.json(reports.summary(req.user.id, req.valid.query));
};
exports.family = familyUnavailable;
exports.monthly = (req, res) => {
  personalOnly(req.valid.query);
  res.json({ months: reports.monthly(req.user.id, req.valid.query) });
};
exports.exportPeriod = async (req, res) => {
  const { id } = req.user;
  const { householdName, cutoffDay, currency, antLimit } = settings.get(id);
  const query = req.valid.query;
  personalOnly(query);
  const personal = query.visibility === 'personal';
  const name = personal ? `Informe personal · ${req.user.name}` : householdName;
  const report = await buildReport(query, { name, cutoffDay, currency, shared: false, personal },
    (filters) => listForReport(id, filters, BigInt(toCents(antLimit))));
  return sendReport(res, report, query.format);
};
