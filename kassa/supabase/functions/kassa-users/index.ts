// Kiddy POS — kassa foydalanuvchilarini boshqarish (faqat rahbar)
// So'rov: POST, Authorization: Bearer <rahbarning sessiya tokeni>
//   {action:"create", login, password, full_name, role, filial_id}
//   {action:"update", user_id, full_name?, role?, filial_id?, active?}
//   {action:"password", user_id, password}
// Funksiya sozlamasida "Verify JWT" o'chirilgan: tokenni shu yerning o'zi tekshiradi.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const LOGIN_DOMAIN = "kassa.kiddytoys.local"; // login -> login@kassa.kiddytoys.local
const ROLES = ["rahbar", "mudir", "kassir", "omborchi", "sotuvchi"];

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return keys.default ?? Object.values(keys)[0] ?? "";
  } catch { return ""; }
}
const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), { auth: { persistSession: false } });

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "content-type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u, error: ue } = await admin.auth.getUser(token);
    if (ue || !u?.user) return json({ error: "Tizimga kiring" }, 401);
    const { data: me } = await admin.from("staff").select("role,active").eq("user_id", u.user.id).maybeSingle();
    if (!me?.active || me.role !== "rahbar") return json({ error: "Faqat rahbar xodim qo'sha oladi" }, 403);

    const b = await req.json();
    const audit = (action: string, details: unknown) =>
      admin.from("audit_log").insert({ user_id: u.user.id, action, level: "orta", details });

    if (b.action === "create") {
      const login = String(b.login ?? "").trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(login)) return json({ error: "Login: 3–30 ta lotin harf/raqam" }, 400);
      if (String(b.password ?? "").length < 6) return json({ error: "Parol kamida 6 belgi" }, 400);
      if (!ROLES.includes(b.role)) return json({ error: "Rol noto'g'ri" }, 400);
      const { data: exists } = await admin.from("staff").select("user_id").eq("login", login).maybeSingle();
      if (exists) return json({ error: "Bu login band" }, 400);
      const { data: cu, error: ce } = await admin.auth.admin.createUser({
        email: `${login}@${LOGIN_DOMAIN}`, password: b.password, email_confirm: true,
        user_metadata: { app: "kassa", full_name: b.full_name },
      });
      if (ce) return json({ error: ce.message }, 400);
      const { error: se } = await admin.from("staff").insert({
        user_id: cu.user.id, login, full_name: b.full_name || login, role: b.role,
        filial_id: b.filial_id ? Number(b.filial_id) : null,
      });
      if (se) { await admin.auth.admin.deleteUser(cu.user.id); return json({ error: se.message }, 400); }
      await audit("Kassa xodimi qo'shildi", { login, rol: b.role, filial: b.filial_id });
      return json({ ok: true, user_id: cu.user.id });
    }

    if (b.action === "update") {
      const patch: Record<string, unknown> = {};
      if (b.full_name !== undefined) patch.full_name = b.full_name;
      if (b.role !== undefined) { if (!ROLES.includes(b.role)) return json({ error: "Rol noto'g'ri" }, 400); patch.role = b.role; }
      if (b.filial_id !== undefined) patch.filial_id = b.filial_id ? Number(b.filial_id) : null;
      if (b.active !== undefined) patch.active = Boolean(b.active);
      if (b.user_id === u.user.id && (patch.active === false || (patch.role && patch.role !== "rahbar")))
        return json({ error: "O'zingizni o'chira yoki rolingizni tushira olmaysiz" }, 400);
      const { error } = await admin.from("staff").update(patch).eq("user_id", b.user_id);
      if (error) return json({ error: error.message }, 400);
      await audit("Kassa xodimi o'zgartirildi", { user_id: b.user_id, ...patch });
      return json({ ok: true });
    }

    if (b.action === "password") {
      if (String(b.password ?? "").length < 6) return json({ error: "Parol kamida 6 belgi" }, 400);
      const { data: st } = await admin.from("staff").select("login").eq("user_id", b.user_id).maybeSingle();
      if (!st?.login || st.login === "rahbar") return json({ error: "Bu foydalanuvchi paroli bu yerda o'zgartirilmaydi" }, 400);
      const { error } = await admin.auth.admin.updateUserById(b.user_id, { password: b.password });
      if (error) return json({ error: error.message }, 400);
      await audit("Kassa xodimi paroli o'zgartirildi", { login: st.login });
      return json({ ok: true });
    }

    return json({ error: "Noma'lum amal" }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
