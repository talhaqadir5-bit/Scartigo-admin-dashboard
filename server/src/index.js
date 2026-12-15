import { config } from './config.js';
import { load, isEmpty, flush } from './db.js';
import { seed } from './seed.js';
import { buildApp } from './app.js';

load();
if (isEmpty()) { await seed(); flush(); }
const app = buildApp();

// On Vercel the platform runs the exported app as a function; everywhere else (Docker, Render, local) we listen.
if (!process.env.VERCEL) {
  app.listen(config.port, config.host, () =>
    console.log(`\nScartigo Admin API ready on http://localhost:${config.port}  (${config.env})\n`));
}
export default app;
