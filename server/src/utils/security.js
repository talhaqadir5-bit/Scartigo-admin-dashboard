import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

// ---------- passwords ----------
export const hashPassword = (pw) => bcrypt.hash(pw, config.bcryptCost);
export const verifyPassword = (pw, hash) => bcrypt.compare(pw, hash);
// Used so "unknown email" takes as long as "wrong password" (prevents user enumeration by timing)
export const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', config.bcryptCost);

export function randomPassword(len = 18) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*-_=+'];
  const all = sets.join('');
  const pick = (s) => s[crypto.randomInt(s.length)];
  const chars = sets.map(pick);
  while (chars.length < len) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

// ---------- tokens ----------
export const signAccess = (user, sid) =>
  jwt.sign({ sub: user.id, role: user.role, sid }, config.accessSecret, {
    expiresIn: config.accessTtl, algorithm: 'HS256', issuer: 'scartigo-admin',
  });
export const verifyAccess = (t) =>
  jwt.verify(t, config.accessSecret, { algorithms: ['HS256'], issuer: 'scartigo-admin' });

export const signMfa = (user) =>
  jwt.sign({ sub: user.id, purpose: 'mfa' }, config.refreshSecret, {
    expiresIn: config.mfaTtl, algorithm: 'HS256', issuer: 'scartigo-admin',
  });
export const verifyMfa = (t) => {
  const p = jwt.verify(t, config.refreshSecret, { algorithms: ['HS256'], issuer: 'scartigo-admin' });
  if (p.purpose !== 'mfa') throw new Error('bad token purpose');
  return p;
};

// Refresh tokens are opaque random strings; only a SHA-256 hash is stored server-side.
export const newRefreshToken = () => crypto.randomBytes(48).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---------- encryption at rest (TOTP secrets) ----------
export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', config.encKey, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
export function decrypt(blob) {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', config.encKey, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// ---------- CSV export safety (formula injection) ----------
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const publicUser = (u) => u && ({
  id: u.id, name: u.name, email: u.email, role: u.role, status: u.status,
  mfaEnabled: !!u.mfaEnabled, mustChangePassword: !!u.mustChangePassword,
  lastLoginAt: u.lastLoginAt || null, createdAt: u.createdAt,
  locked: !!(u.lockedUntil && u.lockedUntil > Date.now()),
});
