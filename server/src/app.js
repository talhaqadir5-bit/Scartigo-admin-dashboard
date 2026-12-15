import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { storeMiddleware } from './db.js';
import { notFound, errorHandler } from './middleware/errors.js';
import { requireAuth } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import catalogRoutes from './routes/catalog.js';
import opsRoutes from './routes/operations.js';
import insightRoutes from './routes/insights.js';
import adminRoutes from './routes/admin.js';

export function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: config.prod ? { maxAge: 15552000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
  }));
  const SITE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', req.path.startsWith('/api') ? "default-src 'none'; frame-ancestors 'none'" : SITE_CSP);
    next();
  });
  app.use(cors({
    origin: config.clientOrigin, credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    maxAge: 600,
  }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  if (!config.prod) app.use(morgan('tiny'));

  // Global limiter; stricter ones are applied per-route in routes/auth.js
  app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down and try again shortly.' },
  }));
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.use('/api', storeMiddleware());   // Postgres: load latest data, save changes before responding

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRoutes);

  // Everything below requires authentication; each route then enforces its own permission.
  app.use('/api', requireAuth);
  app.use('/api', catalogRoutes);   // products, categories, inventory, offers
  app.use('/api', opsRoutes);       // orders, customers, scans, notifications
  app.use('/api', insightRoutes);   // analytics, reports, ai assistant
  app.use('/api', adminRoutes);     // staff, audit, settings

  // Production: this one service also serves the built React site (same origin => secure cookies just work)
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
  // (On Vercel the client is its own service, so dist is absent and this is skipped.)
  if (config.prod && fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (r, f) => f.endsWith('index.html') && r.setHeader('Cache-Control', 'no-store') }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
