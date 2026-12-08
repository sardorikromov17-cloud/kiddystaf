// Kiddy POS — kassa ilovasi (1-bosqich)
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY, DEFAULT_REGISTER } from "./config.js";

// Kassa sessiyasi xodimlar dasturi (kiddystaf) sessiyasidan alohida saqlanadi
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: "kp-kassa-auth" } });
const LOGIN_DOMAIN = "kassa.kiddytoys.local";
const MAX_TABS = 20;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString("ru-RU").replace(/ /g, " ");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uuid = () => crypto.randomUUID ? crypto.randomUUID() :
  ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));

const S = {
  me: null,            // {user_id, full_name, role, filial_id}
  filial: null,        // {id, name, ...}
  shift: null,         // ochiq smena
  products: new Map(), // id -> {id,name,unit,photo_url,price,qty,category_name}
  byBarcode: new Map(),
  list: [],            // qidiruv uchun massiv
  staff: [],
  settings: {},
  payTypes: [],        // [{code,name,active,sort}] — rahbar qo'shgan to'lov turlari
  tabs: [], active: 0,
  online: navigator.onLine,
};

// ---------------- yordamchilar ----------------
function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast" + (bad ? " bad" : ""); t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), bad ? 6000 : 2500);
}
function show(view) { $$(".view").forEach((v) => (v.hidden = v.id !== view)); }
function errText(e) { return e?.message || e?.error_description || String(e); }
const isNetErr = (e) => !navigator.onLine || /fetch|network|Failed to fetch|Load failed/i.test(errText(e));
const can = (...roles) => roles.includes(S.me?.role);
const register = () => Number(localStorage.getItem("kp_register") || DEFAULT_REGISTER);

async function fetchAll(table, cols, filter) {
  const out = []; const step = 1000;
  for (let from = 0; ; from += step) {
    let q = sb.from(table).select(cols).range(from, from + step - 1);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...data);
    if (data.length < step) return out;
  }
}

// ---------------- kirish ----------------
async function boot() {
  const url = new URL(location.href);
  if (url.searchParams.get("kassa")) localStorage.setItem("kp_register", url.searchParams.get("kassa"));
  const { data } = await sb.auth.getSession();
  if (!data.session) return showLogin();
  await afterLogin();
}

// ---- shu kompyuterda kirgan xodimlar (PIN bilan tez kirish uchun) ----
const KNOWN = "kp_known_users";
const known = () => { try { return JSON.parse(localStorage.getItem(KNOWN) || "[]"); } catch { return []; } };
function remember(login, name) {
  const k = known().filter((x) => x.login !== login); k.unshift({ login, name });
  localStorage.setItem(KNOWN, JSON.stringify(k.slice(0, 12)));
}
function showLogin(msg = "") {
  show("v-login");
  $("#login-err").textContent = msg;
  const k = known();
  $("#pin-box").hidden = !k.length; $("#login-form").hidden = !!k.length; $("#to-pin").hidden = !k.length;
  $("#pin-pad").hidden = true; $("#known").hidden = false; $("#pin-who").hidden = false;
  $("#known").innerHTML = k.map((x) => `<button type="button" data-login="${esc(x.login)}">${esc(x.name)}<small>${esc(x.login)}</small></button>`).join("");
  if (!k.length) $("#login-form").login.focus();
}
let pinLogin = "", pinVal = "", pinBusy = false;
$("#known").addEventListener("click", (e) => {
  const b = e.target.closest("[data-login]"); if (!b) return;
  pinLogin = b.dataset.login; pinVal = ""; drawPin();
  $("#pin-name").textContent = b.firstChild.textContent;
  $("#known").hidden = true; $("#pin-who").hidden = true; $("#pin-pad").hidden = false; $("#login-err").textContent = "";
});
$("#pin-back").onclick = () => showLogin();
$("#to-pass").onclick = () => { $("#pin-box").hidden = true; $("#login-form").hidden = false; $("#login-form").login.focus(); };
$("#to-pin").onclick = () => showLogin();
function drawPin() { $("#pin-dots").innerHTML = Array.from({ length: Math.max(4, pinVal.length) }, (_, i) => `<i class="${i < pinVal.length ? "on" : ""}"></i>`).join(""); }
function pinKey(k) {
  if (pinBusy || $("#pin-pad").hidden) return;
  if (k === "C") pinVal = ""; else if (k === "B") pinVal = pinVal.slice(0, -1);
  else if (/^\d$/.test(k) && pinVal.length < 6) pinVal += k;
  drawPin();
  if (k === "OK" || pinVal.length === 6) submitPin();
}
$(".keypad").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) pinKey(b.dataset.k); });
document.addEventListener("keydown", (e) => {
  if ($("#v-login").hidden || $("#pin-pad").hidden) return;
  if (/^(\d|Backspace|Enter|Escape)$/.test(e.key)) e.preventDefault();  // fokusdagi tugma ikkinchi marta bosilmasin
  if (/^\d$/.test(e.key)) pinKey(e.key);
  else if (e.key === "Backspace") pinKey("B");
  else if (e.key === "Enter") pinKey("OK");
  else if (e.key === "Escape") showLogin();
});
async function submitPin() {
  if (pinVal.length < 4) return;
  pinBusy = true; $("#login-err").textContent = "Tekshirilmoqda…";
  try {
    const { data, error } = await sb.functions.invoke("kassa-users", { body: { action: "pin_login", login: pinLogin, pin: pinVal } });
    if (error) { let m = "PIN noto'g'ri"; try { m = (await error.context.json()).error || m; } catch {} throw new Error(m); }
    let r = await sb.auth.verifyOtp({ token_hash: data.token_hash, type: "email" });
    if (r.error) r = await sb.auth.verifyOtp({ token_hash: data.token_hash, type: "magiclink" });
    if (r.error) throw r.error;
    $("#login-err").textContent = "";
    await afterLogin();
  } catch (err) {
    $("#login-err").textContent = isNetErr(err) ? "Internet yo'q — PIN bilan kirish uchun internet kerak" : errText(err);
    pinVal = ""; drawPin();
  } finally { pinBusy = false; }
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  $("#login-err").textContent = "";
  const login = String(f.get("login")).trim().toLowerCase();
  const email = login.includes("@") ? login : `${login}@${LOGIN_DOMAIN}`;
  const { error } = await sb.auth.signInWithPassword({ email, password: f.get("password") });
  if (error) return ($("#login-err").textContent = "Login yoki parol noto'g'ri");
  e.target.reset();
  await afterLogin();
});

document.addEventListener("click", async (e) => {
  if (e.target.closest("[data-act=logout]")) { await sb.auth.signOut({ scope: "local" }); location.reload(); }
});

async function afterLogin() {
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) return showLogin();
  const { data: me, error } = await sb.from("staff").select("user_id,login,full_name,role,filial_id,active").eq("user_id", u.user.id).maybeSingle();
  const deny = async (m) => { await sb.auth.signOut({ scope: "local" }); showLogin(m); };
  if (error || !me || !me.active) return deny("Bu foydalanuvchi kassaga kira olmaydi");
  const kassaAcc = u.user.user_metadata?.app === "kassa";
  if (!kassaAcc) {
    // xodimlar dasturi akkaunti: faqat rahbar bir marta o'ziga kassa akkauntini yaratadi
    if (me.role !== "rahbar") return deny("Bu akkaunt kassaga kira olmaydi");
    S.me = me; show("v-setup"); $("#setup-form").full_name.value = me.full_name || ""; return;
  }
  remember(me.login, me.full_name);
  S.me = me;
  if (!me.filial_id) { show("v-login"); $("#login-err").textContent = "Xodimga filial biriktirilmagan (rahbar uchun hisobotlar keyingi bosqichda)"; return; }
  const [{ data: fil }, { data: st }, { data: staff }, { data: pt }] = await Promise.all([
    sb.from("filials").select("*").eq("id", me.filial_id).single(),
    sb.from("pos_settings").select("key,value"),
    sb.from("staff").select("user_id,full_name,role").eq("filial_id", me.filial_id).eq("active", true),
    sb.from("pay_types").select("code,name,active,sort").order("sort"),
  ]);
  if (pt) { S.payTypes = pt; localStorage.setItem("kp_pay_types", JSON.stringify(pt)); }
  else S.payTypes = JSON.parse(localStorage.getItem("kp_pay_types") || "[]");
  S.filial = fil; S.staff = staff || [];
  (st || []).forEach((r) => (S.settings[r.key] = r.value));

  if (can("omborchi")) { startApp(); goPage("kirim"); return; }
  const { data: sh } = await sb.from("shifts").select("*").eq("cashier_id", me.user_id).is("closed_at", null).maybeSingle();
  if (sh) { S.shift = sh; startApp(); return; }
  $("#open-who").textContent = `${me.full_name} · ${fil.name}`;
  $("#open-form").register.value = register();
  show("v-open");
}

$("#setup-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target; $("#setup-err").textContent = "";
  try {
    const r = await usersApi({ action: "create", role: "rahbar", filial_id: S.me.filial_id, full_name: f.full_name.value,
      login: f.login.value, password: f.password.value, pin: f.pin.value });
    const login = f.login.value.trim().toLowerCase();
    remember(login, f.full_name.value);
    await sb.auth.signOut({ scope: "local" });
    showLogin(r.detached ? "Kassa akkaunti yaratildi. Endi o'z login yoki PIN'ingiz bilan kiring." : "Yaratildi");
  } catch (err) { $("#setup-err").textContent = errText(err); }
});
$("#nav-pin").onclick = async () => {
  const p1 = prompt("Yangi PIN-kod (4–6 raqam):"); if (!p1) return;
  if (!/^\d{4,6}$/.test(p1)) return toast("PIN 4–6 ta raqam bo'lsin", true);
  if (prompt("PIN'ni yana bir marta kiriting:") !== p1) return toast("PIN'lar mos kelmadi", true);
  try { await usersApi({ action: "pin", pin: p1 }); toast("PIN saqlandi"); } catch (err) { toast(errText(err), true); }
};

$("#open-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const reg = Number(f.register.value);
  localStorage.setItem("kp_register", reg);
  const { data: id, error } = await sb.rpc("open_shift", {
    p_register: reg, p_opening_cash: Number(f.cash.value || 0), p_usd_rate: f.rate.value ? Number(f.rate.value) : null,
  });
  if (error) return ($("#open-err").textContent = errText(error));
  const { data: sh } = await sb.from("shifts").select("*").eq("id", id).single();
  S.shift = sh; startApp();
});

// ---------------- ilova ----------------
async function startApp() {
  show("v-app");
  $$(".nav[data-page]").forEach((b) => {
    const p = b.dataset.page;
    b.hidden = (p === "kirim" && !can("rahbar", "mudir", "omborchi")) || (p === "admin" && !can("rahbar"))
      || (p !== "kirim" && can("omborchi"));
    b.onclick = () => goPage(p);
  });
  if (!can("omborchi")) {
    loadTabs(); renderPills(); renderSellers();
    await loadCatalog();
    renderTabs(); renderCart(); renderGrid(""); renderQuick();
    $("#q").focus();
    flushQueue(); setInterval(flushQueue, 30000);
  }
}

function goPage(p) {
  $$(".nav[data-page]").forEach((b) => b.classList.toggle("on", b.dataset.page === p));
  $$(".page").forEach((el) => (el.hidden = el.id !== "p-" + p));
  if (p === "kirim") loadKirim();
  if (p === "smena") loadSmena();
  if (p === "admin") loadAdmin();
  if (p === "kassa") setTimeout(() => $("#q").focus(), 0);
}

function renderPills() {
  $("#pill-filial").textContent = `${S.filial.name} · Kassa ${S.shift?.register_no ?? register()}`;
  $("#pill-cashier").textContent = S.me.full_name;
  const r = S.shift?.usd_rate;
  $("#pill-rate").textContent = r ? `1 USD = ${fmt(r)} ✎` : "Kurs qo'yilmagan ✎";
  const net = $("#pill-net");
  net.textContent = S.online ? "● Onlayn" : "● Offlayn — cheklar navbatda";
  net.className = "pill " + (S.online ? "ok" : "off");
  const q = queue();
  $("#pill-queue").hidden = !q.length;
  $("#pill-queue").textContent = `Yuborilmagan cheklar: ${q.length}`;
}
addEventListener("online", () => { S.online = true; renderPills(); flushQueue(); });
addEventListener("offline", () => { S.online = false; renderPills(); });

$("#pill-rate").onclick = async () => {
  const v = prompt("1 USD necha so'm?", S.shift?.usd_rate ?? "");
  if (!v) return;
  const rate = Number(String(v).replace(/\s/g, ""));
  const { error } = await sb.rpc("set_usd_rate", { p_shift: S.shift.id, p_rate: rate });
  if (error) return toast(errText(error), true);
  S.shift.usd_rate = rate; renderPills(); renderCart(); toast("Kurs saqlandi va jurnalga yozildi");
};

// ---------------- katalog ----------------
const DB_NAME = "kiddy-pos";
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function idbSet(k, v) { const d = await idb(); return new Promise((res) => { const t = d.transaction("kv", "readwrite"); t.objectStore("kv").put(v, k); t.oncomplete = res; }); }
async function idbGet(k) { const d = await idb(); return new Promise((res) => { const r = d.transaction("kv").objectStore("kv").get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }); }

function indexCatalog(cat) {
  S.products = new Map(); S.byBarcode = new Map();
  for (const p of cat.products) S.products.set(p.id, { ...p, price: null, qty: 0, shelf: null });
  for (const b of cat.barcodes) S.byBarcode.set(b.barcode, b.product_id);
  for (const pr of cat.prices) { const p = S.products.get(pr.product_id); if (p) p.price = Number(pr.price); }
  for (const s of cat.stock) { const p = S.products.get(s.product_id); if (p) { p.qty = Number(s.qty); p.shelf = s.shelf; } }
  S.list = [...S.products.values()].filter((p) => p.active !== false);
  S.list.forEach((p) => (p._q = (p.name + " " + (p.sku || "")).toLowerCase()));
}

async function loadCatalog() {
  const key = "catalog_" + S.filial.id;
  const cached = await idbGet(key);
  if (cached) indexCatalog(cached);
  if (!navigator.onLine) return;
  try {
    const f = S.filial.id;
    const [products, barcodes, prices, stock] = await Promise.all([
      fetchAll("products", "id,name,sku,unit,photo_url,category_name,active,warranty_months"),
      fetchAll("product_barcodes", "barcode,product_id"),
      fetchAll("store_prices", "product_id,price", (q) => q.eq("filial_id", f)),
      fetchAll("stock", "product_id,qty,shelf", (q) => q.eq("filial_id", f)),
    ]);
    const cat = { products, barcodes, prices, stock, at: Date.now() };
    indexCatalog(cat); await idbSet(key, cat);
  } catch (e) { if (!cached) toast("Katalogni yuklab bo'lmadi: " + errText(e), true); }
}

function search(q) {
  q = q.trim().toLowerCase();
  if (!q) {
    return S.list.filter((p) => p.price != null && p.qty > 0).slice(0, 48);
  }
  const words = q.split(/\s+/);
  const out = [];
  for (const p of S.list) {
    if (words.every((w) => p._q.includes(w))) { out.push(p); if (out.length >= 60) break; }
  }
  return out;
}

function renderGrid(q) {
  const items = search(q);
  $("#grid").innerHTML = items.length ? items.map((p) => `
    <button class="prod ${p.price == null ? "noprice" : ""}" data-id="${p.id}">
      <div class="ph" ${p.photo_url ? `style="background-image:url('${esc(p.photo_url)}')"` : ""}>${p.photo_url ? "" : esc(p.name.slice(0, 2))}</div>
      <div class="nm">${esc(p.name)}</div>
      <div class="pr"><span>${p.price == null ? "narx yo'q" : fmt(p.price)}</span>
      <span class="st ${p.qty <= 3 ? "low" : ""}">${fmt(p.qty)} ${esc(p.unit || "dn")}${p.shelf ? " · " + esc(p.shelf) : ""}</span></div>
    </button>`).join("") : `<p class="muted">Topilmadi</p>`;
}
$("#grid").addEventListener("click", (e) => {
  const b = e.target.closest(".prod"); if (!b) return;
  addToCart(Number(b.dataset.id));
});

function renderQuick() {
  let ids = [];
  try { ids = (S.settings.quick_items || []).map((x) => x.product_id ?? x); } catch { ids = []; }
  $("#quick").innerHTML = ids.map((id) => S.products.get(id)).filter(Boolean)
    .map((p) => `<button data-id="${p.id}">${esc(p.name)}<br><small>${p.price != null ? fmt(p.price) : "—"}</small></button>`).join("");
}
$("#quick").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) addToCart(Number(b.dataset.id)); });

// qidiruv / skaner
const qEl = $("#q");
qEl.addEventListener("input", () => renderGrid(qEl.value));
qEl.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const v = qEl.value.trim(); if (!v) return;
  const pid = S.byBarcode.get(v);
  if (pid) { addToCart(pid); qEl.value = ""; renderGrid(""); return; }
  const r = search(v);
  if (r.length === 1) { addToCart(r[0].id); qEl.value = ""; renderGrid(""); }
  else if (!r.length) toast("Topilmadi: " + v, true);
});

// ---------------- cheklar (yorliqlar) ----------------
const tabsKey = () => `kp_tabs_${S.me.user_id}`;
function newTab() { return { uuid: uuid(), items: [], customer: null, seller_id: "", discount: 0 }; }
function loadTabs() {
  try { const t = JSON.parse(localStorage.getItem(tabsKey())); S.tabs = t?.tabs?.length ? t.tabs : [newTab()]; S.active = Math.min(t?.active ?? 0, S.tabs.length - 1); }
  catch { S.tabs = [newTab()]; S.active = 0; }
}
function saveTabs() { localStorage.setItem(tabsKey(), JSON.stringify({ tabs: S.tabs, active: S.active })); }
const cur = () => S.tabs[S.active];

function tabTotals(t) {
  let sub = 0;
  for (const it of t.items) { const p = S.products.get(it.product_id); sub += (p?.price || 0) * it.qty; }
  const disc = Math.min(t.discount || 0, sub);
  return { sub, disc, total: sub - disc };
}

function renderTabs() {
  $("#tabs").innerHTML = S.tabs.map((t, i) => {
    const tt = tabTotals(t);
    const title = t.customer?.full_name?.split(" ")[0] || "";
    return `<div role="tab" tabindex="0" aria-selected="${i === S.active}" class="tab ${i === S.active ? "on" : ""}" data-i="${i}">
      <b>${i + 1}${title ? " · " + esc(title) : ""}</b><span>${t.items.length ? fmt(tt.total) : "bo'sh"}</span>
      <button class="tab-x" data-x="${i}" aria-label="${i + 1}-chekni yopish" title="Yopish / tozalash">✕</button></div>`;
  }).join("") + (S.tabs.length < MAX_TABS ? `<button class="tab add" data-act="newtab" aria-label="Yangi chek (F9)">+</button>` : "");
  $("#tabs-count").textContent = `${S.tabs.length} / ${MAX_TABS}`;
  $("#tabs").querySelector(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
$("#tabs").addEventListener("click", (e) => {
  const x = e.target.closest("[data-x]");
  if (x) { e.stopPropagation(); return removeTab(Number(x.dataset.x)); }
  if (e.target.closest("[data-act=newtab]")) return addTab();
  const t = e.target.closest(".tab[data-i]"); if (t) switchTab(Number(t.dataset.i));
});
$("#tabs").addEventListener("keydown", (e) => {
  const t = e.target.closest(".tab[data-i]");
  if (t && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); switchTab(Number(t.dataset.i)); }
});
function removeTab(i) {
  const t = S.tabs[i]; if (!t) return;
  if (t.items.length && !confirm(`${i + 1}-chekda ${t.items.length} ta tovar bor. O'chirib tashlaysizmi?`)) return;
  S.tabs.splice(i, 1);
  if (!S.tabs.length) S.tabs.push(newTab());
  if (S.active > i || S.active >= S.tabs.length) S.active = Math.max(0, S.active - 1);
  saveTabs(); renderTabs(); renderCart(); qEl.focus();
}
$("#tabs-clean").onclick = () => {
  const empty = S.tabs.filter((t) => !t.items.length).length;
  if (!empty) return toast("Bo'sh chek yo'q");
  const keep = S.tabs[S.active];
  S.tabs = S.tabs.filter((t) => t.items.length || t === keep);
  if (!S.tabs.length) S.tabs.push(newTab());
  S.active = Math.max(0, S.tabs.indexOf(keep));
  saveTabs(); renderTabs(); renderCart(); toast("Bo'sh cheklar yopildi");
};
function addTab() {
  if (S.tabs.length >= MAX_TABS) return toast(`Ko'pi bilan ${MAX_TABS} ta ochiq chek. Keraksizini ✕ bilan yoping`, true);
  S.tabs.push(newTab()); switchTab(S.tabs.length - 1);
}
function switchTab(i) {
  if (i < 0 || i >= S.tabs.length) return;
  S.active = i; saveTabs(); renderTabs(); renderCart(); qEl.focus();
}

function addToCart(pid, qty = 1) {
  const p = S.products.get(pid);
  if (!p) return;
  if (p.price == null) return toast(`"${p.name}" uchun do'kon narxi qo'yilmagan`, true);
  const t = cur();
  const it = t.items.find((x) => x.product_id === pid);
  if (it) it.qty += qty; else t.items.unshift({ product_id: pid, qty });
  saveTabs(); renderCart(); renderTabs();
}

function renderCart() {
  const t = cur();
  $("#cart").innerHTML = t.items.map((it, i) => {
    const p = S.products.get(it.product_id) || { name: "?", price: 0 };
    return `<div class="ci" data-i="${i}">
      <div class="nm">${esc(p.name)}<small>${fmt(p.price)} × ${it.qty}${p.qty < it.qty ? ` · <span style="color:#B91C1C">qoldiq ${fmt(p.qty)}</span>` : ""}</small></div>
      <div class="qty"><button data-d="-1" aria-label="Kamaytirish">−</button><input value="${it.qty}" inputmode="numeric" aria-label="Soni"><button data-d="1" aria-label="Ko'paytirish">+</button></div>
      <div class="sum">${fmt(p.price * it.qty)}</div>
      <button class="del" data-del aria-label="O'chirish">×</button></div>`;
  }).join("") || `<p class="muted" style="padding:12px 0">Tovarni skanerlang yoki qidiring</p>`;
  const tt = tabTotals(t);
  $("#t-sub").textContent = fmt(tt.sub);
  $("#t-disc").textContent = tt.disc ? "−" + fmt(tt.disc) : "0";
  $("#t-total").textContent = fmt(tt.total) + " so'm";
  const r = S.shift?.usd_rate;
  $("#t-usd").textContent = r && tt.total ? `≈ $${(tt.total / r).toFixed(2)}` : "";
  $("#seller").value = t.seller_id || "";
  $("#cust-phone").value = t.customer?.phone || "";
  $("#cust-box").innerHTML = t.customer ? `<div class="cust"><span>${esc(t.customer.full_name)} · ${fmt(t.customer.points)} ball${Number(t.customer.debt) ? " · qarz " + fmt(t.customer.debt) : ""}</span><button class="btn link" id="cust-x">×</button></div>` : "";
  $("#btn-pay").disabled = !t.items.length;
}
$("#cart").addEventListener("click", (e) => {
  const row = e.target.closest(".ci"); if (!row) return;
  const t = cur(); const it = t.items[Number(row.dataset.i)];
  if (e.target.closest("[data-del]")) t.items.splice(Number(row.dataset.i), 1);
  else if (e.target.dataset.d) { it.qty += Number(e.target.dataset.d); if (it.qty <= 0) t.items.splice(Number(row.dataset.i), 1); }
  else return;
  saveTabs(); renderCart(); renderTabs();
});
$("#cart").addEventListener("change", (e) => {
  const row = e.target.closest(".ci"); if (!row || e.target.tagName !== "INPUT") return;
  const n = Number(e.target.value);
  const t = cur(); if (n > 0) t.items[Number(row.dataset.i)].qty = n; else t.items.splice(Number(row.dataset.i), 1);
  saveTabs(); renderCart(); renderTabs();
});
$("#btn-clear").onclick = () => {
  const t = cur(); if (!t.items.length) return;
  if (confirm("Chekdagi tovarlarni tozalaysizmi?")) { t.items = []; t.discount = 0; saveTabs(); renderCart(); renderTabs(); }
};
function closeTab() {
  S.tabs.splice(S.active, 1);
  if (!S.tabs.length) S.tabs.push(newTab());
  S.active = Math.min(S.active, S.tabs.length - 1);
  saveTabs(); renderTabs(); renderCart();
}
$("#btn-discount").onclick = () => {
  const t = cur(); const tt = tabTotals(t);
  const lim = Number((S.settings.discount_limit || {})[S.me.role] ?? 0);
  const v = prompt(`Chegirma: summa yoki foiz (masalan 5%). Sizning limitingiz: ${lim}%`, t.discount || "");
  if (v == null) return;
  let d = String(v).trim().endsWith("%") ? Math.round(tt.sub * parseFloat(v) / 100) : Number(String(v).replace(/\s/g, ""));
  if (!(d >= 0)) return;
  if (d > Math.round(tt.sub * lim / 100)) return toast(`Limit ${lim}% dan oshdi`, true);
  t.discount = d; saveTabs(); renderCart(); renderTabs();
};
function renderSellers() {
  $("#seller").innerHTML = `<option value="">—</option>` + S.staff.filter((s) => ["sotuvchi", "kassir", "mudir"].includes(s.role))
    .map((s) => `<option value="${s.user_id}">${esc(s.full_name)}</option>`).join("");
}
$("#seller").onchange = (e) => { cur().seller_id = e.target.value; saveTabs(); };

// mijoz
$("#cust-find").onclick = findCustomer;
$("#cust-phone").addEventListener("keydown", (e) => { if (e.key === "Enter") findCustomer(); });
$("#cust-box").addEventListener("click", (e) => { if (e.target.id === "cust-x") { cur().customer = null; saveTabs(); renderCart(); renderTabs(); } });
async function findCustomer() {
  let phone = $("#cust-phone").value.replace(/[^\d+]/g, "");
  if (!phone) return;
  if (!phone.startsWith("+")) phone = "+998" + phone.slice(-9);
  let { data: c } = await sb.from("customers").select("id,full_name,phone,points,debt,level").eq("phone", phone).maybeSingle();
  if (!c) {
    const name = prompt("Yangi mijoz. Ismi:");
    if (name == null) return;
    const r = await sb.rpc("upsert_customer", { p_phone: phone, p_name: name });
    if (r.error) return toast(errText(r.error), true);
    c = r.data;
  }
  cur().customer = { id: c.id, full_name: c.full_name, phone: c.phone, points: c.points, debt: c.debt };
  saveTabs(); renderCart(); renderTabs(); qEl.focus();
}

// ---------------- to'lov ----------------
const dlg = $("#pay-dlg"), pf = $("#pay-form");
$("#btn-pay").onclick = openPay;
function openPay() {
  const t = cur(); if (!t.items.length) return;
  const tt = tabTotals(t);
  renderPayTypes(); pf.reset(); $("#pay-err").textContent = "";
  $("#pay-total").textContent = fmt(tt.total);
  const r = S.shift?.usd_rate;
  $("#pay-total-usd").textContent = r ? `≈ $${(tt.total / r).toFixed(2)} · kurs ${fmt(r)}` : "Dollar kursi qo'yilmagan";
  pf.usd.disabled = !r;
  pf.ball.disabled = !t.customer?.points;
  $("#nasiya-wrap").hidden = !(can("rahbar", "mudir") && t.customer);
  const quick = [tt.total, Math.ceil(tt.total / 10000) * 10000, Math.ceil(tt.total / 50000) * 50000, Math.ceil(tt.total / 100000) * 100000];
  $("#pay-quick").innerHTML = [...new Set(quick)].map((v) => `<button type="button" class="btn" data-v="${v}">Naqd ${fmt(v)}</button>`).join("");
  calcPay(); dlg.showModal(); pf.naqd.focus();
}
$("#pay-quick").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  pf.naqd.value = b.dataset.v;
  calcPay();
});
const activeTypes = () => S.payTypes.filter((t) => t.active);
const typeName = (code) => ({ naqd: "Naqd", usd: "Dollar", ball: "Ball", nasiya: "Nasiya" })[code]
  || S.payTypes.find((t) => t.code === code)?.name || code;
function renderPayTypes() {
  $("#pay-types").innerHTML = activeTypes().map((t) => `<label>${esc(t.name)} (so'm)
    <span class="row"><input name="pt_${t.code}" data-pt="${t.code}" type="number" min="0" class="grow">
    <button type="button" class="btn fill" data-fill="pt_${t.code}" title="Qolgan summani shu turga yozish">= qolgani</button></span></label>`).join("")
    || `<p class="muted small">Karta/Click turlari qo'shilmagan (Sozlama → To'lov turlari)</p>`;
}
$("#pay-types").addEventListener("click", (e) => {
  const b = e.target.closest("[data-fill]"); if (!b) return;
  // qolgan summani (naqd/dollarsiz) shu turga yozadi
  const inp = pf[b.dataset.fill];
  inp.value = ""; pf.naqd.value = ""; pf.usd.value = "";
  inp.value = Math.max(0, calcPay().rem); calcPay(); inp.focus();
});
pf.addEventListener("input", calcPay);
$("#pay-x").onclick = () => dlg.close();

function calcPay() {
  const t = cur(); const total = tabTotals(t).total;
  const n = (k) => Math.max(0, Number(pf[k].value) || 0);
  const rate = Number(S.shift?.usd_rate) || 0;
  const typed = $$("[data-pt]", pf).map((el) => ({ method: el.dataset.pt, amount_uzs: Math.max(0, Number(el.value) || 0) })).filter((x) => x.amount_uzs);
  const typedSum = typed.reduce((a, x) => a + x.amount_uzs, 0);
  const ball = Math.min(n("ball"), t.customer?.points || 0), nasiya = n("nasiya");
  const usdGiven = n("usd"), naqdGiven = n("naqd");
  const rem = total - typedSum - ball - nasiya;
  const usdVal = Math.round(usdGiven * rate);
  const usdAmt = Math.max(0, Math.min(usdVal, rem));
  const naqdAmt = Math.max(0, rem - usdAmt);
  const left = rem - usdVal - naqdGiven;
  const pays = [];
  pays.push(...typed);
  if (ball) pays.push({ method: "ball", amount_uzs: ball });
  if (nasiya) pays.push({ method: "nasiya", amount_uzs: nasiya });
  if (usdGiven) pays.push({ method: "usd", amount_uzs: usdAmt, given: usdGiven, change_uzs: Math.max(0, usdVal - usdAmt) });
  if (naqdGiven || naqdAmt) pays.push({ method: "naqd", amount_uzs: naqdAmt, given: naqdGiven, change_uzs: Math.max(0, naqdGiven - naqdAmt) });
  const change = pays.reduce((s, p) => s + (p.change_uzs || 0), 0);
  $("#pay-left").textContent = left > 0 ? fmt(left) : "0";
  $("#pay-change").textContent = fmt(left < 0 ? change : 0);
  const ok = rem >= 0 && left <= 0;
  $("#pay-ok").disabled = !ok;
  $("#pay-err").textContent = rem < 0 ? "Karta/Click/ball summasi chekdan oshib ketdi" : "";
  return { ok, pays, ball, change, total, rem };
}

pf.addEventListener("submit", async (e) => {
  e.preventDefault();
  const c = calcPay(); if (!c.ok) return;
  const t = cur();
  const payload = {
    client_uuid: t.uuid, shift_id: S.shift.id, customer_id: t.customer?.id ?? null, seller_id: t.seller_id || null,
    discount: tabTotals(t).disc, points_used: c.ball,
    items: t.items.map((i) => ({ product_id: i.product_id, qty: i.qty })), payments: c.pays,
  };
  $("#pay-ok").disabled = true;
  const snapshot = { ...t, items: t.items.map((i) => ({ ...i, name: S.products.get(i.product_id)?.name, price: S.products.get(i.product_id)?.price })) };
  try {
    const { data, error } = await sb.rpc("sell", { p: payload });
    if (error) throw error;
    finishSale(snapshot, c, data?.id, data?.points_added);
  } catch (err) {
    if (isNetErr(err)) {
      enqueue(payload); finishSale(snapshot, c, null, 0);
      toast("Internet yo'q — chek navbatga qo'yildi, keyin avtomatik yuboriladi");
    } else {
      $("#pay-err").textContent = errText(err); $("#pay-ok").disabled = false;
    }
  }
});

function finishSale(t, c, id, pts) {
  dlg.close();
  for (const it of t.items) { const p = S.products.get(it.product_id); if (p) p.qty -= it.qty; }
  if ($("#pay-print").checked) printReceipt(t, c, id, pts);
  closeTab(); renderGrid(qEl.value); qEl.focus();
  toast(c.change ? `Sotildi. Qaytim: ${fmt(c.change)} so'm` : "Sotildi");
}

// offline navbat
const QK = "kp_queue";
const queue = () => JSON.parse(localStorage.getItem(QK) || "[]");
function enqueue(p) { const q = queue(); q.push(p); localStorage.setItem(QK, JSON.stringify(q)); renderPills(); }
async function flushQueue() {
  const q = queue(); if (!q.length || !navigator.onLine) return;
  const rest = [];
  for (const p of q) {
    const { error } = await sb.rpc("sell", { p });
    if (error) {
      if (isNetErr(error)) { rest.push(p); continue; }
      // server rad etdi (masalan, narx o'zgargan) — alohida saqlaymiz, mudir ko'rib chiqadi
      const rej = JSON.parse(localStorage.getItem("kp_rejected") || "[]");
      rej.push({ p, error: errText(error), at: new Date().toISOString() });
      localStorage.setItem("kp_rejected", JSON.stringify(rej));
      toast("Navbatdagi chek rad etildi: " + errText(error), true);
    }
  }
  localStorage.setItem(QK, JSON.stringify(rest)); renderPills();
}

// ---------------- chek ----------------
function printReceipt(t, c, id, pts) {
  const tt = { sub: t.items.reduce((s, i) => s + i.price * i.qty, 0), disc: t.discount || 0 };
  const total = tt.sub - Math.min(tt.disc, tt.sub);
  $("#print-area").innerHTML = `
    <div class="r-c r-big">KIDDY TOYS</div>
    <div class="r-c">${esc(S.filial.name)}${S.filial.phone ? " · " + esc(S.filial.phone) : ""}</div>
    <div class="r-c">Chek ${id ? "#" + id : "(offlayn)"} · ${new Date().toLocaleString("ru-RU")}</div>
    <div class="r-c">Kassir: ${esc(S.me.full_name)}</div>
    <div class="r-hr"></div>
    ${t.items.map((i) => `<div>${esc(i.name)}</div><div class="r-row"><span>${i.qty} × ${fmt(i.price)}</span><span>${fmt(i.qty * i.price)}</span></div>`).join("")}
    <div class="r-hr"></div>
    ${tt.disc ? `<div class="r-row"><span>Chegirma</span><span>−${fmt(tt.disc)}</span></div>` : ""}
    <div class="r-row r-big"><span>JAMI</span><span>${fmt(total)}</span></div>
    ${c.pays.map((p) => `<div class="r-row"><span>${esc(typeName(p.method))}${p.method === "usd" ? ` $${p.given}` : ""}</span><span>${fmt(p.amount_uzs)}</span></div>`).join("")}
    ${c.change ? `<div class="r-row"><span>Qaytim</span><span>${fmt(c.change)}</span></div>` : ""}
    ${t.customer ? `<div class="r-row"><span>${esc(t.customer.full_name)}</span><span>+${fmt(pts || 0)} ball</span></div>` : ""}
    <div class="r-hr"></div>
    <div class="r-c">Xaridingiz uchun rahmat!</div>`;
  setTimeout(() => window.print(), 50);
}

// ---------------- kirim ----------------
$("#kirim-refresh").onclick = loadKirim;
async function loadKirim() {
  const box = $("#kirim-list"); box.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const done = Number(S.settings.ibox_shipment_done_status ?? 114);
  const { data, error } = await sb.from("ibox_shipments")
    .select("ibox_id,number,doc_date,total,status,ibox_status,ibox_shipment_items(name,qty,price,product_id)")
    .eq("filial_id", S.me.filial_id).eq("status", "kutilmoqda").order("doc_date", { ascending: false }).limit(50);
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  if (!data.length) return (box.innerHTML = `<p class="muted">Yangi kirim yo'q</p>`);
  box.innerHTML = data.map((d) => {
    const ready = d.ibox_status === done;
    const missing = d.ibox_shipment_items.some((i) => !i.product_id);
    return `<div class="card kirim">
      <div class="row between"><b>iBox sotuv №${esc(d.number)} · ${new Date(d.doc_date).toLocaleDateString("ru-RU")}</b>
        <span>${ready ? "" : `<span class="badge red">iBox'da yakunlanmagan</span>`} ${missing ? `<span class="badge red">tovar bazada yo'q</span>` : ""} <b>${fmt(d.total)} so'm</b></span></div>
      <table><tr><th>Tovar</th><th>Soni</th><th>Narx</th></tr>
      ${d.ibox_shipment_items.map((i) => `<tr><td>${esc(i.name)}</td><td>${fmt(i.qty)}</td><td>${fmt(i.price)}</td></tr>`).join("")}</table>
      <div class="row end"><button class="btn primary" data-accept="${d.ibox_id}" ${ready && !missing ? "" : "disabled"}>Sanab tekshirdim — qabul qilish</button></div>
    </div>`;
  }).join("");
}
$("#kirim-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-accept]"); if (!b) return;
  b.disabled = true;
  const { data, error } = await sb.rpc("accept_shipment", { p_ibox_id: Number(b.dataset.accept) });
  if (error) { toast(errText(error), true); b.disabled = false; return; }
  toast(`Qabul qilindi: ${data.items} tovar, yangi narx qo'yildi: ${data.new_prices}`);
  loadKirim(); if (S.shift) loadCatalog();
});

// ---------------- smena ----------------
async function loadSmena() {
  const box = $("#smena-sum");
  if (!S.shift) return (box.innerHTML = `<p class="muted">Ochiq smena yo'q</p>`);
  const { data: s, error } = await sb.rpc("shift_summary", { p_shift: S.shift.id });
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const kv = (k, v) => `<div><span class="muted">${k}</span><b>${v}</b></div>`;
  box.innerHTML = `<h2>Smena #${S.shift.id} · Kassa ${S.shift.register_no} · ${new Date(S.shift.opened_at).toLocaleString("ru-RU")} dan</h2>
    <div class="kv">${kv("Cheklar", s.receipts)}${kv("Savdo", fmt(s.total))}${kv("Naqd", fmt(s.naqd))}
    ${(s.by_type || []).map((x) => kv(esc(x.name), fmt(x.sum))).join("")}${kv("Dollar", "$" + fmt(s.usd_given) + " (" + fmt(s.usd_uzs) + ")")}${kv("Ball", fmt(s.ball))}${kv("Nasiya", fmt(s.nasiya))}
    ${kv("Xarajatlar", "−" + fmt(s.expenses))}${kv("Inkassatsiya", "−" + fmt(s.cash_out_uzs) + " / $" + fmt(s.cash_out_usd))}
    ${kv("Kutilgan naqd so'm", fmt(s.expected_uzs))}${kv("Kutilgan dollar", "$" + fmt(s.expected_usd))}</div>`;
}
$("#exp-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  const { error } = await sb.rpc("add_expense", { p_shift: S.shift.id, p_category: f.category.value, p_note: f.note.value, p_amount: Number(f.amount.value) });
  if (error) return toast(errText(error), true);
  f.reset(); toast("Xarajat yozildi"); loadSmena();
});
$("#out-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  const { error } = await sb.rpc("cash_out", { p_shift: S.shift.id, p_uzs: Number(f.uzs.value || 0), p_usd: Number(f.usd.value || 0) });
  if (error) return toast(errText(error), true);
  f.reset(); toast("Inkassatsiya yozildi"); loadSmena();
});
$("#close-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  if (queue().length) return toast("Avval navbatdagi cheklar yuborilsin (internetni tekshiring)", true);
  if (S.tabs.some((t) => t.items.length) && !confirm("Ochiq cheklar bor. Baribir smenani yopasizmi?")) return;
  const { data, error } = await sb.rpc("close_shift", { p_shift: S.shift.id, p_counted_uzs: Number(f.uzs.value), p_counted_usd: Number(f.usd.value), p_note: f.note.value });
  if (error) return toast(errText(error), true);
  alert(`Smena yopildi.\nSo'm farqi: ${fmt(data.diff_uzs)}\nDollar farqi: $${fmt(data.diff_usd)}`);
  localStorage.removeItem(tabsKey()); location.reload();
});


// ---------------- sozlama (faqat rahbar) ----------------
const ROLE_UZ = { rahbar: "Rahbar", mudir: "Mudir", kassir: "Kassir", omborchi: "Omborchi", sotuvchi: "Sotuvchi" };
let FILIALS = [];
async function usersApi(body) {
  const { data, error } = await sb.functions.invoke("kassa-users", { body });
  if (error) {
    let m = errText(error);
    try { m = (await error.context.json()).error || m; } catch {}
    throw new Error(m);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
async function loadAdmin() {
  if (!can("rahbar")) return;
  if (!FILIALS.length) FILIALS = (await sb.from("filials").select("id,name").order("id")).data || [];
  const fopt = (sel) => `<option value="">— (hamma filial)</option>` + FILIALS.map((f) => `<option value="${f.id}" ${String(sel) === String(f.id) ? "selected" : ""}>${esc(f.name)}</option>`).join("");
  const ropt = (sel) => Object.entries(ROLE_UZ).map(([k, v]) => `<option value="${k}" ${sel === k ? "selected" : ""}>${v}</option>`).join("");
  $("#u-form").filial.innerHTML = fopt(S.me.filial_id);
  $("#u-form").role.innerHTML = ropt("kassir");

  const { data: users, error } = await sb.rpc("kp_staff_list");
  $("#u-list").innerHTML = error ? `<p class="err">${esc(errText(error))}</p>` : `<table class="tbl"><tr><th>Ism</th><th>Login</th><th>Rol</th><th>Filial</th><th></th></tr>
    ${users.map((u) => `<tr data-u="${u.user_id}" class="${u.active ? "" : "off"}">
      <td><input data-f="full_name" value="${esc(u.full_name)}"></td>
      <td><b>${esc(u.login || "—")}</b></td>
      <td><select data-f="role">${ropt(u.role)}</select></td>
      <td><select data-f="filial_id">${fopt(u.filial_id)}</select></td>
      <td class="row gap">
        ${u.login ? `<button class="btn" data-pw>Parol</button><button class="btn" data-pin>PIN</button>` : ""}
        <button class="btn ${u.active ? "" : "primary"}" data-act-toggle="${u.active ? 0 : 1}">${u.active ? "O'chirish" : "Yoqish"}</button></td></tr>`).join("")}</table>`;

  const types = (await sb.from("pay_types").select("code,name,active,sort").order("sort")).data || [];
  S.payTypes = types; localStorage.setItem("kp_pay_types", JSON.stringify(types));
  $("#pt-list").innerHTML = `<table class="tbl"><tr><th>Nomi</th><th>Kod</th><th>Tartib</th><th>Holat</th></tr>
    ${types.map((t) => `<tr data-pt-row="${t.code}" class="${t.active ? "" : "off"}">
      <td><input data-f="name" value="${esc(t.name)}"></td><td><code>${esc(t.code)}</code></td>
      <td><input data-f="sort" type="number" value="${t.sort}" style="width:70px"></td>
      <td><label class="row gap small"><input type="checkbox" data-f="active" ${t.active ? "checked" : ""}> Kassada ko'rinadi</label></td></tr>`).join("")}</table>`;
}
$("#u-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  try {
    await usersApi({ action: "create", login: f.login.value, password: f.password.value, pin: f.pin.value || undefined, full_name: f.full_name.value, role: f.role.value, filial_id: f.filial.value || null });
    f.reset(); toast("Kassa foydalanuvchisi qo'shildi"); loadAdmin();
  } catch (err) { toast(errText(err), true); }
});
$("#u-list").addEventListener("change", async (e) => {
  const tr = e.target.closest("[data-u]"); const k = e.target.dataset.f; if (!tr || !k) return;
  try { await usersApi({ action: "update", user_id: tr.dataset.u, [k]: e.target.value || null }); toast("Saqlandi"); }
  catch (err) { toast(errText(err), true); loadAdmin(); }
});
$("#u-list").addEventListener("click", async (e) => {
  const tr = e.target.closest("[data-u]"); if (!tr) return;
  try {
    if (e.target.closest("[data-pw]")) {
      const pw = prompt("Yangi parol (kamida 6 belgi):"); if (!pw) return;
      await usersApi({ action: "password", user_id: tr.dataset.u, password: pw }); toast("Parol o'zgartirildi");
    } else if (e.target.closest("[data-pin]")) {
      const pin = prompt("Yangi PIN-kod (4–6 raqam):"); if (!pin) return;
      await usersApi({ action: "pin", user_id: tr.dataset.u, pin }); toast("PIN o'rnatildi");
    } else if (e.target.dataset.actToggle !== undefined) {
      await usersApi({ action: "update", user_id: tr.dataset.u, active: e.target.dataset.actToggle === "1" }); loadAdmin();
    }
  } catch (err) { toast(errText(err), true); }
});
async function savePayType(code, name, active, sort) {
  const { error } = await sb.rpc("kp_pay_type_save", { p_code: code, p_name: name, p_active: active, p_sort: Number(sort) || 100 });
  if (error) throw error;
}
$("#pt-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  const code = f.name.value.toLowerCase().replace(/[‘’'`ʻʼ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30);
  if (code.length < 2) return toast("Nomini lotincha yozing", true);
  if (S.payTypes.some((t) => t.code === code)) return toast("Bunday tur bor", true);
  try { await savePayType(code, f.name.value, true, (S.payTypes.length + 1) * 10); f.reset(); toast("To'lov turi qo'shildi"); loadAdmin(); }
  catch (err) { toast(errText(err), true); }
});
$("#pt-list").addEventListener("change", async (e) => {
  const tr = e.target.closest("[data-pt-row]"); if (!tr) return;
  const v = (k) => tr.querySelector(`[data-f=${k}]`);
  try { await savePayType(tr.dataset.ptRow, v("name").value, v("active").checked, v("sort").value); toast("Saqlandi"); loadAdmin(); }
  catch (err) { toast(errText(err), true); }
});

// ---------------- klaviatura ----------------
document.addEventListener("keydown", (e) => {
  if ($("#p-kassa").hidden || $("#v-app").hidden || dlg.open) return;
  if (e.key === "F2") { e.preventDefault(); qEl.focus(); qEl.select(); }
  else if (e.key === "F9") { e.preventDefault(); addTab(); }
  else if (e.key === "F12") { e.preventDefault(); openPay(); }
  else if (e.ctrlKey && /^[1-9]$/.test(e.key)) { e.preventDefault(); switchTab(Number(e.key) - 1); }
});

boot().catch((e) => { toast(errText(e), true); showLogin(); });
