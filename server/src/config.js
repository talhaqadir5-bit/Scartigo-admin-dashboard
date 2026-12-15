import 'dotenv/config';
import crypto from 'node:crypto';

const env = process.env.NODE_ENV || 'development';
const prod = env === 'production';

function secret(name, devFallback, minLen = 32) {
  const v = process.env[name];
  if (v) {
    if (v.length < minLen) throw new Error(`${name} must be at least ${minLen} characters`);
    return v;
  }
  if (prod) throw new Error(`Missing required environment variable ${name}`);
  return devFallback;
}

export const config = {
  env,
  prod,
  port: Number(process.env.PORT || 4000),
  host: process.env.HOST || '0.0.0.0',
  clientOrigin: process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`)
    || 'http://localhost:5173',
  // Vercel functions can only write to /tmp, which is temporary and not shared between instances.
  dataDir: process.env.DATA_DIR || (process.env.VERCEL ? '/tmp/scartigo-data' : 'data'),
  seedDemo: process.env.SEED_DEMO !== 'false',
  trustProxy: Number(process.env.TRUST_PROXY || 0),
  accessSecret: secret('JWT_ACCESS_SECRET', 'dev-only-access-secret-do-not-use-in-prod-0001'),
  refreshSecret: secret('JWT_REFRESH_SECRET', 'dev-only-refresh-secret-do-not-use-in-prod-0002'),
  // AES-256-GCM key for TOTP secrets
  encKey: process.env.ENCRYPTION_KEY
    ? Buffer.from(process.env.ENCRYPTION_KEY, 'base64')
    : prod
      ? (() => { throw new Error('Missing required environment variable ENCRYPTION_KEY'); })()
      : crypto.createHash('sha256').update('dev-only-encryption-key').digest(),
  accessTtl: '15m',
  mfaTtl: '5m',
  refreshTtlMs: 7 * 24 * 60 * 60 * 1000,
  maxFailedLogins: 5,
  lockoutMs: 15 * 60 * 1000,
  bcryptCost: 12,
  seedAdminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@scartigo.com',
  seedAdminPassword: process.env.SEED_ADMIN_PASSWORD || '',
};
if (config.encKey.length !== 32) throw new Error('ENCRYPTION_KEY must decode to exactly 32 bytes');
