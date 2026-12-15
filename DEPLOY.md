# Deploying Scartigo Admin

One service runs everything: the Node API **and** the built React site (same origin, so the secure login cookie works).

## Secrets you need (generate once, keep safe)
```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"    # ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))" # JWT_ACCESS_SECRET (run again for JWT_REFRESH_SECRET)
```
Also choose `SEED_ADMIN_EMAIL` and a strong `SEED_ADMIN_PASSWORD` (12+ chars, upper, lower, number, symbol).

## Option A – Render (easiest, no server to manage)
1. Put this folder in a **private** GitHub repository (`.gitignore` already excludes secrets and data).
2. Render.com → New → **Blueprint** → select the repo. It reads `render.yaml`.
3. Fill the prompted variables (ENCRYPTION_KEY, SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD). Leave CLIENT_ORIGIN empty to use the free `*.onrender.com` address, or set it to your own domain after adding it under Settings → Custom Domains.
4. Deploy. Open the URL, sign in, and set up two-factor when asked.
Note: the data file lives on a persistent disk, which needs a paid instance (Starter). A free instance loses data on every restart.

## Option B – Any server with Docker
```
docker build -t scartigo-admin .
docker run -d --name scartigo --restart unless-stopped -p 127.0.0.1:4000:4000 -v scartigo-data:/data \
  -e NODE_ENV=production -e TRUST_PROXY=1 -e SEED_DEMO=false \
  -e CLIENT_ORIGIN=https://admin.yourstore.com \
  -e JWT_ACCESS_SECRET=... -e JWT_REFRESH_SECRET=... -e ENCRYPTION_KEY=... \
  -e SEED_ADMIN_EMAIL=you@yourstore.com -e SEED_ADMIN_PASSWORD='...' scartigo-admin
```
Then put HTTPS in front (Caddy is simplest: `admin.yourstore.com { reverse_proxy 127.0.0.1:4000 }`).

## Option C – Windows PC
`npm run build` at the project root, set `server/.env` for production, run `node server/src/index.js`, and expose it with Cloudflare Tunnel.

## Environment variables
| Name | Purpose |
|---|---|
| NODE_ENV=production | enables secure cookies, forces 2FA for admins, serves the site |
| CLIENT_ORIGIN | exact public URL, e.g. https://admin.yourstore.com |
| TRUST_PROXY=1 | behind Render/nginx/Caddy so rate limits use the real IP |
| JWT_ACCESS_SECRET / JWT_REFRESH_SECRET / ENCRYPTION_KEY | required; the app refuses to start without them |
| SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD | first admin, created only on first start |
| SEED_DEMO=false | start with an empty store (no sample data) |
| DATA_DIR | where db.json is stored (use the persistent disk path) |

## After going live
- Back up `db.json` daily. Run a **single instance** only (file storage can't be shared).
- Move to PostgreSQL before heavy use or before the mobile app writes live data.
- Run `npm audit`, remove unused staff accounts, and get a security review before storing real customer data.
