// Kiddy POS — Telegram bot (mijozlar va rahbar uchun bitta bot)
// Kirish yo'llari:
//   1) Telegram webhook  — header X-Telegram-Bot-Api-Secret-Token = kp_sync_key'dan olingan maxfiy kalit
//   2) cron "flush"      — header x-sync-key (navbatdagi xabarlarni yuborish)
//   3) rahbar "setup"    — Authorization: Bearer <rahbar sessiyasi>; webhookni ro'yxatdan o'tkazadi
// Sozlash: Edge Functions → Secrets → KASSA_BOT_TOKEN (BotFather bergan YANGI bot tokeni). "Verify JWT" o'chiriladi.
// Diqqat: "tg-bot" nomli funksiya xodimlar dasturiniki — unga tegilmaydi.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return keys.default ?? Object.values(keys)[0] ?? "";
  } catch { return ""; }
}
const URL_ = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_, serviceKey(), { auth: { persistSession: false } });
// Kassa uchun ALOHIDA bot: xodimlar dasturining tg-bot / TELEGRAM_BOT_TOKEN siga tegmaydi
const TOKEN = Deno.env.get("KASSA_BOT_TOKEN") ?? "";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "content-type": "application/json" } });

async function tg(method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return await r.json();
}
const send = (chat_id: number, text: string, extra: Record<string, unknown> = {}) => tg("sendMessage", { chat_id, text, ...extra });

// webhook maxfiy kaliti: sync kalitidan hosil qilinadi (alohida saqlash shart emas)
async function hookSecret(syncKey: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("tg:" + syncKey));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}
async function syncKey(): Promise<string> {
  const { data } = await db.rpc("kp_get_sync_key");
  return data ?? "";
}
const fmt = (n: number) => Math.round(Number(n) || 0).toLocaleString("ru-RU").replace(/,/g, " ");
const normPhone = (p: string) => { let x = p.replace(/[^\d]/g, ""); if (x.length === 9) x = "998" + x; return "+" + x; };

async function customerInfo(chat: number) {
  const { data: c } = await db.from("customers").select("id,full_name,points,debt,level,total_spent").eq("telegram_id", chat).maybeSingle();
  if (!c) return null;
  const { data: promos } = await db.from("promo_codes").select("code,kind,value,valid_until,used_count,max_uses")
    .eq("customer_id", c.id).eq("active", true);
  const act = (promos ?? []).filter((p) => p.used_count < p.max_uses && (!p.valid_until || new Date(p.valid_until) > new Date()));
  return `👤 ${c.full_name}\n⭐ Daraja: ${c.level}\n🎁 Ballar: ${fmt(c.points)} (1 ball = 1 so'm)\n` +
    (Number(c.debt) > 0 ? `💳 Qarz: ${fmt(c.debt)} so'm\n` : "") +
    (act.length ? `\n🎟 Promo-kodlaringiz:\n${act.map((p) => `${p.code} — ${p.kind === "percent" ? p.value + "%" : fmt(p.value) + " so'm"}`).join("\n")}` : "");
}

async function onUpdate(u: any) {
  const m = u.message; if (!m) return;
  const chat = m.chat.id; const text: string = m.text ?? "";
  const contactBtn = { reply_markup: { keyboard: [[{ text: "📱 Raqamimni yuborish", request_contact: true }], [{ text: "🎁 Ballarim" }]], resize_keyboard: true } };

  if (m.contact) {
    if (m.contact.user_id && m.contact.user_id !== m.from.id) return send(chat, "Iltimos, o'zingizning raqamingizni yuboring.");
    const phone = normPhone(m.contact.phone_number);
    let { data: c } = await db.from("customers").select("id").eq("phone", phone).maybeSingle();
    if (!c) {
      const name = [m.contact.first_name, m.contact.last_name].filter(Boolean).join(" ") || "Mijoz";
      ({ data: c } = await db.from("customers").insert({ phone, full_name: name }).select("id").single());
    }
    await db.from("customers").update({ telegram_id: null }).eq("telegram_id", chat);
    await db.from("customers").update({ telegram_id: chat }).eq("id", c!.id);
    await send(chat, "✅ Kiddy Toys kartangiz ulandi!\nEndi ballaringiz, promo-kodlar va bolangiz tug'ilgan kuni sovg'asi shu yerga keladi.\n" +
      "Bolangiz ismi va tug'ilgan kunini do'kondagi kassirga aytib qo'ying.", contactBtn);
    return send(chat, (await customerInfo(chat)) ?? "");
  }
  if (text.startsWith("/admin")) {
    const code = text.split(/\s+/)[1]?.toUpperCase();
    const { data: s } = await db.from("pos_settings").select("value").eq("key", "tg_admin_code").maybeSingle();
    if (!code || !s?.value || code !== s.value) return send(chat, "Kod noto'g'ri.");
    await db.from("tg_admins").upsert({ chat_id: chat, name: [m.from.first_name, m.from.last_name].filter(Boolean).join(" ") });
    await db.from("pos_settings").update({ value: "" }).eq("key", "tg_admin_code");   // kod bir martalik
    await db.from("audit_log").insert({ action: "Telegram rahbar ulandi", level: "yuqori", details: { chat_id: chat, ism: m.from.first_name } });
    return send(chat, "✅ Siz Kiddy kassa xabarlarini olasiz: smena yopilishi, shubhali harakatlar, kam qoldiq, kunlik savdo.");
  }
  if (text === "/start" || text.startsWith("/start ")) {
    const info = await customerInfo(chat);
    if (info) return send(chat, "Assalomu alaykum! 👋\n\n" + info, contactBtn);
    return send(chat, "Assalomu alaykum! 👋 Kiddy Toys botiga xush kelibsiz.\nBallaringiz va sovg'alaringizni ko'rish uchun telefon raqamingizni yuboring 👇", contactBtn);
  }
  if (text === "🎁 Ballarim" || text === "/ball") {
    return send(chat, (await customerInfo(chat)) ?? "Avval telefon raqamingizni yuboring 👇", contactBtn);
  }
  return send(chat, "Ballaringizni ko'rish uchun «🎁 Ballarim» tugmasini bosing.", contactBtn);
}

// Webhookni ulash. Xavfsizlik: bu bot boshqa funksiyaga (masalan xodimlar "tg-bot"iga) ulangan bo'lsa — tegmaymiz.
async function setup(sk: string) {
  const wh = await tg("getWebhookInfo", {});
  const cur = wh.result?.url ?? "";
  const meInfo = await tg("getMe", {});
  if (!meInfo.ok) return { ok: false, description: "Token noto'g'ri: " + (meInfo.description ?? "") };
  if (cur && !cur.endsWith("/functions/v1/kassa-bot")) {
    return { ok: false, bot: meInfo.result?.username, description: `Bu bot boshqa joyga ulangan (${cur}). Xodimlar botini buzmaslik uchun ulamadim — kassa uchun YANGI bot oching.` };
  }
  const r = await tg("setWebhook", { url: `${URL_}/functions/v1/kassa-bot`, secret_token: await hookSecret(sk),
    allowed_updates: ["message"], drop_pending_updates: true });
  await tg("setMyCommands", { commands: [{ command: "start", description: "Boshlash" }, { command: "ball", description: "Ballarim va promo-kodlar" }] });
  return { ok: r.ok, description: r.description, bot: meInfo.result?.username };
}

async function flush() {
  const { data: rows } = await db.from("tg_outbox").select("id,chat_id,text").is("sent_at", null).is("error", null).order("id").limit(25);
  let ok = 0;
  for (const r of rows ?? []) {
    const res = await send(r.chat_id, r.text);
    if (res.ok) { ok++; await db.from("tg_outbox").update({ sent_at: new Date().toISOString() }).eq("id", r.id); }
    else await db.from("tg_outbox").update({ error: String(res.description ?? "xato").slice(0, 300) }).eq("id", r.id);
    await new Promise((s) => setTimeout(s, 60));
  }
  return { sent: ok, total: rows?.length ?? 0 };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (!TOKEN) return json({ error: "KASSA_BOT_TOKEN sozlanmagan" }, 500);
    const sk = await syncKey();
    // 1) Telegram webhook
    const tgSecret = req.headers.get("x-telegram-bot-api-secret-token");
    if (tgSecret) {
      if (!sk || tgSecret !== await hookSecret(sk)) return json({ error: "forbidden" }, 403);
      await onUpdate(await req.json());
      return json({ ok: true });
    }
    // 2) cron
    const k = req.headers.get("x-sync-key");
    if (k) {
      if (!sk || k !== sk) return json({ error: "forbidden" }, 403);
      const kb = await req.json().catch(() => ({}));
      if (kb.action === "setup") return json(await setup(sk));
      return json(await flush());
    }
    // 3) rahbar: setup / status / test
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: u } = await db.auth.getUser(token);
    if (!u?.user) return json({ error: "Tizimga kiring" }, 401);
    const { data: me } = await db.from("staff").select("role,active").eq("user_id", u.user.id).maybeSingle();
    if (!me?.active || me.role !== "rahbar") return json({ error: "Faqat rahbar" }, 403);
    const b = await req.json().catch(() => ({}));
    if (b.action === "setup") return json(await setup(sk));
    if (b.action === "status") {
      const meInfo = await tg("getMe", {}); const wh = await tg("getWebhookInfo", {});
      return json({ bot: meInfo.result?.username, webhook: wh.result?.url, pending: wh.result?.pending_update_count, last_error: wh.result?.last_error_message });
    }
    if (b.action === "test") {
      const { data: admins } = await db.from("tg_admins").select("chat_id");
      for (const a of admins ?? []) await send(a.chat_id, "✅ Kiddy kassa: sinov xabari");
      return json({ sent: admins?.length ?? 0 });
    }
    return json({ error: "Noma'lum amal" }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
