import { Router } from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { requirePerm } from '../middleware/auth.js';
import { HttpError, validate, audit, qs, paginate, search, asyncHandler } from '../utils/helpers.js';
import { hashPassword, randomPassword, publicUser } from '../utils/security.js';
import { ROLES, ROLE_KEYS } from '../rbac/permissions.js';

const router = Router();
const email = z.string().trim().toLowerCase().email().max(120);
const role = z.enum(ROLE_KEYS);

// ---------------- staff & roles ----------------
router.get('/staff/roles', requirePerm('staff:read'), (_req, res) =>
  res.json(ROLE_KEYS.map((k) => ({ key: k, label: ROLES[k].label, permissions: ROLES[k].permissions }))));

router.get('/staff', requirePerm('staff:read'), (req, res) => {
  let rows = col('users').all().map(publicUser);
  rows = search(rows, qs(req.query.q), ['name', 'email', 'role']);
  res.json(paginate(rows, req));
});

// Only a super_admin may create/modify super_admins or change anyone to super_admin (no privilege escalation).
function guardEscalation(actor, targetRole, nextRole) {
  const touchesSuper = targetRole === 'super_admin' || nextRole === 'super_admin';
  if (touchesSuper && actor.role !== 'super_admin') throw new HttpError(403, 'Only a Super Admin can manage Super Admin accounts.');
}
const superCount = () => col('users').all().filter((u) => u.role === 'super_admin' && u.status === 'active').length;

router.post('/staff', requirePerm('staff:write'), asyncHandler(async (req, res) => {
  const d = validate(z.object({ name: z.string().trim().min(2).max(80), email, role }).strict(), req.body);
  guardEscalation(req.user, null, d.role);
  if (col('users').first((u) => u.email === d.email))
    throw new HttpError(422, 'Please check the highlighted fields.', [{ path: 'email', message: 'This email already has an account' }]);
  const temp = randomPassword();
  const u = col('users').insert({ ...d, status: 'active', passwordHash: await hashPassword(temp), mustChangePassword: true, mfaEnabled: false, failedLogins: 0 });
  audit(req, 'staff.create', u.email, { role: u.role });
  res.status(201).json({ user: publicUser(u), temporaryPassword: temp }); // shown once, never stored in plain text
}));

router.patch('/staff/:id', requirePerm('staff:write'), (req, res) => {
  const d = validate(z.object({ name: z.string().trim().min(2).max(80), role, status: z.enum(['active', 'suspended']) }).partial().strict(), req.body);
  const u = col('users').get(req.params.id);
  if (!u) throw new HttpError(404, 'Staff member not found.');
  guardEscalation(req.user, u.role, d.role);
  if (u.id === req.user.id && (d.role || d.status)) throw new HttpError(409, 'You cannot change your own role or status.');
  if (u.role === 'super_admin' && (d.role !== undefined && d.role !== 'super_admin' || d.status === 'suspended') && superCount() <= 1)
    throw new HttpError(409, 'There must always be at least one active Super Admin.');
  const next = col('users').update(u.id, d);
  if (d.status === 'suspended' || (d.role && d.role !== u.role)) // force re-auth
    col('sessions').where((s) => s.userId === u.id).forEach((s) => col('sessions').update(s.id, { revoked: true }));
  audit(req, 'staff.update', u.email, d);
  res.json(publicUser(next));
});

router.post('/staff/:id/reset-password', requirePerm('staff:write'), asyncHandler(async (req, res) => {
  const u = col('users').get(req.params.id);
  if (!u) throw new HttpError(404, 'Staff member not found.');
  guardEscalation(req.user, u.role, null);
  if (u.id === req.user.id) throw new HttpError(409, 'Use Settings → Security to change your own password.');
  const temp = randomPassword();
  col('users').update(u.id, { passwordHash: await hashPassword(temp), mustChangePassword: true, failedLogins: 0, lockedUntil: 0 });
  col('sessions').where((s) => s.userId === u.id).forEach((s) => col('sessions').update(s.id, { revoked: true }));
  audit(req, 'staff.reset_password', u.email);
  res.json({ temporaryPassword: temp });
}));

router.post('/staff/:id/unlock', requirePerm('staff:write'), (req, res) => {
  const u = col('users').get(req.params.id);
  if (!u) throw new HttpError(404, 'Staff member not found.');
  col('users').update(u.id, { failedLogins: 0, lockedUntil: 0 });
  audit(req, 'staff.unlock', u.email);
  res.json({ ok: true });
});

router.delete('/staff/:id', requirePerm('staff:write'), (req, res) => {
  const u = col('users').get(req.params.id);
  if (!u) throw new HttpError(404, 'Staff member not found.');
  guardEscalation(req.user, u.role, null);
  if (u.id === req.user.id) throw new HttpError(409, 'You cannot delete your own account.');
  if (u.role === 'super_admin' && superCount() <= 1) throw new HttpError(409, 'There must always be at least one active Super Admin.');
  col('sessions').removeWhere((s) => s.userId === u.id);
  col('users').remove(u.id);
  audit(req, 'staff.delete', u.email);
  res.json({ ok: true });
});

// ---------------- audit log (append-only: no write/delete endpoints exist) ----------------
router.get('/audit', requirePerm('audit:read'), (req, res) => {
  let rows = [...col('audit').all()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const a = qs(req.query.action);
  if (a) rows = rows.filter((r) => r.action.startsWith(a));
  rows = search(rows, qs(req.query.q), ['actorName', 'action', 'target']);
  res.json(paginate(rows, req));
});

// ---------------- store settings ----------------
const settingsSchema = z.object({
  storeName: z.string().trim().min(2).max(80),
  currency: z.string().trim().min(1).max(8),
  taxRate: z.coerce.number().min(0).max(50),
  lowStockDefault: z.coerce.number().int().min(0).max(1000),
  sessionTimeoutMin: z.coerce.number().int().min(5).max(120),
  enforceMfa: z.boolean(),
  maintenanceMode: z.boolean(),
}).strict();
router.get('/settings', requirePerm('settings:read'), (_req, res) => res.json(col('settings').all()[0]));
router.put('/settings', requirePerm('settings:write'), (req, res) => {
  const d = validate(settingsSchema, req.body);
  const cur = col('settings').all()[0];
  const next = col('settings').update(cur.id, d);
  audit(req, 'settings.update', 'Store settings', d);
  res.json(next);
});

export default router;
