'use strict';
const config = require('../config');
const { createSupabase } = require('./client');
const { AppError, unauthorized } = require('../utils/errors');

const ACCESS_COOKIE = 'finpro_sb_at';
const REFRESH_COOKIE = 'finpro_sb_rt';
const baseCookie = { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' };

function setSessionCookies(res, session) {
  res.cookie(ACCESS_COOKIE, session.access_token, { ...baseCookie, maxAge: Math.max(60, session.expires_in || 3600) * 1000 });
  res.cookie(REFRESH_COOKIE, session.refresh_token, { ...baseCookie, maxAge: config.sessionTtlDays * 86400000 });
}

function clearSessionCookies(res) {
  res.clearCookie(ACCESS_COOKIE, baseCookie);
  res.clearCookie(REFRESH_COOKIE, baseCookie);
}

function onboardingError(error) {
  // Do not expose provider internals (nor user data) through the login flow.
  // A missing RPC is a deployment mismatch, while every other database failure
  // is retryable from the user's perspective.
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    return new AppError(
      503,
      'DATABASE_MIGRATION_REQUIRED',
      'Tu cuenta está autenticada, pero la inicialización segura del hogar aún no está disponible. Inténtalo de nuevo en unos minutos.'
    );
  }
  return new AppError(503, 'ONBOARDING_UNAVAILABLE', 'No pudimos preparar los datos iniciales de tu hogar. Inténtalo de nuevo en unos minutos.');
}

async function activeMembership(db, userId) {
  const membership = await db.from('household_members').select('household_id,role').eq('user_id', userId).eq('is_active', true).maybeSingle();
  if (membership.error) throw onboardingError(membership.error);
  return membership.data;
}

async function provisionMissingHousehold(db, userId) {
  let result = await db.rpc('provision_current_household', { p_preserve_household_state: true });
  if (result.error?.code === 'PGRST202') result = await db.rpc('provision_current_household');
  if (result.error) throw onboardingError(result.error);
  if (result.data?.status === 'inactive') {
    throw new AppError(403, 'HOUSEHOLD_ACCESS_INACTIVE', 'Tu acceso al hogar está desactivado. Contacta a la persona administradora del hogar.');
  }

  const membership = await activeMembership(db, userId);
  if (!membership && result.data?.status !== 'without_household') {
    throw new AppError(503, 'ONBOARDING_UNAVAILABLE', 'No pudimos confirmar la inicialización de tu hogar. Inténtalo de nuevo en unos minutos.');
  }
  return membership;
}

function authUnavailable(error) {
  const status = error?.status;
  return Boolean(error) && (error.name === 'AuthRetryableFetchError' || status == null
    || status === 0 || status === 408 || status === 429 || status >= 500 || error.code === 'refresh_token_already_used');
}

function sessionUnavailable() {
  return new AppError(503, 'SESSION_PROVIDER_UNAVAILABLE', 'El servicio de sesión no está disponible. Inténtalo de nuevo.');
}

async function loadSupabaseSession(req, res) {
  const access = req.cookies && req.cookies[ACCESS_COOKIE];
  const refresh = req.cookies && req.cookies[REFRESH_COOKIE];
  if (!access && !refresh) return null;

  const authClient = createSupabase();
  let session = null;
  let user = null;
  if (access) {
    const checked = await authClient.auth.getUser(access);
    if (authUnavailable(checked.error)) throw sessionUnavailable();
    if (!checked.error) user = checked.data.user;
  }
  if (!user && refresh) {
    const renewed = await authClient.auth.refreshSession({ refresh_token: refresh });
    if (authUnavailable(renewed.error)) throw sessionUnavailable();
    if (!renewed.error && renewed.data.session) {
      session = renewed.data.session;
      user = renewed.data.user;
      setSessionCookies(res, session);
    }
  }
  if (!user) {
    clearSessionCookies(res);
    return null;
  }

  const db = createSupabase(session ? session.access_token : access);
  // Production intentionally permits one household per user (UNIQUE user_id).
  // A failed Auth trigger must not strand an otherwise valid user: the RPC is
  // bound to auth.uid() and provisions only that caller's first household.
  let membership = await activeMembership(db, user.id);
  if (!membership) membership = await provisionMissingHousehold(db, user.id);
  req.supabase = db;
  req.householdId = membership?.household_id ?? null;
  req.membershipRole = membership?.role ?? null;
  req.sessionId = null;
  req.user = {
    id: user.id,
    name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'Usuario',
    userMetadata: user.user_metadata || {},
    email: user.email,
    role: req.membershipRole === 'owner' || req.membershipRole === 'admin' ? 'admin' : 'user',
    isActive: true,
    createdAt: user.created_at,
    lastLoginAt: user.last_sign_in_at,
  };
  return { user: req.user, accessToken: session ? session.access_token : access };
}

async function requireSupabaseAuth(req, res, next) {
  try {
    const session = await loadSupabaseSession(req, res);
    if (!session) return next(unauthorized());
    req.supabaseAccessToken = session.accessToken;
    next();
  } catch (error) {
    next(error);
  }
}

async function pageSupabaseAuth(req, res, next, adminOnly = false) {
  try {
    const session = await loadSupabaseSession(req, res);
    if (!session) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl || req.path));
    if (adminOnly && req.user.role !== 'admin') return res.redirect('/app');
    next();
  } catch (error) {
    next(error);
  }
}

async function redirectIfSupabaseLoggedIn(req, res, next) {
  try {
    if (await loadSupabaseSession(req, res)) {
      return res.redirect('/app');
    }
    next();
  } catch (error) {
    next(error);
  }
}

module.exports = {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  setSessionCookies,
  clearSessionCookies,
  activeMembership,
  provisionMissingHousehold,
  loadSupabaseSession,
  requireSupabaseAuth,
  pageSupabaseAuth,
  redirectIfSupabaseLoggedIn,
};
