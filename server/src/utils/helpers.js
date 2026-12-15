import { z } from 'zod';
import { col } from '../db.js';

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}

// Always coerce query values to plain strings (blocks array/object injection like ?q[$ne]=x)
export const qs = (v, d = '') => (typeof v === 'string' ? v.slice(0, 120) : d);
export const qn = (v, d, min, max) => {
  const n = Number.parseInt(typeof v === 'string' ? v : '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

export function paginate(rows, req) {
  const page = qn(req.query.page, 1, 1, 100000);
  const limit = qn(req.query.limit, 10, 1, 100);
  return { items: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit };
}

export function search(rows, q, fields) {
  const s = q.trim().toLowerCase();
  if (!s) return rows;
  return rows.filter((r) => fields.some((f) => String(r[f] ?? '').toLowerCase().includes(s)));
}

export function sortRows(rows, req, allowed, fallback = 'createdAt') {
  const key = allowed.includes(qs(req.query.sort)) ? req.query.sort : fallback;
  const dir = req.query.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * dir);
}

export const validate = (schema, data) => {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(422, 'Please check the highlighted fields.',
      r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  return r.data;
};

export function audit(req, action, target, meta = {}) {
  col('audit').insert({
    actorId: req.user?.id || null,
    actorName: req.user?.name || meta.actorName || 'system',
    actorRole: req.user?.role || null,
    action, target,
    meta: { ...meta, actorName: undefined },
    ip: req.ip, ua: (req.get('user-agent') || '').slice(0, 160),
  });
}

export const idParam = z.string().uuid();
