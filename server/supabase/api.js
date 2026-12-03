'use strict';
const { AppError, badRequest, conflict, notFound, forbidden } = require('../utils/errors');
const { logger, requestLogContext } = require('../utils/logger');
const { toCents, fromCents } = require('../utils/money');
const { getPeriod, shiftPeriod, addDays, todayStr } = require('../utils/period');
const { z } = require('zod');
const { authRequest } = require('./auth');
const { createSupabase } = require('./client');
const { validate } = require('../middleware/validate');
const S = require('../validators/schemas');
const { buildReport, sendReport } = require('../services/reportExport');
const { defaults: personalDefaults, personalSummary, personalCategory, isPersonalAnt } = require('../services/personalFinance');
const { calculateHouseholdSettlement } = require('../services/householdSettlement');
const { isRecurringAppliedForPeriod } = require('../services/recurringExpenses');
const { registerHouseholdRoutes, requireHousehold, requireCurrentHousehold, householdTarget } = require('./households');
const { registerDebtRoutes } = require('../routes/debts');
const { debtConflict, debtNotFound, paymentNotFound, installmentPlan, purchaseInstallmentPlan } = require('../services/debts');

const defaultSettings = { name: 'Mi Familia', currency: 'COP', cutoff_day: 1, alert_pct: 80, ant_limit_cents: 3000000 };
const canManage = (req) => ['owner', 'admin'].includes(req.membershipRole);
const wipeBody = S.auth.confirmPassword.extend(householdTarget.shape);
const manageMemberBody = S.admin.updateUser.safeExtend(householdTarget.shape);
const reauthClaims = z.object({ session_id: z.uuid() });

function check(result, message = 'No se pudo completar la operación.') {
  if (result.error) {
    const status = result.status || (result.error.code === '42501' ? 403 : 400);
    const msg =
      result.error.code === '23505'
        ? 'Ya existe un registro con esos datos.'
        : result.error.code === '23503'
          ? 'La referencia seleccionada no existe o pertenece a otro hogar.'
          : result.error.code === '42501'
            ? 'No tienes permiso para realizar esta operación.'
            : message;
    throw new AppError(status, 'SUPABASE_DATA', msg);
  }
  return result.data;
}

// A reporting failure after a successful write must not cause a destructive retry.
async function recordAudit(req, action, targetType, targetId = null) {
  try {
    const result = await req.supabase.rpc('record_audit_event', {
      p_action: action,
      p_target_type: targetType,
      p_target_id: targetId,
    });
    if (!result.error) return;
    logger.warn({ ...requestLogContext(req), action, code: result.error.code }, 'Audit event could not be recorded');
  } catch (err) {
    logger.warn({ ...requestLogContext(req), action, code: err.code }, 'Audit event could not be recorded');
  }
}
function rowCount(result, message) {
  if (result.error) check(result, message);
  return result.count || 0;
}

async function settingsRow(req) {
  if (!req.householdId) return defaultSettings;
  const row = check(await req.supabase.from('households').select('*').eq('id', req.householdId).single(), 'No se pudo cargar la configuración.');
  return row;
}

const personalSettingsColumns = 'monthly_budget_cents,ant_limit_cents,category_budgets';
function personalSettingsMissing(error) {
  if (!error) return false;
  if (['42P01', 'PGRST205'].includes(error.code)) return /\bpersonal_finance_settings\b/i.test(error.message || '');
  return ['42703', 'PGRST204'].includes(error.code)
    && /\b(?:user_id|monthly_budget_cents|ant_limit_cents|category_budgets)\b/i.test(error.message || '');
}
const personalSettingsUnavailable = () => new AppError(503, 'DATABASE_MIGRATION_REQUIRED',
  'Guardar el presupuesto personal requiere la migración de finanzas personales.');
const paymentSchedulesUnavailable = (error) => ['42P01', 'PGRST205'].includes(error?.code)
  || /personal_payment_schedules/i.test(error?.message || '');
const requirePaymentSchedules = (result, message) => {
  if (paymentSchedulesUnavailable(result.error)) {
    throw new AppError(503, 'DATABASE_MIGRATION_REQUIRED', 'Configurar fechas de tarjetas requiere aplicar la migración de fechas de pago.');
  }
  return check(result, message);
};

function personalSettingsDto(row) {
  if (!row) return personalDefaults;
  const categoryBudgets = new Map();
  for (const entry of row.category_budgets) {
    if (typeof entry?.name === 'string' && entry.name.length > 0 && entry.name.length <= 60
      && Number.isSafeInteger(entry.cents) && entry.cents > 0 && entry.cents <= 99999999999900) {
      categoryBudgets.set(entry.name, fromCents(entry.cents));
    }
  }
  return {
    ...personalDefaults, monthlyBudget: fromCents(row.monthly_budget_cents), antLimit: fromCents(row.ant_limit_cents),
    categoryBudgets: [...categoryBudgets].map(([name, budget]) => ({ name, budget })),
  };
}

async function personalSettings(req, { requireStorage = false } = {}) {
  const result = await req.supabase.from('personal_finance_settings').select(personalSettingsColumns)
    .eq('user_id', req.user.id).maybeSingle();
  if (personalSettingsMissing(result.error)) {
    if (requireStorage) throw personalSettingsUnavailable();
    return personalDefaults;
  }
  return personalSettingsDto(check(result, 'No se pudo cargar tu presupuesto personal.'));
}

function assertHouseholdScope(req, { householdId } = {}) {
  if (!req.householdId) throw conflict('Primero crea un hogar o únete a uno desde Familia.');
  if (householdId && householdId !== req.householdId) throw conflict('Tu hogar activo cambió. Abre la sección de nuevo.');
}

const settingsDto = (r) => ({
  householdName: r.name,
  currency: r.currency,
  cutoffDay: r.cutoff_day,
  alertPct: r.alert_pct,
  antLimit: fromCents(r.ant_limit_cents),
  monthlyBudget: fromCents(Number(r.monthly_budget_cents) || 0),
});

function budgetTotals(cfg, categoryBudgetCents) {
  const monthlyBudgetCents = Number(cfg.monthly_budget_cents) || 0;
  return {
    monthlyBudgetCents,
    categoryBudgetCents,
    budgetTotalCents: monthlyBudgetCents > 0 ? monthlyBudgetCents : categoryBudgetCents,
  };
}

function currentPeriod(cutoffDay, date = todayStr()) {
  const [year, month, day] = date.split('-').map(Number);
  const baseMonth = month - 1 - (day < cutoffDay ? 1 : 0);
  const normalized = new Date(Date.UTC(year, baseMonth, 1));
  return getPeriod(normalized.getUTCFullYear(), normalized.getUTCMonth(), cutoffDay);
}

function selectedPeriod(cfg, year, month) {
  return year !== undefined && month !== undefined ? getPeriod(Number(year), Number(month), cfg.cutoff_day) : currentPeriod(cfg.cutoff_day);
}

async function categoriesFor(req, periodStart) {
  const [catsResult, budgets] = await Promise.all([
    req.supabase.from('categories').select('*').eq('household_id', req.householdId).order('sort_order').order('name'),
    budgetRowsForPeriod(req, periodStart),
  ]);
  const cats = check(catsResult, 'No se pudieron cargar las categorías.');
  const map = new Map(budgets.map((b) => [b.category_id, b.amount_cents]));
  return cats.map((c) => ({
    id: c.id,
    name: c.name,
    emoji: c.emoji,
    color: c.color,
    budget: fromCents(map.get(c.id) || 0),
    isAnt: c.is_ant,
    sortOrder: c.sort_order,
  }));
}

async function budgetRowsForPeriod(req, periodStart) {
  const exact = check(await req.supabase.from('budgets').select('category_id,amount_cents,period_start')
    .eq('household_id', req.householdId).eq('period_start', periodStart), 'No se pudieron cargar los presupuestos.');
  if (exact.length) return exact;

  // A new financial period starts with the latest configured category plan,
  // while an explicit period (even one with zero amounts) remains immutable.
  const history = check(await req.supabase.from('budgets').select('category_id,amount_cents,period_start')
    .eq('household_id', req.householdId).lte('period_start', periodStart)
    .order('period_start', { ascending: false }), 'No se pudieron cargar los presupuestos.');
  const inheritedPeriod = history[0]?.period_start;
  return inheritedPeriod ? history.filter((row) => row.period_start === inheritedPeriod) : [];
}

async function membersFor(req, { requireAccountProfiles = false } = {}) {
  const result = await req.supabase.rpc('get_household_assignment_members', { p_household_id: req.householdId });
  if (!result.error) return result.data;
  if (result.error.code !== 'PGRST202') return check(result, 'No se pudieron cargar los integrantes del hogar.');
  if (requireAccountProfiles) throw new AppError(503, 'DATABASE_MIGRATION_REQUIRED',
    'La base de datos todavía necesita la migración de asignaciones para guardar el movimiento bajo tu cuenta.');
  // During rollout, keep older profiles available until the RPC exists.
  return check(
    await req.supabase.from('family_members').select('*').eq('household_id', req.householdId).order('created_at'),
    'No se pudieron cargar los miembros.'
  ).map((m) => ({ id: m.id, name: m.name, role: m.role, emoji: m.emoji, color: m.color, avatar: m.avatar || {} }));
}

function ownPrivateTransactions(req, columns) {
  return req.supabase.from('transactions').select(columns).is('household_id', null).eq('created_by', req.user.id);
}

async function readTransactions(req, { from, to, type, categoryId, memberId, q, minAmount, maxAmount, visibility, includeDebt = false } = {}, columns = '*') {
  if (visibility !== 'personal' && !req.householdId) return [];
  const rows = [];
  const pageSize = 1000;
  let excludeDebt = visibility === 'personal' && !includeDebt;
  for (let offset = 0; ;) {
    let query = (visibility === 'personal'
      ? ownPrivateTransactions(req, columns)
      : req.supabase.from('transactions').select(columns).eq('household_id', req.householdId))
      .order('date', { ascending: true }).order('id', { ascending: true }).range(offset, offset + pageSize - 1);
    if (excludeDebt) query = query.is('debt_id', null);
    if (from) query = query.gte('date', from);
    if (to) query = query.lte('date', to);
    if (type) query = query.eq('type', type);
    if (categoryId) query = query.eq('category_id', categoryId);
    if (memberId === 'none') query = query.is('family_member_id', null);
    else if (memberId) query = query.eq('family_member_id', memberId);
    const result = await query;
    if (excludeDebt && ['42703', 'PGRST204'].includes(result.error?.code) && /\bdebt_id\b/i.test(result.error.message ?? '')) {
      // Before the debt migration, there are no linked purchases to exclude.
      excludeDebt = false;
      continue;
    }
    const page = check(result, 'No se pudieron cargar los movimientos.');
    rows.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  const needle = q?.trim().toLocaleLowerCase();
  const min = minAmount === undefined ? undefined : toCents(minAmount);
  const max = maxAmount === undefined ? undefined : toCents(maxAmount);
  return rows.filter((t) => {
    const cents = transactionCents(t);
    return (!needle || `${t.description} ${t.note || ''}`.toLocaleLowerCase().includes(needle))
      && (min === undefined || cents >= min) && (max === undefined || cents <= max);
  });
}

const transactionCents = (row) => row.export_cents === undefined ? row.amount_cents : BigInt(row.export_cents);

async function relatedRows(req, table, columns, ids) {
  const rows = [];
  for (let i = 0; i < ids.length; i += 100) {
    const result = await req.supabase.from(table).select(columns).eq('household_id', req.householdId).in('id', ids.slice(i, i + 100));
    rows.push(...check(result, 'No se pudieron cargar las referencias de los movimientos.'));
  }
  return rows;
}

async function currentAuthorNames(req, rows) {
  const ids = [...new Set(rows.map((row) => row.created_by).filter(Boolean))];
  const names = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const profiles = check(await req.supabase.from('profiles').select('id,full_name').in('id', ids.slice(i, i + 100)),
      'No se pudieron cargar los nombres de los autores.');
    for (const profile of profiles) if (profile.full_name?.trim()) names.set(profile.id, profile.full_name);
  }
  return names;
}

function sortTransactions(rows, sort, dir) {
  const sign = dir === 'asc' ? 1 : -1;
  return rows.sort((a, b) => {
    const av = sort === 'amount' ? transactionCents(a) : sort === 'description' ? a.description.toLocaleLowerCase() : a.date;
    const bv = sort === 'amount' ? transactionCents(b) : sort === 'description' ? b.description.toLocaleLowerCase() : b.date;
    return (av < bv ? -1 : av > bv ? 1 : 0) * sign || String(b.id).localeCompare(String(a.id));
  });
}

function isMissingTransactionPageRpc(error) {
  return (error?.code === 'PGRST202' || error?.code === '42883') && /get_transactions_page/i.test(error?.message || '');
}

function isMissingMonthlyBudgetColumn(error) {
  // PostgREST can report a missing database column directly from PostgreSQL
  // (42703) or from its schema cache (PGRST204), depending on the operation.
  return (error?.code === '42703' || error?.code === 'PGRST204') && /monthly_budget_cents/i.test(error?.message || '');
}

async function decorateTransactions(req, rows) {
  const categoryIds = [...new Set(rows.map((r) => r.category_id).filter(Boolean))];
  const memberIds = [...new Set(rows.map((r) => r.family_member_id).filter(Boolean))];
  const [catRows, memberRows] = await Promise.all([
    relatedRows(req, 'categories', 'id,name,emoji,color,is_ant', categoryIds),
    relatedRows(req, 'family_members', 'id,name,emoji,color,avatar,account_id', memberIds),
  ]);
  const authorNames = await currentAuthorNames(req, [...rows, ...memberRows.map((member) => ({ created_by: member.account_id }))]);
  const cats = new Map(catRows.map((c) => [c.id, c]));
  const members = new Map(memberRows.map((m) => [m.id, m]));
  return rows.map((t) => {
    const personal = t.household_id === null;
    const c = personal
      ? personalCategory(t.personal_category)
      : cats.get(t.category_id);
    const m = t.family_member_id ? members.get(t.family_member_id) : null;
    return {
      id: t.id, type: t.type, amount: fromCents(t.amount_cents), description: t.description, note: t.note || '', date: t.date,
      categoryId: t.category_id, memberId: t.family_member_id,
      visibility: personal ? 'personal' : 'shared', personalCategory: t.personal_category || '',
      ...(personal ? { paymentMethod: t.payment_method ?? null, paymentEntity: t.payment_entity ?? null,
        debtPaymentDay: t.debt_payment_day ?? null, debtId: t.debt_id ?? null,
        installmentCount: t.installment_count ?? 1, firstInstallmentDueOn: t.first_installment_due_on ?? null } : {}),
      authorId: t.created_by, authorName: authorNames.get(t.created_by) || t.creator_name,
      canEdit: t.created_by === req.user.id || (!personal && canManage(req)),
      category: c ? { id: c.id, name: c.name, emoji: c.emoji, color: c.color } : null,
      member: m ? { id: m.id, name: authorNames.get(m.account_id) || m.name, emoji: m.emoji, color: m.color, avatar: m.avatar || {} } : null,
      isAnt: personal ? isPersonalAnt(t)
        : t.type === 'gasto' && !!c?.is_ant,
      createdAt: t.created_at, updatedAt: t.updated_at,
    };
  });
}

async function exportReport(req, res) {
  const query = req.valid.query;
  const personal = query.visibility === 'personal';
  if (!personal) assertHouseholdScope(req, query);
  const cfg = personal ? await personalSettings(req) : settingsDto(await settingsRow(req));
  const { cutoffDay, currency, antLimit } = cfg;
  const name = personal ? `Informe personal · ${req.user.name}` : cfg.householdName;
  const report = await buildReport(query, { name, cutoffDay, currency, shared: !personal, personal }, async (filters) => {
    const rows = await readTransactions(req, { ...filters, visibility: personal ? 'personal' : 'shared' }, '*,export_cents:amount_cents::text');
    const ordered = sortTransactions(rows, filters.sort, filters.dir);
    const decorated = await decorateTransactions(req, ordered, toCents(antLimit));
    return decorated.map((item, index) => ({ ...item, cents: BigInt(ordered[index].export_cents) }));
  });
  return sendReport(res, report, query.format);
}

async function fallbackPageTransactions(req, cfg, filters, page, limit) {
  const rows = await readTransactions(req, filters);
  const totals = rows.reduce(
    (acc, row) => {
      acc[row.type] += row.amount_cents;
      return acc;
    },
    { gasto: 0, ingreso: 0 }
  );
  const ordered = sortTransactions(rows, filters.sort, filters.dir);
  const items = await decorateTransactions(req, ordered.slice((page - 1) * limit, page * limit), cfg.ant_limit_cents);
  return {
    items,
    total: rows.length,
    page,
    limit,
    pages: Math.max(1, Math.ceil(rows.length / limit)),
    totals: { income: fromCents(totals.ingreso), expense: fromCents(totals.gasto) },
  };
}

async function pageTransactions(req, filters = {}) {
  const cfg = filters.visibility === 'personal'
    ? { ant_limit_cents: toCents((await personalSettings(req)).antLimit) }
    : await settingsRow(req);
  const page = Number(filters.page) || 1;
  const limit = Number(filters.limit) || 20;
  // The RPC is scoped to shared movements. Personal reads are scoped to the viewer.
  if (filters.visibility === 'personal' || !req.householdId) {
    return fallbackPageTransactions(req, cfg, filters, page, limit);
  }
  const memberId = filters.memberId || null;
  const rpcResult = await req.supabase.rpc('get_transactions_page', {
    p_household_id: req.householdId,
    p_from: filters.from || null,
    p_to: filters.to || null,
    p_type: filters.type || null,
    p_category_id: filters.categoryId || null,
    p_member_id: memberId === 'none' ? null : memberId,
    p_unassigned: memberId === 'none',
    p_query: filters.q?.trim() || null,
    p_min_amount_cents: filters.minAmount === undefined ? null : toCents(filters.minAmount),
    p_max_amount_cents: filters.maxAmount === undefined ? null : toCents(filters.maxAmount),
    p_sort: filters.sort || 'date',
    p_desc: filters.dir !== 'asc',
    p_limit: limit,
    p_offset: (page - 1) * limit,
  });
  // Durante un despliegue escalonado el backend puede actualizarse antes que la
  // migración de la RPC. No bloqueamos toda la aplicación: conservamos el mismo
  // contrato y ejecutamos la implementación compatible hasta que se publique.
  if (isMissingTransactionPageRpc(rpcResult.error)) {
    return fallbackPageTransactions(req, cfg, filters, page, limit);
  }
  const result = check(rpcResult, 'No se pudieron cargar los movimientos.');
  const total = Number(result?.total) || 0;
  const items = await decorateTransactions(req, result?.items || [], cfg.ant_limit_cents);
  return {
    items,
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
    totals: { income: fromCents(result?.income_cents), expense: fromCents(result?.expense_cents) },
  };
}

async function oneTransaction(req, id) {
  const query = req.supabase.from('transactions').select('*').eq('id', id);
  const row = check(await (req.householdId
    ? query.or(`and(household_id.is.null,created_by.eq.${req.user.id}),household_id.eq.${req.householdId}`)
    : query.is('household_id', null).eq('created_by', req.user.id)).maybeSingle(), 'No se pudo cargar el movimiento.');
  if (!row) return null;
  const antLimit = row.household_id === null
    ? toCents((await personalSettings(req)).antLimit)
    : (await settingsRow(req)).ant_limit_cents;
  return (await decorateTransactions(req, [row], antLimit))[0];
}

async function validateReferences(req, body) {
  if (body.visibility === 'personal') return;
  if (!req.householdId) throw conflict('Primero crea un hogar o únete a uno desde Familia.');
  const cat = check(await req.supabase.from('categories').select('id').eq('household_id', req.householdId).eq('id', body.categoryId).maybeSingle());
  if (!cat) throw badRequest('La categoría elegida no existe.', { categoryId: 'La categoría elegida no existe.' });
  if (body.memberId) {
    const mem = check(await req.supabase.from('family_members').select('id').eq('household_id', req.householdId).eq('id', body.memberId).maybeSingle());
    if (!mem) throw badRequest('El miembro elegido no existe.', { memberId: 'El miembro elegido no existe.' });
  }
}

async function updateSupabaseTransaction(req, id, body, existing) {
  const personal = existing.visibility === 'personal';
  if (body.sourceType && body.sourceType !== existing.type) {
    throw conflict('El tipo del movimiento cambió. Abre el movimiento de nuevo.');
  }
  // Legacy shared rows have no creator_name. They still use migration 006
  // for type switches and the existing RLS-protected update for edits.
  const scoped = personal || existing.authorName != null;
  if (scoped || existing.type !== body.type) {
    const result = await req.supabase.rpc('update_transaction', {
      p_id: id,
      p_type: body.type,
      p_category_id: body.categoryId || null,
      p_family_member_id: body.memberId || null,
      p_amount_cents: toCents(body.amount),
      p_description: body.description,
      p_note: body.note || '',
      p_occurred_on: body.date,
      ...(scoped ? {
        p_household_id: personal ? null : req.householdId,
        p_source_type: existing.type,
        p_personal_category: personal ? body.personalCategory || null : null,
      } : {}),
      ...(personal && body.paymentMethod !== undefined ? {
        p_payment_method: body.paymentMethod,
        p_payment_entity: body.paymentEntity ?? null,
        p_set_payment_details: true,
        p_debt_payment_day: body.debtPaymentDay ?? null,
      } : {}),
    });
    if (scoped && result.error?.code === 'P0002') {
      throw conflict('El movimiento cambió o ya no está disponible. Recarga la lista.');
    }
    const debtError = debtConflict(result.error?.message);
    if (debtError) throw debtError;
    check(result, 'No se pudo actualizar el movimiento.');
    return;
  }

  const table = existing.type === 'ingreso' ? 'incomes' : 'expenses';
  const query = req.supabase.from(table).update({ category_id: body.categoryId || null, family_member_id: body.memberId || null,
    amount_cents: toCents(body.amount), description: body.description, note: body.note || '', occurred_on: body.date,
  }).eq('id', id).eq('household_id', req.householdId);
  const updated = check(await query.select('id').maybeSingle(), 'No se pudo actualizar el movimiento.');
  if (!updated) throw conflict('El movimiento cambió o ya no está disponible. Recarga la lista.');
}

function personalDebtStore(req) {
  const { supabase, user } = req;
  const debts = () => supabase.from('personal_debts');
  const ownedDebt = (id) => debts().select('*').eq('user_id', user.id).eq('id', id);
  const find = async (id) => {
    const debt = check(await ownedDebt(id).maybeSingle(), 'No se pudo cargar la deuda.');
    if (!debt) throw debtNotFound();
    return debt;
  };
  const readPages = async (query, message) => {
    const items = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const rows = check(await query().range(offset, offset + pageSize - 1), message);
      items.push(...rows);
      if (rows.length < pageSize) return items;
    }
  };
  const paymentRpc = async (name, args, message) => {
    const result = await supabase.rpc(name, args).single();
    if (result.error?.code === 'P0002') {
      throw result.error.message === 'DEBT_PAYMENT_NOT_FOUND' ? paymentNotFound() : debtNotFound();
    }
    const debtError = debtConflict(result.error?.message);
    if (debtError) throw debtError;
    return check(result, message);
  };

  return {
    list: () => readPages(() => debts().select('*').eq('user_id', user.id)
      .order('occurred_on', { ascending: false }).order('id', { ascending: false }), 'No se pudieron cargar las deudas.'),
    installments: (id) => readPages(() => {
      let query = supabase.from('personal_debt_installments').select('*').eq('user_id', user.id).order('due_on').order('installment_number');
      if (id !== undefined) query = query.eq('debt_id', id);
      return query;
    }, 'No se pudieron cargar las cuotas.'),
    entities: async () => check(await supabase.rpc('get_personal_payment_entities'), 'No se pudieron cargar las entidades.'),
    schedules: async () => {
      const result = await supabase.from('personal_payment_schedules').select('*').eq('user_id', user.id).order('entity_name');
      // The debts page remains usable while a rolling deployment awaits its
      // additive migration; saving a schedule still reports the exact action.
      if (paymentSchedulesUnavailable(result.error)) return [];
      return check(result, 'No se pudieron cargar las fechas de pago.');
    },
    saveSchedule: async (body) => requirePaymentSchedules(await supabase.from('personal_payment_schedules').upsert({
      user_id: user.id, entity_name: body.entityName, payment_method: body.paymentMethod,
      cutoff_day: body.cutoffDay ?? null, payment_day: body.paymentDay,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id,entity_key,payment_method' }).select('*').single(), 'No se pudieron guardar las fechas de pago.'),
    removeSchedule: async (name, method) => {
      const key = String(name).trim().toLocaleLowerCase('es');
      requirePaymentSchedules(await supabase.from('personal_payment_schedules').delete().eq('user_id', user.id).eq('entity_key', key).eq('payment_method', method), 'No se pudieron eliminar las fechas de esta entidad.');
    },
    create: (body) => paymentRpc('create_personal_manual_debt', {
      p_description: body.description, p_entity_name: body.entityName, p_payment_method: body.paymentMethod,
      p_amount_cents: toCents(body.amount), p_occurred_on: body.occurredOn, p_note: body.note,
      p_payment_day: body.paymentDay, p_schedule: body.newPaymentSchedule ?? null,
      p_plan: body.firstInstallmentDueOn ? installmentPlan(toCents(body.amount), body.installmentCount, body.firstInstallmentDueOn) : null,
    }, 'No se pudo crear la deuda.'),
    async savePurchase(body, existing) {
      const result = await supabase.rpc('save_personal_debt_purchase', {
        p_id: existing?.id ?? null, p_source_type: existing?.type ?? null, p_type: body.type,
        p_amount_cents: toCents(body.amount), p_description: body.description, p_note: body.note, p_occurred_on: body.date,
        p_personal_category: body.personalCategory || null, p_payment_method: body.paymentMethod ?? null,
        p_payment_entity: body.paymentEntity, p_set_payment_details: body.paymentMethod !== undefined,
        p_payment_day: body.debtPaymentDay === undefined ? existing?.debtPaymentDay ?? null : body.debtPaymentDay,
        p_schedule: body.newPaymentSchedule ?? null,
        p_plan: purchaseInstallmentPlan(body, existing, await this.schedules()),
      });
      if (result.error?.code === 'P0002') throw conflict('El movimiento cambió o ya no está disponible. Recarga la lista.');
      const debtError = debtConflict(result.error?.message);
      if (debtError) throw debtError;
      return check(result, 'No se pudo guardar la compra y su calendario.');
    },
    async updatePaymentDay(id, paymentDay) {
      const debt = await find(id);
      if (debt.payment_method !== 'credit' && debt.expense_id !== null) throw conflict('Esta fecha solo se puede definir para créditos o deudas manuales.');
      const updated = check(await debts().update({ payment_day: paymentDay }).eq('id', id).eq('user_id', user.id).select('*').maybeSingle(), 'No se pudo actualizar el día de pago.');
      if (!updated) throw debtNotFound();
      return updated;
    },
    async payments(id) {
      await find(id);
      return readPages(() => supabase.from('personal_debt_payments').select('*').eq('debt_id', id).eq('user_id', user.id)
        .order('paid_on', { ascending: false }).order('created_at', { ascending: false })
        .order('id', { ascending: false }), 'No se pudieron cargar los abonos.');
    },
    async installmentCalendar(id) {
      await find(id);
      return this.installments(id);
    },
    recordPayment: (id, body) => paymentRpc('record_personal_debt_payment', {
      p_debt_id: id, p_amount_cents: toCents(body.amount), p_paid_on: body.paidOn,
      p_payment_method: body.paymentMethod, p_note: body.note, p_full: body.full,
    }, 'No se pudo registrar el abono.'),
    recordCardPayment: async (body) => {
      const result = await supabase.rpc('record_personal_card_payment', {
        p_entity_name: body.entityName, p_amount_cents: toCents(body.amount), p_paid_on: body.paidOn,
        p_payment_method: body.paymentMethod, p_note: body.note, p_full: body.full,
      });
      const debtError = debtConflict(result.error?.message);
      if (debtError) throw debtError;
      return check(result, 'No se pudo registrar el abono de la tarjeta.').debts;
    },
    removePayment: (id, paymentId) => paymentRpc('delete_personal_debt_payment', {
      p_debt_id: id, p_payment_id: paymentId,
    }, 'No se pudo eliminar el abono.'),
    async remove(id) {
      const debt = await find(id);
      if (debt.expense_id !== null) throw debtConflict('DEBT_LINKED_EXPENSE');
      const removed = check(await debts().delete().eq('id', id).eq('user_id', user.id)
        .is('expense_id', null).select('id').maybeSingle(), 'No se pudo eliminar la deuda.');
      if (!removed) throw debtNotFound();
    },
  };
}

async function categoryRows(req, cfg, periodStart) {
  const [cats, budgets, members] = await Promise.all([
    req.supabase.from('categories').select('*').eq('household_id', req.householdId).order('sort_order'),
    budgetRowsForPeriod(req, periodStart),
    req.supabase.from('family_members').select('*').eq('household_id', req.householdId),
  ]);
  return {
    cats: check(cats),
    budgets: new Map(budgets.map((b) => [b.category_id, b.amount_cents])),
    members: check(members),
  };
}

async function summary(req, period) {
  const cfg = await settingsRow(req);
  const p = selectedPeriod(cfg, period.year, period.month);
  const [rows, data] = await Promise.all([
    readTransactions(req, { from: p.from, to: p.to, visibility: 'shared' }),
    categoryRows(req, cfg, p.from),
  ]);
  const spent = rows.filter((r) => r.type === 'gasto').reduce((s, r) => s + r.amount_cents, 0);
  const income = rows.filter((r) => r.type === 'ingreso').reduce((s, r) => s + r.amount_cents, 0);
  const catMap = new Map(
    data.cats.map((c) => [
      c.id,
      { id: c.id, name: c.name, emoji: c.emoji, color: c.color, isAnt: c.is_ant, budgetCents: data.budgets.get(c.id) || 0, spent: 0, income: 0, count: 0 },
    ])
  );
  const memMap = new Map(
    data.members.map((m) => [m.id, { id: m.id, name: m.name, role: m.role, emoji: m.emoji, color: m.color, avatar: m.avatar || {}, spent: 0, count: 0 }])
  );
  let unassignedCents = 0,
    unassignedCount = 0,
    antCents = 0,
    antCount = 0;
  for (const t of rows) {
    const c = catMap.get(t.category_id);
    if (c) {
      if (t.type === 'gasto') c.spent += t.amount_cents;
      else c.income += t.amount_cents;
      c.count++;
    }
    if (t.type === 'gasto') {
      const m = memMap.get(t.family_member_id);
      if (m) {
        m.spent += t.amount_cents;
        m.count++;
      } else if (!t.family_member_id) {
        unassignedCents += t.amount_cents;
        unassignedCount++;
      }
      if (c?.isAnt) {
        antCents += t.amount_cents;
        antCount++;
      }
    }
  }
  const categoryBudgetTotal = [...catMap.values()].reduce((s, c) => s + c.budgetCents, 0);
  const { monthlyBudgetCents, budgetTotalCents } = budgetTotals(cfg, categoryBudgetTotal);
  const byCategory = [...catMap.values()].map((c) => ({
    id: c.id,
    name: c.name,
    emoji: c.emoji,
    color: c.color,
    isAnt: c.isAnt,
    budget: fromCents(c.budgetCents),
    spent: fromCents(c.spent),
    income: fromCents(c.income),
    count: c.count,
  }));
  const byMember = [...memMap.values()].map((m) => ({ ...m, spent: fromCents(m.spent) }));
  const end = period.today && period.today >= p.from && period.today <= p.to ? period.today : p.to;
  const start = addDays(end, -13);
  const dailyMap = new Map();
  for (const t of rows) if (t.type === 'gasto' && t.date >= start && t.date <= end) dailyMap.set(t.date, (dailyMap.get(t.date) || 0) + t.amount_cents);
  const daily = Array.from({ length: 14 }, (_, i) => {
    const date = addDays(start, i);
    return { date, amount: fromCents(dailyMap.get(date) || 0) };
  });
  return {
    period: { from: p.from, to: p.to, year: p.year, month: p.month },
    budgetTotal: fromCents(budgetTotalCents),
    monthlyBudget: fromCents(monthlyBudgetCents),
    categoryBudgetTotal: fromCents(categoryBudgetTotal),
    spent: fromCents(spent),
    income: fromCents(income),
    balance: fromCents(income - spent),
    available: budgetTotalCents ? fromCents(budgetTotalCents - spent) : null,
    pct: budgetTotalCents ? Math.round((spent / budgetTotalCents) * 100) : null,
    txCount: rows.length,
    antTotal: fromCents(antCents),
    antCount,
    byCategory,
    byMember,
    unassigned: { spent: fromCents(unassignedCents), count: unassignedCount },
    daily,
  };
}

function recurringDto(row, period) {
  return {
    id: row.id, categoryId: row.category_id, memberId: row.family_member_id, description: row.description,
    amount: fromCents(row.amount_cents), dueDay: row.due_day, isActive: row.is_active,
    lastAppliedPeriod: row.last_applied_period || null,
    applied: row.recurring_expense_applications
      ? row.recurring_expense_applications.length > 0 : isRecurringAppliedForPeriod(row.last_applied_period, period.from),
  };
}

function dueDateForPeriod(period, dueDay) {
  const month = (dueDay < Number(period.from.slice(8)) ? period.to : period.from).slice(0, 7);
  return month + '-' + String(dueDay).padStart(2, '0');
}

async function recurringFor(req, period) {
  const rows = check(await req.supabase.from('recurring_expenses').select('*,recurring_expense_applications(period_month)')
    .eq('household_id', req.householdId).eq('recurring_expense_applications.period_month', period.from.slice(0, 7) + '-01')
    .order('is_active', { ascending: false }).order('due_day').order('description'), 'No se pudieron cargar los gastos fijos.');
  return rows.map((row) => recurringDto(row, period));
}

async function validateRecurringReferences(req, body) {
  await validateReferences(req, { visibility: 'shared', categoryId: body.categoryId, memberId: body.memberId });
}

async function householdSettlement(req, rows) {
  const [accountResult, cfg] = await Promise.all([
    req.supabase.rpc('get_household_contribution_accounts', { p_household_id: req.householdId }), settingsRow(req),
  ]);
  let activeAccounts;
  if (!accountResult.error) {
    activeAccounts = accountResult.data.map((row) => ({ ...row, active: true }));
  } else if (accountResult.error.code === 'PGRST202') {
    // Compatibility during a rolling migration; new installations use the
    // narrow RPC above so members never need broad profile read access.
    const accounts = check(await req.supabase.from('household_members').select('user_id,share_pct,profiles(full_name,avatar)')
      .eq('household_id', req.householdId).eq('is_active', true), 'No se pudieron cargar los aportes del hogar.');
    activeAccounts = accounts.map((row) => {
      const profile = Array.isArray(row.profiles) ? row.profiles[0] : row.profiles;
      return { userId: row.user_id, name: profile?.full_name || 'Cuenta del hogar', avatar: profile?.avatar || {}, sharePct: row.share_pct, active: true };
    });
  } else check(accountResult, 'No se pudieron cargar los aportes del hogar.');
  const result = calculateHouseholdSettlement(rows.filter((row) => row.type === 'gasto'), activeAccounts, cfg.contribution_mode || 'equal');
  return {
    mode: result.mode, totalExpenses: fromCents(result.totalExpensesCents), settleable: fromCents(result.settleableCents), unattributed: fromCents(result.unattributedCents),
    members: result.members.map((member) => ({ ...member, paid: fromCents(member.paidCents), expected: fromCents(member.expectedCents), net: fromCents(member.netCents) })),
    transfers: result.transfers.map((transfer) => ({ ...transfer, amount: fromCents(transfer.cents) })),
  };
}

function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const failRls = (res) => res.status(403).json({ error: { code: 'FORBIDDEN', message: 'No tienes permiso para realizar esta acción.' } });
function requireManager(req, res, next) {
  if (!canManage(req)) return failRls(res);
  return next();
}

async function manageHouseholdMember(req, { userId, role = null, isActive = null, remove = false }) {
  check(
    await req.supabase.rpc('manage_household_member', {
      p_household_id: req.householdId,
      p_user_id: userId,
      p_role: role,
      p_is_active: isActive,
      p_remove: remove,
    }),
    'No se pudo actualizar la membresía del hogar.'
  );
}

async function createCategory(req, body) {
  const cfg = await settingsRow(req);
  const p = currentPeriod(cfg.cutoff_day);
  const cat = check(
    await req.supabase
      .from('categories')
      .insert({ household_id: req.householdId, name: body.name, emoji: body.emoji, color: body.color, is_ant: !!body.isAnt })
      .select('*')
      .single(),
    'No se pudo crear la categoría.'
  );
  if (body.budget > 0)
    check(
      await req.supabase
        .from('budgets')
        .upsert(
          { household_id: req.householdId, category_id: cat.id, period_start: p.from, amount_cents: toCents(body.budget) },
          { onConflict: 'household_id,category_id,period_start' }
        )
    );
  return cat;
}

async function authMe(req) {
  const profile = check(await req.supabase.from('profiles').select('full_name,email,avatar').eq('id', req.user.id).maybeSingle());
  return { ...req.user, name: profile?.full_name || req.user.name, email: profile?.email || req.user.email, avatar: profile?.avatar || {} };
}

async function transactionAvailability(req) {
  const probe = req.supabase.from('transactions').select('id,personal_category', { count: 'exact' }).limit(1);
  const result = await (req.householdId ? probe.eq('household_id', req.householdId) : probe.is('household_id', null));
  if (!result.error) return { personalMovements: true, hasTransactions: Boolean(req.householdId && result.count > 0) };
  if (!req.householdId) return { personalMovements: false, hasTransactions: false };
  const shared = await req.supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('household_id', req.householdId);
  return { personalMovements: false, hasTransactions: !shared.error && shared.count > 0 };
}

async function bootstrap(req, res) {
  if (!req.householdId) {
    const [user, availability] = await Promise.all([authMe(req), transactionAvailability(req)]);
    return res.json({ user, settings: settingsDto(defaultSettings), categories: [], members: [],
      ...availability, demoEnabled: false, sharedHouseholds: true, householdId: null, householdRole: null });
  }
  const cfg = await settingsRow(req); const p = currentPeriod(cfg.cutoff_day);
  const [user, categories, members, availability] = await Promise.all([
    authMe(req), categoriesFor(req, p.from), membersFor(req), transactionAvailability(req),
  ]);
  res.json({ user, settings: settingsDto(cfg), categories, members, ...availability, demoEnabled: false,
    sharedHouseholds: true, householdId: req.householdId, householdRole: req.membershipRole });
}

function makeRouterHandlers(router, { createSessionClient = createSupabase } = {}) {
  registerHouseholdRoutes(router);
  router.use(['/settings', '/categories', '/members', '/reports/family', '/admin', '/data/wipe', '/household/contributions', '/household/recurring'], requireHousehold);
  router.get('/bootstrap', bootstrap);
  registerDebtRoutes(router, personalDebtStore, z.uuid());
  router.get('/personal-finance', async (req, res) => {
    res.json({ settings: await personalSettings(req, { requireStorage: true }) });
  });
  router.put('/personal-finance', validate('body', S.personalFinance), async (req, res) => {
    const { monthlyBudget, antLimit, categoryBudgets } = req.valid.body;
    const result = await req.supabase.from('personal_finance_settings').upsert({
      user_id: req.user.id, monthly_budget_cents: toCents(monthlyBudget), ant_limit_cents: toCents(antLimit),
      category_budgets: categoryBudgets.filter(({ budget }) => budget > 0).map(({ name, budget }) => ({ name, cents: toCents(budget) })),
    }, { onConflict: 'user_id' }).select(personalSettingsColumns).single();
    if (personalSettingsMissing(result.error)) throw personalSettingsUnavailable();
    const saved = check(result, 'No se pudo guardar tu presupuesto personal.');
    if (!saved) throw new AppError(502, 'PERSONAL_FINANCE_WRITE', 'No se pudo confirmar el guardado de tu presupuesto personal.');
    res.json({ settings: personalSettingsDto(saved) });
  });
  router.get('/auth/me', async (req, res) => res.json({ user: await authMe(req) }));
  router.patch('/auth/me/avatar', validate('body', S.avatar), async (req, res) => {
    const updated = check(
      await req.supabase.from('profiles').update({ avatar: req.valid.body }).eq('id', req.user.id).select('avatar').single(),
      'No se pudo guardar tu avatar.'
    );
    res.json({ user: { ...(await authMe(req)), avatar: updated.avatar } });
  });
  router.get('/settings', async (req, res) => res.json({ settings: settingsDto(await settingsRow(req)) }));
  router.put('/settings', requireManager, validate('body', S.settings), async (req, res) => {
    const s = req.valid.body;
    const changes = { name: s.householdName, currency: s.currency, cutoff_day: s.cutoffDay, alert_pct: s.alertPct, ant_limit_cents: toCents(s.antLimit) };
    if (s.monthlyBudget !== undefined) changes.monthly_budget_cents = toCents(s.monthlyBudget);
    let updated = await req.supabase.from('households').update(changes).eq('id', req.householdId).select('*').single();
    if (isMissingMonthlyBudgetColumn(updated.error)) {
      if (s.monthlyBudget > 0) {
        throw new AppError(503, 'DATABASE_MIGRATION_REQUIRED', 'El presupuesto mensual global requiere aplicar la migración pendiente de la base de datos.');
      }
      // Clientes actuales envían 0 incluso si el proyecto aún no tiene la
      // columna aditiva. Permitimos guardar el resto de configuración sin
      // ocultar el requisito para presupuestos globales distintos de cero.
      delete changes.monthly_budget_cents;
      updated = await req.supabase.from('households').update(changes).eq('id', req.householdId).select('*').single();
    }
    const saved = check(updated, 'No se pudo actualizar la configuración.');
    await recordAudit(req, 'settings.update', 'household', req.householdId);
    res.json({ settings: settingsDto(saved) });
  });

  router.get('/categories', async (req, res) => {
    const cfg = await settingsRow(req);
    const p = selectedPeriod(cfg, req.query.year, req.query.month);
    res.json({ categories: await categoriesFor(req, p.from) });
  });
  router.post('/categories', requireManager, validate('body', S.category), async (req, res) => {
    const cat = await createCategory(req, req.valid.body);
    const cfg = await settingsRow(req);
    const p = currentPeriod(cfg.cutoff_day);
    res.status(201).json({ category: (await categoriesFor(req, p.from)).find((c) => c.id === cat.id) });
  });
  router.put('/categories/budgets', requireManager, validate('body', S.categoryBudgets), async (req, res) => {
    const cfg = await settingsRow(req);
    const p = selectedPeriod(cfg, req.valid.body.year, req.valid.body.month);
    const rows = req.valid.body.budgets.map((b) => ({
      household_id: req.householdId,
      category_id: b.id,
      period_start: p.from,
      amount_cents: toCents(b.budget),
    }));
    check(await req.supabase.from('budgets').upsert(rows, { onConflict: 'household_id,category_id,period_start' }), 'No se pudieron guardar los presupuestos.');
    res.json({ categories: await categoriesFor(req, p.from) });
  });
  router.put('/categories/:id', requireManager, validate('body', S.category), async (req, res) => {
    const { id } = req.params;
    const b = req.valid.body;
    const updated = check(
      await req.supabase
        .from('categories')
        .update({ name: b.name, emoji: b.emoji, color: b.color, is_ant: !!b.isAnt })
        .eq('household_id', req.householdId)
        .eq('id', id)
        .select('id')
        .maybeSingle(),
      'No se pudo actualizar la categoría.'
    );
    if (!updated) throw notFound('Categoría no encontrada.');
    const cfg = await settingsRow(req);
    const p = currentPeriod(cfg.cutoff_day);
    if (b.budget !== undefined)
      check(
        await req.supabase
          .from('budgets')
          .upsert(
            { household_id: req.householdId, category_id: id, period_start: p.from, amount_cents: toCents(b.budget) },
            { onConflict: 'household_id,category_id,period_start' }
          )
      );
    res.json({ category: (await categoriesFor(req, p.from)).find((c) => c.id === id) });
  });
  router.delete('/categories/:id', requireManager, async (req, res) => {
    const id = req.params.id;
    const used = rowCount(
      await req.supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('household_id', req.householdId).eq('category_id', id)
    );
    const categoryCount = rowCount(await req.supabase.from('categories').select('id', { count: 'exact', head: true }).eq('household_id', req.householdId));
    if (categoryCount <= 1) throw conflict('Debes conservar al menos una categoría.');
    if (used) {
      const target = req.query.reassignTo;
      if (!target || target === id)
        throw new AppError(409, 'CATEGORY_IN_USE', `Esta categoría tiene ${used} movimiento(s). Elige otra categoría a la cual moverlos.`);
      const found = check(await req.supabase.from('categories').select('id').eq('household_id', req.householdId).eq('id', target).maybeSingle());
      if (!found) throw badRequest('La categoría de destino no existe.');
      for (const table of ['incomes', 'expenses'])
        check(await req.supabase.from(table).update({ category_id: target }).eq('household_id', req.householdId).eq('category_id', id));
    }
    check(await req.supabase.from('categories').delete().eq('household_id', req.householdId).eq('id', id));
    res.json({ ok: true, moved: used });
  });

  router.put('/household/contributions', requireManager, validate('body', S.contributionRules), async (req, res) => {
    const { mode, shares } = req.valid.body;
    check(await req.supabase.rpc('set_household_contribution_rules', {
      p_household_id: req.householdId, p_mode: mode,
      p_shares: shares.map(({ userId, sharePct }) => ({ user_id: userId, share_pct: sharePct ?? null })),
    }), 'No se pudo guardar el reparto de aportes.');
    await recordAudit(req, 'household.contributions.update', 'household', req.householdId);
    res.json({ ok: true });
  });

  router.get('/household/recurring', validate('query', S.recurringPeriod), async (req, res) => {
    const cfg = await settingsRow(req);
    const period = selectedPeriod(cfg, req.valid.query.year, req.valid.query.month);
    res.json({ period, recurring: await recurringFor(req, period) });
  });
  router.post('/household/recurring', requireManager, validate('body', S.recurringExpense), async (req, res) => {
    const body = req.valid.body;
    await validateRecurringReferences(req, body);
    const row = check(await req.supabase.from('recurring_expenses').insert({
      household_id: req.householdId, category_id: body.categoryId, family_member_id: body.memberId,
      description: body.description, amount_cents: toCents(body.amount), due_day: body.dueDay, is_active: body.isActive,
    }).select('*').single(), 'No se pudo crear el gasto fijo.');
    const period = currentPeriod((await settingsRow(req)).cutoff_day);
    await recordAudit(req, 'recurring.create', 'recurring_expense', row.id);
    res.status(201).json({ recurring: recurringDto(row, period) });
  });
  router.put('/household/recurring/:id', requireManager, validate('params', z.object({ id: z.uuid() })), validate('body', S.recurringExpense), async (req, res) => {
    const body = req.valid.body;
    await validateRecurringReferences(req, body);
    const row = check(await req.supabase.from('recurring_expenses').update({
      category_id: body.categoryId, family_member_id: body.memberId, description: body.description,
      amount_cents: toCents(body.amount), due_day: body.dueDay, is_active: body.isActive, updated_at: new Date().toISOString(),
    }).eq('household_id', req.householdId).eq('id', req.valid.params.id).select('*').maybeSingle(), 'No se pudo actualizar el gasto fijo.');
    if (!row) throw notFound('Gasto fijo no encontrado.');
    const period = currentPeriod((await settingsRow(req)).cutoff_day);
    await recordAudit(req, 'recurring.update', 'recurring_expense', row.id);
    res.json({ recurring: recurringDto(row, period) });
  });
  router.delete('/household/recurring/:id', requireManager, validate('params', z.object({ id: z.uuid() })), async (req, res) => {
    const rows = check(await req.supabase.from('recurring_expenses').delete().eq('household_id', req.householdId)
      .eq('id', req.valid.params.id).select('id'), 'No se pudo eliminar el gasto fijo.');
    if (!rows.length) throw notFound('Gasto fijo no encontrado.');
    await recordAudit(req, 'recurring.delete', 'recurring_expense', req.valid.params.id);
    res.json({ ok: true });
  });
  router.post('/household/recurring/:id/apply', requireManager, validate('params', z.object({ id: z.uuid() })), validate('body', S.recurringPeriod), async (req, res) => {
    const cfg = await settingsRow(req);
    const period = selectedPeriod(cfg, req.valid.body.year, req.valid.body.month);
    const item = check(await req.supabase.from('recurring_expenses').select('due_day').eq('household_id', req.householdId)
      .eq('id', req.valid.params.id).maybeSingle(), 'No se pudo cargar el gasto fijo.');
    if (!item) throw notFound('Gasto fijo no encontrado.');
    const applied = check(await req.supabase.rpc('apply_recurring_expense', {
      p_household_id: req.householdId, p_recurring_id: req.valid.params.id, p_period_start: period.from,
      p_occurred_on: dueDateForPeriod(period, item.due_day),
    }), 'No se pudo registrar el gasto fijo.');
    res.json({ applied: !!applied?.applied, period });
  });

  router.get('/members', validate('query', householdTarget.partial()), async (req, res) => {
    assertHouseholdScope(req, req.valid.query);
    res.json({ members: await membersFor(req) });
  });
  router.put('/members/:id/account', validate('params', z.object({ id: z.uuid() })),
    validate('body', householdTarget.extend({ accountId: z.uuid() })), requireCurrentHousehold, async (req, res) => {
      const result = await req.supabase.rpc('link_household_assignment_member', {
        p_household_id: req.householdId, p_profile_id: req.valid.params.id, p_account_id: req.valid.body.accountId,
      });
      switch (result.error?.code) {
        case 'PGRST202': throw new AppError(503, 'DATABASE_MIGRATION_REQUIRED', 'Vincular integrantes requiere la migración de asignaciones del hogar.');
        case 'P0002': throw notFound('La cuenta activa o el perfil ya no pertenece a este hogar.');
        case '23505': throw conflict('La cuenta o el perfil ya tiene un vínculo confirmado.');
      }
      res.json({ memberId: check(result, 'No se pudo vincular la cuenta con el perfil.') });
    });
  router.post('/members', validate('body', S.member), async (req, res) => {
    const b = req.valid.body;
    const m = check(
      await req.supabase
        .from('family_members')
        .insert({ household_id: req.householdId, name: b.name, role: b.role, emoji: b.emoji, color: b.color })
        .select('*')
        .single()
    );
    res.status(201).json({ member: { id: m.id, name: m.name, role: m.role, emoji: m.emoji, color: m.color, avatar: m.avatar || {} } });
  });
  router.put('/members/:id', validate('body', S.member), async (req, res) => {
    const b = req.valid.body;
    const m = check(
      await req.supabase
        .from('family_members')
        .update({ name: b.name, role: b.role, emoji: b.emoji, color: b.color })
        .eq('household_id', req.householdId)
        .eq('id', req.params.id)
        .select('*')
        .maybeSingle()
    );
    if (!m) throw notFound('Miembro no encontrado.');
    res.json({ member: { id: m.id, name: m.name, role: m.role, emoji: m.emoji, color: m.color, avatar: m.avatar || {} } });
  });
  router.patch('/members/:id/avatar', validate('body', S.avatar), async (req, res) => {
    const member = check(
      await req.supabase
        .from('family_members')
        .select('id,account_id')
        .eq('household_id', req.householdId)
        .eq('id', req.params.id)
        .maybeSingle(),
      'No se pudo cargar el integrante.'
    );
    if (!member) throw notFound('Miembro no encontrado.');
    if (member.account_id) {
      if (member.account_id !== req.user.id) {
        throw forbidden('El avatar de una cuenta vinculada solo puede cambiarlo esa persona desde Mi perfil.');
      }
      const updated = check(
        await req.supabase.from('profiles').update({ avatar: req.valid.body }).eq('id', req.user.id).select('avatar').single(),
        'No se pudo guardar tu avatar.'
      );
      return res.json({ member: { id: member.id, avatar: updated.avatar } });
    }
    const m = check(
      await req.supabase
        .from('family_members')
        .update({ avatar: req.valid.body })
        .eq('household_id', req.householdId)
        .eq('id', req.params.id)
        .select('*')
        .maybeSingle(),
      'No se pudo guardar el avatar.'
    );
    if (!m) throw notFound('Miembro no encontrado.');
    res.json({ member: { id: m.id, name: m.name, role: m.role, emoji: m.emoji, color: m.color, avatar: m.avatar || {} } });
  });
  router.delete('/members/:id', async (req, res) => {
    const kept = rowCount(
      await req.supabase
        .from('transactions')
        .select('id', { count: 'exact', head: true })
        .eq('household_id', req.householdId)
        .eq('family_member_id', req.params.id)
    );
    const removed = check(await req.supabase.from('family_members').delete().eq('household_id', req.householdId).eq('id', req.params.id).select('id'));
    if (!removed.length) throw notFound('Miembro no encontrado.');
    res.json({ ok: true, keptTransactions: kept });
  });

  router.get('/transactions', validate('query', S.financialTxQuery), async (req, res) => {
    const q = req.valid.query;
    if (q.visibility === 'shared' || q.householdId) assertHouseholdScope(req, q);
    res.json(await pageTransactions(req, q));
  });
  router.get('/transactions/export.csv', validate('query', S.financialTxQuery), async (req, res) => {
    const personal = req.valid.query.visibility === 'personal';
    if (req.valid.query.visibility === 'shared' || req.valid.query.householdId) assertHouseholdScope(req, req.valid.query);
    const antLimit = personal ? toCents((await personalSettings(req)).antLimit) : (await settingsRow(req)).ant_limit_cents;
    const rows = await readTransactions(req, req.valid.query);
    const decorated = await decorateTransactions(req, rows, antLimit);
    const header = ['Fecha', 'Tipo', 'Descripción', 'Categoría', 'Miembro', 'Monto', 'Nota', 'Registrado por', 'Visibilidad'];
    const lines = decorated.map((t) => [t.date, t.type, t.description, t.category?.name, t.member?.name,
      t.amount.toFixed(2), t.note, t.authorName, t.visibility === 'personal' ? 'Personal' : 'Hogar'].map(csvCell).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="finpro-movimientos.csv"');
    res.send('\uFEFF' + [header.join(','), ...lines].join('\r\n'));
  });
  router.get('/transactions/personal-categories', async (req, res) => {
    const categories = new Set();
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
      const result = await ownPrivateTransactions(req, 'personal_category').not('personal_category', 'is', null)
        .order('id').range(offset, offset + pageSize - 1);
      const rows = check(result, 'No se pudieron cargar las categorías personales.');
      for (const row of rows) {
        if (row.personal_category) categories.add(row.personal_category);
      }
      if (rows.length < pageSize) break;
    }
    res.json({ categories: [...categories].sort((a, b) => a.localeCompare(b, 'es')) });
  });
  router.get('/transactions/:id', async (req, res) => {
    const t = await oneTransaction(req, req.params.id);
    if (!t) throw notFound('Movimiento no encontrado.');
    res.json({ transaction: t });
  });
  router.post('/transactions', validate('body', S.supabaseTransaction), async (req, res) => {
    const b = req.valid.body;
    await validateReferences(req, b);
    const personal = b.visibility === 'personal';
    if (personal && ['credit', 'credit_card'].includes(b.paymentMethod)) {
      const id = await personalDebtStore(req).savePurchase(b);
      return res.status(201).json({ transaction: await oneTransaction(req, id) });
    }
    let memberId = b.memberId;
    // Omitted means the account default; null is an explicit "Sin asignar".
    if (!personal && memberId === undefined) {
      const members = await membersFor(req, { requireAccountProfiles: true });
      const ownProfile = members.find((member) => member.accountId === req.user.id && member.assignable);
      if (!ownProfile) throw conflict('No se encontró tu perfil activo en este hogar. Vuelve a abrir el formulario.');
      memberId = ownProfile.id;
    }
    const table = b.type === 'ingreso' ? 'incomes' : 'expenses';
    const row = check(await req.supabase.from(table).insert({ household_id: personal ? null : req.householdId, category_id: b.categoryId || null,
      family_member_id: memberId ?? null, ...(personal ? { personal_category: b.personalCategory || null } : {}),
      ...(personal && b.paymentMethod !== undefined ? { payment_method: b.paymentMethod, payment_entity: b.paymentEntity } : {}),
      created_by: req.user.id, amount_cents: toCents(b.amount), description: b.description, note: b.note || '', occurred_on: b.date }).select('id').single(), 'No se pudo crear el movimiento.');
    res.status(201).json({ transaction: await oneTransaction(req, row.id) });
  });
  router.put('/transactions/:id', validate('body', S.supabaseTransaction), async (req, res) => {
    const b = req.valid.body;
    const existing = await oneTransaction(req, req.params.id); if (!existing) throw notFound('Movimiento no encontrado.');
    if (!existing.canEdit) throw forbidden('Solo puedes editar tus movimientos del hogar.');
    if ((b.visibility || 'shared') !== existing.visibility) throw badRequest('La visibilidad se elige al registrar el movimiento.');
    await validateReferences(req, b);
    if (b.sourceType && b.sourceType !== existing.type) throw conflict('El tipo del movimiento cambió. Abre el movimiento de nuevo.');
    if (existing.visibility === 'personal' && (existing.debtId || ['credit', 'credit_card'].includes(b.paymentMethod))) {
      await personalDebtStore(req).savePurchase(b, existing);
    } else {
      await updateSupabaseTransaction(req, req.params.id, b, existing);
    }
    res.json({ transaction: await oneTransaction(req, req.params.id) });
  });
  router.delete('/transactions/:id', async (req, res) => {
    const t = await oneTransaction(req, req.params.id); if (!t) throw notFound('Movimiento no encontrado.');
    if (!t.canEdit) throw forbidden('Solo puedes eliminar tus movimientos del hogar.');
    const table = t.type === 'ingreso' ? 'incomes' : 'expenses';
    const query = req.supabase.from(table).delete().eq('id', req.params.id);
    const removed = check(await (t.visibility === 'personal' ? query.is('household_id', null)
      : query.eq('household_id', req.householdId)).select('id'));
    if (!removed.length) throw notFound('Movimiento no encontrado.');
    if (t.visibility === 'shared') await recordAudit(req, 'transaction.delete', 'transaction', req.params.id);
    res.json({ ok: true });
  });

  router.get('/reports/summary', validate('query', S.financialPeriodQuery), async (req, res) => {
    const q = req.valid.query;
    if (q.visibility === 'personal') {
      const period = getPeriod(q.year, q.month, personalDefaults.cutoffDay);
      const [rows, settings] = await Promise.all([
        readTransactions(req, { from: period.from, to: period.to, visibility: 'personal' }, 'type,date,amount_cents,personal_category'),
        personalSettings(req),
      ]);
      return res.json(personalSummary(period, q.today || todayStr(), rows, settings));
    }
    assertHouseholdScope(req, q);
    res.json(await summary(req, q));
  });
  router.get('/reports/export', validate('query', S.reportExportQuery), exportReport);
  router.get('/reports/family', validate('query', S.periodQuery.extend(householdTarget.partial().shape)), async (req, res) => {
    assertHouseholdScope(req, req.valid.query);
    const { year, month } = req.valid.query;
    const period = selectedPeriod(await settingsRow(req), year, month);
    const rows = await readTransactions(req, { from: period.from, to: period.to, visibility: 'shared' },
      'id,type,amount_cents,description,note,date,category_id,family_member_id,created_by,creator_name');
    const settlement = await householdSettlement(req, rows);
    const authorNames = await currentAuthorNames(req, rows);
    res.json({ period, settlement, movements: rows.map((row) => ({
      id: row.id, type: row.type, cents: row.amount_cents, description: row.description, note: row.note || '', date: row.date,
      categoryId: row.category_id, memberId: row.family_member_id, authorId: row.created_by, authorName: authorNames.get(row.created_by) || row.creator_name,
      canEdit: row.created_by === req.user.id || canManage(req),
      canDelete: row.type === 'gasto' && (row.created_by === req.user.id || canManage(req)),
    })) });
  });
  router.get('/reports/monthly', validate('query', S.financialPeriodQuery), async (req, res) => {
    const q = req.valid.query;
    const personal = q.visibility === 'personal';
    if (!personal) assertHouseholdScope(req, q);
    const cutoff = personal ? personalDefaults.cutoffDay : (await settingsRow(req)).cutoff_day;
    const periods = Array.from({ length: q.months }, (_, i) => ({
      ...shiftPeriod(q.year, q.month, i + 1 - q.months, cutoff), spent: 0, income: 0,
    }));
    const rows = await readTransactions(req, { from: periods[0].from, to: periods.at(-1).to, visibility: q.visibility }, 'date,type,amount_cents');
    for (const row of rows) {
      const period = periods.find(({ from, to }) => from <= row.date && row.date <= to);
      if (period) period[row.type === 'ingreso' ? 'income' : 'spent'] += Number(row.amount_cents);
    }
    res.json({ months: periods.map((p) => ({ ...p, spent: fromCents(p.spent), income: fromCents(p.income) })) });
  });

  router.get('/data/export.json', validate('query', S.financialScope), async (req, res) => {
    const { visibility = 'personal' } = req.valid.query;
    const personal = visibility === 'personal';
    if (!personal) assertHouseholdScope(req, req.valid.query);
    const cfg = personal ? await personalSettings(req) : settingsDto(await settingsRow(req));
    const [categories, members, rows, user] = await Promise.all([
      personal ? [] : categoriesFor(req, currentPeriod(cfg.cutoffDay).from), personal ? [] : membersFor(req),
      readTransactions(req, { visibility, includeDebt: true }), authMe(req),
    ]);
    const decorated = await decorateTransactions(req, rows, toCents(cfg.antLimit));
    res.attachment(personal ? 'finpro-datos-personales.json' : 'finpro-datos-hogar.json');
    res.json({ exportedAt: new Date().toISOString(), user: { name: user.name, email: user.email, avatar: user.avatar }, settings: cfg,
      ...(personal ? {} : { categories, members }), visibility,
      transactions: decorated.map((t) => ({ id: t.id, type: t.type, amount: t.amount, description: t.description, note: t.note,
        date: t.date, category: t.category?.name, member: t.member?.name || null, visibility: t.visibility, authorName: t.authorName })) });
  });
  router.post('/data/wipe', validate('body', wipeBody), requireCurrentHousehold, async (req, res) => {
    if (!['owner', 'admin'].includes(req.membershipRole)) throw forbidden('Solo el titular o un administrador puede borrar los datos del hogar.');
    const { householdId, password } = req.valid.body;
    const confirmed = await authRequest('/token?grant_type=password', { body: { email: req.user.email, password } })
      .catch((error) => {
        if (error.status === 401) throw badRequest('La contraseña actual es incorrecta.');
        throw error;
      });
    const { access_token: accessToken } = confirmed;
    if (confirmed.user?.id !== req.user.id || typeof accessToken !== 'string') {
      throw forbidden('No se pudo confirmar la cuenta actual.');
    }
    try {
      let claims;
      try { claims = JSON.parse(Buffer.from(accessToken.split('.')[1] || '', 'base64url').toString('utf8')); }
      catch { throw forbidden('No se pudo verificar la sesión de confirmación.'); }
      const proof = reauthClaims.safeParse(claims);
      if (!proof.success) throw forbidden('No se pudo verificar la sesión de confirmación.');
      // Use the just-issued token, never the existing session cookie. PostgREST
      // verifies its signature and SQL checks freshness and single use.
      const result = await createSessionClient(accessToken).rpc('wipe_own_household', {
        p_household_id: householdId, p_reauth_session_id: proof.data.session_id,
      });
      if (result.error?.code === 'PGRST202') {
        throw new AppError(503, 'HOUSEHOLD_SCHEMA_UNAVAILABLE', 'El restablecimiento requiere la migración de hogares actualizada.');
      }
      check(result, 'No se pudo restablecer el hogar.');
      await recordAudit(req, 'data.wipe', 'household', householdId);
    } finally {
      // Revoke only the temporary confirmation session, preserving the browser session.
      await authRequest('/logout?scope=local', { accessToken, signal: AbortSignal.timeout(3000) }).catch(() => {});
    }
    res.json({ ok: true });
  });
  router.post('/data/demo', (_req, _res) => {
    throw new AppError(410, 'DEMO_DISABLED', 'Los datos de ejemplo están desactivados; registra movimientos reales.');
  });

  router.get('/admin/stats', async (req, res) => {
    if (!['owner', 'admin'].includes(req.membershipRole)) return failRls(res);
    const lastWeek = new Date(Date.now() - 7 * 86400000).toISOString();
    const [m, t, a, active, recent] = await Promise.all([
      req.supabase.from('household_members').select('user_id', { count: 'exact', head: true }).eq('household_id', req.householdId),
      req.supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('household_id', req.householdId),
      req.supabase.from('household_members').select('user_id', { count: 'exact', head: true }).eq('household_id', req.householdId)
        .eq('is_active', true).in('role', ['owner', 'admin']),
      req.supabase.from('household_members').select('user_id', { count: 'exact', head: true }).eq('household_id', req.householdId).eq('is_active', true),
      req.supabase.from('household_members').select('user_id', { count: 'exact', head: true }).eq('household_id', req.householdId).gte('joined_at', lastWeek),
    ]);
    res.json({ stats: { users: rowCount(m), activeUsers: rowCount(active), admins: rowCount(a), transactions: rowCount(t), newLast7Days: rowCount(recent) } });
  });
  router.get('/admin/users', validate('query', S.admin.listUsers), async (req, res) => {
    if (!['owner', 'admin'].includes(req.membershipRole)) return failRls(res);
    const q = req.valid.query;
    const base = check(
      await req.supabase
        .from('household_members')
        .select('household_id,user_id,role,is_active,joined_at,profiles(id,full_name,email,avatar)', { count: 'exact' })
        .eq('household_id', req.householdId)
        .order('joined_at', { ascending: false }),
      'No se pudo cargar el hogar.'
    );
    const filtered = base.filter(
      (m) =>
        (!q.q || `${m.profiles?.full_name} ${m.profiles?.email}`.toLowerCase().includes(q.q.toLowerCase())) &&
        (!q.role || (q.role === 'admin' ? ['owner', 'admin'].includes(m.role) : m.role === 'member')) &&
        (!q.status || (q.status === 'active' ? m.is_active : !m.is_active))
    );
    const pageItems = filtered.slice((q.page - 1) * q.limit, q.page * q.limit);
    const mem = pageItems.length ? await req.supabase.from('family_members').select('id', { count: 'exact', head: true }).eq('household_id', req.householdId) : { count: 0 };
    const items = await Promise.all(pageItems.map(async (m) => {
      const tx = await req.supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('household_id', req.householdId).eq('created_by', m.user_id);
      return { id: m.user_id, name: m.profiles?.full_name || '', email: m.profiles?.email || '', avatar: m.profiles?.avatar || {}, role: m.role === 'member' ? 'user' : 'admin', isOwner: m.role === 'owner', isActive: m.is_active, createdAt: m.joined_at, txCount: tx.count || 0, memberCount: mem.count || 0 };
    }));
    res.json({
      items,
      total: filtered.length,
      page: q.page,
      limit: q.limit,
      pages: Math.max(1, Math.ceil(filtered.length / q.limit)),
      canManageAdmins: req.membershipRole === 'owner',
    });
  });
  router.patch('/admin/users/:id', validate('body', manageMemberBody), requireCurrentHousehold, async (req, res) => {
    if (!['owner', 'admin'].includes(req.membershipRole)) return failRls(res);
    const targetId = req.params.id;
    const { role, isActive } = req.valid.body;
    if (targetId === req.user.id && (isActive === false || role === 'user')) throw conflict('No puedes desactivar tu propia cuenta ni quitarte permisos.');
    const target = check(await req.supabase.from('household_members').select('*').eq('household_id', req.householdId).eq('user_id', targetId).maybeSingle());
    if (!target) throw notFound('Usuario no encontrado en este hogar.');
    await manageHouseholdMember(req, {
      userId: targetId,
      role: role ? (role === 'admin' ? 'admin' : 'member') : null,
      isActive: isActive ?? null,
    });
    const updated = check(await req.supabase.from('household_members').select('*').eq('household_id', req.householdId).eq('user_id', targetId).single());
    await recordAudit(req, role ? 'admin.user.role.update' : 'admin.user.status.update', 'user', targetId);
    res.json({ user: { id: targetId, role: updated.role === 'member' ? 'user' : 'admin', isActive: updated.is_active } });
  });
  router.delete('/admin/users/:id', validate('body', householdTarget), requireCurrentHousehold, async (req, res) => {
    if (!['owner', 'admin'].includes(req.membershipRole)) return failRls(res);
    if (req.params.id === req.user.id) throw conflict('No puedes quitarte del hogar desde este panel.');
    const target = check(
      await req.supabase.from('household_members').select('user_id').eq('household_id', req.householdId).eq('user_id', req.params.id).maybeSingle()
    );
    if (!target) throw notFound('Usuario no encontrado en este hogar.');
    await manageHouseholdMember(req, { userId: req.params.id, remove: true });
    await recordAudit(req, 'admin.member.remove', 'user', req.params.id);
    res.json({ ok: true });
  });
  router.post('/admin/users/:id/send-reset', validate('body', householdTarget), requireCurrentHousehold, async (req, res) => {
    if (!['owner', 'admin'].includes(req.membershipRole)) return failRls(res);
    const profile = check(await req.supabase.from('profiles').select('email').eq('id', req.params.id).maybeSingle());
    if (!profile?.email) throw notFound('No se encontró el correo de ese usuario.');
    await authRequest(`/recover?redirect_to=${encodeURIComponent(`${require('../config').appUrl}/auth-callback.html?type=recovery`)}`, {
      body: { email: profile.email },
    });
    res.json({ ok: true, message: `Se envió el enlace de recuperación a ${profile.email}.` });
  });
}

module.exports = { makeRouterHandlers, updateSupabaseTransaction, manageHouseholdMember, settingsDto, budgetTotals, categoriesFor, pageTransactions, recordAudit };
