import { Router } from 'express';
import { z } from 'zod';
import { col } from '../db.js';
import { requirePerm } from '../middleware/auth.js';
import { HttpError, validate, audit, qs, qn, paginate, search } from '../utils/helpers.js';
import { csvCell } from '../utils/security.js';

const router = Router();
const DAY = 86400000;
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const r0 = (n) => Math.round(n);
const day = (d) => new Date(d).toISOString().slice(0, 10);
const delta = (cur, prev) => (prev ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

function inRange(rows, from, to) {
  return rows.filter((x) => { const t = +new Date(x.createdAt); return t >= from && t < to; });
}

// ---------------- dashboard overview ----------------
router.get('/analytics/overview', requirePerm('dashboard:view'), (req, res) => {
  const days = [7, 30, 90].includes(qn(req.query.days, 30, 1, 365)) ? qn(req.query.days, 30, 1, 365) : 30;
  const now = Date.now(), from = now - days * DAY, prevFrom = from - days * DAY;
  const paid = col('orders').all().filter((o) => o.paymentStatus === 'paid');
  const cur = inRange(paid, from, now + DAY), prev = inRange(paid, prevFrom, from);
  const scans = col('scans').all(), chats = col('aiChats').all();
  const curScans = inRange(scans, from, now + DAY), prevScans = inRange(scans, prevFrom, from);
  const curChats = inRange(chats, from, now + DAY), prevChats = inRange(chats, prevFrom, from);
  const revenue = sum(cur, (o) => o.total), prevRevenue = sum(prev, (o) => o.total);
  const products = col('products').all();

  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = day(now - i * DAY);
    const os = cur.filter((o) => day(o.createdAt) === d);
    series.push({ date: d, revenue: r0(sum(os, (o) => o.total)), orders: os.length, scans: curScans.filter((s) => day(s.createdAt) === d).length });
  }

  const byCat = {}, byProd = {}, byPay = {};
  cur.forEach((o) => {
    byPay[o.paymentMethod] = (byPay[o.paymentMethod] || 0) + 1;
    o.items.forEach((i) => {
      byCat[i.category] = (byCat[i.category] || 0) + i.lineTotal;
      byProd[i.name] = (byProd[i.name] || 0) + i.quantity;
    });
  });
  const cats = col('categories').all();
  const customersById = new Map(col('customers').all().map((c) => [c.id, c.name]));

  res.json({
    days,
    kpis: {
      revenue: { value: r0(revenue), delta: delta(revenue, prevRevenue) },
      orders: { value: cur.length, delta: delta(cur.length, prev.length) },
      avgOrder: { value: cur.length ? r0(revenue / cur.length) : 0, delta: delta(revenue / (cur.length || 1), prevRevenue / (prev.length || 1)) },
      scans: { value: curScans.length, delta: delta(curScans.length, prevScans.length) },
      aiChats: { value: curChats.length, delta: delta(curChats.length, prevChats.length) },
      customers: { value: col('customers').all().filter((c) => c.status === 'active').length, delta: null },
      lowStock: { value: products.filter((p) => p.stock <= p.lowStockThreshold).length, delta: null },
    },
    series,
    categorySales: Object.entries(byCat).map(([name, value]) => ({ name, value: r0(value), color: cats.find((c) => c.name === name)?.color || '#FF9E20' })).sort((a, b) => b.value - a.value),
    topProducts: Object.entries(byProd).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name, units]) => ({ name, units })),
    paymentMix: Object.entries(byPay).map(([name, value]) => ({ name, value })),
    recentOrders: [...col('orders').all()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6)
      .map((o) => ({ id: o.id, orderNo: o.orderNo, customerName: customersById.get(o.customerId) || 'Guest', total: o.total, status: o.status, paymentStatus: o.paymentStatus, createdAt: o.createdAt })),
    liveScans: [...scans].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 7)
      .map((s) => ({ id: s.id, barcode: s.barcode, productName: s.productName, result: s.result, createdAt: s.createdAt })),
  });
});

// ---------------- payments summary ----------------
router.get('/analytics/payments', requirePerm('payments:read'), (_req, res) => {
  const o = col('orders').all();
  const by = (st) => o.filter((x) => x.paymentStatus === st);
  res.json({
    paid: { count: by('paid').length, amount: r0(sum(by('paid'), (x) => x.total)) },
    failed: { count: by('failed').length, amount: r0(sum(by('failed'), (x) => x.total)) },
    refunded: { count: by('refunded').length, amount: r0(sum(by('refunded'), (x) => x.total)) },
    discountsGiven: r0(sum(by('paid'), (x) => x.discount)),
    successRate: o.length ? Math.round((by('paid').length / o.length) * 1000) / 10 : 0,
  });
});

// ---------------- CSV exports ----------------
const REPORTS = {
  sales: { perm: 'reports:read', head: ['Order', 'Date', 'Customer', 'Items', 'Subtotal', 'Discount', 'Total', 'Payment method', 'Payment status'],
    rows: (from, to) => {
      const cm = new Map(col('customers').all().map((c) => [c.id, c.name]));
      return inRange(col('orders').all(), from, to).map((o) => [o.orderNo, o.createdAt, cm.get(o.customerId) || 'Guest', sum(o.items, (i) => i.quantity), o.subtotal, o.discount, o.total, o.paymentMethod, o.paymentStatus]);
    } },
  products: { perm: 'reports:read', head: ['Product', 'Brand', 'Category', 'Barcode', 'Price', 'Discount %', 'Stock', 'Available'],
    rows: () => col('products').all().map((p) => [p.name, p.brand, p.category, p.barcode, p.price, p.discountPercentage, p.stock, p.available]) },
  inventory: { perm: 'reports:read', head: ['Product', 'Barcode', 'Stock', 'Low-stock threshold', 'State'],
    rows: () => col('products').all().map((p) => [p.name, p.barcode, p.stock, p.lowStockThreshold, p.stock === 0 ? 'out' : p.stock <= p.lowStockThreshold ? 'low' : 'ok']) },
  scans: { perm: 'reports:read', head: ['Time', 'Barcode', 'Product', 'Result', 'Added to cart'],
    rows: (from, to) => inRange(col('scans').all(), from, to).map((s) => [s.createdAt, s.barcode, s.productName, s.result, s.addedToCart]) },
  customers: { perm: 'customers:read', head: ['Name', 'Email', 'Phone', 'Status', 'Joined'],
    rows: () => col('customers').all().map((c) => [c.name, c.email, c.phone, c.status, c.createdAt]) },
};

router.get('/reports/:type', requirePerm('reports:read'), (req, res) => {
  const rep = REPORTS[req.params.type];
  if (!rep) throw new HttpError(404, 'Unknown report.');
  if (req.params.type === 'customers' && !req.user) throw new HttpError(403, 'Forbidden');
  const days = qn(req.query.days, 30, 1, 365), to = Date.now() + DAY, from = Date.now() - days * DAY;
  const rows = rep.rows(from, to);
  if (req.query.format === 'csv') {
    audit(req, 'reports.export', req.params.type, { days, rows: rows.length });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="scartigo-${req.params.type}-${day(Date.now())}.csv"` });
    return res.send('\uFEFF' + [rep.head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n'));
  }
  res.json({ type: req.params.type, head: rep.head, rows: rows.slice(0, 8), total: rows.length });
});

// ---------------- Scart AI assistant monitoring ----------------
router.get('/ai/summary', requirePerm('ai:read'), (_req, res) => {
  const chats = col('aiChats').all();
  const topics = {};
  chats.forEach((c) => { topics[c.topic] = (topics[c.topic] || 0) + 1; });
  const rated = chats.filter((c) => c.helpful !== null);
  res.json({
    total: chats.length,
    avgMessages: chats.length ? Math.round((sum(chats, (c) => c.messages.length) / chats.length) * 10) / 10 : 0,
    helpfulRate: rated.length ? Math.round((rated.filter((c) => c.helpful).length / rated.length) * 1000) / 10 : 0,
    flagged: chats.filter((c) => c.flagged).length,
    avgResponseMs: chats.length ? r0(sum(chats, (c) => c.avgResponseMs) / chats.length) : 0,
    topics: Object.entries(topics).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
  });
});

router.get('/ai/chats', requirePerm('ai:read'), (req, res) => {
  const cm = new Map(col('customers').all().map((c) => [c.id, c.name]));
  let rows = [...col('aiChats').all()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((c) => ({ ...c, customerName: cm.get(c.customerId) || 'Guest', preview: c.messages[0]?.text || '' }));
  if (qs(req.query.flagged) === '1') rows = rows.filter((c) => c.flagged);
  if (qs(req.query.topic)) rows = rows.filter((c) => c.topic === qs(req.query.topic));
  rows = search(rows, qs(req.query.q), ['customerName', 'preview', 'topic']);
  // list view omits full transcripts; detail endpoint returns them
  res.json(paginate(rows.map(({ messages, ...c }) => ({ ...c, messageCount: messages.length })), req));
});

router.get('/ai/chats/:id', requirePerm('ai:read'), (req, res) => {
  const c = col('aiChats').get(req.params.id);
  if (!c) throw new HttpError(404, 'Conversation not found.');
  res.json({ ...c, customerName: col('customers').get(c.customerId)?.name || 'Guest' });
});

router.patch('/ai/chats/:id', requirePerm('ai:write'), (req, res) => {
  const { flagged } = validate(z.object({ flagged: z.boolean() }).strict(), req.body);
  const c = col('aiChats').get(req.params.id);
  if (!c) throw new HttpError(404, 'Conversation not found.');
  col('aiChats').update(c.id, { flagged });
  audit(req, flagged ? 'ai.flag' : 'ai.unflag', c.id);
  res.json({ ok: true });
});

const aiConfigSchema = z.object({
  enabled: z.boolean(),
  tone: z.enum(['friendly', 'professional', 'concise']),
  quickPrompts: z.array(z.string().trim().min(3).max(80)).min(1).max(8),
  blockedTopics: z.array(z.string().trim().min(2).max(40)).max(20),
}).strict();
router.get('/ai/config', requirePerm('ai:read'), (_req, res) => res.json(col('aiConfig').all()[0]));
router.put('/ai/config', requirePerm('ai:write'), (req, res) => {
  const data = validate(aiConfigSchema, req.body);
  const cur = col('aiConfig').all()[0];
  res.json(col('aiConfig').update(cur.id, data));
  audit(req, 'ai.config_update', 'Scart assistant');
});

export default router;
