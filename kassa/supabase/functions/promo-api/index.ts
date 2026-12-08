// Kiddy POS — Kiddy TV uchun promo-kod API
// Kiddy TV boti/sayti bola yulduzchalarini kuponga almashtirganda shu yerga murojaat qiladi.
// Header: x-api-key: <Admin → Kiddy TV bo'limidagi kalit>.  "Verify JWT" o'chiriladi.
//
// POST {action:"create", kind:"sum"|"percent", value, valid_days?, min_sum?, phone?, note?, code?}
//      -> {code, valid_until}
// POST {action:"status", code} -> {code, used, valid_until, active}

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return keys.default ?? Object.values(keys)[0] ?? "";
  } catch { return ""; }
}
const db = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
const LIMITS = { sum: 200000, percent: 30 };   // bitta kupon chegarasi (xato yoki suiiste'mol bo'lmasin)

Deno.serve(async (req) => {
  try {
    if (req.method !== "POST") return json({ error: "POST" }, 405);
    const key = req.headers.get("x-api-key") ?? "";
    const { data: real } = await db.rpc("kp_promo_api_key");
    if (!real || key !== real) return json({ error: "forbidden" }, 403);
    const b = await req.json();

    if (b.action === "create") {
      const kind = b.kind === "percent" ? "percent" : "sum";
      const value = Number(b.value);
      if (!(value > 0) || value > LIMITS[kind]) return json({ error: `value 0..${LIMITS[kind]}` }, 400);
      let customer_id = null;
      if (b.phone) {
        let p = String(b.phone).replace(/[^\d]/g, ""); if (p.length === 9) p = "998" + p;
        const { data: c } = await db.from("customers").select("id").eq("phone", "+" + p).maybeSingle();
        customer_id = c?.id ?? null;
      }
      const { data: code, error } = await db.rpc("promo_create", { p: {
        code: b.code ?? null, kind, value, min_sum: b.min_sum ?? 0, valid_days: b.valid_days ?? 30, max_uses: 1,
        source: "kiddytv", customer_id, note: String(b.note ?? "Kiddy TV").slice(0, 200) } });
      if (error) return json({ error: error.message }, 400);
      const { data: pc } = await db.from("promo_codes").select("valid_until").eq("code", code).single();
      return json({ code, valid_until: pc?.valid_until });
    }
    if (b.action === "status") {
      const { data: pc } = await db.from("promo_codes").select("code,used_count,max_uses,valid_until,active")
        .eq("code", String(b.code ?? "").toUpperCase()).maybeSingle();
      if (!pc) return json({ error: "not found" }, 404);
      return json({ code: pc.code, used: pc.used_count >= pc.max_uses, valid_until: pc.valid_until, active: pc.active });
    }
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
