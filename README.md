# Decipher UF

Hemsida och webbutik för mordgåtan *Valborg* (Fall 01) från Decipher UF.

- `index.html` – hela sajten: startsida, varukorg, kassa och orderbekräftelse
- `img/` – svartvita foton från Pexels

## Gå live med betalning

Sätt `stripePaymentLink` i `CONFIG` längst ner i `index.html` till er Stripe-betallänk. Tomt värde betyder testläge.
Fraktpris sätts i `CONFIG.shipping` (0 visas som "Ingår").

## Beställningar, adminpanel och betalning

- Serverdelen är en Cloudflare Worker (`cloudflare/worker.js`) med D1-databasen `decipher-uf` (`cloudflare/schema.sql`). Se `cloudflare/README.md`.
- Kassan sparar beställningen (`POST /api/orders`, priset räknas i Workern) och skickar kunden till Stripe Checkout (`POST /api/checkout`).
- Betalstatus sätts till `betald` av Stripe-webhooken (`/api/stripe-webhook`) och, som reserv, när kunden kommer tillbaka (`/api/confirm`).
- Adminpanelen ligger på **/admin**. Där bockar man av beställningar som skickade, och datum och tid sparas automatiskt.
- `CONFIG.stripeCheckout` i `index.html` slår på eller av Stripe i kassan.
