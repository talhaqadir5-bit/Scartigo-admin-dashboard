import { Router } from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { requirePerm } from '../middleware/auth.js';
import { crud } from '../utils/crud.js';
import { HttpError, validate, audit, qs, paginate, search } from '../utils/helpers.js';

const router = Router();
const safeUrl = z.string().max(500).refine((v) => v === '' || /^https:\/\//.test(v) || v.startsWith('/'), 'Use an https:// link');

// ---------------- products ----------------
const productSchema = z.object({
  name: z.string().trim().min(2).max(100),
  brand: z.string().trim().min(1).max(60),
  category: z.string().trim().min(1).max(60),
  description: z.string().trim().max(1000).default(''),
  ingredients: z.array(z.string().trim().min(1).max(80)).max(40).default([]),
  price: z.coerce.number().min(0).max(1_000_000),
  discountPercentage: z.coerce.number().min(0).max(90).default(0),
  image: safeUrl.default(''),
  barcode: z.string().trim().regex(/^[0-9A-Za-z-]{4,32}$/, 'Use 4–32 letters, numbers or dashes'),
  stock: z.coerce.number().int().min(0).max(1_000_000).default(0),
  lowStockThreshold: z.coerce.number().int().min(0).max(100000).default(10),
  available: z.boolean().default(true),
}).strict();

router.use(crud({
  name: 'products', label: 'Product', schema: productSchema,
  perms: { read: 'products:read', write: 'products:write', del: 'products:delete' },
  searchFields: ['name', 'brand', 'barcode', 'category'],
  sortable: ['name', 'price', 'stock', 'category'],
  filters: {
    category: (r, v) => r.category === v,
    stock: (r, v) => (v === 'low' ? r.stock <= r.lowStockThreshold : v === 'out' ? r.stock === 0 : true),
  },
  beforeSave(data, existing) {
    if (data.barcode && col('products').first((p) => p.barcode === data.barcode && p.id !== existing?.id))
      throw new HttpError(422, 'Please check the highlighted fields.', [{ path: 'barcode', message: 'This barcode is already used by another product' }]);
  },
}));

// ---------------- categories ----------------
router.use(crud({
  name: 'categories', label: 'Category',
  schema: z.object({
    name: z.string().trim().min(2).max(40),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #FF9E20').default('#FF9E20'),
    description: z.string().trim().max(200).default(''),
    active: z.boolean().default(true),
  }).strict(),
  perms: { read: 'categories:read', write: 'categories:write' },
  searchFields: ['name'], sortable: ['name'],
  beforeSave(data, existing) {
    if (data.name && col('categories').first((c) => c.name.toLowerCase() === data.name.toLowerCase() && c.id !== existing?.id))
      throw new HttpError(422, 'Please check the highlighted fields.', [{ path: 'name', message: 'A category with this name already exists' }]);
  },
}));

// ---------------- offers ----------------
const offerBase = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).default(''),
  type: z.enum(['percentage', 'flat']),
  value: z.coerce.number().min(0).max(1_000_000),
  category: z.string().trim().max(60).default(''),
  startsAt: z.string().max(40),
  endsAt: z.string().max(40),
  active: z.boolean().default(true),
}).strict();
router.use(crud({
  name: 'offers', label: 'Offer',
  schema: offerBase
    .refine((o) => o.type !== 'percentage' || o.value <= 90, { path: ['value'], message: 'Percentage must be 90 or less' })
    .refine((o) => new Date(o.endsAt) >= new Date(o.startsAt), { path: ['endsAt'], message: 'End date must be after the start date' }),
  patchSchema: offerBase.partial(),
  perms: { read: 'offers:read', write: 'offers:write' },
  searchFields: ['name', 'category'], sortable: ['name', 'startsAt', 'endsAt'],
}));

// ---------------- inventory ----------------
router.get('/inventory', requirePerm('inventory:read'), (req, res) => {
  const status = qs(req.query.status);
  let rows = col('products').all().map((p) => ({
    id: p.id, name: p.name, brand: p.brand, category: p.category, barcode: p.barcode,
    stock: p.stock, lowStockThreshold: p.lowStockThreshold,
    state: p.stock === 0 ? 'out' : p.stock <= p.lowStockThreshold ? 'low' : 'ok',
  }));
  const summary = { total: rows.length, low: rows.filter((r) => r.state === 'low').length, out: rows.filter((r) => r.state === 'out').length,
    units: rows.reduce((s, r) => s + r.stock, 0) };
  if (status) rows = rows.filter((r) => r.state === status);
  rows = search(rows, qs(req.query.q), ['name', 'brand', 'barcode']).sort((a, b) => a.stock - b.stock);
  res.json({ ...paginate(rows, req), summary });
});

router.post('/inventory/:id/adjust', requirePerm('inventory:write'), (req, res) => {
  const { delta, reason } = validate(z.object({
    delta: z.coerce.number().int().min(-100000).max(100000).refine((n) => n !== 0, 'Enter a non-zero amount'),
    reason: z.enum(['restock', 'damaged', 'expired', 'correction', 'returned']),
  }).strict(), req.body);
  const p = col('products').get(req.params.id);
  if (!p) throw new HttpError(404, 'Product not found.');
  if (p.stock + delta < 0) throw new HttpError(422, 'Stock cannot go below zero.', [{ path: 'delta', message: `Only ${p.stock} in stock` }]);
  col('products').update(p.id, { stock: p.stock + delta });
  col('stockMovements').insert({ productId: p.id, productName: p.name, delta, reason, before: p.stock, after: p.stock + delta, by: req.user.name });
  audit(req, 'inventory.adjust', p.name, { delta, reason });
  res.json({ ok: true, stock: p.stock + delta });
});

router.get('/inventory/movements', requirePerm('inventory:read'), (req, res) => {
  res.json(paginate([...col('stockMovements').all()].reverse(), req));
});

export default router;
