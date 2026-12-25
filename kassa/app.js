// Kiddy POS — kassa ilovasi (1-bosqich)
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY, DEFAULT_REGISTER } from "./config.js";

// Kassa sessiyasi xodimlar dasturi (kiddystaf) sessiyasidan alohida saqlanadi
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storageKey: "kp-kassa-auth" } });
// ================= O'QUV REJIMI =================
// Yangi kassir mashq qiladi: sotuv va boshqa yozuvlar bazaga TUSHMAYDI, qoldiq kamaymaydi, chekda «O'QUV» belgisi.
const TRAINING = (() => { try { return sessionStorage.getItem("kp_train") === "1"; } catch { return false; } })();
const TRAIN_READ = new Set(["admin_report", "abc_report", "audit_list", "customer_card", "dead_stock", "debtors_list", "low_stock", "low_stock_wh",
  "promo_check", "ratings_report", "receipt_lookup", "returns_list", "sales_list", "shift_history", "kp_staff_list",
  "stock_elsewhere", "staff_contest", "hourly_report", "labels_due", "gift_check"]);
if (TRAINING) {
  const realRpc = sb.rpc.bind(sb); let n = 0;
  sb.rpc = (fn, args, opts) => {
    if (TRAIN_READ.has(fn)) return realRpc(fn, args, opts);
    const ok = (data) => Promise.resolve({ data, error: null });
    if (fn === "sell") return ok({ id: -(++n), points_added: 0, rate_token: null });
    if (fn === "shift_summary") return ok({ receipts: n, total: 0, returns: 0, returns_count: 0, debt_paid: 0, avans: 0, naqd: 0, karta: 0, by_type: [], usd_uzs: 0, usd_given: 0,
      usd_change_uzs: 0, ball: 0, nasiya: 0, expenses: 0, incomes: 0, incomes_naqd: 0, opening_cash: 0, cash_out_uzs: 0, cash_out_usd: 0, usd_rate: S.shift?.usd_rate, expected_uzs: 0, expected_usd: 0 });
    if (fn === "set_usd_rate") return ok(null);
    if (fn === "close_shift") return ok({ diff_uzs: 0, diff_usd: 0 });
    return Promise.resolve({ data: null, error: { message: "O'quv rejimida bu amal bazaga yozilmaydi. Mashq tugagach o'quv rejimidan chiqing." } });
  };
  const realFrom = sb.from.bind(sb);
  sb.from = (t) => { const q = realFrom(t); const deny = () => Promise.resolve({ data: null, error: { message: "O'quv rejimida o'zgartirib bo'lmaydi" } });
    q.insert = q.update = q.upsert = q.delete = () => ({ eq: deny, select: deny, then: (r) => deny().then(r) }); return q; };
}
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
  const uk = Number(url.searchParams.get("kassa")); if (Number.isInteger(uk) && uk > 0) localStorage.setItem("kp_register", uk);
  let data = null;
  try { ({ data } = await sb.auth.getSession()); } catch { /* internet yo'q */ }
  if (!data?.session) return !navigator.onLine && localStorage.getItem("kp-kassa-auth") ? offlineBoot() : showLogin();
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

// ---- internetsiz kirish: oxirgi muvaffaqiyatli kirish ma'lumotlari kompyuterda saqlanadi ----
async function saveBoot(shift = S.shift) {
  if (TRAINING || !S.me) return;
  try { await idbSet("boot", { uid: S.me.user_id, me: S.me, fil: S.filial, staff: S.staff, pt: S.payTypes, settings: S.settings, shift: shift?.training ? null : shift, at: Date.now() }); } catch { /* yo'q */ }
}
async function offlineBoot() {
  let uid = null;
  try { uid = JSON.parse(localStorage.getItem("kp-kassa-auth") || "null")?.user?.id; } catch { /* yo'q */ }
  const snap = await idbGet("boot").catch(() => null);
  if (!uid || !snap || snap.uid !== uid) return showLogin("Internet yo'q. Bu kompyuterda avval internet bor paytda bir marta kirish kerak.");
  if (!snap.shift) return showLogin("Internet yo'q va ochiq smena yo'q. Smenani internet bor paytda oching.");
  S.me = snap.me; S.filial = snap.fil; S.staff = snap.staff || []; S.payTypes = snap.pt || JSON.parse(localStorage.getItem("kp_pay_types") || "[]");
  if (snap.shift.register_no !== register()) return showLogin(`Internet yo'q. Bu kompyuterda ${register()}-kassa smenasi ochilmagan. Smenani internet bor paytda oching.`);
  Object.assign(S.settings, snap.settings || {}); S.shift = snap.shift; S.offlineBoot = true;
  await startApp();
  toast("Internetsiz rejim: sotuvlar navbatga yoziladi va internet qaytganda o'zi yuboriladi");
  addEventListener("online", () => setTimeout(() => location.reload(), 3000), { once: true });
}
async function afterLogin() {
  if (!navigator.onLine) return offlineBoot();
  let u, uerr;
  try { const r = await sb.auth.getUser(); u = r.data; uerr = r.error; } catch (e) { uerr = e; }
  if (!u?.user && uerr && isNetErr(uerr)) return offlineBoot();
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

  if (can("omborchi") && !TRAINING) { startApp(); goPage("kirim"); return; }
  if (can("sotuvchi")) { startApp(); goPage("zal"); return; }
  // Smena SHU KOMPYUTERNING kassa raqami bo'yicha olinadi: 1-kassada smenasi ochiq xodim 2-kassada kirsa, 2-kassa uchun alohida smena ochadi
  // (aks holda 2-kassa puli iBox'da 1-kassaga tushib qolardi)
  const { data: open, error: shErr } = await sb.from("shifts").select("*").eq("cashier_id", me.user_id).eq("filial_id", fil.id).is("closed_at", null).order("id");
  if (shErr) { if (isNetErr(shErr)) return offlineBoot(); return showLogin("Smenani o'qib bo'lmadi: " + errText(shErr)); }
  const sh = (open || []).find((x) => x.register_no === register()), other = (open || []).filter((x) => x.register_no !== register());
  if (TRAINING) { S.shift = { id: -1, training: true, filial_id: fil.id, register_no: register(), cashier_id: me.user_id, opened_at: new Date().toISOString(), opening_cash: 0, usd_rate: sh?.usd_rate ?? null }; startApp(); return; }
  if (sh) { S.shift = sh; startApp(); return; }
  $("#open-who").textContent = `${me.full_name} · ${fil.name}`;
  $("#open-form").register.max = Math.max(1, fil.registers || 1);
  $("#open-other").hidden = !other.length;
  $("#open-other").textContent = other.length ? `Sizda ${other.map((x) => x.register_no + "-kassa").join(", ")} smenasi ham ochiq. Bu kompyuter ${register()}-kassa, uning smenasi alohida ochiladi.` : "";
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
S.training = TRAINING;
if (TRAINING) { document.body.classList.add("training"); document.body.insertAdjacentHTML("afterbegin", `<div class="train-bar">O'QUV REJIMI — sotuvlar bazaga yozilmaydi, qoldiq o'zgarmaydi <button type="button" id="train-exit">Chiqish</button></div>`); }
$("#nav-train").onclick = async () => {
  if (TRAINING) { sessionStorage.removeItem("kp_train"); return location.reload(); }
  const ok = await uiConfirm("", { title: "O'quv rejimi", ok: "O'quv rejimini yoqish",
    html: `Mashq uchun: tovar qo'shish, chegirma, to'lov va chek chop etish odatdagidek ishlaydi, lekin <b>hech narsa bazaga yozilmaydi</b>, qoldiq kamaymaydi, chekda «O'QUV» yoziladi.<br><span class="muted small">Haqiqiy smenangiz va savatlaringiz saqlanib qoladi. Chiqish — yuqoridagi to'q sariq qatordagi «Chiqish».</span>` });
  if (!ok) return; sessionStorage.setItem("kp_train", "1"); location.reload();
};
document.addEventListener("click", (e) => { if (e.target.id === "train-exit") { sessionStorage.removeItem("kp_train"); location.reload(); } });
$("#nav-pin").onclick = async () => {
  const ok = await modal({ title: "PIN-kodni o'zgartirish", ok: "Saqlash",
    body: `<div class="frow2"><label>Yangi PIN (4–6 raqam)<input name="p1" type="password" inputmode="numeric" autocomplete="off" autofocus></label>
      <label>Yana bir marta<input name="p2" type="password" inputmode="numeric" autocomplete="off"></label></div>`,
    onOk: async (f) => {
      if (!/^\d{4,6}$/.test(f.p1.value)) throw new Error("PIN 4–6 ta raqam bo'lsin");
      if (f.p1.value !== f.p2.value) throw new Error("PIN'lar mos kelmadi");
      await usersApi({ action: "pin", pin: f.p1.value });
    } });
  if (ok) toast("PIN saqlandi");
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
  if (!S.offlineBoot && navigator.onLine) saveBoot();
  show("v-app");
  applySide(can("omborchi") ? "kirim" : can("sotuvchi") ? "zal" : "kassa");
  $$(".nav[data-page]").forEach((b) => {
    const p = b.dataset.page;
    b.hidden = (p === "kirim" && !can("rahbar", "mudir", "omborchi")) || (p === "admin" && !can("rahbar", "mudir"))
      || (!["kirim", "ombor"].includes(p) && can("omborchi")) || (!["zal", "reyting"].includes(p) && can("sotuvchi"));
    b.onclick = () => goPage(p);
  });
  if (!can("omborchi")) {
    loadTabs(); renderPills(); renderSellers();
    await loadCatalog();
    renderTabs(); renderCart(); renderGrid(""); renderQuick();
    $("#q").focus();
    flushQueue(); setInterval(flushQueue, 30000);
    subscribeLive();
  }
  window.KP?.afterStart?.();
}

function goPage(p) {
  $$(".nav[data-page]").forEach((b) => b.classList.toggle("on", b.dataset.page === p));
  $$(".page").forEach((el) => (el.hidden = el.id !== "p-" + p));
  if (p === "kirim") loadKirim();
  if (p === "smena") loadSmena();
  if (p === "admin") adminTab(ADMIN_TAB);
  if (p === "savdo") { initDates("#sv-f"); loadSales(); }
  if (p === "qaytar") { initDates("#qt-f"); }
  if (p === "kassa") setTimeout(() => $("#q").focus(), 0);
  applySide(p);
  window.KP?.pageHooks?.[p]?.();
}

// Kompyuterni boshqa kassaga o'tkazish
$("#pill-filial").onclick = async () => {
  const n = Math.max(1, S.filial?.registers || 1), cur = S.shift?.register_no ?? register();
  if (TRAINING || n < 2) return;
  if (!navigator.onLine) return toast("Kassani almashtirish uchun internet kerak", true);
  if (queue().length) return toast("Avval navbatdagi cheklar yuborilsin", true);
  let to = cur;
  const ok = await modal({ title: "Bu kompyuter qaysi kassa?", ok: "Saqlash",
    body: `<label>Kassa<select name="reg">${Array.from({ length: n }, (_, i) => `<option value="${i + 1}" ${i + 1 === cur ? "selected" : ""}>${i + 1}-kassa</option>`).join("")}</select></label>
      <p class="muted small">Sotuv, qaytarish, kirim va xarajatlar iBox'da shu kassaga yoziladi.</p>`,
    onOk: async (f) => { to = Number(f.reg.value); } });
  if (!ok || to === cur) return;
  localStorage.setItem("kp_register", to);
  const u = new URL(location.href); u.searchParams.set("kassa", to); location.href = u.href;
};
function renderPills() {
  $("#pill-filial").textContent = `${S.filial.name} · Kassa ${S.shift?.register_no ?? register()}`;
  $("#pill-cashier").textContent = S.me.full_name;
  $("#side-name").textContent = S.me.full_name; $("#side-ava").textContent = (S.me.full_name || "?").trim().slice(0, 1).toUpperCase();
  $("#side-role").textContent = ({ rahbar: "Rahbar", mudir: "Mudir", kassir: "Kassir", omborchi: "Omborchi", sotuvchi: "Sotuvchi" })[S.me.role] || "";
  const r = S.shift?.usd_rate;
  $("#pill-rate").textContent = r ? `1 USD = ${fmt(r)} ✎` : "Kurs qo'yilmagan ✎";
  const net = $("#pill-net");
  net.textContent = S.online ? (S.liveOk ? "● Onlayn · jonli" : "● Onlayn") : "● Offlayn — cheklar navbatda";
  net.title = S.liveOk ? "Boshqa kassalardagi sotuv va narx o'zgarishlari shu zahoti ko'rinadi" : "";
  net.className = "pill " + (S.online ? "ok" : "off");
  const q = queue();
  $("#pill-queue").hidden = !q.length;
  $("#pill-queue").textContent = `Yuborilmagan cheklar: ${q.length}`;
}
addEventListener("online", () => { S.online = true; renderPills(); flushQueue(); });
addEventListener("offline", () => { S.online = false; renderPills(); });

$("#pill-rate").onclick = async () => {
  if (!S.shift) return toast("Avval smenani oching", true);
  const v = await uiPrompt("1 USD necha so'm?", { title: "Dollar kursi", type: "number", inputmode: "numeric", value: S.shift?.usd_rate ?? "", placeholder: "masalan 12 650",
    hint: "Kurs shu smena uchun qo'yiladi va jurnalga yoziladi.", check: (x) => { if (!(Number(x) > 1000)) throw new Error("Kurs noto'g'ri"); } });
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
  for (const s of cat.stock) { const p = S.products.get(s.product_id); if (p) { p.qty = Number(s.qty) - Number(s.reserved || 0); p.shelf = s.shelf; } }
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
      fetchAll("products", "id,name,sku,unit,photo_url,thumb_url,category_name,active,warranty_months"),
      fetchAll("product_barcodes", "barcode,product_id"),
      fetchAll("store_prices", "product_id,price", (q) => q.eq("filial_id", f)),
      fetchAll("stock", "product_id,qty,reserved,shelf", (q) => q.eq("filial_id", f)).catch(() => fetchAll("stock", "product_id,qty,shelf", (q) => q.eq("filial_id", f))),
    ]);
    const cat = { products, barcodes, prices, stock, at: Date.now() };
    indexCatalog(cat); await idbSet(key, cat);
  } catch (e) {
    // ruxsat yoki tarmoq xatosi — kassir bo'sh ekranga qarab qolmasin, sababini ko'rsin
    toast((cached ? "Tovarlar yangilanmadi, oxirgi saqlangan nusxa ko'rsatilmoqda: " : "Tovarlarni yuklab bo'lmadi: ") + errText(e), true);
    if (!cached) $("#grid").innerHTML = `<div class="empty"><p>Tovarlar yuklanmadi</p><small>${esc(errText(e))}</small><button type="button" class="btn" onclick="location.reload()">Qayta urinish</button></div>`;
  }
}

// Jonli yangilanish: boshqa kassada sotilgan / qaytarilgan / kirim qilingan tovar qoldig'i va narxi darhol shu ekranda ham o'zgaradi
let liveT = null;
const liveRender = () => { clearTimeout(liveT); liveT = setTimeout(() => {
  if (!$("#p-kassa")?.hidden) { renderGrid(qEl.value); renderQuick(); renderCart(); }
  window.__liveTick = (window.__liveTick || 0) + 1;
}, 250); };
function subscribeLive() {
  if (S.live || typeof sb.channel !== "function" || !S.filial) return;
  const f = S.filial.id;
  S.live = sb.channel("kp-live-" + f)
    .on("postgres_changes", { event: "*", schema: "public", table: "stock", filter: `filial_id=eq.${f}` }, (m) => {
      const r = m.new && Object.keys(m.new).length ? m.new : null; if (!r) return;
      const p = S.products.get(r.product_id); if (!p) return;
      p.qty = Number(r.qty) - Number(r.reserved || 0); if (r.shelf !== undefined) p.shelf = r.shelf; liveRender();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "store_prices", filter: `filial_id=eq.${f}` }, (m) => {
      const r = m.new && Object.keys(m.new).length ? m.new : null; if (!r) return;
      const p = S.products.get(r.product_id); if (!p) return;
      p.price = r.price == null ? null : Number(r.price); liveRender();
    })
    .subscribe((st) => { S.liveOk = st === "SUBSCRIBED"; renderPills(); });
}
function search(q) {
  q = q.trim().toLowerCase();
  if (!q) {
    return S.list.filter((p) => p.price != null && p.qty > 0).slice(0, 48);
  }
  const words = q.split(/\s+/);
  const out = []; S.outHidden = 0;
  for (const p of S.list) {
    if (!words.every((w) => p._q.includes(w))) continue;
    if (S.hideOut && p.qty <= 0) { S.outHidden++; continue; }
    out.push(p); if (out.length >= 60) break;
  }
  return out;
}
// «Faqat bor tovarlar»: tugagan tovarlarni bir tugma bilan yashirish (tanlov eslab qolinadi)
S.hideOut = (() => { try { return localStorage.getItem("kp_hide_out") === "1"; } catch { return false; } })();
function renderStockPill() {
  const b = $("#pill-stock"); if (!b) return;
  b.textContent = S.hideOut ? "✓ Faqat bor tovarlar" : "Tugaganlar ham ko'rinadi";
  b.classList.toggle("on", S.hideOut);
}
function toggleHideOut() {
  S.hideOut = !S.hideOut;
  try { localStorage.setItem("kp_hide_out", S.hideOut ? "1" : "0"); } catch { /* yo'q */ }
  renderStockPill(); renderGrid(qEl.value);
}
$("#pill-stock").onclick = toggleHideOut;
renderStockPill();

const PH_ICON = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/></svg>`;
const AV = [["#EEF0F8", "#4A57A0"], ["#FDEDED", "#C93838"], ["#FEF2E6", "#C4650F"], ["#EFF7E8", "#5A8F33"]];
const initials = (s) => { const w = String(s || "?").replace(/[^\p{L}\p{N} ]/gu, " ").trim().split(/\s+/).filter(Boolean); const l = w.filter((x) => /^\p{L}/u.test(x)); const u = l.length ? l : w; return ((u[0] || "?")[0] + (u[1] ? u[1][0] : (u[0] || "")[1] || "")).toUpperCase(); };
const PIN_SVG = '<svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 4 3v2h-5v6l-1 1-1-1v-6H6v-2l4-3z"/></svg>';
const canPin = () => ["rahbar", "mudir", "kassir"].includes(S.me?.role);
const pinned = () => { const v = S.settings.pinned || {}; const a = v[S.filial?.id] ?? v[String(S.filial?.id)];
  if (a) return a.map(Number);
  try { return (S.settings.quick_items || []).map((x) => Number(x.product_id ?? x)); } catch { return []; } };
// rasm: avval 160px miniatyura (5–10 KB), bo'lmasa asl rasm; faqat ekranga kelganda yuklanadi
function thumbHtml(p, bg, fg, cls = "th") {
  const src = p.thumb_url || p.photo_url;
  return src ? `<div class="${cls}" style="background:${bg};color:${fg}" data-ini="${esc(initials(p.name))}"><img src="${esc(src)}" alt="" loading="lazy" decoding="async" ${p.thumb_url ? "" : `fetchpriority="low"`} onerror="this.parentNode.textContent=this.parentNode.dataset.ini"></div>`
    : `<div class="${cls}" style="background:${bg};color:${fg}">${esc(initials(p.name))}</div>`;
}
async function togglePin(id) {
  const { data, error } = await sb.rpc("kp_pin_toggle", { p_filial: S.filial.id, p_product: id });
  if (error) return toast(errText(error), true);
  S.settings.pinned = { ...(S.settings.pinned || {}), [S.filial.id]: data };
  toast(data.includes(id) ? "Tepaga mixlandi" : "Olib tashlandi"); renderQuick(); renderGrid(qEl.value);
}
function renderGrid(q) {
  const items = search(q);
  $("#grid").innerHTML = items.length ? items.map((p) => {
    const [bg, fg] = AV[p.id % AV.length];
    const st = p.qty <= 0 ? `<span class="tag out">Tugagan</span>` : `<span class="tag ${p.qty <= 3 ? "low" : ""}">${fmt(p.qty)} ${esc(p.unit || "dn")}</span>`;
    const pin = pinned().includes(p.id);
    return `<div role="button" tabindex="0" class="prod ${p.price == null ? "noprice" : ""} ${p.qty <= 0 ? "zero" : ""}" data-id="${p.id}">
      ${thumbHtml(p, bg, fg)}
      ${canPin() ? `<button type="button" class="pin ${pin ? "on" : ""}" data-pin="${p.id}" title="${pin ? "Tepadan olib tashlash" : "Tepaga mixlash"}">${PIN_SVG}</button>` : ""}
      <div class="pb"><div class="nm">${esc(p.name)}</div>
      <div class="pr"><b>${p.price == null ? "narx yo'q" : fmt(p.price)}</b>${st}</div>
      ${p.shelf ? `<div class="sh">Javon ${esc(p.shelf)}</div>` : ""}${window.KP?.elseChip?.(p) || ""}</div>
    </div>`; }).join("") : `<div class="empty"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><p>Hech narsa topilmadi</p>${q.trim() && S.hideOut && S.outHidden ? `<small>${S.outHidden} ta mos tovar tugagan — <button type="button" class="btn link small" data-showout>ularni ko'rsatish</button></small>` : ""}</div>`;
}
$("#grid").addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("prod")) { e.preventDefault(); e.target.click(); } });
$("#grid").addEventListener("click", (e) => {
  const pn = e.target.closest("[data-pin]"); if (pn) { e.stopPropagation(); return togglePin(Number(pn.dataset.pin)); }
  const el = e.target.closest("[data-else]"); if (el) { e.stopPropagation(); return window.KP?.openElsewhere?.(Number(el.dataset.else)); }
  if (e.target.closest("[data-showout]")) return toggleHideOut();
  const b = e.target.closest(".prod"); if (!b) return;
  addToCart(Number(b.dataset.id));
});

function renderQuick() {
  const list = pinned().map((id) => S.products.get(id)).filter(Boolean);
  const box = $("#quick"); box.hidden = !list.length;
  box.innerHTML = list.length ? `<div class="quick-h"><svg viewBox="0 0 24 24"><path d="M9 4h6l-1 6 4 3v2h-5v6l-1 1-1-1v-6H6v-2l4-3z"/></svg>Mixlangan</div><div class="quick-r">${list.map((p) => {
    const [bg, fg] = AV[p.id % AV.length];
    return `<button type="button" data-id="${p.id}" class="qk ${p.qty <= 0 ? "zero" : ""}" title="${esc(p.name)}">${thumbHtml(p, bg, fg, "qth")}<span class="qn">${esc(p.name)}</span><b>${p.price != null ? fmt(p.price) : "—"}</b></button>`; }).join("")}</div>` : "";
}
$("#quick").addEventListener("click", (e) => { const b = e.target.closest("button[data-id]"); if (b) addToCart(Number(b.dataset.id)); });

// qidiruv / skaner
const qEl = $("#q");
qEl.addEventListener("input", () => renderGrid(qEl.value));
// × — qidiruvni tozalash (bo'sh bo'lsa ko'rinmaydi, CSS)
const qClear = () => { qEl.value = ""; renderGrid(""); qEl.focus(); };
$("#q-x").addEventListener("pointerdown", (e) => e.preventDefault());
$("#q-x").addEventListener("click", qClear);
qEl.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && qEl.value) { e.preventDefault(); return qClear(); }
  if (e.key !== "Enter") return;
  const v = qEl.value.trim(); if (!v) return;
  if (/^ZS\d{5}$/i.test(v)) { qEl.value = ""; renderGrid(""); return window.KP?.takeCart?.(v); }
  const pid = S.byBarcode.get(v);
  if (pid) { addToCart(pid); qEl.value = ""; renderGrid(""); return; }
  const r = search(v);
  if (r.length === 1) { addToCart(r[0].id); qEl.value = ""; renderGrid(""); }
  else if (!r.length) toast("Topilmadi: " + v, true);
});

// ---------------- cheklar (yorliqlar) ----------------
const tabsKey = () => `kp_tabs_${S.me.user_id}${TRAINING ? "_train" : ""}`;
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
  const itemD = t.items.reduce((a, it) => a + lineDisc(it), 0);
  const rest = sub - itemD;
  const chekD = t.dval ? Math.min(rest, t.dkind === "pct" ? Math.round(rest * t.dval / 100) : Number(t.dval)) : Math.min(t.discount || 0, rest);
  const disc = Math.min(itemD + chekD, sub);
  const base = sub - disc;
  const promo = !t.promo ? 0 : t.promo.kind === "percent" ? Math.round(base * Math.min(t.promo.value, 100) / 100) : Math.min(t.promo.value, base);
  return { sub, disc, itemD, chekD: Math.min(chekD, sub - itemD), promo, total: base - promo, avans: t.reservation ? Math.min(t.reservation.prepaid, base - promo) : 0 };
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
async function removeTab(i) {
  const t = S.tabs[i]; if (!t) return;
  if (t.items.length && !(await uiConfirm("", { title: `${i + 1}-chekni yopish`, html: `Bu chekda <b>${t.items.length}</b> xil tovar bor (${fmt(tabTotals(t).total)} so'm). Chek o'chiriladi.`, ok: "Chekni yopish", danger: true }))) return;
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

// Qoldiqdan ortiq sotishga yo'l qo'ymaslik: kassir uchun qat'iy chek, mudir/rahbar tasdiq bilan sota oladi
async function allowQty(t, pid, want) {
  const p = S.products.get(pid); if (!p || t.reservation) return want;
  const have = Math.max(0, Number(p.qty) || 0);
  if (want <= have) return want;
  const it = t.items.find((x) => x.product_id === pid);
  if (it?.over && want <= it.over) return want;
  const hint = window.KP?.elseHint?.(pid) || "";
  if (can("rahbar", "mudir")) {
    const ok = await uiConfirm("", { title: "Qoldiq yetarli emas", ok: `Baribir ${fmt(want)} ta sotish`, danger: true,
      html: `<b>${esc(p.name)}</b><br>Bazada qoldiq: <b>${fmt(have)}</b> ta, siz <b>${fmt(want)}</b> ta sotmoqchisiz.<br><span class="muted small">Davom etsangiz, ombor hisobi minusga ketadi va bu jurnalga yoziladi. Avval tovar sonini tekshiring.</span>${hint ? `<br><span class="small">${esc(hint)}</span>` : ""}` });
    if (ok) { if (it) it.over = want; return want; }
  } else {
    toast(have ? `"${p.name}": qoldiqda faqat ${fmt(have)} ta bor` : `"${p.name}" tugagan — qoldiq 0. ${hint}`, true);
  }
  return have;
}
async function addToCart(pid, qty = 1) {
  const p = S.products.get(pid);
  if (!p) return;
  if (p.price == null) return toast(`"${p.name}" uchun do'kon narxi qo'yilmagan`, true);
  const t = cur();
  let it = t.items.find((x) => x.product_id === pid);
  const want = (it?.qty || 0) + qty;
  const ok = await allowQty(t, pid, want);
  if (ok <= (it?.qty || 0)) return;
  it = t.items.find((x) => x.product_id === pid);
  if (it) it.qty = ok; else { t.items.unshift({ product_id: pid, qty: ok }); if (ok > Math.max(0, p.qty)) t.items[0].over = ok; }
  saveTabs(); renderCart(); renderTabs();
}

function renderCart() {
  const t = cur();
  $("#cart").innerHTML = t.items.map((it, i) => {
    const p = S.products.get(it.product_id) || { name: "?", price: 0 };
    return `<div class="ci" data-i="${i}">
      <div class="nm">${esc(p.name)}<small>${fmt(p.price)} × ${it.qty}${p.qty < it.qty ? ` · <span style="color:#B91C1C">qoldiq ${fmt(p.qty)}</span>` : ""}</small></div>
      <div class="qty"><button data-d="-1" aria-label="Kamaytirish">−</button><input value="${it.qty}" inputmode="numeric" aria-label="Soni"><button data-d="1" aria-label="Ko'paytirish">+</button></div>
      <div class="sum">${lineDisc(it) ? `<s>${fmt(p.price * it.qty)}</s>${fmt(p.price * it.qty - lineDisc(it))}` : fmt(p.price * it.qty)}
        <button class="disc-b ${lineDisc(it) ? "on" : ""}" data-disc title="Shu tovarga chegirma">${lineDisc(it) ? (it.dkind === "pct" ? "−" + it.dval + "%" : "−" + fmt(lineDisc(it))) : "%"}</button></div>
      <button class="del" data-del aria-label="O'chirish">×</button></div>`;
  }).join("") || `<div class="empty"><svg viewBox="0 0 24 24"><path d="M3 5v14M7 5v14M11 5v14M14 5v14M18 5v14M21 5v14"/></svg><p>Chek bo'sh</p></div>`;
  const tt = tabTotals(t);
  $("#t-sub").textContent = fmt(tt.sub);
  $("#t-disc").textContent = tt.disc ? "−" + fmt(tt.disc) : "0";
  // chegirma qayerdan kelganini alohida ko'rsatamiz: tovarlarga va butun chekka
  const both = tt.itemD > 0 && tt.chekD > 0;
  $("#t-disc-row").hidden = tt.disc > 0 && !both;
  $("#t-disc-row").classList.toggle("d-sum", both);
  $("#t-disc-row").firstElementChild.textContent = both ? "Jami chegirma" : "Chegirma";
  $("#t-idisc-row").hidden = !tt.itemD; $("#t-idisc").textContent = "−" + fmt(tt.itemD);
  $("#t-cdisc-row").hidden = !tt.chekD; $("#t-cdisc").textContent = "−" + fmt(tt.chekD);
  $("#t-cdisc-l").firstChild.textContent = t.dkind === "pct" ? `Chekka chegirma ${t.dval}% ` : "Chekka chegirma ";
  $("#t-total").textContent = fmt(tt.total) + " so'm";
  $("#pay-sum").textContent = tt.total ? fmt(tt.total) + " so'm" : "";
  const r = S.shift?.usd_rate;
  $("#t-usd").textContent = r && tt.total ? `≈ $${(tt.total / r).toFixed(2)}` : "";
  $("#seller").value = t.seller_id || "";
  $("#cust-phone").value = t.customer?.phone || "";
  $("#cust-box").innerHTML = t.customer ? `<div class="cust"><span>${esc(t.customer.full_name)}${t.customer.level ? ` <span class="badge">${esc(t.customer.level)}</span>` : ""} · ${fmt(t.customer.points)} ball${Number(t.customer.debt) ? " · qarz " + fmt(t.customer.debt) : ""}</span><button class="btn link" id="cust-x">×</button></div>` : "";
  $("#t-promo-row").hidden = !t.promo; $("#t-promo-l").textContent = t.promo ? "Promo " + t.promo.code : "";
  $("#t-promo").textContent = tt.promo ? "−" + fmt(tt.promo) : "0";
  $("#t-avans-row").hidden = !t.reservation; $("#t-avans-l").textContent = t.reservation ? `Bron #${t.reservation.id} avansi` : "";
  $("#t-avans").textContent = tt.avans ? "−" + fmt(tt.avans) : "0";
  $("#btn-pay").disabled = !t.items.length;
  $("#btn-debt").textContent = t.customer && Number(t.customer.debt) > 0 ? `Qarzni to'lash (${fmt(t.customer.debt)})` : "Mijoz qarzini to'lash";
}
$("#cart").addEventListener("click", (e) => {
  const row = e.target.closest(".ci"); if (!row) return;
  const t = cur(); const it = t.items[Number(row.dataset.i)];
  if (e.target.closest("[data-disc]")) return openDiscount(Number(row.dataset.i));
  if (e.target.closest("[data-del]")) t.items.splice(Number(row.dataset.i), 1);
  else if (e.target.dataset.d) {
    const d = Number(e.target.dataset.d);
    if (d > 0) { allowQty(t, it.product_id, it.qty + d).then((n) => { it.qty = Math.max(n, 1); saveTabs(); renderCart(); renderTabs(); }); return; }
    it.qty += d; if (it.qty <= 0) t.items.splice(Number(row.dataset.i), 1);
  }
  else return;
  saveTabs(); renderCart(); renderTabs();
});
$("#cart").addEventListener("change", (e) => {
  const row = e.target.closest(".ci"); if (!row || e.target.tagName !== "INPUT") return;
  const n = Number(e.target.value);
  const t = cur(); const it = t.items[Number(row.dataset.i)];
  if (!(n > 0)) { t.items.splice(Number(row.dataset.i), 1); saveTabs(); renderCart(); renderTabs(); return; }
  allowQty(t, it.product_id, n).then((m) => { if (m > 0) it.qty = m; else t.items.splice(t.items.indexOf(it), 1); saveTabs(); renderCart(); renderTabs(); });
});
$("#btn-clear").onclick = async () => {
  const t = cur(); if (!t.items.length) return toast("Chek allaqachon bo'sh");
  const tt = tabTotals(t);
  const ok = await modal({ title: "Chekni tozalash", ok: "Tozalash", danger: true,
    body: `<div class="mdl-warn"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>
      <div><b>${t.items.length} xil tovar, ${t.items.reduce((a, i) => a + i.qty, 0)} dona · ${fmt(tt.total)} so'm</b>
      <p class="muted small">Chekdagi barcha tovarlar, chegirma va promo-kod olib tashlanadi. Mijoz va maslahatchi qoladi.</p></div></div>
      <ul class="mdl-items">${t.items.slice(0, 6).map((i) => `<li><span>${esc(S.products.get(i.product_id)?.name || "?")}</span><b>× ${i.qty}</b></li>`).join("")}${t.items.length > 6 ? `<li class="muted">… yana ${t.items.length - 6} ta</li>` : ""}</ul>` });
  if (!ok) return;
  t.items = []; t.discount = 0; t.dkind = t.dval = null; t.promo = null; saveTabs(); renderCart(); renderTabs(); toast("Chek tozalandi");
};
function closeTab() {
  S.tabs.splice(S.active, 1);
  if (!S.tabs.length) S.tabs.push(newTab());
  S.active = Math.min(S.active, S.tabs.length - 1);
  saveTabs(); renderTabs(); renderCart();
}
const lineSum = (it) => (S.products.get(it.product_id)?.price || 0) * it.qty;
const lineDisc = (it) => { if (!it.dval) return 0; const s = lineSum(it); return Math.min(s, it.dkind === "pct" ? Math.round(s * it.dval / 100) : Number(it.dval)); };
$("#btn-discount").onclick = () => openDiscount();
$("#t-cdisc-x").onclick = () => { const t = cur(); t.dkind = t.dval = null; t.discount = 0; saveTabs(); renderCart(); renderTabs(); toast("Chek chegirmasi olib tashlandi"); };
$("#t-idisc-x").onclick = () => { const t = cur(); t.items.forEach((it) => { it.dkind = it.dval = null; }); saveTabs(); renderCart(); renderTabs(); toast("Tovarlardagi chegirma olib tashlandi"); };
async function openDiscount(itemIdx = null) {
  const t = cur(); if (!t.items.length) return toast("Avval tovar qo'shing", true);
  const lim = Number((S.settings.discount_limit || {})[S.me.role] ?? 0);
  const ok = await modal({ title: "Chegirma", ok: "Qo'llash", wide: true,
    body: `<div class="seg wide-seg" id="dc-scope"><button type="button" data-v="chek" class="${itemIdx == null ? "on" : ""}">Butun chekka</button><button type="button" data-v="item" class="${itemIdx != null ? "on" : ""}">Bitta tovarga</button></div>
      <div id="dc-items" class="dc-items" ${itemIdx == null ? "hidden" : ""}>${t.items.map((it, i) => { const p = S.products.get(it.product_id) || {};
        return `<label class="dc-it"><input type="radio" name="item" value="${i}" ${i === (itemIdx ?? 0) ? "checked" : ""}><span class="nm">${esc(p.name || "?")}</span><span class="muted">${it.qty} × ${fmt(p.price)}</span><b>${fmt(lineSum(it))}</b>${lineDisc(it) ? `<span class="tag low">−${fmt(lineDisc(it))}</span>` : ""}</label>`; }).join("")}</div>
      <div class="dc-row"><div class="seg" id="dc-kind"><button type="button" data-v="pct" class="on">Foiz, %</button><button type="button" data-v="sum">Summa, so'm</button></div>
        <input name="val" type="number" min="0" step="any" inputmode="decimal" placeholder="0" class="dc-val" autofocus></div>
      <div class="dc-chips" id="dc-chips">${[5, 10, 15, 20, 30, 50].filter((x) => x <= lim).map((x) => `<button type="button" class="chip" data-p="${x}">${x}%</button>`).join("")}</div>
      <div class="dc-sum"><div><span>Chegirmagacha</span><b id="dc-base">0</b></div><div><span>Chegirma</span><b id="dc-d" class="red">0</b></div><div><span>Yangi jami</span><b id="dc-new">0</b></div></div>
      ${(() => { const tt = tabTotals(t); return tt.disc ? `<div class="dc-now">Hozir berilgan: ${tt.itemD ? `tovarlarga <b>−${fmt(tt.itemD)}</b>` : ""}${tt.itemD && tt.chekD ? " · " : ""}${tt.chekD ? `butun chekka <b>−${fmt(tt.chekD)}</b>` : ""}. Yangi qiymat tanlangan joydagini almashtiradi, qo'shilmaydi.</div>` : ""; })()}
      <p class="muted small">Sizning chegirma limitingiz: <b>${lim}%</b> (butun chek summasidan).</p>
      <button type="button" class="btn link" id="dc-rm">Barcha chegirmalarni olib tashlash</button>`,
    onOpen: (f, finish) => {
      const st = { scope: itemIdx == null ? "chek" : "item", kind: "pct" };
      const load = () => { const src = st.scope === "chek" ? t : t.items[Number(f.item?.value ?? 0)] || {};
        st.kind = src.dkind || "pct"; f.val.value = src.dval || ""; $$("#dc-kind button").forEach((b) => b.classList.toggle("on", b.dataset.v === st.kind)); };
      const calc = () => {
        const v = Number(f.val.value) || 0; const tt = tabTotals(t);
        let base, d;
        if (st.scope === "chek") { base = tt.sub - t.items.reduce((a, it) => a + lineDisc(it), 0); d = Math.min(base, st.kind === "pct" ? Math.round(base * v / 100) : v); }
        else { const it = t.items[Number(f.item.value)]; base = lineSum(it); d = Math.min(base, st.kind === "pct" ? Math.round(base * v / 100) : v); }
        $("#dc-base").textContent = fmt(base); $("#dc-d").textContent = d ? "−" + fmt(d) : "0"; $("#dc-new").textContent = fmt(base - d);
        st.d = d; st.v = v; return d;
      };
      $("#dc-scope").onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; st.scope = b.dataset.v;
        $$("#dc-scope button").forEach((x) => x.classList.toggle("on", x === b)); $("#dc-items").hidden = st.scope !== "item"; load(); calc(); };
      $("#dc-kind").onclick = (e) => { const b = e.target.closest("[data-v]"); if (!b) return; st.kind = b.dataset.v;
        $$("#dc-kind button").forEach((x) => x.classList.toggle("on", x === b)); $("#dc-chips").hidden = st.kind !== "pct"; calc(); f.val.focus(); };
      $("#dc-chips").onclick = (e) => { const b = e.target.closest("[data-p]"); if (!b) return; st.kind = "pct"; f.val.value = b.dataset.p;
        $$("#dc-kind button").forEach((x) => x.classList.toggle("on", x.dataset.v === "pct")); calc(); };
      $("#dc-items").onchange = () => { load(); calc(); };
      f.val.oninput = calc;
      $("#dc-rm").onclick = () => { t.dkind = t.dval = null; t.discount = 0; t.items.forEach((it) => { it.dkind = it.dval = null; }); finish("rm"); };
      f._st = st; load(); calc();
    },
    onOk: (f) => {
      const st = f._st; const v = Number(f.val.value) || 0;
      if (v < 0 || (st.kind === "pct" && v > 100)) throw new Error("Qiymat noto'g'ri");
      const target = st.scope === "chek" ? t : t.items[Number(f.item.value)];
      const old = { k: target.dkind, v: target.dval };
      target.dkind = v ? st.kind : null; target.dval = v || null;
      const tt = tabTotals(t);
      if (tt.disc > Math.round(tt.sub * lim / 100) + 1) { target.dkind = old.k; target.dval = old.v; throw new Error(`Jami chegirma ${Math.round(tt.disc * 100 / tt.sub)}% bo'ladi — limitingiz ${lim}%`); }
      return "ok";
    } });
  if (!ok) return;
  saveTabs(); renderCart(); renderTabs();
  if (ok === "rm") toast("Chegirmalar olib tashlandi");
}
function renderSellers() {
  $("#seller").innerHTML = `<option value="">Maslahatchi —</option>` + S.staff.filter((s) => ["sotuvchi", "kassir", "mudir"].includes(s.role))
    .map((s) => `<option value="${s.user_id}">${esc(s.full_name)}</option>`).join("");
}
$("#seller").onchange = (e) => { cur().seller_id = e.target.value; saveTabs(); };

// mijoz
$("#cust-find").onclick = findCustomer;
$("#cust-phone").addEventListener("keydown", (e) => { if (e.key === "Enter") findCustomer(); });
$("#cust-box").addEventListener("click", (e) => { if (e.target.id === "cust-x") { cur().customer = null; saveTabs(); renderCart(); renderTabs(); } });
async function findCustomer() {
  const q = $("#cust-phone").value.trim();
  const ph = normPhone(q);
  if (/^\+998\d{9}$/.test(ph) && q.replace(/\D/g, "").length >= 9) {
    const { data } = await sb.from("customers").select("id,full_name,phone,points,debt,level").eq("phone", ph).maybeSingle();
    if (data) return setCustomer(data);
  }
  const c = await pickCustomer(q);
  if (c) setCustomer(c);
}
function setCustomer(c) {
  cur().customer = { id: c.id, full_name: c.full_name, phone: c.phone, points: c.points, debt: c.debt, level: c.level };
  saveTabs(); renderCart(); renderTabs(); qEl.focus();
}

// ---------------- to'lov ----------------
const dlg = $("#pay-dlg"), pf = $("#pay-form");
$("#btn-pay").onclick = openPay;
function openPay() {
  const t = cur(); if (!t.items.length) return;
  const tt = tabTotals(t);
  renderPayTypes(); pf.reset(); $("#pay-err").textContent = ""; GIFTS = []; renderGifts();
  $("#pay-total").textContent = fmt(tt.total);
  const r = S.shift?.usd_rate;
  $("#pay-total-usd").textContent = r ? `≈ $${(tt.total / r).toFixed(2)} · kurs ${fmt(r)}` : "Dollar kursi qo'yilmagan";
  pf.usd.disabled = !r;
  pf.ball.disabled = !t.customer?.points;
  const nasiyaOk = can("rahbar", "mudir") || (can("kassir") && S.settings.nasiya_kassir !== false && S.settings.nasiya_kassir !== "false");
  $("#nasiya-wrap").hidden = !(nasiyaOk && t.customer);
  $("#nasiya-hint").hidden = !(nasiyaOk && !t.customer);
  payQuick(tt.total - tt.avans);
  calcPay(); dlg.showModal(); pf.naqd.focus();
}
function payQuick(sum) {
  const quick = sum > 0 ? [sum, Math.ceil(sum / 10000) * 10000, Math.ceil(sum / 50000) * 50000, Math.ceil(sum / 100000) * 100000] : [];
  $("#pay-quick").innerHTML = [...new Set(quick)].map((v) => `<button type="button" class="btn" data-v="${v}">Naqd ${fmt(v)}</button>`).join("");
}
$("#pay-quick").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  pf.naqd.value = b.dataset.v;
  calcPay();
});
// sovg'a sertifikati bilan to'lash (bir nechta kod bo'lishi mumkin)
let GIFTS = [];
function renderGifts() {
  $("#pay-gift-list").innerHTML = GIFTS.map((g, i) => `<span class="gift-chip">🎁 ${esc(g.code)} · <b>${fmt(g.amount)}</b>
    <small>(qoldiq ${fmt(g.balance - g.amount)})</small><button type="button" data-gx="${i}" aria-label="Olib tashlash">✕</button></span>`).join("");
}
$("#pay-gift-list").addEventListener("click", (e) => { const b = e.target.closest("[data-gx]"); if (!b) return; GIFTS.splice(Number(b.dataset.gx), 1); renderGifts(); payQuick(calcPay().rem); });
$("#pay-gift-add").onclick = async () => {
  if (TRAINING) return toast("O'quv rejimida sertifikat ishlatilmaydi", true);
  const rem = calcPay().rem; if (rem <= 0) return toast("To'lanadigan summa qolmadi", true);
  const g = await modal({ title: "Sovg'a sertifikati", ok: "Qo'llash",
    body: `<label>Sertifikat kodi (skanerlang yoki yozing)<span class="row gap"><input name="v" class="grow pc-code" placeholder="SG…" autocomplete="off" autocapitalize="characters" autofocus>
      <button type="button" class="btn" id="gc-cam">Kamera</button></span></label><div id="gc-res"></div>`,
    onOpen: (f) => { $("#gc-cam").onclick = () => window.KP?.openScanner?.((c) => { f.v.value = c; f.requestSubmit(); return true; }); },
    onOk: async (f) => {
      const code = f.v.value.trim().toUpperCase(); if (!code) throw new Error("Kodni kiriting");
      if (GIFTS.some((x) => x.code === code)) throw new Error("Bu sertifikat allaqachon qo'shilgan");
      const { data, error } = await sb.rpc("gift_check", { p_code: code }); if (error) throw error;
      return data;
    } });
  if (!g) return;
  const amount = Math.min(Number(g.balance), calcPay().rem);
  GIFTS.push({ code: g.code, balance: Number(g.balance), amount });
  renderGifts(); payQuick(calcPay().rem);
  toast(`Sertifikat: ${fmt(amount)} so'm yechiladi` + (g.balance > amount ? `, ${fmt(g.balance - amount)} so'm qoladi` : ""));
};
const activeTypes = () => S.payTypes.filter((t) => t.active);
const typeName = (code) => ({ naqd: "Naqd", usd: "Dollar", ball: "Ball", nasiya: "Qarzga", qarz: "Qarzdan", sertifikat: "Sertifikat", avans: "Avans" })[code]
  || S.payTypes.find((t) => t.code === code)?.name || code;
function renderPayTypes() {
  $("#pay-types").innerHTML = activeTypes().map((t) => `<label>${esc(t.name)} (so'm)
    <span class="row"><input name="pt_${t.code}" data-pt="${t.code}" type="number" min="0" class="grow">
    <button type="button" class="btn fill" data-fill="pt_${t.code}" title="Qolgan summani shu turga yozish">= qolgani</button></span></label>`).join("")
    || `<p class="muted small">Karta/Click turlari qo'shilmagan (Sozlama → To'lov turlari)</p>`;
}
$("#nasiya-wrap").addEventListener("click", (e) => {
  if (!e.target.closest("[data-fill]")) return;
  pf.nasiya.value = ""; pf.naqd.value = ""; pf.usd.value = "";
  pf.nasiya.value = Math.max(0, calcPay().rem); calcPay();
});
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
  const avans = tabTotals(t).avans;
  const giftSum = GIFTS.reduce((a, g) => a + g.amount, 0);
  const rem = total - avans - giftSum - typedSum - ball - nasiya;
  const usdVal = Math.round(usdGiven * rate);
  const usdAmt = Math.max(0, Math.min(usdVal, rem));
  const naqdAmt = Math.max(0, rem - usdAmt);
  const left = rem - usdVal - naqdGiven;
  const pays = [];
  if (avans) pays.push({ method: "avans", amount_uzs: avans });
  GIFTS.forEach((g) => pays.push({ method: "sertifikat", amount_uzs: g.amount, code: g.code }));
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
    discount: tabTotals(t).disc, points_used: c.ball, promo_code: t.promo?.code ?? null, reservation_id: t.reservation?.id ?? null,
    items: t.items.map((i) => ({ product_id: i.product_id, qty: i.qty, ...(i.over ? { over: true } : {}) })), payments: c.pays,
  };
  $("#pay-ok").disabled = true;
  const tt0 = tabTotals(t);
  const snapshot = { ...t, discount: tt0.disc, promo_disc: tt0.promo, items: t.items.map((i) => ({ ...i, disc: lineDisc(i), name: S.products.get(i.product_id)?.name, price: S.products.get(i.product_id)?.price, warranty: S.products.get(i.product_id)?.warranty_months })) };
  try {
    const { data, error } = await sb.rpc("sell", { p: payload });
    if (error) throw error;
    finishSale(snapshot, c, data?.id, data?.points_added, data?.rate_token);
  } catch (err) {
    if (isNetErr(err) && (payload.promo_code || payload.reservation_id || GIFTS.length)) {
      $("#pay-err").textContent = "Internet yo'q: promo-kod, bron va sertifikat bilan sotish uchun internet kerak"; $("#pay-ok").disabled = false;
    } else if (isNetErr(err)) {
      enqueue({ ...payload, offline: true }); finishSale(snapshot, c, null, 0);
      toast("Internet yo'q — chek navbatga qo'yildi, keyin avtomatik yuboriladi");
    } else {
      $("#pay-err").textContent = errText(err); $("#pay-ok").disabled = false;
    }
  }
});

function finishSale(t, c, id, pts, token) {
  dlg.close();
  if (!TRAINING) for (const it of t.items) { const p = S.products.get(it.product_id); if (p) p.qty -= it.qty; }
  closeTab(); renderGrid(qEl.value); qEl.focus();
  toast((TRAINING ? "O'quv: " : "") + (c.change ? `Sotildi. Qaytim: ${fmt(c.change)} so'm` : "Sotildi") + (TRAINING ? " (bazaga yozilmadi)" : ""));
  askPrint(c.change, id).then((yes) => { if (yes) printReceipt(t, c, id, pts, { token }); qEl.focus(); });
}
// Yagona savol: «Chek chiqsinmi?». Ha — darrov chop etiladi, Yo'q — kassaga qaytadi (sotuv allaqachon yozilgan)
function askPrint(change, id, what = "Sotildi") {
  const t0 = Date.now();
  return modal({ title: "Chek chiqsinmi?", ok: "Ha", cancel: "Yo'q",
    body: `<div class="ask-print"><div class="muted">${what}${id ? " · chek #" + id : ""}</div>${change ? `<div class="ask-ch">Qaytim: <b>${fmt(change)}</b> so'm</div>` : ""}</div>`,
    onOpen: () => setTimeout(() => $("#mdl-ok").focus(), 40),
    onOk: () => Date.now() - t0 > 350, // to'lovdagi Enter bosilib qolsa savol o'z-o'zidan tasdiqlanmasin
  }).then((v) => !!v);
}

// offline navbat
const QK = "kp_queue";
const queue = () => JSON.parse(localStorage.getItem(QK) || "[]");
function enqueue(p) { if (TRAINING) return; const q = queue(); q.push(p); localStorage.setItem(QK, JSON.stringify(q)); renderPills(); }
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
// Chop etish: chek alohida yashirin iframe'da chiqariladi (sahifa tuzilishi va dialoglar xalaqit bermaydi)
const NATIVE_PRINT = window.print;
function printArea() {
  if (window.print !== NATIVE_PRINT) return window.print(); // testlar uchun
  const area = $("#print-area");
  let fr = document.getElementById("print-frame");
  if (fr) fr.remove();
  fr = document.createElement("iframe"); fr.id = "print-frame"; fr.setAttribute("aria-hidden", "true");
  fr.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(fr);
  const css = document.querySelector('link[href*="style.css"]')?.href || new URL("style.css", location.href).href;
  const T = S.settings?.receipt_template || {}; const lbl = area.classList.contains("lbl-mode") || area.classList.contains("doc-mode");
  const fs = { s: 11.5, m: 13, l: 14.5 }[T.font || "m"];
  const wcss = lbl ? "" : Number(T.width) === 58
    ? `@media print{@page{size:58mm auto;margin:0}#print-area{width:50mm!important;padding:1.5mm 2mm!important;font-size:${fs - 1}px!important}}`
    : `@media print{@page{size:80mm auto;margin:0}#print-area{width:72mm!important;padding:2mm 6.5mm 2mm 1.5mm!important;font-size:${fs}px!important}}`;
  const d = fr.contentDocument;
  d.open();
  d.write(`<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${css}">
    <style>html,body{background:#fff!important;height:auto!important;overflow:visible!important}${wcss}</style></head>
    <body><div id="print-area" class="${area.className}">${area.innerHTML}</div></body></html>`);
  d.close();
  let done = false;
  const go = () => { if (done) return; done = true; try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { NATIVE_PRINT.call(window); }
    // fokus iframe'da qolib ketmasin: keyingi skaner to'g'ri qidiruvga tushsin
    if (document.activeElement === fr) { fr.blur(); window.focus(); if (!$("#p-kassa").hidden && !document.querySelector("dialog[open]")) qEl.focus(); } };
  fr.onload = () => setTimeout(go, 150);
  setTimeout(go, 1500);
}
function printReceipt(t, c, id, pts, opt = {}) {
  if (window.KP?.printReceipt) return window.KP.printReceipt(t, c, id, pts, opt);
  const tt = { sub: t.items.reduce((s, i) => s + i.price * i.qty, 0), disc: t.discount || 0 };
  const total = tt.sub - Math.min(tt.disc, tt.sub);
  $("#print-area").innerHTML = `
    <div class="r-c r-big">KIDDY TOYS</div>
    <div class="r-c">${esc(S.filial.name)}${S.filial.phone ? " · " + esc(S.filial.phone) : ""}</div>
    ${opt.copy ? `<div class="r-c r-big">NUSXA</div>` : ""}
    <div class="r-c">Chek ${id ? "#" + id : "(offlayn)"} · ${new Date(opt.date || Date.now()).toLocaleString("ru-RU")}</div>
    <div class="r-c">Kassir: ${esc(opt.cashier || S.me.full_name)}</div>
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
  setTimeout(printArea, 50);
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
      <div class="kirim-f">${!ready ? `<p class="hint">iBox'da bu hujjat hali yakunlanmagan. Optomda hujjatni yakunlang ("Завершить") — 5–10 daqiqada bu tugma o'zi ochiladi.</p>` : missing ? `<p class="hint">Hujjatdagi ba'zi tovarlar kassa bazasida yo'q — iBox sinxroni ularni olib kelishini kuting.</p>` : `<span></span>`}
        <button class="btn primary" data-accept="${d.ibox_id}" ${ready && !missing ? "" : "disabled"}>Sanab tekshirdim — qabul qilish</button></div>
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
  const box = $("#smena-sum"); fillIncMethods();
  if (!S.shift) return (box.innerHTML = `<p class="muted">Ochiq smena yo'q</p>`);
  const { data: s, error } = await sb.rpc("shift_summary", { p_shift: S.shift.id });
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const kv = (k, v) => `<div><span class="muted">${k}</span><b>${v}</b></div>`;
  box.innerHTML = `<h2>Smena #${S.shift.id} · Kassa ${S.shift.register_no} · ${new Date(S.shift.opened_at).toLocaleString("ru-RU")} dan</h2>
    <div class="kv">${kv("Cheklar", s.receipts)}${kv("Savdo", fmt(s.total))}${kv("Naqd", fmt(s.naqd))}
    ${(s.by_type || []).map((x) => kv(esc(x.name), fmt(x.sum))).join("")}${kv("Dollar", "$" + fmt(s.usd_given) + " (" + fmt(s.usd_uzs) + ")")}${kv("Ball", fmt(s.ball))}${kv("Qarzga sotildi", fmt(s.nasiya))}
    ${kv("Qarz to'landi", fmt(s.debt_paid || 0))}${kv("Qaytarildi", (s.returns_count || 0) + " ta · −" + fmt(s.returns || 0))}
    ${kv("Kassaga kirim", "+" + fmt(s.incomes || 0))}${kv("Xarajatlar", "−" + fmt(s.expenses))}${kv("Inkassatsiya", "−" + fmt(s.cash_out_uzs) + " / $" + fmt(s.cash_out_usd))}
    ${kv("Kutilgan naqd so'm", fmt(s.expected_uzs))}${kv("Kutilgan dollar", "$" + fmt(s.expected_usd))}</div>`;
}
function fillIncMethods() { $("#inc-form").method.innerHTML = moneyMethods().map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join(""); }
$("#inc-form").addEventListener("change", (e) => {
  if (e.target.name !== "category") return; const q = e.target.value === "qarz";
  const g = e.target.value === "sertifikat";
  $("#inc-form .inc-money").hidden = q || g; $("#inc-btn").textContent = q ? "Mijozni tanlash va qarzni olish" : g ? "Sertifikat sotish oynasini ochish" : "Kirimni saqlash";
});
$("#inc-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target; if (!needShift()) return;
  if (f.category.value === "qarz") return $("#btn-debt").click();
  if (f.category.value === "sertifikat") return $("#btn-gift").click();
  const amount = Number(f.amount.value); if (!(amount > 0)) return toast("Summani kiriting", true);
  const ok = await uiConfirm("", { title: "Kassaga kirim", html: `<b>${fmt(amount)} so'm</b> · ${esc(typeName(f.method.value))}<br>${esc(f.category.value)}${f.note.value ? " — " + esc(f.note.value) : ""}`, ok: "Saqlash" });
  if (!ok) return;
  const { error } = await sb.rpc("add_income", { p_shift: S.shift.id, p_category: f.category.value, p_method: f.method.value, p_amount: amount, p_note: f.note.value || null });
  if (error) return toast(errText(error), true);
  f.reset(); fillIncMethods(); toast("Kirim yozildi"); loadSmena();
});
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
  if (TRAINING) { await uiAlert("O'quv rejimi", "<p class='mdl-text'>O'quv smenasi yopildi. Endi haqiqiy kassaga qaytasiz.</p>"); sessionStorage.removeItem("kp_train"); return location.reload(); }
  if (S.tabs.some((t) => t.items.length) && !(await uiConfirm("Ochiq cheklarda tovarlar bor. Baribir smenani yopasizmi?", { title: "Smenani yopish", ok: "Smenani yopish", danger: true }))) return;
  const { data, error } = await sb.rpc("close_shift", { p_shift: S.shift.id, p_counted_uzs: Number(f.uzs.value), p_counted_usd: Number(f.usd.value), p_note: f.note.value });
  if (error) return toast(errText(error), true);
  await uiAlert("Smena yopildi", `<div class="dc-sum"><div><span>So'm farqi</span><b class="${data.diff_uzs ? "red" : ""}">${fmt(data.diff_uzs)}</b></div><div><span>Dollar farqi</span><b class="${data.diff_usd ? "red" : ""}">$${fmt(data.diff_usd)}</b></div></div>`);
  localStorage.removeItem(tabsKey()); await saveBoot(null); location.reload();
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
      <td><div class="acts">
        ${u.login ? `<button class="btn" data-pw>Parol</button><button class="btn" data-pin>PIN</button>` : ""}
        <button class="btn ${u.active ? "" : "primary"}" data-act-toggle="${u.active ? 0 : 1}">${u.active ? "O'chirish" : "Yoqish"}</button></div></td></tr>`).join("")}</table>`;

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
      const pw = await uiPrompt("Yangi parol (kamida 6 belgi)", { title: "Parolni o'zgartirish", type: "password", check: (x) => { if (x.length < 6) throw new Error("Kamida 6 belgi"); } }); if (!pw) return;
      await usersApi({ action: "password", user_id: tr.dataset.u, password: pw }); toast("Parol o'zgartirildi");
    } else if (e.target.closest("[data-pin]")) {
      const pin = await uiPrompt("Yangi PIN-kod (4–6 raqam)", { title: "PIN o'rnatish", type: "password", inputmode: "numeric", check: (x) => { if (!/^\d{4,6}$/.test(x)) throw new Error("PIN 4–6 ta raqam bo'lsin"); } }); if (!pin) return;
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

// ================= umumiy: sana, filial, dialog =================
const todayStr = (d = 0) => { const t = new Date(Date.now() - d * 864e5); return new Date(t.getTime() - t.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
async function ensureFilials() {
  if (!FILIALS.length) FILIALS = (await sb.from("filials").select("id,name").order("id")).data || [];
  $$(".fil-only").forEach((l) => (l.hidden = !can("rahbar")));
  $$(".fil-only select").forEach((sel) => {
    if (sel.options.length) return;
    sel.innerHTML = `<option value="">Hamma filial</option>` + FILIALS.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("");
  });
}
function initDates(form) {
  const f = $(form); if (!f.from.value) { f.from.value = todayStr(); f.to.value = todayStr(); }
  ensureFilials();
}
const fval = (f) => ({ from: f.from.value || todayStr(), to: f.to.value || todayStr(), filial: f.filial?.value ? Number(f.filial.value) : null });
const d2 = $("#dlg2");
// ================= OYNALAR (modal) =================
const mdl = $("#mdl"); let MDL_ID = 0;
function modal({ title, body, ok = "Saqlash", cancel = "Bekor qilish", danger = false, wide = false, onOpen, onOk }) {
  return new Promise((resolve) => {
    const id = ++MDL_ID; let done = false;
    const f = $("#mdl-f"), okB = $("#mdl-ok"), cB = $("#mdl-c");
    $("#mdl-t").textContent = title; $("#mdl-b").innerHTML = body; $("#mdl-err").textContent = "";
    okB.textContent = ok || ""; okB.hidden = ok === null; okB.className = "btn big " + (danger ? "danger" : "primary"); okB.disabled = false;
    cB.textContent = cancel || ""; cB.hidden = cancel === null;
    mdl.classList.toggle("wide", !!wide);
    const finish = (v) => { if (done || id !== MDL_ID) return; done = true; if (mdl.open) mdl.close(); resolve(v); };
    f.onsubmit = async (e) => {
      e.preventDefault(); $("#mdl-err").textContent = "";
      try { okB.disabled = true; const v = onOk ? await onOk(f, finish) : true; if (v !== false) finish(v === undefined ? true : v); }
      catch (err) { $("#mdl-err").textContent = errText(err); }
      finally { okB.disabled = false; }
    };
    cB.onclick = $("#mdl-x").onclick = () => finish(null);
    mdl.onclose = () => { if (id === MDL_ID && !mdl.open) finish(null); };
    if (!mdl.open) mdl.showModal();
    onOpen?.(f, finish);
    setTimeout(() => (f.querySelector("[autofocus]") || f.querySelector("#mdl-b input:not([type=hidden]):not([type=checkbox]):not([type=radio]),#mdl-b select"))?.focus(), 30);
  });
}
const uiConfirm = (text, o = {}) => modal({ title: o.title || "Tasdiqlang", body: `<p class="mdl-text">${o.html || esc(text)}</p>`, ok: o.ok || "Ha, davom etish", cancel: o.cancel || "Bekor qilish", danger: o.danger }).then((v) => !!v);
const uiAlert = (title, html) => modal({ title, body: html, ok: "Yopish", cancel: null });
const uiPrompt = (label, o = {}) => modal({ title: o.title || label, ok: o.ok || "Saqlash",
  body: `<label>${esc(label)}<input name="v" type="${o.type || "text"}" ${o.inputmode ? `inputmode="${o.inputmode}"` : ""} value="${esc(o.value ?? "")}" placeholder="${esc(o.placeholder || "")}" autocomplete="off" autofocus></label>${o.hint ? `<p class="muted small">${o.hint}</p>` : ""}`,
  onOk: (f) => { const v = f.v.value.trim(); if (!v) throw new Error("Qiymatni kiriting"); if (o.check) o.check(v); return v; } });
const normPhone = (s) => { let p = String(s || "").replace(/[^\d+]/g, ""); if (!p) return ""; if (!p.startsWith("+")) p = "+998" + p.slice(-9); return p; };
// Mijozni ism yoki telefon bo'yicha topish / yangi qo'shish
function pickCustomer(q0 = "", title = "Mijozni tanlash") {
  let found = [];
  return modal({ title, ok: null, cancel: "Yopish", wide: true,
    body: `<div class="cp-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="cp-q" placeholder="Ism yoki telefon raqami…" value="${esc(q0)}" autocomplete="off" autofocus></div>
      <div id="cp-list" class="cp-list"></div>
      <details class="cp-new" id="cp-new"><summary>+ Yangi mijoz qo'shish</summary>
        <div class="frow" style="margin-top:12px"><label>Telefon<input id="cp-ph" inputmode="tel" placeholder="+998 90 123 45 67"></label>
        <label>Ism familiya<input id="cp-nm"></label><button type="button" class="btn primary" id="cp-add">Qo'shish</button></div></details>`,
    onOpen: (f, finish) => {
      const list = $("#cp-list");
      const show = () => { list.innerHTML = found.length ? found.map((c, i) => `<button type="button" class="cp-it" data-i="${i}">
          <span class="ava">${esc(initials(c.full_name))}</span><span class="cp-t"><b>${esc(c.full_name || "—")}</b><small>${esc(c.phone || "")}</small></span>
          <span class="cp-m">${c.level ? `<span class="tag">${esc(c.level)}</span>` : ""}${Number(c.points) ? `<span class="tag">${fmt(c.points)} ball</span>` : ""}${Number(c.debt) ? `<span class="tag out">qarz ${fmt(c.debt)}</span>` : ""}</span></button>`).join("")
          : `<div class="empty"><p>Mijoz topilmadi</p><small>Pastdan yangi mijoz qo'shing</small></div>`; };
      const run = async () => {
        const q = $("#cp-q").value.trim(); if (q.length < 2) { found = []; list.innerHTML = `<p class="muted small">Kamida 2 ta belgi yozing</p>`; return; }
        const digits = q.replace(/\D/g, "");
        let req = sb.from("customers").select("id,full_name,phone,points,debt,level").limit(20);
        req = digits.length >= 3 && digits.length >= q.replace(/\s/g, "").length - 1 ? req.ilike("phone", `%${digits.slice(-9)}%`) : req.ilike("full_name", `%${q.replace(/[%,()]/g, " ")}%`);
        const { data, error } = await req.order("full_name");
        if (error) return (list.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
        found = data || []; show();
        if (!found.length) { $("#cp-new").open = true; if (digits.length >= 7) $("#cp-ph").value = q; else $("#cp-nm").value = q; }
      };
      let tm; $("#cp-q").oninput = () => { clearTimeout(tm); tm = setTimeout(run, 250); };
      $("#cp-q").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); if (found.length === 1) finish(found[0]); else run(); } };
      list.onclick = (e) => { const b = e.target.closest("[data-i]"); if (b) finish(found[Number(b.dataset.i)]); };
      $("#cp-add").onclick = async () => {
        const ph = normPhone($("#cp-ph").value), nm = $("#cp-nm").value.trim();
        if (ph.length < 13) return ($("#mdl-err").textContent = "Telefon raqamini to'liq kiriting");
        if (!nm) return ($("#mdl-err").textContent = "Ismni kiriting");
        const r = await sb.rpc("upsert_customer", { p_phone: ph, p_name: nm });
        if (r.error) return ($("#mdl-err").textContent = errText(r.error));
        finish(r.data);
      };
      if (q0) run(); else list.innerHTML = `<p class="muted small">Ism yoki telefon raqamini yozing</p>`;
    } }).then((c) => (c && c.id ? c : null));
}
function openD2(title, html) { $("#d2-title").textContent = title; $("#d2-body").innerHTML = html; d2.showModal(); }
$("#d2-x").onclick = () => d2.close();
const dt = (x) => new Date(x).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const needShift = () => { if (!S.shift) { toast("Avval smenani oching (kassa sahifasi)", true); return false; } return true; };
const moneyMethods = () => [{ code: "naqd", name: "Naqd" }, ...activeTypes()];

// ================= mijoz qarzini to'lash =================
$("#btn-debt").onclick = async () => {
  let c = cur().customer;
  if (!c) {
    const data = await pickCustomer("", "Qarzini to'laydigan mijoz"); if (!data) return;
    c = data;
  }
  openDebt(c);
};
async function openDebt(c) {
  if (!needShift()) return;
  const { data: fresh } = await sb.from("customers").select("id,full_name,phone,points,debt").eq("id", c.id).single();
  c = fresh || c;
  if (!(Number(c.debt) > 0)) return toast(`${c.full_name}: qarzi yo'q`);
  const rate = Number(S.shift.usd_rate) || 0;
  openD2("Qarz to'lash", `<form id="debt-form" class="col gap">
    <div class="paybox"><div><div class="muted">${esc(c.full_name)} · ${esc(c.phone || "")}</div><div class="huge">${fmt(c.debt)}</div><div class="muted">umumiy qarz, so'm</div></div></div>
    <div class="row gap wrap end">
      <label>To'lov turi<select name="method">${moneyMethods().map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join("")}${rate ? `<option value="usd">Dollar</option>` : ""}</select></label>
      <label>Summa, so'm<input name="amount" type="number" min="1" max="${c.debt}" required></label>
      <button type="button" class="btn" id="debt-all">Hammasi</button>
      <label id="debt-usd-w" hidden>Dollar berildi ($)<input name="usd" type="number" min="0" step="0.01"></label>
      <label id="debt-given-w">Naqd berildi<input name="given" type="number" min="0"></label>
    </div>
    <label>Izoh<input name="note"></label>
    <div class="change">Qaytim: <b id="debt-change">0</b> so'm</div>
    <p class="err" id="debt-err"></p>
    <div class="row end gap"><button class="btn primary big">To'lovni qabul qilish</button></div>
  </form>`);
  const f = $("#debt-form");
  const upd = () => {
    const m = f.method.value; $("#debt-usd-w").hidden = m !== "usd"; $("#debt-given-w").hidden = m !== "naqd";
    f.amount.readOnly = m === "usd";
    if (m === "usd") f.amount.value = Math.min(Math.round((Number(f.usd.value) || 0) * rate), Number(c.debt)) || "";
    const ch = m === "naqd" ? (Number(f.given.value) || 0) - (Number(f.amount.value) || 0)
             : m === "usd" ? Math.round((Number(f.usd.value) || 0) * rate) - (Number(f.amount.value) || 0) : 0;
    $("#debt-change").textContent = fmt(Math.max(0, ch));
  };
  f.addEventListener("input", upd); f.method.onchange = upd; upd();
  $("#debt-all").onclick = () => { f.amount.value = c.debt; upd(); };
  f.onsubmit = async (e) => {
    e.preventDefault(); const m = f.method.value; const amt = Number(f.amount.value);
    const pay = { method: m, amount_uzs: amt };
    if (m === "naqd") { const g = Number(f.given.value) || amt; if (g < amt) return ($("#debt-err").textContent = "Berilgan pul kam"); pay.given = g; pay.change_uzs = g - amt; }
    if (m === "usd") { const u = Number(f.usd.value) || 0; pay.given = u; pay.change_uzs = Math.max(0, Math.round(u * rate) - amt); }
    const { data, error } = await sb.rpc("pay_debt", { p: { client_uuid: uuid(), shift_id: S.shift.id, customer_id: c.id, note: f.note.value, payments: [pay] } });
    if (error) return ($("#debt-err").textContent = errText(error));
    d2.close();
    if (cur().customer?.id === c.id) { cur().customer.debt = data.debt_left; saveTabs(); renderCart(); }
    toast(`Qabul qilindi: ${fmt(amt)}. Qolgan qarz: ${fmt(data.debt_left)}`);
    if (!$("#p-admin").hidden) loadDebtors();
    if (await askPrint(pay.change_uzs, null, "Qarz to'lovi qabul qilindi")) printSlip("QARZ TO'LOVI", [[c.full_name, ""], ["To'landi (" + typeName(m) + ")", fmt(amt)], ...(pay.change_uzs ? [["Qaytim", fmt(pay.change_uzs)]] : []), ["Qolgan qarz", fmt(data.debt_left)]]);
  };
}
function printSlip(title, rows) {
  $("#print-area").innerHTML = `<div class="r-c r-big">KIDDY TOYS</div><div class="r-c">${esc(S.filial.name)}</div>
    <div class="r-c r-big">${esc(title)}</div><div class="r-c">${new Date().toLocaleString("ru-RU")} · ${esc(S.me.full_name)}</div><div class="r-hr"></div>
    ${rows.map(([a, b]) => `<div class="r-row"><span>${esc(a)}</span><span>${esc(b)}</span></div>`).join("")}<div class="r-hr"></div>
    <div class="r-c">Imzo: ____________</div>`;
  setTimeout(printArea, 50);
}

// ================= savdolar ro'yxati =================
$("#sv-f").addEventListener("submit", (e) => { e.preventDefault(); loadSales(); });
async function loadSales() {
  const f = $("#sv-f"), v = fval(f);
  $("#sv-list").innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const { data, error } = await sb.rpc("sales_list", { p_from: v.from, p_to: v.to, p_filial: v.filial, p_q: f.q.value.trim() || null, p_limit: 500 });
  if (error) return ($("#sv-list").innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const sum = data.reduce((a, r) => a + Number(r.total), 0), ret = data.reduce((a, r) => a + Number(r.returned), 0);
  const kv = (k, v) => `<div><span class="muted">${k}</span><b>${v}</b></div>`;
  $("#sv-sum").innerHTML = kv("Cheklar", data.length) + kv("Savdo", fmt(sum)) + kv("Qaytarildi", fmt(ret)) + kv("Sof", fmt(sum - ret));
  $("#sv-list").innerHTML = data.length ? `<table class="tbl"><tr><th>№</th><th>Vaqt</th>${can("rahbar") ? "<th>Filial</th>" : ""}<th>Kassir</th><th>Mijoz</th><th>Tovar</th><th>To'lov</th><th class="r">Summa</th><th></th></tr>
    ${data.map((r) => `<tr class="click" data-rid="${r.id}"><td><b>${r.id}</b></td><td>${dt(r.created_at)}</td>${can("rahbar") ? `<td>${esc(r.filial)}</td>` : ""}
      <td>${esc(r.cashier || "")}</td><td>${esc(r.customer || "")}</td><td>${r.items}</td>
      <td>${esc((r.methods || "").split(",").map(typeName).join(", "))}</td><td class="r"><b>${fmt(r.total)}</b></td>
      <td>${r.status === "returned" ? `<span class="badge red">qaytarilgan</span>` : Number(r.returned) ? `<span class="badge">qisman qaytgan −${fmt(r.returned)}</span>` : ""}</td></tr>`).join("")}</table>`
    : `<p class="muted">Bu davrda savdo yo'q</p>`;
}
$("#sv-list").addEventListener("click", (e) => { const tr = e.target.closest("[data-rid]"); if (tr) openReceipt(Number(tr.dataset.rid)); });
async function openReceipt(id) {
  const { data: r, error } = await sb.rpc("receipt_lookup", { p_id: id });
  if (error) return toast(errText(error), true);
  openD2(`Chek #${r.id}`, `<p class="muted">${new Date(r.created_at).toLocaleString("ru-RU")} · kassir ${esc(r.cashier || "")}${r.customer ? " · mijoz " + esc(r.customer.full_name) : ""}</p>
    <table class="tbl"><tr><th>Tovar</th><th class="r">Soni</th><th class="r">Narx</th><th class="r">Summa</th><th class="r">Qaytgan</th></tr>
    ${r.items.map((i) => `<tr><td>${esc(i.name)}</td><td class="r">${fmt(i.qty)}</td><td class="r">${fmt(i.price)}</td><td class="r">${fmt(i.price * i.qty)}</td><td class="r">${Number(i.returned_qty) ? `<span class="badge red">${fmt(i.returned_qty)}</span>` : ""}</td></tr>`).join("")}</table>
    <div class="row between" style="margin-top:8px"><span>Chegirma: ${fmt(r.discount)}</span><b>Jami: ${fmt(r.total)} so'm</b></div>
    <p>${r.payments.map((p) => `${esc(typeName(p.method))}: <b>${fmt(p.amount_uzs)}</b>`).join(" · ")}</p>
    <div class="row gap end"><button class="btn" id="rc-print">Qayta chop etish</button>
    ${r.status !== "returned" ? `<button class="btn primary" id="rc-ret">Qaytarish</button>` : ""}</div>`);
  $("#rc-print").onclick = () => printReceipt({ items: r.items, discount: r.discount, customer: r.customer }, { pays: r.payments, change: 0 }, r.id, 0, { copy: true, date: r.created_at, cashier: r.cashier }); // nusxada baholash QR'i yo'q (egasi qarori, 24.12)
  if ($("#rc-ret")) $("#rc-ret").onclick = () => { d2.close(); goPage("qaytar"); qtSeg("new"); $("#qt-rid").value = r.id; loadReturnReceipt(r); };
}

// ================= qaytarish =================
let QT = null;   // { mode:'chek'|'tovar', r?, items:[] }
function qtSeg(v) {
  $$("#qt-seg button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  $("#qt-new").hidden = v !== "new"; $("#qt-list-box").hidden = v === "new";
  if (v !== "new") { initDates("#qt-f"); loadReturns(v); }
}
$("#qt-seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) qtSeg(b.dataset.v); });
$("#qt-f").addEventListener("submit", (e) => { e.preventDefault(); loadReturns($("#qt-seg .on").dataset.v); });
$("#qt-rid").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#qt-load").click(); });
$("#qt-load").onclick = async () => {
  const id = Number(String($("#qt-rid").value).replace(/\D/g, "")); if (!id) return;
  const { data, error } = await sb.rpc("receipt_lookup", { p_id: id });
  if (error) return toast(errText(error), true);
  loadReturnReceipt(data);
};
const methodSelect = (withDebt) => `<label>Pul qaytarish usuli<select name="method">${moneyMethods().map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join("")}${withDebt ? `<option value="qarz">Mijoz qarzidan ayirish</option>` : ""}</select></label>`;
// 24.12: pulni bir nechta usulda qaytarish (naqd + Humo ...)
const splitBox = () => `<div class="qt-split"><button type="button" class="btn sm" id="qt-split-on">Pulni bo'lib qaytarish</button>
  <div id="qt-split" hidden><div class="qt-sp">${moneyMethods().map((m) => `<label>${esc(m.name)}<span class="row gap"><input type="number" min="0" step="1000" data-sp="${esc(m.code)}" placeholder="0"><button type="button" class="btn sm" data-sprest="${esc(m.code)}" title="Qolgan summani shunga yozish">qolgani</button></span></label>`).join("")}</div>
  <div class="row between gap"><span id="qt-spleft"></span><button type="button" class="btn link" id="qt-split-off">bitta usulda qaytarish</button></div></div></div>`;
const splitOn = () => { const b = $("#qt-split"); return !!b && !b.hidden; };
const splitPays = () => $$("#qt-split [data-sp]").map((i) => ({ method: i.dataset.sp, amount: Number(i.value) || 0 })).filter((x) => x.amount);
function splitToggle(on) {
  if (!$("#qt-split")) return;
  $("#qt-split").hidden = !on; $("#qt-split-on").hidden = on; $("#qt-form").method.closest("label").hidden = on;
  if (!on) $$("#qt-split [data-sp]").forEach((i) => (i.value = ""));
  qtCalc();
}
const REASONS = ["Nuqsonli / singan", "Yoqmadi", "O'lchami / yoshi to'g'ri kelmadi", "Noto'g'ri tovar berilgan", "Boshqa"];
const reasonField = () => `<label>Sabab<select name="reason">${REASONS.map((x) => `<option>${x}</option>`).join("")}</select></label><label class="grow">Izoh<input name="note"></label>`;
function loadReturnReceipt(r) {
  if (r.status === "returned") return toast("Bu chek to'liq qaytarilgan", true);
  QT = { mode: "chek", r };
  const nasiya = r.payments.filter((p) => p.method === "nasiya").reduce((a, p) => a + Number(p.amount_uzs), 0);
  const f = $("#qt-form"); f.hidden = false;
  f.innerHTML = `<h2>Chek #${r.id} · ${new Date(r.created_at).toLocaleString("ru-RU")}${r.customer ? " · " + esc(r.customer.full_name) : ""}</h2>
    ${r.days > Number(S.settings.return_days ?? 14) && can("kassir") ? `<p class="err">Chekka ${r.days} kun bo'ldi — kassir qaytara olmaydi, mudirni chaqiring.</p>` : ""}
    <table class="tbl"><tr><th>Tovar</th><th class="r">Sotilgan</th><th class="r">Qaytgan</th><th class="r">Narx (chegirma bilan)</th><th>Qaytariladi</th></tr>
    ${r.items.map((i, k) => { const left = i.qty - i.returned_qty; return `<tr><td>${esc(i.name)}</td><td class="r">${fmt(i.qty)}</td><td class="r">${fmt(i.returned_qty)}</td><td class="r">${fmt(i.net_price)}</td>
      <td>${left > 0 ? `<span class="row gap"><input type="number" min="0" max="${left}" value="0" data-k="${k}" style="width:80px"><button type="button" class="btn fill" data-all="${k}">hammasi (${fmt(left)})</button></span>` : "—"}</td></tr>`; }).join("")}</table>
    <div class="row gap wrap end">${reasonField()}${methodSelect(!!r.customer && Number(r.customer.debt) > 0)}</div>${nasiya ? "" : splitBox()}
    ${nasiya ? `<p class="muted small">Bu chek qarzga sotilgan (${fmt(nasiya)}). Mijoz hali to'lamagan qism avval uning qarzidan ayiriladi, pul faqat qolganiga qaytariladi.</p>` : ""}
    <div class="change">Qaytariladi: <b id="qt-sum">0</b> so'm</div>
    <div class="row end gap"><button type="button" class="btn" id="qt-cancel">Bekor</button><button class="btn primary big">Qaytarishni tasdiqlash</button></div>`;
  qtCalc();
}
$("#qt-nochek").onclick = () => {
  if (!can("rahbar", "mudir")) return toast("Cheksiz qaytarishni faqat mudir yoki rahbar qiladi", true);
  QT = { mode: "tovar", items: [], customer: null };
  const f = $("#qt-form"); f.hidden = false;
  f.innerHTML = `<h2>Cheksiz qaytarish (tovar bo'yicha)</h2>
    <div class="qt-top"><label>Tovar (shtrix-kod yoki nomi)<input id="qt-q" autocomplete="off" placeholder="Skanerlang yoki nomini yozing"></label>
      <label>Mijoz (ixtiyoriy)<input id="qt-phone" placeholder="Ism yoki telefon"></label><button type="button" class="btn" id="qt-cust">Topish</button></div>
    <div id="qt-sugg" class="row gap wrap"></div><div id="qt-custbox" class="muted"></div>
    <table class="tbl" id="qt-items"></table>
    <div class="qt-bot">${reasonField()}${methodSelect(false)}</div>${splitBox()}
    <div class="change">Qaytariladi: <b id="qt-sum">0</b> so'm</div>
    <div class="row end gap"><button type="button" class="btn" id="qt-cancel">Bekor</button><button class="btn primary big">Qaytarishni tasdiqlash</button></div>`;
  renderQtItems(); $("#qt-q").focus();
};
function renderQtItems() {
  $("#qt-items").innerHTML = !QT.items.length ? `<tr><td class="muted" style="padding:18px 8px;text-align:center">Qaytariladigan tovarni yuqoridan qidirib qo'shing</td></tr>` : `<tr><th>Tovar</th><th>Soni</th><th>Narx</th><th class="r">Summa</th><th></th></tr>` + QT.items.map((i, k) =>
    `<tr><td>${esc(i.name)}</td><td><input type="number" min="1" value="${i.qty}" data-q="${k}" style="width:70px"></td>
     <td><input type="number" min="0" value="${i.price}" data-p="${k}" style="width:110px"></td><td class="r" data-sum="${k}">${fmt(i.qty * i.price)}</td>
     <td><button type="button" class="btn link" data-rm="${k}">✕</button></td></tr>`).join("");
  qtCalc();
}
$("#qt-form").addEventListener("input", (e) => {
  if (e.target.id === "qt-q") {
    const v = e.target.value.trim(); const pid = S.byBarcode.get(v);
    const list = pid ? [S.products.get(pid)] : v.length > 1 ? search(v).slice(0, 8) : [];
    $("#qt-sugg").innerHTML = list.filter(Boolean).map((p) => `<button type="button" class="btn" data-add="${p.id}">${esc(p.name)} · ${p.price != null ? fmt(p.price) : "narx yo'q"}</button>`).join("");
    return;
  }
  // son yoki narx o'zgarsa — qator summasi ham darrov yangilanadi (24.12); bo'sh katak = 0, tasdiqlashda so'raladi
  const ds = e.target.dataset; const k = ds.q ?? ds.p;
  if (QT?.mode === "tovar" && k !== undefined) {
    const it = QT.items[k];
    if (ds.q !== undefined) it.qty = Math.max(0, Number(e.target.value) || 0); else it.price = Math.max(0, Number(e.target.value) || 0);
    const cell = $(`#qt-items [data-sum="${k}"]`); if (cell) cell.textContent = fmt(it.qty * it.price);
  }
  qtCalc();
});
$("#qt-form").addEventListener("click", async (e) => {
  const t = e.target;
  if (t.id === "qt-cancel") { $("#qt-form").hidden = true; QT = null; return; }
  if (t.id === "qt-split-on") { splitToggle(true); $("#qt-split [data-sp]").focus(); return; }
  if (t.id === "qt-split-off") return splitToggle(false);
  if (t.dataset.sprest) {
    const inp = $(`#qt-split [data-sp="${t.dataset.sprest}"]`); inp.value = ""; const left = qtCalc() - splitPays().reduce((a, x) => a + x.amount, 0);
    inp.value = left > 0 ? left : ""; qtCalc(); return;
  }
  if (t.dataset.all !== undefined) { const inp = $(`#qt-form [data-k="${t.dataset.all}"]`); inp.value = inp.max; qtCalc(); }
  if (t.dataset.add) {
    const p = S.products.get(Number(t.dataset.add));
    const ex = QT.items.find((x) => x.product_id === p.id);
    if (ex) ex.qty++; else QT.items.push({ product_id: p.id, name: p.name, qty: 1, price: p.price || 0 });
    $("#qt-q").value = ""; $("#qt-sugg").innerHTML = ""; renderQtItems(); $("#qt-q").focus();
  }
  if (t.dataset.rm !== undefined) { QT.items.splice(Number(t.dataset.rm), 1); renderQtItems(); }
  if (t.id === "qt-cust") {
    const data = await pickCustomer($("#qt-phone").value.trim(), "Qaytaruvchi mijoz"); if (!data) return;
    QT.customer = data; $("#qt-phone").value = data.full_name;
    $("#qt-custbox").textContent = data ? `${data.full_name} · qarzi ${fmt(data.debt)}` : "Mijoz topilmadi";
    const sel = $("#qt-form").method;
    if (data && Number(data.debt) > 0 && ![...sel.options].some((o) => o.value === "qarz")) sel.insertAdjacentHTML("beforeend", `<option value="qarz">Mijoz qarzidan ayirish</option>`);
  }
});
$("#qt-form").addEventListener("focusin", (e) => { // katakka bosilsa — eski son belgilanadi, yangisi ustiga yoziladi
  if (e.target.type !== "number") return;
  e.target.dataset.was = e.target.value; setTimeout(() => { try { e.target.select(); } catch { /* */ } }, 0);
});
$("#qt-form").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
  e.preventDefault(); // Enter (skaner ham yuboradi) qaytarishni bexosdan tasdiqlab yubormasin
  if (e.target.id === "qt-q") return $("#qt-sugg [data-add]")?.click();
  if (e.target.dataset.sp !== undefined) return;
  if (e.target.id === "qt-phone") return $("#qt-cust").click();
  if (QT?.mode !== "tovar" || (e.target.dataset.q === undefined && e.target.dataset.p === undefined)) return;
  // kursor son/narx katagida turganda keyingi tovar skanerlansa — son buzilmasin, tovar qo'shilsin
  const q = e.target.dataset.q !== undefined, it = QT.items[e.target.dataset.q ?? e.target.dataset.p], v = e.target.value.trim(), was = e.target.dataset.was ?? "";
  const pid = S.byBarcode.get(v) || (was && v.startsWith(was) ? S.byBarcode.get(v.slice(was.length)) : null);
  if (v.length >= 5 && pid) {
    if (q) it.qty = Number(was) || 1; else it.price = Number(was) || 0;
    const p = S.products.get(pid), ex = QT.items.find((x) => x.product_id === p.id);
    if (ex) ex.qty++; else QT.items.push({ product_id: p.id, name: p.name, qty: 1, price: p.price || 0 });
    renderQtItems();
  }
  $("#qt-q").focus();
});
function qtCalc() {
  let sum = 0;
  if (QT?.mode === "chek") $$("#qt-form [data-k]").forEach((inp) => { sum += (Number(inp.value) || 0) * QT.r.items[inp.dataset.k].net_price; });
  if (QT?.mode === "tovar") sum = QT.items.reduce((a, i) => a + i.qty * i.price, 0);
  if ($("#qt-sum")) $("#qt-sum").textContent = fmt(sum);
  if (splitOn()) {
    const left = sum - splitPays().reduce((a, x) => a + x.amount, 0), el = $("#qt-spleft");
    el.textContent = left === 0 ? "✓ Summa to'liq bo'lindi" : left > 0 ? `Yana ${fmt(left)} so'm taqsimlanmagan` : `${fmt(-left)} so'm ortiqcha`; el.className = left === 0 ? "ok" : "bad";
  }
  return sum;
}
$("#qt-form").addEventListener("submit", async (e) => {
  e.preventDefault(); if (!needShift() || !QT) return;
  const f = e.target;
  const reason = f.reason.value + (f.note.value ? ": " + f.note.value : "");
  let items;
  if (QT.mode === "chek") items = $$("#qt-form [data-k]").map((inp) => ({ receipt_item_id: QT.r.items[inp.dataset.k].id, qty: Number(inp.value) || 0, name: QT.r.items[inp.dataset.k].name, price: QT.r.items[inp.dataset.k].net_price })).filter((x) => x.qty > 0);
  else items = QT.items.map((i) => ({ product_id: i.product_id, qty: i.qty, price: i.price, name: i.name }));
  if (!items.length) return toast("Qaytariladigan tovar soni kiritilmagan", true);
  const bad = items.find((i) => !(i.qty > 0) || i.qty > 9999); if (bad) return toast(`Sonini tekshiring: ${bad.name}`, true);
  const sum = qtCalc();
  const split = splitOn(), pays = split ? splitPays() : [];
  if (split && (pays.some((x) => x.amount < 0) || pays.reduce((a, x) => a + x.amount, 0) !== sum)) return toast("Bo'lingan summa qaytariladigan summaga teng emas", true);
  if (!(await uiConfirm("", { title: "Qaytarishni tasdiqlash", html: `<b>${fmt(sum)} so'm</b>lik tovar qaytariladi.<br>Usul: <b>${split ? pays.map((x) => `${esc(typeName(x.method))} ${fmt(x.amount)}`).join(" + ") : esc(f.method.value === "qarz" ? "Mijoz qarzidan ayirish" : typeName(f.method.value))}</b>`, ok: "Tasdiqlash" }))) return;
  const p = { client_uuid: uuid(), shift_id: S.shift.id, receipt_id: QT.r?.id ?? null, customer_id: QT.customer?.id ?? null,
    method: split ? pays[0].method : f.method.value, ...(split ? { pays } : {}), reason, items: items.map(({ name, ...x }) => (QT.mode === "chek" ? { receipt_item_id: x.receipt_item_id, qty: x.qty } : x)) };
  const { data, error } = await sb.rpc("do_return", { p });
  if (error) return toast(errText(error), true);
  printSlip("QAYTARISH #" + data.id, [...(QT.r ? [["Chek", "#" + QT.r.id]] : []), ...items.map((i) => [`${i.name} × ${i.qty}`, fmt(i.qty * i.price)]),
    ["Jami", fmt(data.total)], ...(Number(data.debt_part) ? [["Qarzdan ayirildi", fmt(data.debt_part)]] : []), ["Pul qaytarildi", fmt(data.cash_back)], ...(pays.length > 1 ? pays.map((x) => ["  " + typeName(x.method), fmt(x.amount)]) : []), ["Sabab", reason]]);
  toast(`Qaytarildi: ${fmt(data.total)}. Pul: ${fmt(data.cash_back)}${Number(data.debt_part) ? ", qarzdan: " + fmt(data.debt_part) : ""}`);
  for (const i of items) { const pid = i.product_id ?? QT.r?.items.find((x) => x.id === i.receipt_item_id)?.product_id; const pr = S.products.get(pid); if (pr) pr.qty += i.qty; }
  $("#qt-form").hidden = true; QT = null; $("#qt-rid").value = "";
});
async function loadReturns(mode) {
  const v = fval($("#qt-f")); const box = $("#qt-list"); box.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const { data, error } = await sb.rpc("returns_list", { p_from: v.from, p_to: v.to, p_filial: v.filial });
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  if (mode === "chek") {
    const L = data.by_return;
    box.innerHTML = L.length ? `<p><b>${L.length}</b> ta qaytarish · jami <b>${fmt(L.reduce((a, x) => a + Number(x.total), 0))}</b> so'm</p>
      <table class="tbl"><tr><th>№</th><th>Vaqt</th><th>Chek</th>${can("rahbar") ? "<th>Filial</th>" : ""}<th>Kassir</th><th>Mijoz</th><th>Tovarlar</th><th>Usul</th><th>Sabab</th><th class="r">Summa</th></tr>
      ${L.map((x) => `<tr><td>${x.id}</td><td>${dt(x.created_at)}</td><td>${x.receipt_id ? `<a href="#" data-open="${x.receipt_id}">#${x.receipt_id}</a>` : `<span class="badge">cheksiz</span>`}</td>
        ${can("rahbar") ? `<td>${esc(x.filial)}</td>` : ""}<td>${esc(x.cashier || "")}</td><td>${esc(x.customer || "")}</td>
        <td>${(x.items || []).map((i) => `${esc(i.name)} × ${fmt(i.qty)}`).join("<br>")}</td>
        <td>${x.pays?.length ? x.pays.map((p) => `${esc(typeName(p.method))} ${fmt(p.amount)}`).join("<br>") : x.method === "qarz" ? "Qarzdan" : esc(typeName(x.method))}${Number(x.debt_part) && x.method !== "qarz" ? `<br><small>qarzdan ${fmt(x.debt_part)}</small>` : ""}</td>
        <td>${esc(x.reason || "")}</td><td class="r"><b>${fmt(x.total)}</b></td></tr>`).join("")}</table>` : `<p class="muted">Bu davrda qaytarish yo'q</p>`;
  } else {
    const L = data.by_product;
    box.innerHTML = L.length ? `<table class="tbl"><tr><th>Tovar</th><th class="r">Qaytgan soni</th><th class="r">Necha marta</th><th class="r">Summa</th><th>Sabablar</th></tr>
      ${L.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${fmt(x.qty)}</td><td class="r">${x.times}</td><td class="r"><b>${fmt(x.sum)}</b></td><td>${esc(x.reasons || "")}</td></tr>`).join("")}</table>`
      : `<p class="muted">Bu davrda qaytarish yo'q</p>`;
  }
}
$("#qt-list").addEventListener("click", (e) => { const a = e.target.closest("[data-open]"); if (a) { e.preventDefault(); openReceipt(Number(a.dataset.open)); } });

// ================= admin panel =================
let ADMIN_TAB = "hisobot";
$("#ad-seg").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) adminTab(b.dataset.v); });
function adminTab(v) {
  $$("#ad-seg .rahbar-only").forEach((b) => (b.hidden = !can("rahbar")));
  if (!can("rahbar") && ["xodim", "tolov", "sozlama", "promo", "shablon", "telegram"].includes(v)) v = "hisobot";
  ADMIN_TAB = v;
  $$("#ad-seg button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  $$(".ad").forEach((s) => (s.hidden = s.id !== "ad-" + v));
  if (v === "hisobot") { initDates("#rp-f"); markRange(); loadReport(); }
  if (v === "qarz") loadDebtors();
  if (v === "xodim" || v === "tolov") loadAdmin();
  if (v === "sozlama") loadSettings();
  if (v === "jurnal") loadAudit();
  window.KP?.adminHooks?.[v]?.();
}
$("#rp-f").addEventListener("submit", (e) => { e.preventDefault(); loadReport(); });
const markRange = () => { const f = $("#rp-f"); $$("#rp-f [data-range]").forEach((b) => b.classList.toggle("on", f.to.value === todayStr() && f.from.value === todayStr(Number(b.dataset.range)))); };
$("#rp-f").addEventListener("click", (e) => {
  const b = e.target.closest("[data-range]"); if (!b) return;
  const f = $("#rp-f"); f.from.value = todayStr(Number(b.dataset.range)); f.to.value = todayStr(); markRange(); loadReport();
});
// sana yoki filial o'zgarsa hisobot o'zi yangilanadi
$("#rp-f").addEventListener("change", (e) => { if (e.target.name) { markRange(); loadReport(); } });
for (const id of ["#sv-f", "#qt-f", "#th-f"]) $(id)?.addEventListener("change", (e) => { if (e.target.tagName === "SELECT" || e.target.type === "date") $(id).requestSubmit(); });
const CH = ["#5462A9", "#EA5252", "#F3953E", "#87BF5A", "#707DBB", "#CD3B3B", "#DA781C", "#7BAE53"];
const ICO = {
  sales: '<path d="M4 19V5M4 19h16"/><path d="m7 14 4-4 3 3 5-6"/>',
  profit: '<path d="M12 3v18M17 7.5c0-1.9-2.2-3-5-3s-5 1.1-5 3 2.2 2.8 5 3.4 5 1.5 5 3.5-2.2 3-5 3-5-1.1-5-3"/>',
  ret: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  debt: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>',
};
const kpiIcon = (k, c) => `<span class="kpi-i" style="--c:${c}"><svg viewBox="0 0 24 24">${ICO[k]}</svg></span>`;
function barChart(days) {
  if (!days.length) return `<p class="muted">Ma'lumot yo'q</p>`;
  const W = 720, H = 220, P = { l: 56, r: 8, t: 10, b: 26 };
  const max = Math.max(1, ...days.map((d) => d.v)); const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step; const n = days.length;
  const slot = (W - P.l - P.r) / n; const bw = Math.min(slot, 64); const x0 = P.l + (slot - bw) / 2; const y = (v) => P.t + (H - P.t - P.b) * (1 - v / top);
  const grid = [0, .25, .5, .75, 1].map((f) => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(top * f)}" y2="${y(top * f)}" class="gl"/>
    <text x="${P.l - 8}" y="${y(top * f) + 4}" text-anchor="end" class="ax">${top * f >= 1e6 ? (top * f / 1e6).toFixed(1).replace(".0", "") + " mln" : fmt(top * f / 1000) + " ming"}</text>`).join("");
  const every = Math.ceil(n / 12);
  const bars = days.map((d, i) => `<g><title>${d.label}: ${fmt(d.v)} so'm · ${d.c} chek</title>
    <rect x="${x0 + i * slot + bw * .2}" y="${y(d.v)}" width="${Math.max(2, bw * .6)}" height="${Math.max(0, H - P.b - y(d.v))}" rx="${Math.min(4, bw * .2)}" class="br"/>
    ${i % every === 0 ? `<text x="${x0 + i * slot + bw / 2}" y="${H - 8}" text-anchor="middle" class="ax">${d.label}</text>` : ""}</g>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Kunlik savdo">${grid}${bars}</svg>`;
}
function donut(items) {
  const tot = items.reduce((a, x) => a + x.v, 0); if (!tot) return `<p class="muted">Ma'lumot yo'q</p>`;
  const R = 54, C = 2 * Math.PI * R; let off = 0;
  const arcs = items.map((x, i) => { const len = x.v / tot * C; const s = `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${CH[i % CH.length]}" stroke-width="18"
    stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"><title>${esc(x.name)}: ${fmt(x.v)}</title></circle>`; off += len; return s; }).join("");
  return `<div class="donut"><svg viewBox="0 0 140 140" width="150" height="150">${arcs}<text x="70" y="66" text-anchor="middle" class="dn-l">Jami</text>
    <text x="70" y="84" text-anchor="middle" class="dn-v">${tot >= 1e6 ? (tot / 1e6).toFixed(1) + " mln" : fmt(tot)}</text></svg>
    <ul class="legend">${items.map((x, i) => `<li><i style="background:${CH[i % CH.length]}"></i><span>${esc(x.name)}</span><b>${Math.round(x.v * 100 / tot)}%</b></li>`).join("")}</ul></div>`;
}
const share = (v, max, c = CH[0]) => `<div class="meter"><i style="width:${Math.max(2, Math.round(v * 100 / Math.max(1, max)))}%;background:${c}"></i></div>`;
async function loadReport() {
  const v = fval($("#rp-f")); const out = $("#rp-out"); out.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const { data: r, error } = await sb.rpc("admin_report", { p_from: v.from, p_to: v.to, p_filial: v.filial });
  if (error) return (out.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const net = r.sales - r.returns;
  const profit = r.cost != null ? (r.sales - r.cost) - (r.returns - (r.returns_cost || 0)) : null;
  const kpi = (ic, c, k, val, sub) => `<div class="kpi">${kpiIcon(ic, c)}<div><span>${k}</span><b>${val}</b>${sub ? `<small>${sub}</small>` : ""}</div></div>`;
  const mini = (k, val) => `<div><span>${k}</span><b>${val}</b></div>`;
  // kunlar: bo'sh kunlar ham 0 bilan chiqadi
  const byDay = new Map(r.by_day.map((d) => [d.day, d])); const days = [];
  for (let d = new Date(v.from + "T00:00:00"), end = new Date(v.to + "T00:00:00"); d <= end && days.length < 92; d.setDate(d.getDate() + 1)) {
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; const x = byDay.get(k);
    days.push({ label: `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`, v: Number(x?.sales || 0), c: x?.receipts || 0 });
  }
  const tbl = (title, rows, cols, cls = "") => `<div class="card ${cls}"><h2>${title}</h2>${rows.length ? `<table class="tbl"><tr>${cols.map((c) => `<th class="${c[2] || ""}">${c[0]}</th>`).join("")}</tr>
    ${rows.map((x, i) => `<tr>${cols.map((c) => `<td class="${c[2] || ""}">${c[1](x, i)}</td>`).join("")}</tr>`).join("")}</table>` : `<p class="muted">Ma'lumot yo'q</p>`}</div>`;
  const mxF = Math.max(1, ...r.by_filial.map((x) => Number(x.sales))), mxC = Math.max(1, ...r.by_cashier.map((x) => Number(x.sales)));
  const mxS = Math.max(1, ...r.by_seller.map((x) => Number(x.sales))), mxT = Math.max(1, ...r.top.map((x) => Number(x.sum)));
  out.innerHTML = `<div class="kpis">
      ${kpi("sales", "#5462A9", "Savdo", fmt(r.sales), `${r.receipts} ta chek · o'rtacha ${fmt(r.avg)}`)}
      ${profit != null ? kpi("profit", "#5FA03A", "Yalpi foyda", fmt(profit), net ? `${Math.round(profit * 100 / net)}% marja · sof savdo ${fmt(net)}` : "") : kpi("profit", "#5FA03A", "Sof savdo", fmt(net), "qaytarishlarsiz")}
      ${kpi("ret", "#E07B1F", "Qaytarildi", fmt(r.returns), r.sales ? `savdoning ${(r.returns * 100 / r.sales).toFixed(1)}%` : "")}
      ${kpi("debt", "#EA5252", "Mijozlar qarzi", fmt(r.debt_total), `berildi ${fmt(r.nasiya)} · to'landi ${fmt(r.debt_paid)}`)}
    </div>
    <div class="minis">${mini("O'rtacha chek", fmt(r.avg))}${mini("Chegirmalar", fmt(r.discount))}${mini("Qarzga berildi", fmt(r.nasiya))}${mini("Qarz to'landi", fmt(r.debt_paid))}${mini("Kassa xarajatlari", fmt(r.expenses))}</div>
    <div class="dash">
      <div class="card span2"><div class="row between"><h2>Savdo dinamikasi</h2><span class="muted small">${days.length} kun</span></div>${barChart(days)}</div>
      <div class="card"><h2>To'lov turlari</h2>${donut(r.by_method.map((x) => ({ name: x.name, v: Number(x.sum) })))}</div>
    </div>
    <div class="dash">
      ${can("rahbar") ? tbl("Filiallar", r.by_filial, [["Filial", (x) => esc(x.name)], ["", (x, i) => share(x.sales, mxF, CH[i % CH.length])], ["Cheklar", (x) => x.receipts, "r"], ["Savdo", (x) => fmt(x.sales), "r"]]) : ""}
      ${tbl("Kassirlar", r.by_cashier, [["Kassir", (x) => esc(x.name)], ["", (x) => share(x.sales, mxC, CH[1])], ["Cheklar", (x) => x.receipts, "r"], ["Savdo", (x) => fmt(x.sales), "r"]])}
      ${tbl("Maslahatchilar", r.by_seller, [["Xodim", (x) => esc(x.name)], ["", (x) => share(x.sales, mxS, CH[4])], ["Cheklar", (x) => x.receipts, "r"], ["Savdo", (x) => fmt(x.sales), "r"]])}
    </div>
    ${tbl("Eng ko'p sotilgan 15 tovar", r.top, [["#", (x, i) => i + 1], ["Tovar", (x) => esc(x.name)], ["", (x) => share(x.sum, mxT, CH[0])], ["Soni", (x) => fmt(x.qty), "r"], ["Summa", (x) => fmt(x.sum), "r"]])}`;
}
async function loadDebtors() {
  const box = $("#db-list"); box.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const { data, error } = await sb.rpc("debtors_list");
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const tot = data.reduce((a, x) => a + Number(x.debt), 0);
  box.innerHTML = data.length ? `<h2>Qarzdorlar: ${data.length} ta · jami ${fmt(tot)} so'm</h2><table class="tbl"><tr><th>Mijoz</th><th>Telefon</th><th class="r">Qarz</th><th>Oxirgi xarid</th><th>Oxirgi to'lov</th><th></th></tr>
    ${data.map((x) => `<tr><td>${esc(x.full_name)}</td><td>${esc(x.phone || "")}</td><td class="r"><b>${fmt(x.debt)}</b></td>
      <td>${x.last_sale ? dt(x.last_sale) : ""}</td><td>${x.last_payment ? dt(x.last_payment) : "—"}</td>
      <td><button class="btn" data-pay='${esc(JSON.stringify({ id: x.id, full_name: x.full_name, phone: x.phone, debt: x.debt }))}'>To'lov qabul qilish</button></td></tr>`).join("")}</table>`
    : `<p class="muted">Qarzdor mijoz yo'q</p>`;
}
$("#db-list").addEventListener("click", (e) => { const b = e.target.closest("[data-pay]"); if (b) openDebt(JSON.parse(b.dataset.pay)); });
async function loadSettings() {
  const { data } = await sb.from("pos_settings").select("key,value");
  (data || []).forEach((r) => (S.settings[r.key] = r.value));
  const f = $("#st-form"), st = S.settings, dl = st.discount_limit || {};
  const b = (v) => v === true || v === "true";
  f.nasiya_kassir.checked = b(st.nasiya_kassir ?? true); f.return_kassir.checked = b(st.return_kassir ?? true);
  f.debt_limit.value = Number(st.debt_limit ?? 0); f.return_days.value = Number(st.return_days ?? 14);
  f.dl_kassir.value = dl.kassir ?? 5; f.dl_mudir.value = dl.mudir ?? 15; f.dl_rahbar.value = dl.rahbar ?? 100;
  loadBackups(); window.KP?.loadIbox?.();
  f.markup_percent.value = Number(st.markup_percent ?? 40); f.price_rounding.value = Number(st.price_rounding ?? 1000); f.points_per_1000.value = Number(st.points_per_1000 ?? 1);
}
async function loadBackups() {
  const card = $("#bk-card"); if (!card) return;
  card.hidden = S.me?.role !== "rahbar"; if (card.hidden) return;
  const box = $("#bk-list"); box.textContent = "Yuklanmoqda…";
  const { data, error } = await sb.storage.from("kassa-backups").list("daily", { limit: 40, sortBy: { column: "name", order: "desc" } });
  if (error) { box.textContent = errText(error); return; }
  const files = (data || []).filter((f) => f.name.endsWith(".gz"));
  $("#bk-last").textContent = files[0] ? "Oxirgisi: " + files[0].name.replace(/^kiddy-kassa-|\.json\.gz$/g, "") : "";
  box.innerHTML = files.length ? files.map((f) => `<div class="row gap bk-row"><span>${f.name}</span><span class="muted">${Math.round((f.metadata?.size || 0) / 1024)} KB</span><button type="button" class="btn sm" data-bk="${f.name}">Yuklab olish</button></div>`).join("") : "<p class='muted'>Hali zaxira yo'q</p>";
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-bk]"); if (!b) return;
  const { data, error } = await sb.storage.from("kassa-backups").createSignedUrl("daily/" + b.dataset.bk, 120, { download: true });
  if (error) return toast(errText(error), true);
  location.href = data.signedUrl;
});
$("#bk-now")?.addEventListener("click", async (e) => {
  const btn = e.target; btn.disabled = true; btn.textContent = "Olinmoqda…";
  try {
    const { data: { session } } = await sb.auth.getSession();
    const r = await fetch(SUPABASE_URL + "/functions/v1/kassa-backup", { method: "POST", headers: { Authorization: "Bearer " + session?.access_token, apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" }, body: "{}" });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error(j.error || "HTTP " + r.status);
    toast("Zaxira olindi: " + (j.tables || "") + " jadval, Telegramga yuborildi");
    loadBackups();
  } catch (err) { toast("Zaxira xatosi: " + err.message, true); }
  btn.disabled = false; btn.textContent = "Hozir zaxira olish";
});
$("#st-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  const vals = {
    nasiya_kassir: f.nasiya_kassir.checked, return_kassir: f.return_kassir.checked,
    debt_limit: Number(f.debt_limit.value) || 0, return_days: Number(f.return_days.value) || 0,
    discount_limit: { kassir: Number(f.dl_kassir.value) || 0, mudir: Number(f.dl_mudir.value) || 0, rahbar: Number(f.dl_rahbar.value) || 0 },
    markup_percent: Number(f.markup_percent.value) || 0, price_rounding: Number(f.price_rounding.value) || 0, points_per_1000: Number(f.points_per_1000.value) || 0,
  };
  let n = 0;
  for (const [k, v] of Object.entries(vals)) {
    if (JSON.stringify(S.settings[k]) === JSON.stringify(v) || String(S.settings[k]) === String(v)) continue;
    const { error } = await sb.rpc("kp_setting_save", { p_key: k, p_value: v });
    if (error) return toast(errText(error), true);
    S.settings[k] = v; n++;
  }
  toast(n ? `Saqlandi (${n} ta o'zgarish, jurnalga yozildi)` : "O'zgarish yo'q");
});
async function loadAudit() {
  const box = $("#au-list"); box.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const { data, error } = await sb.rpc("audit_list", { p_limit: 300 });
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const lv = { past: "", orta: "blue", yuqori: "red" };
  box.innerHTML = `<table class="tbl"><tr><th>Vaqt</th><th>Kim</th><th>Filial</th><th>Hodisa</th><th>Tafsilot</th></tr>
    ${data.map((x) => `<tr><td>${dt(x.at)}</td><td>${esc(x.who || "tizim")}</td><td>${esc(x.filial || "")}</td>
      <td><span class="badge ${lv[x.level] || ""}">${esc(x.action)}</span></td>
      <td><small>${esc(Object.entries(x.details || {}).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · "))}</small></td></tr>`).join("")}</table>`;
}

// menyuni yig'ish / yoyish (kompyuterda eslab qoladi; kassada standart — yig'ilgan)
const sideState = () => localStorage.getItem("kp_side") || "auto";
function applySide(page) {
  const st = sideState();
  $("#side").classList.toggle("mini", st === "mini" || (st === "auto" && page === "kassa"));
}
$("#side-tg").onclick = () => {
  const mini = !$("#side").classList.contains("mini");
  localStorage.setItem("kp_side", mini ? "mini" : "wide"); $("#side").classList.toggle("mini", mini);
};

// app2.js (ombor, mijozlar, tahlil, shablon) uchun ichki funksiyalar
window.KP = Object.assign(window.KP || {}, { S, sb, $, $$, esc, fmt, toast, errText, uuid, can, cur, saveTabs, renderCart, renderTabs, newTab,
  tabTotals, typeName, activeTypes, moneyMethods, openD2, d2, todayStr, ensureFilials, initDates, fval, dt, needShift, printSlip, printArea, search, modal, uiConfirm, uiPrompt, uiAlert, pickCustomer, normPhone, lineDisc,
  closeTab, goPage, addToCart, loadCatalog, setCustomer, renderGrid0: () => renderGrid(qEl.value), openReceipt, openDebt, switchTab, MAX_TABS, renderGrid: () => renderGrid(qEl.value), getFilials: () => FILIALS });

// ---------------- klaviatura ----------------
document.addEventListener("keydown", (e) => {
  if ($("#p-kassa").hidden || $("#v-app").hidden || dlg.open) return;
  if (e.key === "F2") { e.preventDefault(); qEl.focus(); qEl.select(); }
  else if (e.key === "F9") { e.preventDefault(); addTab(); }
  else if (e.key === "F12") { e.preventDefault(); openPay(); }
  else if (e.ctrlKey && /^[1-9]$/.test(e.key)) { e.preventDefault(); switchTab(Number(e.key) - 1); }
});

boot().catch((e) => { toast(errText(e), true); showLogin(); });
