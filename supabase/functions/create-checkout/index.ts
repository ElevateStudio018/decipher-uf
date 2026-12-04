// Skapar en Stripe Checkout Session för en beställning som redan sparats av place_order.
// Belopp och antal läses från databasen, aldrig från webbläsaren.
const STRIPE_KEY = Deno.env.get("STRIPE_SECRET_KEY") ?? "";
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const SITE = "https://decipheruf.se";
const STRIPE_VERSION = "2026-11-18.endive";
const INTEGRATION_ID = "decipher-checkout-qkzmvbtr";
const ALLOWED_ORIGINS = ["https://decipheruf.se", "https://www.decipheruf.se", "https://elevatestudio018.github.io"];

function cors(origin: string | null) {
  const allow = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Vary": "Origin",
  };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors(origin), "Content-Type": "application/json" } });
}
async function stripe(path: string, init: { method?: string; body?: URLSearchParams; idem?: string } = {}) {
  const headers: Record<string, string> = { Authorization: `Bearer ${STRIPE_KEY}`, "Stripe-Version": STRIPE_VERSION };
  if (init.body) headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (init.idem) headers["Idempotency-Key"] = init.idem;
  const r = await fetch(`https://api.stripe.com/v1/${path}`, { method: init.method ?? "GET", headers, body: init.body });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error?.message ?? `Stripe ${r.status}`);
  return data;
}
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SB_SERVICE, Authorization: `Bearer ${SB_SERVICE}`, "Content-Type": "application/json", Prefer: "return=representation", ...(init.headers ?? {}) },
  });
  if (!r.ok) throw new Error(`DB ${r.status}`);
  return r.json();
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json({ error: "Metoden stöds inte" }, 405, origin);
  if (!STRIPE_KEY) return json({ error: "Betalningen är inte konfigurerad" }, 503, origin);
  try {
    const { order_no } = await req.json().catch(() => ({}));
    if (typeof order_no !== "string" || !/^DEC-[A-Z0-9]{6}$/.test(order_no)) return json({ error: "Ogiltigt ordernummer" }, 400, origin);

    const rows = await db(`orders?order_no=eq.${order_no}&select=id,order_no,qty,unit_price,shipping,total,email,payment_status,created_at`);
    const o = rows[0];
    if (!o) return json({ error: "Hittade inte beställningen" }, 404, origin);
    if (o.payment_status === "betald") return json({ error: "Beställningen är redan betald" }, 409, origin);
    if (Date.now() - new Date(o.created_at).getTime() > 1000 * 60 * 60 * 24) return json({ error: "Beställningen är för gammal, gör en ny" }, 410, origin);

    const prices = await stripe("prices?active=true&lookup_keys[]=valborgsmordet_sek&lookup_keys[]=frakt_postnord_sek");
    const game = prices.data.find((p: { lookup_key: string }) => p.lookup_key === "valborgsmordet_sek");
    const ship = prices.data.find((p: { lookup_key: string }) => p.lookup_key === "frakt_postnord_sek");
    if (!game || !ship) throw new Error("Priser saknas i Stripe");
    // Säkerhetskontroll: Stripes priser måste stämma med beloppet i databasen.
    if (game.unit_amount !== o.unit_price * 100 || ship.unit_amount !== o.shipping * 100 || o.total !== o.qty * o.unit_price + o.shipping) {
      throw new Error("Priset i Stripe stämmer inte med beställningen");
    }

    const p = new URLSearchParams();
    p.set("mode", "payment");
    p.set("line_items[0][price]", game.id);
    p.set("line_items[0][quantity]", String(o.qty));
    p.set("line_items[1][price]", ship.id);
    p.set("line_items[1][quantity]", "1");
    p.set("customer_email", o.email);
    p.set("client_reference_id", o.order_no);
    p.set("metadata[order_no]", o.order_no);
    p.set("metadata[order_id]", o.id);
    p.set("payment_intent_data[metadata][order_no]", o.order_no);
    p.set("payment_intent_data[description]", `Decipher UF ${o.order_no}`);
    p.set("locale", "sv");
    p.set("success_url", `${SITE}/?betalning=klar#tack`);
    p.set("cancel_url", `${SITE}/#kassa`);
    p.set("integration_identifier", INTEGRATION_ID);
    const session = await stripe("checkout/sessions", { method: "POST", body: p, idem: `checkout-${o.order_no}` });

    await db(`orders?id=eq.${o.id}`, { method: "PATCH", body: JSON.stringify({ stripe_session_id: session.id }) });
    return json({ url: session.url }, 200, origin);
  } catch (e) {
    console.error("create-checkout:", (e as Error).message);
    return json({ error: "Det gick inte att starta betalningen" }, 500, origin);
  }
});
