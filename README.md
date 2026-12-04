# Decipher UF

Hemsida och webbutik för mordgåtan *Valborg* (Fall 01) från Decipher UF.

- `index.html` – hela sajten: startsida, varukorg, kassa och orderbekräftelse
- `img/` – svartvita foton från Pexels

## Gå live med betalning

Sätt `stripePaymentLink` i `CONFIG` längst ner i `index.html` till er Stripe-betallänk. Tomt värde betyder testläge.
Fraktpris sätts i `CONFIG.shipping` (0 visas som "Ingår").

## Beställningar och adminpanel

- Kassan sparar varje beställning i Supabase-projektet **decipher-uf** (Stockholm) via funktionen `place_order`. Priset räknas i databasen.
- Adminpanelen ligger på **/admin** (decipheruf.se/admin). Där syns alla beställningar, och man bockar av dem som skickade. Datum och tid sparas automatiskt.
- Inloggning sker med Supabase Auth. Användarnamnet `admin` motsvarar `admin@decipheruf.se`. Byt lösenord under Authentication → Users i Supabase.
- Fler administratörer: skapa användaren i Supabase (Authentication → Users → Add user, kryssa i Auto Confirm) och lägg in dess id i tabellen `admins`.
- Databasstrukturen finns i `supabase/migrations/`.

## Betalning med Stripe

- Kassan sparar beställningen (`place_order`) och anropar sedan Edge Function `create-checkout`, som skapar en Stripe Checkout-session utifrån beställningen i databasen. Kunden betalar på Stripes betalsida och kommer tillbaka till `/?betalning=klar#tack`.
- Edge Function `stripe-webhook` tar emot `checkout.session.completed`, `checkout.session.async_payment_succeeded` och `checkout.session.async_payment_failed`, verifierar signaturen och sätter `payment_status` till `betald` (med `paid_at`) eller `misslyckad`.
- Priserna hämtas från Stripe via uppslagsnycklarna `valborgsmordet_sek` (249 kr) och `frakt_postnord_sek` (49 kr). Funktionen kontrollerar att de stämmer med beloppet i databasen.
- Hemligheter i Supabase (Edge Functions → Secrets): `STRIPE_SECRET_KEY` (helst en begränsad nyckel, `rk_`) och `STRIPE_WEBHOOK_SECRET` (signeringsnyckeln för webhooken).
- Betalmetoder styrs i Stripe under Settings → Payment methods (t.ex. kort, Klarna, Apple Pay). Koden låser inte betalmetoderna.
- `CONFIG.stripeCheckout` i `index.html` slår på eller av Stripe i kassan.
