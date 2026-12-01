'use strict';
const reports = require('../services/reportService');
const { buildReport, sendReport } = require('../services/reportExport');
const { listForReport } = require('../models/transactions');
const settings = require('../models/settings');
const { toCents } = require('../utils/money');
exports.summary = (req, res) => res.json(reports.summary(req.user.id, req.valid.query));
exports.family = (req, res) => res.json(reports.family(req.user, req.valid.query));
exports.monthly = (req, res) => res.json({ months: reports.monthly(req.user.id, req.valid.query) });
exports.exportPeriod = async (req, res) => {
  const { id } = req.user;
  const { householdName, cutoffDay, currency, antLimit } = settings.get(id);
  const query = req.valid.query;
  const report = await buildReport(query, { name: householdName, cutoffDay, currency, shared: false },
    (filters) => listForReport(id, filters, BigInt(toCents(antLimit))));
  return sendReport(res, report, query.format);
};
