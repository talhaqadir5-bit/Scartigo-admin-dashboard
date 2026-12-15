// Tiny JSON-file datastore behind a repository-style API.
// Every route talks to collections through col(name) only, so swapping this file for
// PostgreSQL / MongoDB later does not require touching the routes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { config } from './config.js';
const FILE = path.resolve(config.dataDir, 'db.json');
let data = {};
let timer = null;

export function load() {
  if (fs.existsSync(FILE)) data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
}
export const isEmpty = () => !data.users || data.users.length === 0;

function persist() {
  clearTimeout(timer);
  timer = setTimeout(flush, 150);
}
export function flush() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(data));
  fs.renameSync(FILE + '.tmp', FILE);
}
process.on('SIGINT', () => { flush(); process.exit(0); });
process.on('SIGTERM', () => { flush(); process.exit(0); });

export const uid = () => crypto.randomUUID();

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
      persist();
      return row;
    },
    update(id, patch) {
      const row = list().find((d) => d.id === id);
      if (!row) return null;
      Object.assign(row, patch, { updatedAt: new Date().toISOString() });
      persist();
      return row;
    },
    remove(id) {
      const i = list().findIndex((d) => d.id === id);
      if (i < 0) return false;
      list().splice(i, 1);
      persist();
      return true;
    },
    removeWhere(fn) {
      data[name] = list().filter((d) => !fn(d));
      persist();
    },
  };
}
export const bulkInsert = (name, rows) => { data[name] = rows; persist(); };
