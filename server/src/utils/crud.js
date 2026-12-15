import { Router } from 'express';
import { col } from '../db.js';
import { requirePerm } from '../middleware/auth.js';
import { asyncHandler, HttpError, validate, qs, paginate, search, sortRows, audit } from './helpers.js';

// Generic, permission-guarded CRUD. Schemas are .strict() so unknown fields are rejected
// (prevents mass-assignment, e.g. someone posting {"id": ...} or {"role": ...}).
export function crud({ name, label, schema, patchSchema, perms, searchFields, sortable = [], beforeSave, filters = {}, readOnly = false, allowUpdate = true }) {
  const r = Router();
  const c = () => col(name);

  r.get(`/${name}`, requirePerm(perms.read), (req, res) => {
    let rows = c().all();
    for (const [qk, fn] of Object.entries(filters)) {
      const v = qs(req.query[qk]);
      if (v) rows = rows.filter((row) => fn(row, v));
    }
    rows = search(rows, qs(req.query.q), searchFields);
    rows = sortRows(rows, req, ['createdAt', ...sortable]);
    res.json(req.query.all === '1' ? { items: rows, total: rows.length, page: 1, limit: rows.length } : paginate(rows, req));
  });

  r.get(`/${name}/:id`, requirePerm(perms.read), (req, res) => {
    const row = c().get(req.params.id);
    if (!row) throw new HttpError(404, `${label} not found.`);
    res.json(row);
  });

  if (readOnly) return r;

  r.post(`/${name}`, requirePerm(perms.write), asyncHandler(async (req, res) => {
    let data = validate(schema, req.body);
    if (beforeSave) data = (await beforeSave(data, null)) ?? data;
    const row = c().insert(data);
    audit(req, `${name}.create`, row.name || row.title || row.id);
    res.status(201).json(row);
  }));

  if (allowUpdate) r.patch(`/${name}/:id`, requirePerm(perms.write), asyncHandler(async (req, res) => {
    const existing = c().get(req.params.id);
    if (!existing) throw new HttpError(404, `${label} not found.`);
    let data = validate(patchSchema || schema.partial(), req.body);
    if (beforeSave) data = (await beforeSave(data, existing)) ?? data;
    const row = c().update(existing.id, data);
    audit(req, `${name}.update`, row.name || row.title || row.id, { fields: Object.keys(data) });
    res.json(row);
  }));

  r.delete(`/${name}/:id`, requirePerm(perms.del || perms.write), (req, res) => {
    const existing = c().get(req.params.id);
    if (!existing) throw new HttpError(404, `${label} not found.`);
    c().remove(existing.id);
    audit(req, `${name}.delete`, existing.name || existing.title || existing.id);
    res.json({ ok: true });
  });
  return r;
}
