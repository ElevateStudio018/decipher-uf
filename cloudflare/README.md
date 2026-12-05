# Serverdel på Cloudflare

- **Worker:** `decipher-api` (`worker.js`), adress https://decipher-api.per-j-mattsson.workers.dev
- **Databas:** Cloudflare D1 `decipher-uf` (`schema.sql`), kopplad till Workern som `DB`
- **Hemligheter** (Cloudflare → Workers & Pages → decipher-api → Settings → Variables and Secrets):
  - `SESSION_SECRET` – signerar inloggningar till adminpanelen (satt)
  - `STRIPE_WEBHOOK_SECRET` – signeringsnyckel för Stripe-webhooken (satt)
  - `STRIPE_SECRET_KEY` – Stripe-nyckel, helst begränsad (`rk_`) med Checkout Sessions: Write och Prices: Read
- **Administratörer** ligger i tabellen `admins` med lösenord som PBKDF2-hash.
- Uppladdning görs med Cloudflares API (`PUT /accounts/{id}/workers/scripts/decipher-api`) eller `wrangler deploy`.
