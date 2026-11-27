# Decipher UF

Hemsida och webbutik för mordgåtan *Valborg* (Fall 01) från Decipher UF.

- `index.html` – hela sajten: startsida, varukorg, kassa och orderbekräftelse
- `img/` – svartvita foton från Pexels

## Gå live med betalning

Sätt `stripePaymentLink` i `CONFIG` längst ner i `index.html` till er Stripe-betallänk. Tomt värde betyder testläge.
Fraktpris sätts i `CONFIG.shipping` (0 visas som "Ingår").
