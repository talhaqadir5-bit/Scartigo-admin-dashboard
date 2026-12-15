import { Router } from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { requirePerm } from '../middleware/auth.js';
import { crud } from '../utils/crud.js';
import { HttpError, validate, audit, qs, paginate, search, sortRows } from '../utils/helpers.js';

const router = Router();
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);

// ---------------- orders ----------------
const withCustomer = (o) => ({ ...o, customerName: col('customers').get(o.customerId)?.name || 'Guest' });

router.get('/orders', requirePerm('orders:read', 'payments:read'), (req, res) => {
  let rows = col('orders').all().map(withCustomer);
  const status = qs(req.query.status), pay = qs(req.query.paymentStatus), method = qs(req.query.method);
  if (status) rows = rows.filter((o) => o.status === status);
  if (pay) rows = rows.filter((o) => o.paymentStatus === pay);
  if (method) rows = rows.filter((o) => o.paymentMethod === method);
  rows = search(rows, qs(req.query.q), ['orderNo', 'customerName']);
  rows = sortRows(rows, req, ['createdAt', 'total', 'orderNo']);
  res.json(paginate(rows, req));
});

router.get('/orders/:id', requirePerm('orders:read', 'payments:read'), (req, res) => {
  const o = col('orders').get(req.params.id);
  if (!o) throw new HttpError(404, 'Order not found.');
  res.json(withCustomer(o));
});

const TRANSITIONS = { pending: ['completed', 'cancelled'], completed: [], cancelled: [], refunded: [] };
router.patch('/orders/:id/status', requirePerm('orders:write'), (req, res) => {
  const { status } = validate(z.object({ status: z.enum(['completed', 'cancelled']) }).strict(), req.body);
  const o = col('orders').get(req.params.id);
  if (!o) throw new HttpError(404, 'Order not found.');
  if (!(TRANSITIONS[o.status] || []).includes(status)) throw new HttpError(409, `A ${o.status} order cannot be marked ${status}.`);
  col('orders').update(o.id, { status });
  audit(req, 'orders.status', o.orderNo, { from: o.status, to: status });
  res.json(col('orders').get(o.id));
});

router.post('/orders/:id/refund', requirePerm('orders:refund'), (req, res) => {
  const { reason } = validate(z.object({ reason: z.string().trim().min(5, 'Give a short reason').max(300) }).strict(), req.body);
  const o = col('orders').get(req.params.id);
  if (!o) throw new HttpError(404, 'Order not found.');
  if (o.paymentStatus !== 'paid' || o.status === 'refunded') throw new HttpError(409, 'Only paid orders can be refunded.');
  col('orders').update(o.id, { status: 'refunded', paymentStatus: 'refunded', refundReason: reason, refundedBy: req.user.name });
  audit(req, 'orders.refund', o.orderNo, { amount: o.total, reason });
  res.json(col('orders').get(o.id));
});

// ---------------- customers ----------------
router.get('/customers', requirePerm('customers:read'), (req, res) => {
  const orders = col('orders').all();
  let rows = col('customers').all().map((c) => {
    const mine = orders.filter((o) => o.customerId === c.id && o.paymentStatus === 'paid');
    return { ...c, orderCount: mine.length, totalSpent: Math.round(sum(mine, (o) => o.total)) };
  });
  const st = qs(req.query.status);
  if (st) rows = rows.filter((c) => c.status === st);
  rows = search(rows, qs(req.query.q), ['name', 'email', 'phone']);
  rows = sortRows(rows, req, ['createdAt', 'name', 'totalSpent', 'orderCount']);
  res.json(paginate(rows, req));
});

router.get('/customers/:id', requirePerm('customers:read'), (req, res) => {
  const c = col('customers').get(req.params.id);
  if (!c) throw new HttpError(404, 'Customer not found.');
  const orders = col('orders').where((o) => o.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const cat = {};
  orders.forEach((o) => o.items.forEach((i) => { cat[i.category] = (cat[i.category] || 0) + i.quantity; }));
  const favourite = Object.entries(cat).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
  res.json({ ...c, favourite, orders: orders.slice(0, 20) });
});

router.patch('/customers/:id', requirePerm('customers:write'), (req, res) => {
  const { status } = validate(z.object({ status: z.enum(['active', 'blocked']) }).strict(), req.body);
  const c = col('customers').get(req.params.id);
  if (!c) throw new HttpError(404, 'Customer not found.');
  col('customers').update(c.id, { status });
  audit(req, `customers.${status === 'blocked' ? 'block' : 'unblock'}`, c.email);
  res.json(col('customers').get(c.id));
});

// ---------------- scan analytics ----------------
router.get('/scans', requirePerm('scans:read'), (req, res) => {
  let rows = [...col('scans').all()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const r = qs(req.query.result);
  if (r) rows = rows.filter((s) => s.result === r);
  rows = search(rows, qs(req.query.q), ['barcode', 'productName']);
  res.json(paginate(rows, req));
});

router.get('/scans/summary', requirePerm('scans:read'), (_req, res) => {
  const scans = col('scans').all();
  const found = scans.filter((s) => s.result === 'found');
  const tally = (arr, key) => Object.entries(arr.reduce((m, s) => ((m[s[key]] = (m[s[key]] || 0) + 1), m), {}));
  res.json({
    total: scans.length, found: found.length, notFound: scans.length - found.length,
    successRate: scans.length ? Math.round((found.length / scans.length) * 1000) / 10 : 0,
    addToCartRate: found.length ? Math.round((found.filter((s) => s.addedToCart).length / found.length) * 1000) / 10 : 0,
    topProducts: tally(found, 'productName').sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, count]) => ({ name, count })),
    missing: tally(scans.filter((s) => s.result !== 'found'), 'barcode').sort((a, b) => b[1] - a[1]).slice(0, 6).map(([barcode, count]) => ({ barcode, count })),
  });
});

// ---------------- notifications (broadcast to app users) ----------------
router.use(crud({
  name: 'notifications', label: 'Notification',
  schema: z.object({
    title: z.string().trim().min(3).max(80),
    message: z.string().trim().min(3).max(240),
    type: z.enum(['discount', 'offer', 'recommendation', 'order', 'system']),
    audience: z.enum(['all', 'active_30d', 'new_users']),
  }).strict(),
  perms: { read: 'notifications:read', write: 'notifications:write' },
  searchFields: ['title', 'message', 'type'], sortable: ['title'], allowUpdate: false,
  beforeSave(data, existing) {
    if (!existing) return { ...data, status: 'sent', sentAt: new Date().toISOString(), sentBy: 'admin' };
  },
}));

export default router;
