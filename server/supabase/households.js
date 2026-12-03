'use strict';
const { createHash, randomBytes } = require('node:crypto');
const { z } = require('zod');
const S = require('../validators/schemas');
const { validate } = require('../middleware/validate');
const { authLimiter } = require('../middleware/security');
const { AppError, conflict, forbidden, notFound, badRequest } = require('../utils/errors');

const hashCode = (code) => createHash('sha256').update(code).digest('hex');
const createBody = z.object({ name: z.string().trim().min(1).max(100) });
const invitationAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const createInvitationCode = () => [...randomBytes(10)].map((byte) => invitationAlphabet[byte & 31]).join('');
const codeBody = z.object({ code: S.invitationCode });
const invitationBody = S.invitationSettings;
const requestParams = z.object({ id: z.uuid() });
const decisionBody = z.object({ accept: z.boolean() });
const householdTarget = z.object({ householdId: z.uuid() });
const restoreBody = householdTarget.partial();

function requireHousehold(req, _res, next) {
  next(req.householdId ? undefined : conflict('Primero crea un hogar o únete a uno desde Familia.'));
}

function requireCurrentHousehold(req, _res, next) {
  next(req.valid.body.householdId === req.householdId ? undefined
    : conflict('Tu hogar activo cambió. Abre la sección de nuevo.'));
}

async function householdRpc(req, name, params) {
  const result = await req.supabase.rpc(name, params);
  if (!result.error) return result.data;
  switch (result.error.code) {
    case 'PGRST202': throw new AppError(503, 'HOUSEHOLD_SCHEMA_UNAVAILABLE',
      'La API de Supabase aún no reconoce las funciones de hogares compartidos. Revisa la migración y la caché del esquema.');
    case '42501': throw forbidden('Tu cuenta no tiene permiso para realizar esta acción.');
    case '22023': throw badRequest(name === 'request_household_join'
      ? 'El código es inválido, venció o ya fue utilizado.' : 'Revisa los datos ingresados.');
    case '23505': throw conflict('Esta acción no está disponible mientras exista una membresía, un hogar anterior por recuperar o una solicitud incompatible.');
    case '55000': throw conflict('Antes de salir, asegúrate de que un administrador activo pueda asumir la titularidad.');
    case 'P0002': throw notFound('La solicitud o el hogar ya no está disponible.');
  }
  if (process.env.NODE_ENV !== 'test') {
    const code = /^[A-Z0-9]{5,10}$/.test(result.error.code || '') ? result.error.code : 'unknown';
    console.warn(`[supabase-household] ${name} code=${code}`);
  }
  throw new AppError(502, 'HOUSEHOLD_OPERATION', 'No se pudo completar la operación del hogar.');
}

function registerHouseholdRoutes(router) {
  router.get('/household', async (req, res) => res.json(await householdRpc(req, 'household_overview')));
  router.post('/household', validate('body', createBody), async (req, res) => {
    const id = await householdRpc(req, 'create_household', { p_name: req.valid.body.name });
    res.status(201).json({ id });
  });
  router.post('/household/restore', validate('body', restoreBody), async (req, res) => {
    const id = req.valid.body.householdId;
    res.json({ id: await householdRpc(req, 'restore_household', id ? { p_household_id: id } : undefined) });
  });
  router.post('/household/code', requireHousehold, validate('body', invitationBody), async (req, res) => {
    const code = createInvitationCode();
    const invitation = await householdRpc(req, 'create_household_invitation', {
      p_household_id: req.householdId, p_code_hash: hashCode(code), p_code: code,
      p_lifetime_hours: req.valid.body.expiresInHours ?? 48, p_max_uses: req.valid.body.maxUses ?? 25,
    });
    res.status(201).json({ code, expiresAt: invitation?.expiresAt, maxUses: invitation?.maxUses });
  });
  router.delete('/household/code', requireHousehold, async (req, res) => {
    await householdRpc(req, 'revoke_household_invitation', { p_household_id: req.householdId });
    res.json({ ok: true });
  });
  router.post('/household/requests', authLimiter, validate('body', codeBody), async (req, res) => {
    await householdRpc(req, 'request_household_join', { p_code_hash: hashCode(req.valid.body.code.toUpperCase()) });
    res.status(201).json({ status: 'pending' });
  });
  router.delete('/household/requests', async (req, res) => {
    await householdRpc(req, 'cancel_household_join');
    res.json({ ok: true });
  });
  router.post('/household/requests/:id', requireHousehold, validate('params', requestParams), validate('body', decisionBody), async (req, res) => {
    await householdRpc(req, 'decide_household_join', {
      p_household_id: req.householdId, p_request_id: req.valid.params.id, p_accept: req.valid.body.accept,
    });
    res.json({ ok: true });
  });
  router.delete('/household/membership', requireHousehold, validate('body', householdTarget), requireCurrentHousehold, async (req, res) => {
    await householdRpc(req, 'leave_household', { p_household_id: req.householdId });
    res.json({ ok: true });
  });
  router.post('/household/ownership', requireHousehold, validate('body', S.ownershipTransfer), requireCurrentHousehold, async (req, res) => {
    await householdRpc(req, 'transfer_household_ownership', {
      p_household_id: req.householdId, p_new_owner_id: req.valid.body.newOwnerId,
    });
    res.json({ ok: true });
  });
}

module.exports = { registerHouseholdRoutes, requireHousehold, requireCurrentHousehold, householdTarget };
