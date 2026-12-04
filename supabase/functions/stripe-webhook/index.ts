// Tar emot händelser från Stripe, verifierar signaturen och uppdaterar betalstatus.
const WEBHOOK_SECRET = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const TOLERANCE_SECONDS = 300;

function hex(buf: ArrayBuffer) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function verify(payload: string, header: string | null) {
  if (!header || !WEBHOOK_SECRET) return false;
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=", 2)).filter((x) => x.length === 2).map(([k, v]) => [k.trim(), v]));
  const t = parts["t"];
  const sigs = header.split(",").filter((kv) => kv.trim().startsWith("v1=")).map((kv) => kv.trim().slice(3));
  if (!t || !sigs.length) return false;
  if (Math.abs(Date.now() / 1000 - Number(t)) > TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)));
  return sigs.some((s) => safeEqual(s, expected));
}
async function updateOrder(orderNo: string, fields: Record<string, unknown>, onlyIfNotPaid = true) {
  const filter = `order_no=eq.${encodeURIComponent(orderNo)}${onlyIfNotPaid ? "&payment_status=neq.betald" : ""}`;
  const r = await fetch(`${SB_URL}/rest/v1/orders?${filter}`, {
    method: "PATCH",
    headers: { apikey: SB_SERVICE, Authorization: `Bearer ${SB_SERVICE}`, "Content-Type": "application/json", Prefer: "return=minimal" },
    body: JSON.stringify(fields),
  });
  if (!r.ok) throw new Error(`DB ${r.status}`);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const payload = await req.text();
  if (!(await verify(payload, req.headers.get("stripe-signature")))) return new Response("Invalid signature", { status: 400 });

  const event = JSON.parse(payload);
  const s = event?.data?.object ?? {};
  const orderNo: string | undefined = s.client_reference_id ?? s.metadata?.order_no;
  try {
    if (orderNo && (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded")) {
      // Markera bara som betald när pengarna faktiskt är dragna (inte för fördröjda betalmetoder som ännu är obetalda).
      if (s.payment_status && s.payment_status !== "unpaid") {
        await updateOrder(orderNo, { payment_status: "betald", paid_at: new Date().toISOString(), stripe_session_id: s.id });
      }
    } else if (orderNo && event.type === "checkout.session.async_payment_failed") {
      await updateOrder(orderNo, { payment_status: "misslyckad", stripe_session_id: s.id });
    }
  } catch (e) {
    console.error("stripe-webhook:", (e as Error).message);
    return new Response("Error", { status: 500 }); // Stripe försöker igen
  }
  return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
});
