// Decipher UF – serverdel på Cloudflare Workers med D1-databas.
// Ersätter Supabase. Endpoints:
//   POST /api/orders                 kassan sparar en beställning (pris räknas här)
//   POST /api/checkout               skapar Stripe Checkout för en sparad beställning
//   POST /api/stripe-webhook         Stripe meddelar betalning (signaturen verifieras)
//   POST /api/confirm                reserv: kontrollerar betalningen när kunden kommer tillbaka
//   POST /api/admin/login            inloggning till adminpanelen
//   GET  /api/admin/orders           lista beställningar (kräver inloggning)
//   POST /api/admin/orders/shipped   markera skickad / inte skickad (kräver inloggning)
//   POST /api/discount               kontrollera en rabattkod (fri frakt)
//   GET  /api/reviews                publicerade recensioner (för hemsidan)
//   POST /api/reviews                ny recension; bara den som köpt och betalat (e-post + postnummer)
//   GET  /api/admin/reviews          alla recensioner (kräver inloggning)
//   POST /api/admin/reviews/status   publicera / dölj (kräver inloggning)
//   POST /api/admin/reviews/delete   ta bort (kräver inloggning)
//
// Bindningar och hemligheter (Cloudflare → Workers → decipher-api → Settings):
//   DB                     D1-databasen decipher-uf
//   STRIPE_SECRET_KEY      Stripe-nyckel (helst begränsad, rk_, med Checkout Sessions: Write)
//   STRIPE_WEBHOOK_SECRET  signeringsnyckel för Stripe-webhooken
//   SESSION_SECRET         slumpad nyckel som signerar inloggningar

const UNIT_PRICE = 249;
const SHIPPING = 49;
const SITE = "https://decipheruf.se";
const STRIPE_VERSION = "2026-11-18.endive";
const INTEGRATION_ID = "decipher-checkout-qkzmvbtr";
const ALLOWED_ORIGINS = ["https://decipheruf.se", "https://www.decipheruf.se", "https://elevatestudio018.github.io"];
const SESSION_HOURS = 12;
const enc = new TextEncoder();
// Stripe-nyckeln får heta STRIPE_SECRET_KEY eller STRIPE_SECRET_KEY_sandbox (testnyckel).
const stripeKey = (env) => env.STRIPE_SECRET_KEY || env.STRIPE_SECRET_KEY_sandbox || "";

/* ---------- hjälpfunktioner ---------- */
function corsHeaders(req) {
  const o = req.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": o && ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
function json(req, body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(req), "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
}
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, enc.encode(data));
}
async function pbkdf2(password, saltHex, iterations) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}
function newOrderNo() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const r = crypto.getRandomValues(new Uint8Array(6));
  return "DEC-" + [...r].map((x) => chars[x % chars.length]).join("");
}
const clean = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function stripe(env, path, { method = "GET", body, idem } = {}) {
  const headers = { Authorization: `Bearer ${stripeKey(env)}`, "Stripe-Version": STRIPE_VERSION };
  if (body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idem) headers["Idempotency-Key"] = idem;
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { method, headers, body });
  const data = await r.json();
  if (!r.ok) {
    const err = new Error(data?.error?.message || `Stripe ${r.status}`);
    // Felkod som går att visa utan att avslöja något: behörighet, fel nyckel eller annat.
    err.code = r.status === 401 ? "stripe_nyckel_ogiltig" : r.status === 403 || /permission/i.test(err.message) ? "stripe_behorighet_saknas" : "stripe_fel";
    throw err;
  }
  return data;
}

/* ---------- inloggning ---------- */
async function signSession(env, username) {
  const payload = b64url(enc.encode(JSON.stringify({ u: username, exp: Date.now() + SESSION_HOURS * 3600e3 })));
  return payload + "." + b64url(await hmac(env.SESSION_SECRET, payload));
}
async function readSession(env, req) {
  const auth = req.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !env.SESSION_SECRET) return null;
  if (!safeEqual(sig, b64url(await hmac(env.SESSION_SECRET, payload)))) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
    if (!s.u || Date.now() > s.exp) return null;
    const row = await env.DB.prepare("SELECT username FROM admins WHERE username = ?1").bind(s.u).first();
    return row ? s.u : null;
  } catch { return null; }
}

/* ---------- rabattkoder ---------- */
const normCode = (v) => clean(v, 40).toUpperCase().replace(/\s/g, "");
async function findCode(env, raw) {
  const code = normCode(raw);
  if (!code) return null;
  return await env.DB.prepare("SELECT code, kind FROM discount_codes WHERE code = ?1 AND active = 1").bind(code).first();
}
async function checkDiscount(req, env) {
  const b = await req.json().catch(() => ({}));
  const c = await findCode(env, b.code);
  if (!c) {
    await new Promise((r) => setTimeout(r, 300));
    return json(req, { error: "Rabattkoden gäller inte." }, 404);
  }
  return json(req, { code: c.code, free_shipping: c.kind === "fri_frakt" });
}

/* ---------- endpoints ---------- */
async function createOrder(req, env) {
  const b = await req.json().catch(() => ({}));
  const qty = Number(b.qty);
  const email = clean(b.email, 200), phone = clean(b.phone, 30);
  const first = clean(b.first_name, 100), last = clean(b.last_name, 100);
  const address = clean(b.address, 200), address2 = clean(b.address2, 200);
  const zip = clean(b.zip, 10), city = clean(b.city, 100);
  if (!Number.isInteger(qty) || qty < 1 || qty > 10) return json(req, { error: "Ogiltigt antal" }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json(req, { error: "Ogiltig e-post" }, 400);
  if (!first || !last || !address || !city) return json(req, { error: "Uppgifter saknas" }, 400);
  if (!/^\d{5}$/.test(zip.replace(/\s/g, ""))) return json(req, { error: "Ogiltigt postnummer" }, 400);

  let shipping = SHIPPING, discount = null;
  if (b.discount_code) {
    const c = await findCode(env, b.discount_code);
    if (!c) return json(req, { error: "Rabattkoden gäller inte.", code: "rabattkod" }, 400);
    discount = c.code;
    if (c.kind === "fri_frakt") shipping = 0;
  }
  const total = qty * UNIT_PRICE + shipping;
  const paymentStatus = b.test === true ? "test" : "väntar";
  for (let attempt = 0; attempt < 5; attempt++) {
    const orderNo = newOrderNo();
    try {
      await env.DB.prepare(
        `INSERT INTO orders (id, order_no, qty, unit_price, shipping, total, email, phone, first_name, last_name, address, address2, zip, city, payment_status, discount_code)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`
      ).bind(crypto.randomUUID(), orderNo, qty, UNIT_PRICE, shipping, total, email, phone, first, last, address, address2 || null, zip, city, paymentStatus, discount).run();
      return json(req, { order_no: orderNo, total, shipping });
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  return json(req, { error: "Kunde inte skapa ordernummer" }, 500);
}

async function createCheckout(req, env) {
  if (!stripeKey(env)) return json(req, { error: "Betalningen är inte konfigurerad" }, 503);
  const { order_no } = await req.json().catch(() => ({}));
  if (typeof order_no !== "string" || !/^DEC-[A-Z0-9]{6}$/.test(order_no)) return json(req, { error: "Ogiltigt ordernummer" }, 400);
  const o = await env.DB.prepare("SELECT * FROM orders WHERE order_no = ?1").bind(order_no).first();
  if (!o) return json(req, { error: "Hittade inte beställningen" }, 404);
  if (o.payment_status === "betald") return json(req, { error: "Beställningen är redan betald" }, 409);
  if (Date.now() - Date.parse(o.created_at) > 24 * 3600e3) return json(req, { error: "Beställningen är för gammal, gör en ny" }, 410);

  if (o.total !== o.qty * o.unit_price + o.shipping) throw Object.assign(new Error("Beloppet stämmer inte"), { code: "belopp_avviker" });
  const p = new URLSearchParams();
  p.set("mode", "payment");
  // Namn och belopp skickas direkt (från databasen), så inga produkter behöver finnas i Stripe-kontot.
  p.set("line_items[0][price_data][currency]", "sek");
  p.set("line_items[0][price_data][unit_amount]", String(o.unit_price * 100));
  p.set("line_items[0][price_data][product_data][name]", o.product || "Valborgsmordet");
  p.set("line_items[0][price_data][product_data][description]", "Mordgåta som utspelar sig i Uppsala");
  p.set("line_items[0][quantity]", String(o.qty));
  if (o.shipping > 0) {
    p.set("line_items[1][price_data][currency]", "sek");
    p.set("line_items[1][price_data][unit_amount]", String(o.shipping * 100));
    p.set("line_items[1][price_data][product_data][name]", "Frakt PostNord");
    p.set("line_items[1][quantity]", "1");
  }
  if (o.discount_code) p.set("metadata[rabattkod]", o.discount_code);
  p.set("customer_email", o.email);
  p.set("client_reference_id", o.order_no);
  p.set("metadata[order_no]", o.order_no);
  p.set("payment_intent_data[metadata][order_no]", o.order_no);
  p.set("payment_intent_data[description]", `Decipher UF ${o.order_no}`);
  p.set("locale", "sv");
  p.set("success_url", `${SITE}/?betalning=klar&session_id={CHECKOUT_SESSION_ID}#tack`);
  p.set("cancel_url", `${SITE}/#kassa`);
  p.set("integration_identifier", INTEGRATION_ID);
  const session = await stripe(env, "checkout/sessions", { method: "POST", body: p, idem: `checkout-${o.order_no}` });
  await env.DB.prepare("UPDATE orders SET stripe_session_id = ?1 WHERE id = ?2").bind(session.id, o.id).run();
  return json(req, { url: session.url });
}

// Reserv till webhooken: när kunden kommer tillbaka kontrolleras betalningen direkt hos Stripe.
async function confirmPayment(req, env) {
  if (!stripeKey(env)) return json(req, { error: "Betalningen är inte konfigurerad" }, 503);
  const { session_id } = await req.json().catch(() => ({}));
  if (typeof session_id !== "string" || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(session_id)) return json(req, { error: "Ogiltig session" }, 400);
  const s = await stripe(env, `checkout/sessions/${session_id}`);
  const orderNo = s.client_reference_id;
  if (!orderNo) return json(req, { error: "Okänd beställning" }, 404);
  const paid = s.payment_status && s.payment_status !== "unpaid";
  if (paid) {
    await env.DB.prepare("UPDATE orders SET payment_status = 'betald', paid_at = ?1, stripe_session_id = ?2 WHERE order_no = ?3 AND payment_status <> 'betald'")
      .bind(new Date().toISOString(), s.id, orderNo).run();
  }
  return json(req, { order_no: orderNo, paid: !!paid });
}

async function stripeWebhook(req, env) {
  const payload = await req.text();
  const header = req.headers.get("stripe-signature") || "";
  const t = (header.split(",").find((kv) => kv.trim().startsWith("t=")) || "").trim().slice(2);
  const sigs = header.split(",").filter((kv) => kv.trim().startsWith("v1=")).map((kv) => kv.trim().slice(3));
  if (!env.STRIPE_WEBHOOK_SECRET || !t || !sigs.length || Math.abs(Date.now() / 1000 - Number(t)) > 300) return new Response("Invalid signature", { status: 400 });
  const expected = hex(await hmac(env.STRIPE_WEBHOOK_SECRET, `${t}.${payload}`));
  if (!sigs.some((s) => safeEqual(s, expected))) return new Response("Invalid signature", { status: 400 });

  const event = JSON.parse(payload);
  const s = event?.data?.object || {};
  const orderNo = s.client_reference_id || s.metadata?.order_no;
  if (orderNo && (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded")) {
    // Bara betald när pengarna faktiskt är dragna (fördröjda betalmetoder kan fortfarande vara obetalda).
    if (s.payment_status && s.payment_status !== "unpaid") {
      await env.DB.prepare("UPDATE orders SET payment_status = 'betald', paid_at = ?1, stripe_session_id = ?2 WHERE order_no = ?3 AND payment_status <> 'betald'")
        .bind(new Date().toISOString(), s.id, orderNo).run();
    }
  } else if (orderNo && event.type === "checkout.session.async_payment_failed") {
    await env.DB.prepare("UPDATE orders SET payment_status = 'misslyckad', stripe_session_id = ?1 WHERE order_no = ?2 AND payment_status <> 'betald'")
      .bind(s.id, orderNo).run();
  }
  return new Response(JSON.stringify({ received: true }), { headers: { "Content-Type": "application/json" } });
}

async function adminLogin(req, env) {
  const { username, password } = await req.json().catch(() => ({}));
  const u = clean(username, 100).toLowerCase();
  const row = u ? await env.DB.prepare("SELECT * FROM admins WHERE username = ?1").bind(u).first() : null;
  // Räkna hashen även när användaren saknas, så att svarstiden inte avslöjar vilka användare som finns.
  const h = await pbkdf2(typeof password === "string" ? password : "", row ? row.salt : "00".repeat(16), row ? row.iterations : 100000);
  if (!row || !safeEqual(h, row.hash)) {
    await new Promise((r) => setTimeout(r, 400));
    return json(req, { error: "Fel användarnamn eller lösenord" }, 401);
  }
  return json(req, { token: await signSession(env, row.username), username: row.username });
}

async function adminOrders(req, env) {
  const user = await readSession(env, req);
  if (!user) return json(req, { error: "Inte inloggad" }, 401);
  // Adminpanelen visar bara betalda beställningar. Påbörjade köp som aldrig betalades ligger kvar i databasen men syns inte.
  const { results } = await env.DB.prepare("SELECT * FROM orders WHERE payment_status = 'betald' ORDER BY created_at DESC LIMIT 1000").all();
  return json(req, { orders: results, username: user });
}

async function adminShipped(req, env) {
  const user = await readSession(env, req);
  if (!user) return json(req, { error: "Inte inloggad" }, 401);
  const { id, shipped } = await req.json().catch(() => ({}));
  if (typeof id !== "string") return json(req, { error: "Ogiltig beställning" }, 400);
  const now = new Date().toISOString(); // datumstämpeln sätts av servern
  if (shipped) await env.DB.prepare("UPDATE orders SET status = 'skickad', shipped_at = ?1, shipped_by = ?2 WHERE id = ?3").bind(now, user, id).run();
  else await env.DB.prepare("UPDATE orders SET status = 'ny', shipped_at = NULL, shipped_by = NULL WHERE id = ?1").bind(id).run();
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?1").bind(id).first();
  if (!order) return json(req, { error: "Hittade inte beställningen" }, 404);
  return json(req, { order });
}

/* ---------- recensioner ---------- */
// Publika: bara publicerade, och bara namn, betyg, text och datum (inget om beställningen).
async function listReviews(req, env) {
  const { results } = await env.DB.prepare(
    "SELECT name, rating, text, created_at FROM reviews WHERE status = 'publicerad' ORDER BY created_at DESC LIMIT 200"
  ).all();
  const count = results.length;
  const avg = count ? Math.round((results.reduce((a, r) => a + r.rating, 0) / count) * 10) / 10 : null;
  return json(req, { reviews: results, count, avg });
}

async function createReview(req, env) {
  const b = await req.json().catch(() => ({}));
  const email = clean(b.email, 200).toLowerCase();
  const zip = clean(b.zip, 10).replace(/\s/g, "");
  const name = clean(b.name, 60), text = clean(b.text, 1500);
  const rating = Number(b.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json(req, { error: "Välj ett betyg mellan 1 och 5." }, 400);
  if (name.length < 2) return json(req, { error: "Skriv ett namn som kan visas." }, 400);
  if (text.length < 10) return json(req, { error: "Skriv några ord om vad ni tyckte." }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || !/^\d{5}$/.test(zip)) return json(req, { error: "Kontrollera e-post och postnummer." }, 400);
  // Hitta ett betalt köp med samma e-post och postnummer som ännu inte har en recension.
  const order = await env.DB.prepare(
    `SELECT o.id FROM orders o LEFT JOIN reviews r ON r.order_id = o.id
     WHERE lower(o.email) = ?1 AND replace(o.zip, ' ', '') = ?2 AND o.payment_status = 'betald' AND r.id IS NULL
     ORDER BY o.created_at DESC LIMIT 1`
  ).bind(email, zip).first();
  if (!order) {
    await new Promise((r) => setTimeout(r, 400));
    return json(req, { error: "Vi hittar inget köp med den e-postadressen och det postnumret som inte redan har en recension. Använd samma uppgifter som när ni beställde." }, 404);
  }
  await env.DB.prepare("INSERT INTO reviews (id, order_id, name, rating, text) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), order.id, name, rating, text).run();
  return json(req, { ok: true });
}

async function adminReviews(req, env) {
  const user = await readSession(env, req);
  if (!user) return json(req, { error: "Inte inloggad" }, 401);
  const { results } = await env.DB.prepare(
    `SELECT r.*, o.order_no, o.first_name, o.last_name, o.email FROM reviews r JOIN orders o ON o.id = r.order_id ORDER BY r.created_at DESC LIMIT 1000`
  ).all();
  return json(req, { reviews: results });
}

async function adminReviewStatus(req, env) {
  const user = await readSession(env, req);
  if (!user) return json(req, { error: "Inte inloggad" }, 401);
  const { id, status } = await req.json().catch(() => ({}));
  if (typeof id !== "string" || !["publicerad", "dold"].includes(status)) return json(req, { error: "Ogiltig ändring" }, 400);
  await env.DB.prepare("UPDATE reviews SET status = ?1, reviewed_at = ?2, reviewed_by = ?3 WHERE id = ?4").bind(status, new Date().toISOString(), user, id).run();
  const review = await env.DB.prepare("SELECT * FROM reviews WHERE id = ?1").bind(id).first();
  if (!review) return json(req, { error: "Hittade inte recensionen" }, 404);
  return json(req, { review });
}

async function adminReviewDelete(req, env) {
  const user = await readSession(env, req);
  if (!user) return json(req, { error: "Inte inloggad" }, 401);
  const { id } = await req.json().catch(() => ({}));
  if (typeof id !== "string") return json(req, { error: "Ogiltig recension" }, 400);
  await env.DB.prepare("DELETE FROM reviews WHERE id = ?1").bind(id).run();
  return json(req, { ok: true });
}

/* ---------- router ---------- */
export default {
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
    try {
      if (req.method === "POST" && pathname === "/api/orders") return await createOrder(req, env);
      if (req.method === "POST" && pathname === "/api/checkout") return await createCheckout(req, env);
      if (req.method === "POST" && pathname === "/api/stripe-webhook") return await stripeWebhook(req, env);
      if (req.method === "POST" && pathname === "/api/confirm") return await confirmPayment(req, env);
      if (req.method === "POST" && pathname === "/api/admin/login") return await adminLogin(req, env);
      if (req.method === "GET" && pathname === "/api/admin/orders") return await adminOrders(req, env);
      if (req.method === "POST" && pathname === "/api/admin/orders/shipped") return await adminShipped(req, env);
      if (req.method === "POST" && pathname === "/api/discount") return await checkDiscount(req, env);
      if (req.method === "GET" && pathname === "/api/reviews") return await listReviews(req, env);
      if (req.method === "POST" && pathname === "/api/reviews") return await createReview(req, env);
      if (req.method === "GET" && pathname === "/api/admin/reviews") return await adminReviews(req, env);
      if (req.method === "POST" && pathname === "/api/admin/reviews/status") return await adminReviewStatus(req, env);
      if (req.method === "POST" && pathname === "/api/admin/reviews/delete") return await adminReviewDelete(req, env);
      if (pathname === "/" || pathname === "/api") return json(req, { ok: true, service: "decipher-api" });
      return json(req, { error: "Hittades inte" }, 404);
    } catch (e) {
      console.error(pathname, e && e.message);
      if (pathname === "/api/stripe-webhook") return new Response("Error", { status: 500 }); // Stripe försöker igen
      return json(req, { error: "Något gick fel. Försök igen.", code: (e && e.code) || "serverfel" }, 500);
    }
  },
};
