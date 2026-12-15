import { config } from './config.js';
import { load, isEmpty, flush } from './db.js';
import { seed } from './seed.js';
import { buildApp } from './app.js';

load();
if (isEmpty()) { await seed(); flush(); }
buildApp().listen(config.port, config.host, () =>
  console.log(`\nScartigo Admin API ready on http://localhost:${config.port}  (${config.env})\n`));
