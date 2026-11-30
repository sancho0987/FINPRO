'use strict';
const settings = require('../models/settings');
const auditLogs = require('../models/auditLogs');
exports.get = (req, res) => res.json({ settings: settings.get(req.user.id) });
exports.update = (req, res) => {
  const updated = settings.update(req.user.id, req.valid.body);
  auditLogs.record({ userId: req.user.id, action: 'settings.update', targetType: 'settings', targetId: req.user.id });
  res.json({ settings: updated });
};
