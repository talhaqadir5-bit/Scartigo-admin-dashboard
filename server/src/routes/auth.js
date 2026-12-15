import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { config } from '../config.js';
import { col, uid } from '../db.js';
import { requireAuth, csrfGuard } from '../middleware/auth.js';
import { asyncHandler, HttpError, validate, audit } from '../utils/helpers.js';
import {
  hashPassword, verifyPassword, DUMMY_HASH, signAccess, signMfa, verifyMfa,
  newRefreshToken, sha256, encrypt, decrypt, publicUser,
} from '../utils/security.js';
import { permissionsFor } from '../rbac/permissions.js';

const router = Router();
authenticator.options = { window: 1 };
const COOKIE = 'scg_rt';
const csrf = csrfGuard(config.clientOrigin);
const GENERIC = 'Invalid email or password, or the account is temporarily locked.';

const limiter = (limit) => rateLimit({
  windowMs: 15 * 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait 15 minutes and try again.' },
});

export const passwordPolicy = z.string().min(12, 'Use at least 12 characters')
  .max(128)
  .regex(/[a-z]/, 'Add a lowercase letter').regex(/[A-Z]/, 'Add an uppercase letter')
  .regex(/\d/, 'Add a number').regex(/[^A-Za-z0-9]/, 'Add a symbol');

const email = z.string().trim().toLowerCase().email().max(120);
const code6 = z.string().regex(/^\d{6}$/, 'Enter the 6-digit code');

function setCookie(res, token) {
  res.cookie(COOKIE, token, {
    httpOnly: true, secure: config.prod, sameSite: 'strict', path: '/api/auth', maxAge: config.refreshTtlMs,
  });
}

function startSession(req, res, user) {
  const token = newRefreshToken();
  const s = col('sessions').insert({
    userId: user.id, tokenHash: sha256(token), prevHash: null, rotatedAt: 0,
    expiresAt: Date.now() + config.refreshTtlMs, revoked: false,
    ip: req.ip, ua: (req.get('user-agent') || '').slice(0, 160), lastUsedAt: Date.now(),
  });
  setCookie(res, token);
  col('users').update(user.id, { lastLoginAt: new Date().toISOString(), failedLogins: 0, lockedUntil: 0 });
  return { accessToken: signAccess(user, s.id), sid: s.id };
}

const settings = () => col('settings').all()[0] || {};
const session = (user, extra = {}) => ({
  ...extra, user: publicUser(user), permissions: permissionsFor(user.role),
  sessionTimeoutMin: settings().sessionTimeoutMin || 15,
  mfaSetupRequired: !!settings().enforceMfa && ['super_admin', 'admin'].includes(user.role) && !user.mfaEnabled,
});

function recordFailure(user) {
  if (!user) return;
  const n = (user.failedLogins || 0) + 1;
  col('users').update(user.id, {
    failedLogins: n, lockedUntil: n >= config.maxFailedLogins ? Date.now() + config.lockoutMs : user.lockedUntil || 0,
  });
}

// ---- login (step 1) ----
router.post('/login', limiter(15), asyncHandler(async (req, res) => {
  const { email: em, password } = validate(z.object({ email, password: z.string().min(1).max(128) }).strict(), req.body);
  const user = col('users').first((u) => u.email === em);
  const locked = user?.lockedUntil > Date.now();
  const ok = await verifyPassword(password, user?.passwordHash || DUMMY_HASH);
  if (!user || locked || !ok || user.status !== 'active') {
    if (user && !locked) recordFailure(user);
    audit(req, 'auth.login_failed', em, { actorName: em });
    throw new HttpError(401, GENERIC);
  }
  if (user.mfaEnabled) return res.json({ mfaRequired: true, mfaToken: signMfa(user) });
  const { accessToken } = startSession(req, res, user);
  audit(req, 'auth.login', user.email, { actorName: user.name });
  res.json(session(user, { accessToken }));
}));

// ---- login (step 2: TOTP) ----
router.post('/mfa', limiter(10), asyncHandler(async (req, res) => {
  const { mfaToken, code } = validate(z.object({ mfaToken: z.string().max(2000), code: code6 }).strict(), req.body);
  let p; try { p = verifyMfa(mfaToken); } catch { throw new HttpError(401, 'Your verification expired. Please sign in again.'); }
  const user = col('users').get(p.sub);
  if (!user || user.status !== 'active' || user.lockedUntil > Date.now() || !user.mfaSecret) throw new HttpError(401, GENERIC);
  const delta = authenticator.checkDelta(code, decrypt(user.mfaSecret));
  const step = Math.floor(Date.now() / 30000) + (delta ?? 0);
  if (delta === null || step <= (user.lastTotpStep || 0)) { // invalid or replayed code
    recordFailure(user);
    audit(req, 'auth.mfa_failed', user.email, { actorName: user.name });
    throw new HttpError(401, 'That code is not valid. Check your authenticator app and try again.');
  }
  col('users').update(user.id, { lastTotpStep: step });
  const { accessToken } = startSession(req, res, user);
  audit(req, 'auth.login', user.email, { actorName: user.name, mfa: true });
  res.json(session(user, { accessToken }));
}));

// ---- silent refresh with rotation + reuse detection ----
router.post('/refresh', csrf, limiter(120), asyncHandler(async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (!token || typeof token !== 'string') throw new HttpError(401, 'Please sign in.');
  const h = sha256(token);
  const sessions = col('sessions');
  let s = sessions.first((x) => x.tokenHash === h);
  if (!s) {
    const reused = sessions.first((x) => x.prevHash === h);
    if (reused) {
      if (Date.now() - reused.rotatedAt < 10000) { // two tabs racing: hand out an access token only
        const u = col('users').get(reused.userId);
        if (u?.status === 'active' && !reused.revoked) return res.json(session(u, { accessToken: signAccess(u, reused.id) }));
      } else {
        sessions.update(reused.id, { revoked: true }); // stolen-token replay: kill the session
        audit(req, 'auth.refresh_reuse_detected', reused.userId, { actorName: 'system' });
      }
    }
    res.clearCookie(COOKIE, { path: '/api/auth' });
    throw new HttpError(401, 'Please sign in.');
  }
  const user = col('users').get(s.userId);
  if (s.revoked || s.expiresAt < Date.now() || !user || user.status !== 'active') {
    res.clearCookie(COOKIE, { path: '/api/auth' });
    throw new HttpError(401, 'Please sign in.');
  }
  const next = newRefreshToken();
  sessions.update(s.id, { prevHash: h, tokenHash: sha256(next), rotatedAt: Date.now(), lastUsedAt: Date.now() });
  setCookie(res, next);
  res.json(session(user, { accessToken: signAccess(user, s.id) }));
}));

router.post('/logout', csrf, asyncHandler(async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (typeof token === 'string') {
    const s = col('sessions').first((x) => x.tokenHash === sha256(token));
    if (s) col('sessions').update(s.id, { revoked: true });
  }
  res.clearCookie(COOKIE, { path: '/api/auth' });
  res.json({ ok: true });
}));

// ---- authenticated account endpoints ----
router.get('/me', requireAuth, (req, res) => res.json(session(req.user)));

router.post('/change-password', requireAuth, limiter(10), asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = validate(
    z.object({ currentPassword: z.string().max(128), newPassword: passwordPolicy }).strict(), req.body);
  if (!(await verifyPassword(currentPassword, req.user.passwordHash))) throw new HttpError(400, 'Your current password is incorrect.');
  if (await verifyPassword(newPassword, req.user.passwordHash)) throw new HttpError(400, 'Choose a password you have not used before.');
  if (newPassword.toLowerCase().includes(req.user.email.split('@')[0])) throw new HttpError(400, 'Your password should not contain your email name.');
  col('users').update(req.user.id, { passwordHash: await hashPassword(newPassword), mustChangePassword: false, passwordChangedAt: new Date().toISOString() });
  // sign out every other device
  col('sessions').where((s) => s.userId === req.user.id && s.id !== req.sid).forEach((s) => col('sessions').update(s.id, { revoked: true }));
  audit(req, 'auth.password_changed', req.user.email);
  res.json({ ok: true });
}));

router.get('/sessions', requireAuth, (req, res) => {
  res.json(col('sessions').where((s) => s.userId === req.user.id && !s.revoked && s.expiresAt > Date.now())
    .map((s) => ({ id: s.id, ip: s.ip, ua: s.ua, createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, current: s.id === req.sid })));
});
router.delete('/sessions/:id', requireAuth, (req, res) => {
  const s = col('sessions').get(req.params.id);
  if (!s || s.userId !== req.user.id) throw new HttpError(404, 'Session not found.');
  col('sessions').update(s.id, { revoked: true });
  audit(req, 'auth.session_revoked', req.user.email);
  res.json({ ok: true });
});
router.post('/logout-all', requireAuth, (req, res) => {
  col('sessions').where((s) => s.userId === req.user.id).forEach((s) => col('sessions').update(s.id, { revoked: true }));
  res.clearCookie(COOKIE, { path: '/api/auth' });
  audit(req, 'auth.logout_all', req.user.email);
  res.json({ ok: true });
});

// ---- two-factor authentication ----
router.post('/mfa/setup', requireAuth, limiter(20), asyncHandler(async (req, res) => {
  if (req.user.mfaEnabled) throw new HttpError(400, 'Two-factor authentication is already on.');
  const secret = authenticator.generateSecret(20);
  col('users').update(req.user.id, { pendingMfaSecret: encrypt(secret) });
  const otpauth = authenticator.keyuri(req.user.email, 'Scartigo Admin', secret);
  res.json({ qr: await QRCode.toDataURL(otpauth, { margin: 1, width: 220 }), secret });
}));
router.post('/mfa/enable', requireAuth, limiter(10), asyncHandler(async (req, res) => {
  const { code } = validate(z.object({ code: code6 }).strict(), req.body);
  if (!req.user.pendingMfaSecret) throw new HttpError(400, 'Start setup first.');
  if (!authenticator.check(code, decrypt(req.user.pendingMfaSecret))) throw new HttpError(400, 'That code is not valid. Try again.');
  col('users').update(req.user.id, { mfaSecret: req.user.pendingMfaSecret, pendingMfaSecret: null, mfaEnabled: true, lastTotpStep: Math.floor(Date.now() / 30000) });
  audit(req, 'auth.mfa_enabled', req.user.email);
  res.json({ ok: true });
}));
router.post('/mfa/disable', requireAuth, limiter(10), asyncHandler(async (req, res) => {
  const { password, code } = validate(z.object({ password: z.string().max(128), code: code6 }).strict(), req.body);
  if (settings().enforceMfa && ['super_admin', 'admin'].includes(req.user.role)) throw new HttpError(403, 'Your organisation requires two-factor authentication for your role.');
  if (!(await verifyPassword(password, req.user.passwordHash)) || !authenticator.check(code, decrypt(req.user.mfaSecret)))
    throw new HttpError(400, 'Password or code is incorrect.');
  col('users').update(req.user.id, { mfaEnabled: false, mfaSecret: null });
  audit(req, 'auth.mfa_disabled', req.user.email);
  res.json({ ok: true });
}));

export default router;
