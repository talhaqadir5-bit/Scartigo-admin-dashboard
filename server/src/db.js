// Small document store behind a repository-style API.
// Routes only use col(name), which stays synchronous: the whole dataset is held in memory.
//
// Two backends:
//  - PostgreSQL (when DATABASE_URL / POSTGRES_URL is set; used on Vercel). The dataset is one
//    JSONB document with a version number. Each request first picks up any newer version, and
//    the changes it makes are written back before its response is sent. If another server
//    instance wrote in between, the request's changes are replayed onto the latest data.
//  - A local JSON file (DATA_DIR/db.json) for local development, Docker and Render.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

const DB_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
export const usingPostgres = !!DB_URL;

let data = {};
let version = 0;
let ops = [];       // changes made by the current request, replayed if another instance wrote first
export const uid = () => crypto.randomUUID();

// ---------------- in-memory collections ----------------
function apply(target, op) {
  target[op.name] ??= [];
  const list = target[op.name];
  if (op.t === 'insert') { if (!list.some((d) => d.id === op.row.id)) list.push(structuredClone(op.row)); }
  else if (op.t === 'update') { const r = list.find((d) => d.id === op.id); if (r) Object.assign(r, structuredClone(op.patch)); }
  else if (op.t === 'remove') { const i = list.findIndex((d) => d.id === op.id); if (i >= 0) list.splice(i, 1); }
  else if (op.t === 'removeWhere') target[op.name] = list.filter((d) => !op.fn(d));
  else if (op.t === 'bulk') target[op.name] = structuredClone(op.rows);
}
function record(op) { ops.push(op); if (!usingPostgres) persistFile(); }

export function col(name) {
  data[name] ??= [];
  const list = () => data[name];
  return {
    all: () => list(),
    get: (id) => list().find((d) => d.id === id) || null,
    where: (fn) => list().filter(fn),
    first: (fn) => list().find(fn) || null,
    insert(doc) {
      const now = new Date().toISOString();
      const row = { id: uid(), createdAt: now, updatedAt: now, ...doc };
      list().push(row);
      record({ t: 'insert', name, row: structuredClone(row) });
      return row;
    },
    update(id, patch) {
      const row = list().find((d) => d.id === id);
      if (!row) return null;
      const full = { ...patch, updatedAt: new Date().toISOString() };
      Object.assign(row, full);
      record({ t: 'update', name, id, patch: structuredClone(full) });
      return row;
    },
    remove(id) {
      const i = list().findIndex((d) => d.id === id);
      if (i < 0) return false;
      list().splice(i, 1);
      record({ t: 'remove', name, id });
      return true;
    },
    removeWhere(fn) {
      data[name] = list().filter((d) => !fn(d));
      record({ t: 'removeWhere', name, fn });
    },
  };
}
export const bulkInsert = (name, rows) => { data[name] = rows; record({ t: 'bulk', name, rows: structuredClone(rows) }); };
export const isEmpty = () => !data.users || data.users.length === 0;

// ---------------- file backend ----------------
const FILE = path.resolve(config.dataDir, 'db.json');
let timer = null;
function persistFile() { clearTimeout(timer); timer = setTimeout(flushFile, 150); }
function flushFile() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(data));
  fs.renameSync(FILE + '.tmp', FILE);
}

// ---------------- postgres backend ----------------
let pool = null;
async function getPool() {
  if (!pool) {
    const { default: pg } = await import('pg');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(DB_URL) || /host=\/|@\/|%2F/.test(DB_URL);
    pool = new pg.Pool({
      connectionString: DB_URL, max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000,
      ssl: local || /sslmode=disable/.test(DB_URL) ? false : { rejectUnauthorized: false },
    });
  }
  return pool;
}

/** Fetch the latest data if another instance changed it. */
async function refresh() {
  const p = await getPool();
  const { rows } = await p.query('SELECT version, CASE WHEN version <> $1 THEN data END AS data FROM app_state WHERE id = 1', [version]);
  if (rows[0] && Number(rows[0].version) !== version) { data = rows[0].data || {}; version = Number(rows[0].version); }
}

/** Write this request's changes. Runs under a row lock so instances never overwrite each other. */
async function commit() {
  if (!usingPostgres || ops.length === 0) { ops = []; return; }
  const mine = ops; ops = [];
  const p = await getPool();
  const c = await p.connect();
  try {
    await c.query('BEGIN');
    const { rows } = await c.query('SELECT version, CASE WHEN version <> $1 THEN data END AS data FROM app_state WHERE id = 1 FOR UPDATE', [version]);
    const dbVersion = Number(rows[0].version);
    if (dbVersion !== version) {           // someone else wrote first: replay our changes onto theirs
      data = rows[0].data || {};
      for (const op of mine) apply(data, op);
    }
    await c.query('UPDATE app_state SET data = $1, version = $2, updated_at = now() WHERE id = 1', [JSON.stringify(data), dbVersion + 1]);
    await c.query('COMMIT');
    version = dbVersion + 1;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    version = -1;                          // force a full reload on the next request
    throw e;
  } finally { c.release(); }
}

// ---------------- lifecycle ----------------
/** Load data at startup and seed it (once, across all instances) if it is empty. */
export async function init(seedFn) {
  if (!usingPostgres) {
    if (fs.existsSync(FILE)) data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (isEmpty()) { await seedFn(); flushFile(); }
    ops = [];
    return;
  }
  const p = await getPool();
  const c = await p.connect();
  try {
    // Several instances may start at once; a transaction-scoped advisory lock lets only one
    // create the table and seed (transaction-scoped, so it is safe behind a connection pooler).
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(727310)');
    await c.query(`CREATE TABLE IF NOT EXISTS app_state (
      id int PRIMARY KEY, version bigint NOT NULL DEFAULT 0, data jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now())`);
    await c.query('INSERT INTO app_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
    const { rows } = await c.query('SELECT version, data FROM app_state WHERE id = 1');
    data = rows[0].data || {};
    version = Number(rows[0].version);
    if (isEmpty()) {
      await seedFn();
      await c.query('UPDATE app_state SET data = $1, version = version + 1, updated_at = now() WHERE id = 1', [JSON.stringify(data)]);
      version += 1;
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    ops = [];
    c.release();
  }
}

// One request at a time per instance, so the shared in-memory data is never swapped mid-request.
let queue = Promise.resolve();
const lock = () => { let release; const ready = queue.then(() => {}); queue = new Promise((r) => { release = r; }); return ready.then(() => release); };

/** Express middleware: sync before the handler, save changes before the response leaves. */
export function storeMiddleware() {
  return async (req, res, next) => {
    if (!usingPostgres) return next();
    const release = await lock();
    let done = false;
    const finish = () => { if (!done) { done = true; ops = []; release(); } };
    res.on('close', finish);
    try { await refresh(); } catch (e) { finish(); return next(e); }
    ops = [];
    const end = res.end;
    res.end = function (...args) {
      res.end = end;
      commit().then(() => { finish(); end.apply(res, args); }, (e) => {
        console.error('Database write failed:', e);
        finish();
        if (!res.headersSent) {
          res.statusCode = 503;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          end.call(res, JSON.stringify({ error: 'Could not save your change. Please try again.' }));
        } else end.apply(res, args);
      });
      return res;
    };
    next();
  };
}

if (!usingPostgres) {
  process.on('SIGINT', () => { flushFile(); process.exit(0); });
  process.on('SIGTERM', () => { flushFile(); process.exit(0); });
}
