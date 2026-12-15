// First-run seed: realistic Scartigo data matching the mobile app's product/order models.
import crypto from 'node:crypto';
import { col, bulkInsert } from './db.js';
import { config } from './config.js';
import { hashPassword, randomPassword } from './utils/security.js';

const rnd = (a, b) => Math.floor(Math.random() * (b - a + 1)) + a;
const pick = (arr) => arr[rnd(0, arr.length - 1)];
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();

const CATEGORIES = [
  ['Beverages', '#FF9E20'], ['Snacks', '#D8F581'], ['Dairy', '#7FD1E8'], ['Bakery', '#E7B27A'],
  ['Grocery', '#8BC48A'], ['Personal Care', '#B79CFF'], ['Household', '#5FB3A5'], ['Frozen', '#9EC9FF'],
];
// [name, brand, category, price, discount%, ingredients, barcode]
const PRODUCTS = [
  ['Mango Juice 1L', 'Nestle', 'Beverages', 400, 12, ['Water', 'Mango pulp', 'Sugar', 'Citric acid'], '8964000100012'],
  ['Apple Juice 1L', 'Nestle', 'Beverages', 380, 0, ['Water', 'Apple concentrate', 'Vitamin C'], '8964000100029'],
  ['Orange Juice 1L', 'Nestle', 'Beverages', 390, 10, ['Water', 'Orange concentrate', 'Sugar'], '8964000100036'],
  ['Coca-Cola 1.5L', 'Coca-Cola', 'Beverages', 220, 0, ['Carbonated water', 'Sugar', 'Caramel colour', 'Caffeine'], '8964000100043'],
  ['Pepsi 1.5L', 'PepsiCo', 'Beverages', 215, 5, ['Carbonated water', 'Sugar', 'Caramel colour'], '8964000100050'],
  ['Lays Masala 80g', 'Lays', 'Snacks', 120, 0, ['Potato', 'Vegetable oil', 'Spice mix', 'Salt'], '8964000100067'],
  ['Kurkure Chutney 90g', 'Kurkure', 'Snacks', 70, 15, ['Corn meal', 'Rice meal', 'Edible oil', 'Spices'], '8964000100074'],
  ['Fresh Milk 1L', 'Olpers', 'Dairy', 290, 0, ['UHT milk'], '8964000100081'],
  ['Natural Yogurt 500g', 'Nestle', 'Dairy', 210, 8, ['Milk', 'Live cultures'], '8964000100098'],
  ['Sandwich Bread', 'Dawn', 'Bakery', 180, 0, ['Wheat flour', 'Yeast', 'Sugar', 'Salt'], '8964000100104'],
  ['Cream Biscuits', 'Peek Freans', 'Bakery', 90, 10, ['Wheat flour', 'Sugar', 'Palm oil', 'Cream'], '8964000100111'],
  ['Basmati Rice 5kg', 'Guard', 'Grocery', 1950, 6, ['Basmati rice'], '8964000100128'],
  ['Cooking Oil 3L', 'Dalda', 'Grocery', 2350, 4, ['Refined vegetable oil'], '8964000100135'],
  ['Anti-Dandruff Shampoo 400ml', 'Head & Shoulders', 'Personal Care', 780, 18, ['Water', 'Sodium laureth sulfate', 'Zinc pyrithione'], '8964000100142'],
  ['Whitening Toothpaste 150g', 'Colgate', 'Personal Care', 260, 0, ['Calcium carbonate', 'Sorbitol', 'Fluoride'], '8964000100159'],
  ['Laundry Detergent 2kg', 'Surf Excel', 'Household', 1150, 12, ['Surfactants', 'Enzymes', 'Fragrance'], '8964000100166'],
  ['Chicken Nuggets 500g', 'K&Ns', 'Frozen', 640, 7, ['Chicken', 'Wheat flour', 'Spices', 'Vegetable oil'], '8964000100173'],
];
const NAMES = ['Muhammad Talha', 'Ayesha Khan', 'Hamza Ali', 'Fatima Noor', 'Usman Sheikh', 'Zainab Raza', 'Bilal Ahmed', 'Hira Malik',
  'Saad Hussain', 'Maryam Siddiqui', 'Ali Raza', 'Sana Iqbal', 'Daniyal Qureshi', 'Iqra Farooq', 'Omar Baig', 'Noor Fatima', 'Haris Javed',
  'Areeba Shah', 'Taha Memon', 'Laiba Chaudhry'];
const PAY = ['Debit/Credit Card', 'Bank Card', 'Other Payment Method'];
const TOPICS = {
  product: ['What is in the Kurkure Chutney?', 'Does this shampoo contain sulfates?', 'Is this milk lactose free?'],
  discount: ['What products are on discount?', 'Any offers on beverages today?'],
  alternatives: ['Show cheaper alternatives to Pepsi', 'Any juice around Rs. 350?'],
  bill: ['How much discount did I get?', 'Help me understand my bill', 'Why is my total Rs. 1,850?'],
};

export async function seed() {
  const printed = [];
  // ---- staff (the only accounts that can ever sign in to this dashboard) ----
  const adminPw = config.seedAdminPassword || randomPassword();
  const users = [{
    name: 'Super Admin', email: config.seedAdminEmail.toLowerCase(), role: 'super_admin', status: 'active',
    passwordHash: await hashPassword(adminPw), mustChangePassword: !config.seedAdminPassword, mfaEnabled: false, failedLogins: 0,
  }];
  printed.push([config.seedAdminEmail, 'super_admin', config.seedAdminPassword ? '(the password you set in SEED_ADMIN_PASSWORD)' : adminPw]);
  if (!config.prod) {
    for (const [name, email, role] of [['Maha Tariq', 'manager@scartigo.com', 'store_manager'], ['Imran Yousuf', 'inventory@scartigo.com', 'inventory_clerk'], ['Rabia Anwar', 'support@scartigo.com', 'support_agent']]) {
      const pw = randomPassword();
      users.push({ name, email, role, status: 'active', passwordHash: await hashPassword(pw), mustChangePassword: false, mfaEnabled: false, failedLogins: 0 });
      printed.push([email, role, pw]);
    }
  }
  const stamp = (r) => ({ id: crypto.randomUUID(), createdAt: iso(Date.now() - 90 * DAY), updatedAt: iso(Date.now()), ...r });
  bulkInsert('users', users.map(stamp));
  bulkInsert('sessions', []); bulkInsert('audit', []); bulkInsert('stockMovements', []);

  col('categories'); bulkInsert('categories', CATEGORIES.map(([name, color]) => stamp({ name, color, description: `${name} section`, active: true })));
  bulkInsert('products', PRODUCTS.map(([name, brand, category, price, discountPercentage, ingredients, barcode], i) => stamp({
    name, brand, category, price, discountPercentage, ingredients, barcode, image: '',
    description: `${brand} ${name} — available in-store at Scartigo partner marts.`,
    stock: i % 7 === 3 ? rnd(0, 6) : rnd(25, 220), lowStockThreshold: 15, available: true,
  })));
  const products = col('products').all();

  bulkInsert('customers', NAMES.concat(NAMES.slice(0, 12).map((n) => n.split(' ')[0] + ' ' + pick(['Butt', 'Mirza', 'Khattak', 'Lodhi']))).map((name, i) => stamp({
    name, email: `${name.toLowerCase().replace(/[^a-z]+/g, '.')}${i}@example.com`, phone: `+92 3${rnd(0, 4)}${rnd(0, 9)} ${rnd(1000000, 9999999)}`,
    status: i === 9 ? 'blocked' : 'active', createdAt: iso(Date.now() - rnd(5, 200) * DAY),
  })));
  const customers = col('customers').all();

  // ---- orders: same maths as the app (subtotal, discount, total) ----
  const orders = [];
  for (let n = 0; n < 240; n++) {
    const t = Date.now() - Math.random() ** 1.4 * 75 * DAY;
    const lines = [...new Set(Array.from({ length: rnd(1, 6) }, () => pick(products)))].map((p) => {
      const quantity = rnd(1, 3), gross = p.price * quantity, disc = gross * (p.discountPercentage / 100);
      return { productId: p.id, name: p.name, category: p.category, unitPrice: p.price, discountPercentage: p.discountPercentage, quantity, lineTotal: Math.round(gross - disc) };
    });
    const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
    const total = lines.reduce((s, l) => s + l.lineTotal, 0);
    const roll = Math.random();
    const paymentStatus = roll < 0.03 ? 'failed' : roll < 0.07 ? 'refunded' : 'paid';
    orders.push({
      id: crypto.randomUUID(), orderNo: `SC-${10000 + n}`, customerId: pick(customers).id, items: lines, subtotal, discount: subtotal - total, total,
      paymentMethod: pick(PAY), paymentStatus, status: paymentStatus === 'paid' ? 'completed' : paymentStatus === 'refunded' ? 'refunded' : 'cancelled',
      createdAt: iso(t), updatedAt: iso(t),
    });
  }
  bulkInsert('orders', orders.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));

  // ---- scans ----
  bulkInsert('scans', Array.from({ length: 700 }, () => {
    const t = Date.now() - Math.random() ** 1.5 * 45 * DAY, ok = Math.random() > 0.08, p = pick(products);
    return { id: crypto.randomUUID(), barcode: ok ? p.barcode : `89640009${rnd(10000, 99999)}`, productName: ok ? p.name : 'Unknown product',
      result: ok ? 'found' : 'not_found', addedToCart: ok && Math.random() > 0.22, createdAt: iso(t) };
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));

  // ---- Scart AI conversations ----
  const topicKeys = Object.keys(TOPICS);
  bulkInsert('aiChats', Array.from({ length: 64 }, () => {
    const topic = pick(topicKeys), t = Date.now() - Math.random() * 30 * DAY, q = pick(TOPICS[topic]);
    return { id: crypto.randomUUID(), customerId: pick(customers).id, topic, createdAt: iso(t), helpful: Math.random() > 0.2 ? Math.random() > 0.15 : null,
      flagged: Math.random() < 0.06, avgResponseMs: rnd(600, 2400),
      messages: [{ role: 'user', text: q }, { role: 'assistant', text: 'Sure — here is what I found for you in the Scartigo inventory.' }, ...(Math.random() > 0.5 ? [{ role: 'user', text: 'Thanks! Anything cheaper?' }, { role: 'assistant', text: 'Yes, these alternatives are available at a lower price.' }] : [])] };
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  bulkInsert('aiConfig', [stamp({ enabled: true, tone: 'friendly', blockedTopics: ['medical advice', 'politics'],
    quickPrompts: ['What products are on discount?', 'Show cheaper alternatives', "What's in this product?", 'Help me understand my bill'] })]);

  bulkInsert('offers', [
    stamp({ name: 'Cool Drinks Weekend', description: '20% off all beverages', type: 'percentage', value: 20, category: 'Beverages', startsAt: iso(Date.now() - 2 * DAY), endsAt: iso(Date.now() + 5 * DAY), active: true }),
    stamp({ name: 'Snack Attack', description: 'Rs. 30 off selected snacks', type: 'flat', value: 30, category: 'Snacks', startsAt: iso(Date.now() - 10 * DAY), endsAt: iso(Date.now() + 10 * DAY), active: true }),
    stamp({ name: 'Monthly Grocery Saver', description: '6% off rice and oil', type: 'percentage', value: 6, category: 'Grocery', startsAt: iso(Date.now() - 20 * DAY), endsAt: iso(Date.now() - 1 * DAY), active: false }),
  ]);
  bulkInsert('notifications', [
    stamp({ title: '20% OFF on your favorite beverages', message: 'Cool Drinks Weekend is live. Scan and save in-store.', type: 'discount', audience: 'all', status: 'sent', sentAt: iso(Date.now() - 2 * DAY), sentBy: 'admin' }),
    stamp({ title: 'Picked for you', message: 'New recommendations based on your shopping activity.', type: 'recommendation', audience: 'active_30d', status: 'sent', sentAt: iso(Date.now() - 6 * DAY), sentBy: 'admin' }),
  ]);
  bulkInsert('settings', [stamp({ storeName: 'Scartigo Smart Mart', currency: 'Rs.', taxRate: 0, lowStockDefault: 15, sessionTimeoutMin: 15, enforceMfa: config.prod, maintenanceMode: false })]);

  if (!config.seedDemo) ['products', 'customers', 'orders', 'scans', 'aiChats', 'offers', 'notifications'].forEach((n) => bulkInsert(n, []));

  console.log('\n================ FIRST-RUN ACCOUNTS (shown once — save them now) ================');
  printed.forEach(([e, r, p]) => console.log(`  ${r.padEnd(16)} ${e.padEnd(28)} ${p}`));
  console.log('==================================================================================');
}
