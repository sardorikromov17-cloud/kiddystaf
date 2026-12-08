// Kiddy POS — iBox sinxroni (Supabase Edge Function)
// Har 10 daqiqada chaqiriladi (05_cron.sql). Qo'lda: POST /functions/v1/ibox-sync  {"full": true}
//
// Maxfiy sozlama (Supabase → Edge Functions → Secrets):
//   IBOX_TOKEN      — iBox access token (majburiy)
//   IBOX_HOST       — ixtiyoriy, standart: kiddytoys.ibox.io
//   IBOX_FILIAL_ID  — ixtiyoriy, standart: 10
// Chaqiruv himoyasi: "x-sync-key" header Vault'dagi kp_sync_key bilan solishtiriladi
// (05_cron.sql uni o'zi yaratadi va cron'ga beradi — kalitni hech kim qo'lda yozmaydi).
// Funksiya sozlamasida "Verify JWT" o'chirilgan bo'lishi kerak.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const IBOX_HOST = Deno.env.get("IBOX_HOST") ?? "kiddytoys.ibox.io";
const IBOX_TOKEN = Deno.env.get("IBOX_TOKEN") ?? "";
const IBOX_FILIAL = Deno.env.get("IBOX_FILIAL_ID") ?? "10";
function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try { // yangi API kalitlari: {"default":"sb_secret_..."}
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return keys.default ?? Object.values(keys)[0] ?? "";
  } catch { return ""; }
}
const db = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), {
  auth: { persistSession: false },
});

type Json = Record<string, any>;

async function ibox(path: string, params: Record<string, string | string[]> = {}, filial = IBOX_FILIAL): Promise<Json> {
  const url = new URL(`https://${IBOX_HOST}/api/integration${path}`);
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
    else if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, v);
  }
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      headers: { accept: "application/json", Authorization: `Bearer ${IBOX_TOKEN}`, "Filial-Id": filial },
    });
    if (res.ok) return await res.json();
    const body = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1500 * attempt));
      continue;
    }
    throw new Error(`iBox ${path} → ${res.status}: ${body.slice(0, 300)}`);
  }
}

async function getState(key: string): Promise<string | null> {
  const { data } = await db.from("sync_state").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}
async function setState(key: string, value: string) {
  await db.from("sync_state").upsert({ key, value, updated_at: new Date().toISOString() });
}
async function rpc(fn: string, p: unknown): Promise<number> {
  const { data, error } = await db.rpc(fn, { p });
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as number;
}

// 1) Tovar katalogi (keyset sahifalash, faqat o'zgarganlar)
async function syncProducts(full: boolean) {
  const since = full ? null : await getState("products_changed_since");
  let maxUpdated = since ?? "";
  let total = 0;
  for (const active of ["1", "0"]) {
    let afterId: string | undefined;
    for (;;) {
      const page = await ibox("/product/list", {
        limit: "500", after_id: afterId ?? "", changed_since: since ?? "", active,
      });
      const rows = (page.data ?? []).map((p: Json) => {
        if (p.updated_at && p.updated_at > maxUpdated) maxUpdated = p.updated_at;
        return {
          ibox_id: p.id, name: p.name, sku: p.sku, active: p.active,
          category_name: p.product_category?.name, group_name: p.product_group?.name,
          brand_name: p.product_brand?.name, unit: p.storage_unit?.short_name ?? "dn",
          photo_url: p.photo_url, photos: p.photos ?? [], vat_percent: p.vat_percent,
          ibox_updated_at: p.updated_at, barcodes: p.barcodes ?? [],
        };
      });
      if (rows.length) total += await rpc("sync_products", rows);
      if (!page.meta?.has_more) break;
      afterId = String(page.meta.next_after_id);
    }
  }
  if (maxUpdated) await setState("products_changed_since", maxUpdated);
  return total;
}

// 2) Do'kon tannarxi — "faqat so'm prays" (price_type_id = 11)
async function syncCosts() {
  const { data: st } = await db.from("pos_settings").select("value").eq("key", "ibox_cost_price_type").maybeSingle();
  const priceType = String(st?.value ?? 11);
  let total = 0;
  for (let page = 1; ; page++) {
    const res = await ibox("/document/stock/selection", {
      price_type_id: priceType, "search_by[]": ["name"], per_page: "500", page: String(page),
    });
    const rows = (res.data ?? [])
      .filter((p: Json) => p.price !== null && p.price !== undefined)
      .map((p: Json) => ({ ibox_id: p.id, price: p.price }));
    if (rows.length) total += await rpc("sync_costs", rows);
    if (!res.last_page || page >= res.last_page) break;
  }
  return total;
}

// 3) Korxonalararo sotuvlar → do'kon kirimlari
async function syncShipments(full: boolean) {
  const { data: fil } = await db.from("filials").select("ibox_org_id").not("ibox_org_id", "is", null);
  const orgs = new Set((fil ?? []).map((f: Json) => f.ibox_org_id));
  const last = full ? null : await getState("shipments_since");
  const from = new Date(last ? Date.parse(last) - 3 * 864e5 : Date.now() - 30 * 864e5);
  const startedAt = new Date().toISOString();
  let total = 0;
  for (let page = 1; ; page++) {
    const res = await ibox("/document/shipment-sent-to-organization/list", {
      per_page: "100", page: String(page), "period[from]": from.toISOString().slice(0, 10),
    });
    const docs = (res.data ?? [])
      .filter((d: Json) => orgs.has(d.receiver_organization_id))
      .map((d: Json) => ({
        ibox_id: d.id, org_id: d.receiver_organization_id, number: d.number, date: d.date,
        total: d.total, status: d.status,
        items: (d.shipment_details ?? []).map((i: Json) => ({
          product_ibox_id: i.product_id, name: i.product?.name, qty: i.quantity, price: i.price,
        })),
      }));
    if (docs.length) total += await rpc("sync_shipments", docs);
    if (!res.last_page || page >= res.last_page) break;
  }
  await setState("shipments_since", startedAt);
  return total;
}

// 4) iBox tuzilmasini ko'rish: filiallar, omborlar (do'kon qoldig'i qaysi omborda ekanini topish uchun)
async function discover(filials: string[]) {
  const out: Json = {};
  try { out.filial_directory = (await ibox("/core/directory/filial")).data; } catch (e) { out.filial_directory_error = String(e); }
  for (const f of filials) {
    const r: Json = {};
    try { r.warehouses = (await ibox("/core/warehouse/list", { limit: "500" }, f)).data; } catch (e) { r.warehouses_error = String(e); }
    try { r.offices = (await ibox("/filial/office/list", { limit: "500" }, f)).data; } catch (e) { r.offices_error = String(e); }
    out["filial_" + f] = r;
  }
  return out;
}

// 5) Do'kon qoldig'ini iBox omboridan olish (boshlang'ich qoldiq)
const qtyOf = (p: Json) => Number(p.available ?? p.quantity ?? p.remains ?? p.amount ?? p.balance ?? p.count ?? 0);
async function importStock(b: Json) {
  const wh = String(b.warehouse_id ?? ""); if (!wh) throw new Error("warehouse_id kerak");
  const fil = String(b.ibox_filial ?? IBOX_FILIAL);
  const rows: Json[] = []; let sample: Json | null = null;
  for (let page = 1; ; page++) {
    const res = await ibox("/document/stock/selection", {
      warehouse_id: wh, "search_by[]": ["name"], only_available: "1", per_page: "500", page: String(page),
      ...(b.price_type_id ? { price_type_id: String(b.price_type_id) } : {}),
    }, fil);
    for (const p of res.data ?? []) { if (!sample) sample = p; rows.push({ ibox_id: p.id, name: p.name, qty: qtyOf(p) }); }
    if (!res.last_page || page >= res.last_page) break;
  }
  const report: Json = { warehouse_id: wh, ibox_filial: fil, rows: rows.length, qty_total: rows.reduce((a, r) => a + r.qty, 0),
    sample_keys: sample ? Object.keys(sample) : [], sample };
  if (b.dry_run) return report;
  const { data, error } = await db.rpc("import_stock", { p: { filial_id: Number(b.kassa_filial ?? 1), replace: b.replace !== false, rows,
    note: `iBox ombor ${wh} qoldig'i` } });
  if (error) throw new Error("import_stock: " + error.message);
  report.result = data;
  return report;
}

Deno.serve(async (req) => {
  // Faqat Vault'dagi kp_sync_key bilan chaqirish mumkin
  const key = req.headers.get("x-sync-key") ?? "";
  const { data: okKey } = key ? await db.rpc("kp_check_sync_key", { k: key }) : { data: false };
  if (okKey !== true) return new Response("Ruxsat yo'q", { status: 401 });
  if (!IBOX_TOKEN) return new Response(JSON.stringify({ ok: false, error: "IBOX_TOKEN sozlanmagan" }), { status: 500 });
  const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  const full = Boolean(body.full);
  if (body.action === "discover" || body.action === "import_stock") {
    try {
      const r = body.action === "discover"
        ? await discover((body.filials ?? [IBOX_FILIAL]).map(String))
        : await (async () => { if (body.sync_products !== false) await syncProducts(true); return importStock(body); })();
      await setState("last_" + body.action, JSON.stringify(r).slice(0, 200000));
      return new Response(JSON.stringify({ ok: true, ...r }), { headers: { "content-type": "application/json" } });
    } catch (e) {
      await setState("last_" + body.action, JSON.stringify({ ok: false, error: String(e) }));
      return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 500, headers: { "content-type": "application/json" } });
    }
  }
  const report: Json = { started: new Date().toISOString() };
  try {
    report.products = await syncProducts(full);
    report.costs = await syncCosts();
    report.shipments = await syncShipments(full);
    report.ok = true;
  } catch (e) {
    report.ok = false;
    report.error = String(e);
  }
  await setState("last_report", JSON.stringify(report));
  return new Response(JSON.stringify(report), {
    status: report.ok ? 200 : 500,
    headers: { "content-type": "application/json" },
  });
});
