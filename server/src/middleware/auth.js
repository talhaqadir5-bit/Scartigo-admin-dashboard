import { verifyAccess } from '../utils/security.js';
import { col } from '../db.js';
import { HttpError } from '../utils/helpers.js';
import { hasPermission } from '../rbac/permissions.js';

// Authentication: valid access token + live session + active account.
export function requireAuth(req, _res, next) {
  const h = req.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Please sign in to continue.'));
  let payload;
  try { payload = verifyAccess(token); } catch { return next(new HttpError(401, 'Your session has expired. Please sign in again.')); }
  const session = col('sessions').get(payload.sid);
  if (!session || session.revoked || session.userId !== payload.sub) return next(new HttpError(401, 'Your session is no longer valid.'));
  const user = col('users').get(payload.sub);
  if (!user || user.status !== 'active') return next(new HttpError(401, 'This account is not active.'));
  // role is read from the DB (not the token) so role changes apply immediately
  req.user = user;
  req.sid = payload.sid;
  next();
}

// Authorization: deny by default, check permission on the server for every protected route.
export const requirePerm = (...perms) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in to continue.'));
  if (req.user.mustChangePassword) return next(new HttpError(403, 'You must change your password before continuing.'));
  const st = col('settings').all()[0];
  if (st?.enforceMfa && ['super_admin', 'admin'].includes(req.user.role) && !req.user.mfaEnabled)
    return next(new HttpError(403, 'Set up two-factor authentication to continue.'));
  if (!perms.some((p) => hasPermission(req.user.role, p))) return next(new HttpError(403, 'You do not have permission to do that.'));
  next();
};

// CSRF defence for the cookie-authenticated endpoints (refresh / logout):
// custom header (cannot be set cross-site without CORS preflight) + Origin check.
export function csrfGuard(allowedOrigin) {
  return (req, _res, next) => {
    if (req.get('x-requested-with') !== 'scartigo-admin') return next(new HttpError(403, 'Blocked request.'));
    const origin = req.get('origin');
    if (origin && origin !== allowedOrigin) return next(new HttpError(403, 'Blocked request.'));
    next();
  };
}
