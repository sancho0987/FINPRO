'use strict';

const { getDb } = require('../db');

function record({ userId, action, targetType, targetId = null }) {
  const result = getDb()
    .prepare('INSERT INTO audit_logs (user_id, action, target_type, target_id) VALUES (?, ?, ?, ?)')
    .run(userId, action, targetType, targetId == null ? null : String(targetId));
  return result.lastInsertRowid;
}

function listByUser(userId) {
  return getDb()
    .prepare('SELECT id, user_id, action, target_type, target_id, created_at FROM audit_logs WHERE user_id = ? ORDER BY id DESC')
    .all(userId)
    .map((row) => ({
      id: row.id,
      userId: row.user_id,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      createdAt: row.created_at,
    }));
}

module.exports = { record, listByUser };
