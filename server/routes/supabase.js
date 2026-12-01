'use strict';
const express = require('express');
const { z } = require('zod');
const config = require('../config');
const { validate } = require('../middleware/validate');
const { authLimiter } = require('../middleware/security');
const { requireSupabaseAuth } = require('../supabase/session');
const auth = require('../supabase/auth');
const { makeRouterHandlers } = require('../supabase/api');
const { checkSupabase, makeHealthHandler } = require('../services/healthService');
const S = require('../validators/schemas');

const api = express.Router();
const resetVerification = z.object({ tokenHash: z.string().min(20).max(512) });
const resetBody = z
  .object({ tokenHash: z.string().min(20).max(512).optional(), token: z.string().min(20).max(512).optional(), password: S.auth.reset.shape.password })
  .refine((v) => v.tokenHash || v.token, 'El enlace de recuperación no es válido.');
const recoveryBody = z.object({ accessToken: z.string().min(20).max(4096), password: S.auth.reset.shape.password });
const callbackSession = z.object({
  accessToken: z.string().min(20).max(4096),
  refreshToken: z.string().min(1).max(4096),
});
const googleOAuthCompletion = z.object({
  state: z.string().min(20).max(200),
  accessToken: z.string().min(20).max(4096),
  // Supabase refresh tokens are opaque. Their current format can be shorter
  // than a JWT, so only reject an absent/oversized value here.
  refreshToken: z.string().min(1).max(4096),
});

api.get('/health', makeHealthHandler({ database: 'supabase', check: checkSupabase }));
api.get('/public-config', (_req, res) =>
  res.json({ allowRegistration: config.allowRegistration, googleLoginEnabled: config.googleLoginEnabled, database: 'supabase' })
);

api.post('/auth/register', authLimiter, validate('body', S.auth.register), auth.register);
api.post('/auth/login', authLimiter, validate('body', S.auth.login), auth.login);
api.get('/auth/oauth/google', authLimiter, auth.beginGoogle);
api.post('/auth/oauth/google/complete', authLimiter, validate('body', googleOAuthCompletion), auth.completeGoogle);
api.post('/auth/logout', auth.logout);
api.post('/auth/forgot-password', authLimiter, validate('body', S.auth.forgot), auth.forgot);
api.post('/auth/resend-confirmation', authLimiter, validate('body', S.auth.forgot), auth.resendConfirmation);
api.post('/auth/confirm-email/complete', authLimiter, validate('body', callbackSession), auth.completeEmailConfirmation);
api.post('/auth/recovery/complete', authLimiter, validate('body', callbackSession), auth.beginRecoverySession);
api.post('/auth/recovery/password', authLimiter, validate('body', z.object({ password: S.auth.reset.shape.password })), auth.finishRecovery);
api.post('/auth/verify-reset', authLimiter, validate('body', resetVerification), auth.verifyReset);
api.post('/auth/reset-password', authLimiter, validate('body', resetBody), auth.reset);
api.post('/auth/complete-recovery', authLimiter, validate('body', recoveryBody), auth.completeRecovery);

api.use(requireSupabaseAuth);
api.post('/auth/logout-others', auth.logoutOthers);
api.patch('/auth/me', validate('body', S.auth.profile), auth.updateProfile);
api.post('/auth/change-password', authLimiter, validate('body', S.auth.changePassword), auth.changePassword);
api.delete('/auth/me', validate('body', S.auth.confirmPassword), auth.deleteAccount);

makeRouterHandlers(api);
module.exports = api;
