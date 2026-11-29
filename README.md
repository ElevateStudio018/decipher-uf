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
