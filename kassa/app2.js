// Kiddy POS — 2-qism: mijozlar, bron, promo-kod, ombor (qoldiq, inventarizatsiya, ko'chirish,
// hisobdan chiqarish, yorliqlar), tahlil, chek shabloni, Telegram, Kiddy TV, Excel.
const K = window.KP;
const { S, sb, $, $$, esc, fmt, toast, errText, uuid, can } = K;
K.pageHooks = K.pageHooks || {};
K.adminHooks = K.adminHooks || {};

// ================= umumiy =================
const libs = {};
function loadScript(url) {
  return (libs[url] ||= new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = url; s.onload = res; s.onerror = () => rej(new Error("Kutubxona yuklanmadi: " + url));
    document.head.appendChild(s);
  }));
}
const XLSX_URL = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
const QR_URL = "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js";
const BC_URL = "https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js";
const filialId = () => S.me?.filial_id;
const ROLE = () => S.me?.role;
const numCell = /^[−-]?[\d\s  ]+([.,]\d+)?$/;

// Excel: jadval(lar)ni .xlsx qilib yuklab beradi; "173 000" kabi matnlar songa aylanadi
async function exportTables(name, tables) {
  if (!tables.length) return toast("Jadval bo'sh", true);
  await loadScript(XLSX_URL);
  const X = window.XLSX; const wb = X.utils.book_new();
  tables.forEach((t, i) => {
    const ws = X.utils.table_to_sheet(t.el || t, { raw: true });
    for (const k of Object.keys(ws)) {
      const c = ws[k]; if (k[0] === "!" || c.t !== "s") continue;
      const v = String(c.v).trim();
      if (numCell.test(v)) { c.t = "n"; c.v = Number(v.replace(/[\s  ]/g, "").replace("−", "-").replace(",", ".")); }
    }
    ws["!cols"] = Array.from({ length: 12 }, () => ({ wch: 18 }));
    X.utils.book_append_sheet(wb, ws, (t.name || `Varaq ${i + 1}`).slice(0, 30).replace(/[\\/?*[\]:]/g, " "));
  });
  X.writeFile(wb, `${name} ${K.todayStr()}.xlsx`);
}
function exportRows(name, header, rows) {
  const t = document.createElement("table");
  t.innerHTML = `<tr>${header.map((h) => `<th>${esc(h)}</th>`).join("")}</tr>` + rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v ?? "")}</td>`).join("")}</tr>`).join("");
  return exportTables(name, [{ el: t, name }]);
}
// mavjud sahifalarga Excel tugmalari
function xlsBtn(anchor, onClick) {
  const b = document.createElement("button"); b.type = "button"; b.className = "btn"; b.textContent = "Excel"; b.onclick = onClick;
  $(anchor)?.appendChild(b);
}
xlsBtn("#sv-f", () => exportTables("Savdolar", $$("#sv-list table").map((el) => ({ el, name: "Savdolar" }))));
xlsBtn("#qt-f", () => exportTables("Qaytarishlar", $$("#qt-list table").map((el) => ({ el, name: "Qaytarishlar" }))));
xlsBtn("#rp-f", () => exportTables("Hisobot", $$("#rp-out .card").map((c) => ({ el: c.querySelector("table"), name: c.querySelector("h2")?.textContent })).filter((x) => x.el)));
(() => { const d = document.createElement("div"); d.className = "row end"; d.id = "db-xls"; $("#ad-qarz").prepend(d);
  xlsBtn("#db-xls", () => exportTables("Qarzdorlar", $$("#db-list table").map((el) => ({ el, name: "Qarzdorlar" })))); })();

async function fetchRows(table, cols, filter) {
  const out = []; const page = 1000;
  for (let from = 0; ; from += page) {
    let q = sb.from(table).select(cols).range(from, from + page - 1);
    if (filter) q = filter(q);
    const { data, error } = await q; if (error) throw error;
    out.push(...data); if (data.length < page) break;
  }
  return out;
}
async function ensureCatalog() { if (!S.list?.length) await K.loadCatalog(); }
function seg(id, onChange) {
  $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]"); if (!b) return;
    $$(id + " button").forEach((x) => x.classList.toggle("on", x === b)); onChange(b.dataset.v);
  });
}
const segVal = (id) => $(id + " .on")?.dataset.v;
const phoneNorm = (v) => { let p = String(v || "").replace(/[^\d+]/g, ""); if (!p) return ""; if (!p.startsWith("+")) p = "+998" + p.slice(-9); return p; };
// mahsulot qidiruvi (skaner yoki nom) — tanlov tugmalari bilan
function productPicker(input, sugg, onPick) {
  const el = $(input), box = $(sugg);
  const show = () => {
    const v = el.value.trim(); const pid = S.byBarcode?.get(v);
    const list = pid ? [S.products.get(pid)] : v.length > 1 ? K.search(v).slice(0, 8) : [];
    box.innerHTML = list.filter(Boolean).map((p) => `<button type="button" class="btn" data-pick="${p.id}">${esc(p.name)} · ${fmt(p.qty)} dn</button>`).join("");
  };
  el.addEventListener("input", show);
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return; e.preventDefault();
    const pid = S.byBarcode?.get(el.value.trim());
    if (pid) { onPick(S.products.get(pid)); el.value = ""; box.innerHTML = ""; return; }
    box.querySelector("[data-pick]")?.click();
  });
  box.addEventListener("click", (e) => {
    const b = e.target.closest("[data-pick]"); if (!b) return;
    onPick(S.products.get(Number(b.dataset.pick))); el.value = ""; box.innerHTML = ""; el.focus();
  });
}
// rasmni kichraytirish (chek uchun oq-qora)
function shrinkImage(file, maxW, gray, type = "image/png", q = 0.8) {
  return new Promise((res, rej) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const w = Math.min(maxW, img.width), h = Math.round(img.height * w / img.width);
      const c = document.createElement("canvas"); c.width = w; c.height = h; const x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
      if (gray) { const d = x.getImageData(0, 0, w, h); for (let i = 0; i < d.data.length; i += 4) { const g = d.data[i] * 0.3 + d.data[i + 1] * 0.59 + d.data[i + 2] * 0.11; d.data[i] = d.data[i + 1] = d.data[i + 2] = g; } x.putImageData(d, 0, 0); }
      URL.revokeObjectURL(url); res(c.toDataURL(type, q));
    };
    img.onerror = () => rej(new Error("Rasmni o'qib bo'lmadi")); img.src = url;
  });
}

// ================= KASSA: promo-kod va bron =================
$("#btn-promo").onclick = async () => {
  const t = K.cur(); if (!t.items.length) return toast("Avval tovar qo'shing", true);
  const base = K.tabTotals({ ...t, promo: null }).total; let checked = null;
  const SRC = { kiddytv: "Kiddy TV", birthday: "Tug'ilgan kun", manual: "Aksiya" };
  const res = await K.modal({ title: "Promo-kod", ok: "Qo'llash",
    body: `<p class="muted small">Kiddy TV yulduzlari, tug'ilgan kun tabrigi yoki aksiya kodi. Chek summasi: <b>${fmt(base)} so'm</b></p>
      <div class="pc-row"><input name="code" class="pc-code" placeholder="KOD" value="${esc(t.promo?.code || "")}" autocomplete="off" autocapitalize="characters" autofocus>
        <button type="button" class="btn" id="pc-check">Tekshirish</button></div>
      <div id="pc-res"></div>
      ${t.promo ? `<button type="button" class="btn link" id="pc-rm">Promo-kodni olib tashlash (${esc(t.promo.code)})</button>` : ""}`,
    onOpen: (f, finish) => {
      const check = async () => {
        const code = f.code.value.trim().toUpperCase(); if (!code) return null;
        $("#pc-res").innerHTML = `<p class="muted small">Tekshirilmoqda…</p>`;
        const { data, error } = await sb.rpc("promo_check", { p_code: code, p_sum: base });
        if (error) { checked = null; $("#pc-res").innerHTML = `<div class="pc-card bad"><b>Kod ishlamaydi</b><span>${esc(errText(error))}</span></div>`; return null; }
        checked = data;
        $("#pc-res").innerHTML = `<div class="pc-card ok"><div><b>${esc(data.code)}</b><span>${esc(SRC[data.source] || "Promo")} · ${data.kind === "percent" ? data.value + "%" : fmt(data.value) + " so'm"}</span></div>
          <div class="r"><small>Chegirma</small><b>−${fmt(data.discount)}</b><small>Yangi jami ${fmt(base - data.discount)}</small></div></div>`;
        return data;
      };
      $("#pc-check").onclick = check;
      f.code.oninput = () => { f.code.value = f.code.value.toUpperCase(); checked = null; $("#pc-res").innerHTML = ""; };
      $("#pc-rm")?.addEventListener("click", () => finish("rm"));
      f._check = check;
      if (t.promo) check();
    },
    onOk: async (f) => { const d = checked || (await f._check()); if (!d) throw new Error("Avval to'g'ri kod kiriting"); return d; } });
  if (!res) return;
  if (res === "rm") t.promo = null;
  else { t.promo = { code: res.code, kind: res.kind, value: Number(res.value) }; toast(`Promo-kod qo'llandi: −${fmt(res.discount)}`); }
  K.saveTabs(); K.renderCart(); K.renderTabs();
};
$("#promo-x").onclick = () => { const t = K.cur(); t.promo = null; K.saveTabs(); K.renderCart(); K.renderTabs(); };

$("#btn-bron").onclick = () => {
  const t = K.cur();
  if (!t.items.length) return toast("Bron uchun tovar qo'shing", true);
  if (!t.customer) return toast("Bron uchun mijozni tanlang (telefon)", true);
  if (t.reservation) return toast("Bu chek allaqachon brondan olingan", true);
  if (!K.needShift()) return;
  const tot = K.tabTotals(t).total; const due = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  K.openD2("Bron (tovarni ajratib qo'yish)", `<form id="bron-f" class="col gap">
    <p><b>${esc(t.customer.full_name)}</b> · ${t.items.length} xil tovar · ${fmt(tot)} so'm</p>
    <div class="row gap wrap end"><label>Olib ketish sanasi<input type="date" name="due" value="${due}"></label>
      <label>Avans, so'm<input type="number" name="amount" min="0" max="${tot}" value="0"></label>
      <label>To'lov turi<select name="method">${K.moneyMethods().map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join("")}</select></label></div>
    <label>Izoh<input name="note" placeholder="masalan: rangini almashtirmoqchi"></label>
    <p class="muted small">Tovar qoldiqdan ajratiladi — boshqa mijozga sotilmaydi. Olib ketganda bron kassaga yuklanadi va avans hisobga olinadi.</p>
    <p class="err" id="bron-err"></p><div class="row end"><button class="btn primary big">Bron qilish</button></div></form>`);
  $("#bron-f").onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; const amt = Number(f.amount.value) || 0;
    const { data, error } = await sb.rpc("reservation_create", { p: { client_uuid: uuid(), shift_id: S.shift.id, customer_id: t.customer.id,
      due_date: f.due.value, note: f.note.value, items: t.items.map((i) => ({ product_id: i.product_id, qty: i.qty })),
      payments: amt ? [{ method: f.method.value, amount_uzs: amt, given: amt }] : [] } });
    if (error) return ($("#bron-err").textContent = errText(error));
    K.d2.close();
    for (const i of t.items) { const p = S.products.get(i.product_id); if (p) p.qty -= i.qty; }
    K.printSlip("BRON #" + data.id, [[t.customer.full_name, t.customer.phone || ""], ...t.items.map((i) => [`${S.products.get(i.product_id)?.name} × ${i.qty}`, fmt((S.products.get(i.product_id)?.price || 0) * i.qty)]),
      ["Jami", fmt(data.total)], ["Avans", fmt(data.prepaid)], ["Qoldi", fmt(data.total - data.prepaid)], ["Olib ketish", f.due.value]]);
    K.closeTab(); toast(`Bron #${data.id} qilindi`);
  };
};
async function reservationToCart(id) {
  const { data: r, error } = await sb.from("reservations").select("id,prepaid,status,filial_id,customer_id,customers(id,full_name,phone,points,debt,level),reservation_items(product_id,qty)").eq("id", id).single();
  if (error) return toast(errText(error), true);
  if (r.status !== "active") return toast("Bron yopilgan", true);
  if (r.filial_id !== filialId()) return toast("Bron boshqa filialda", true);
  if (S.tabs.length >= K.MAX_TABS) return toast("Ochiq cheklar ko'p — birini yoping", true);
  const t = K.newTab();
  t.items = r.reservation_items.map((i) => ({ product_id: i.product_id, qty: Number(i.qty) }));
  t.customer = r.customers; t.reservation = { id: r.id, prepaid: Number(r.prepaid) };
  // bron qilingan tovar qoldiqdan allaqachon ajratilgan — ekranda manfiy ko'rinmasin
  for (const i of t.items) { const p = S.products.get(i.product_id); if (p) p.qty += i.qty; }
  S.tabs.push(t); K.goPage("kassa"); K.switchTab(S.tabs.length - 1);
  toast(`Bron #${r.id} kassaga olindi. Avans: ${fmt(r.prepaid)}`);
}

// ================= MIJOZLAR =================
let MJ_ROWS = [];
seg("#mj-seg", (v) => { $("#mj-list-s").hidden = v !== "list"; $("#mj-bron-s").hidden = v !== "bron"; $("#mj-tkun-s").hidden = v !== "tkun";
  if (v === "list") loadCustomers(); if (v === "bron") loadReservations(); if (v === "tkun") loadBirthdays(); });
K.pageHooks.mijoz = () => { const v = segVal("#mj-seg"); if (v === "bron") loadReservations(); else if (v === "tkun") loadBirthdays(); else loadCustomers(); };
let mjT; $("#mj-q").addEventListener("input", () => { clearTimeout(mjT); mjT = setTimeout(loadCustomers, 300); });
$("#mj-xls").onclick = () => exportRows("Mijozlar", ["Ism", "Telefon", "Daraja", "Jami xarid", "Ball", "Qarz", "Telegram", "Bolalar"],
  MJ_ROWS.map((c) => [c.full_name, c.phone, c.level, c.total_spent, c.points, c.debt, c.telegram_id ? "ha" : "", (c.children || []).map((x) => `${x.name || ""} ${x.birthday || ""}`).join("; ")]));
async function loadCustomers() {
  const q = $("#mj-q").value.trim().replace(/[%,()]/g, "");
  let req = sb.from("customers").select("id,full_name,phone,points,debt,level,total_spent,telegram_id,children").order("total_spent", { ascending: false }).limit(300);
  if (q) req = req.or(`full_name.ilike.%${q}%,phone.ilike.%${q.replace(/\D/g, "") || q}%`);
  const { data, error } = await req;
  if (error) return ($("#mj-list").innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  MJ_ROWS = data;
  $("#mj-list").innerHTML = data.length ? `<table class="tbl"><tr><th>Mijoz</th><th>Telefon</th><th>Daraja</th><th class="r">Jami xarid</th><th class="r">Ball</th><th class="r">Qarz</th><th>Bolalar</th><th></th></tr>
    ${data.map((c) => `<tr class="click" data-cid="${c.id}"><td><b>${esc(c.full_name)}</b></td><td>${esc(c.phone || "")}</td><td><span class="badge">${esc(c.level)}</span></td>
      <td class="r">${fmt(c.total_spent)}</td><td class="r">${fmt(c.points)}</td><td class="r">${Number(c.debt) ? `<b style="color:var(--red)">${fmt(c.debt)}</b>` : ""}</td>
      <td>${(c.children || []).map((x) => esc(x.name || "")).join(", ")}</td><td>${c.telegram_id ? `<span class="badge blue">Telegram</span>` : ""}</td></tr>`).join("")}</table>`
    : `<p class="muted">Topilmadi</p>`;
}
$("#mj-list").addEventListener("click", (e) => { const tr = e.target.closest("[data-cid]"); if (tr) openCustomer(Number(tr.dataset.cid)); });
$("#mj-new").onclick = () => customerForm(null);
function childRow(c = {}) {
  return `<div class="row gap child"><input placeholder="Ismi" value="${esc(c.name || "")}" data-c="name" class="grow">
    <input type="date" value="${esc(c.birthday || "")}" data-c="birthday"><select data-c="gender"><option value="">—</option>
    <option value="o'g'il" ${c.gender === "o'g'il" ? "selected" : ""}>o'g'il</option><option value="qiz" ${c.gender === "qiz" ? "selected" : ""}>qiz</option></select>
    <button type="button" class="btn link" data-rmchild>✕</button></div>`;
}
function customerForm(c) {
  K.openD2(c ? "Mijozni tahrirlash" : "Yangi mijoz", `<form id="cu-f" class="col gap">
    <div class="row gap wrap"><label class="grow">Ism familiya<input name="full_name" required value="${esc(c?.full_name || "")}"></label>
      <label>Telefon<input name="phone" value="${esc(c?.phone || "")}" placeholder="+998…"></label></div>
    <label>Izoh<input name="note" value="${esc(c?.note || "")}"></label>
    <h2>Bolalari (tug'ilgan kuniga sovg'a — Telegram orqali)</h2><div id="cu-kids">${(c?.children || []).map(childRow).join("")}</div>
    <button type="button" class="btn" id="cu-kid">+ Bola qo'shish</button>
    <p class="err" id="cu-err"></p><div class="row end"><button class="btn primary big">Saqlash</button></div></form>`);
  $("#cu-kid").onclick = () => $("#cu-kids").insertAdjacentHTML("beforeend", childRow());
  $("#cu-kids").onclick = (e) => { if (e.target.closest("[data-rmchild]")) e.target.closest(".child").remove(); };
  $("#cu-f").onsubmit = async (e) => {
    e.preventDefault(); const f = e.target;
    const children = $$("#cu-kids .child").map((r) => Object.fromEntries($$("[data-c]", r).map((x) => [x.dataset.c, x.value]))).filter((x) => x.name || x.birthday);
    const { data: id, error } = await sb.rpc("customer_save", { p: { id: c?.id ?? null, full_name: f.full_name.value, phone: phoneNorm(f.phone.value), note: f.note.value, children } });
    if (error) return ($("#cu-err").textContent = errText(error));
    toast("Saqlandi"); openCustomer(id); loadCustomers();
  };
}
async function openCustomer(id) {
  const { data: c, error } = await sb.rpc("customer_card", { p_id: id });
  if (error) return toast(errText(error), true);
  const nl = c.next_level;
  K.openD2(c.full_name, `<div class="kv cards">
      <div><span class="muted">Daraja</span><b>${esc(c.level)}</b><small class="muted">ball ×${c.level_info?.mult ?? 1}${nl ? ` · ${esc(nl.name)} uchun yana ${fmt(nl.min - c.total_spent)}` : ""}</small></div>
      <div><span class="muted">Jami xarid</span><b>${fmt(c.total_spent)}</b><small class="muted">${c.visits} marta${c.last_visit ? ", oxirgi " + K.dt(c.last_visit) : ""}</small></div>
      <div><span class="muted">Ball</span><b>${fmt(c.points)}</b></div><div><span class="muted">Qarz</span><b>${fmt(c.debt)}</b></div></div>
    <p>${esc(c.phone || "")} ${c.telegram_id ? `<span class="badge blue">Telegram ulangan</span>` : `<span class="muted small">Telegram ulanmagan — mijoz botga raqamini yuborsa ulanadi</span>`}</p>
    ${(c.children || []).length ? `<p>👶 ${c.children.map((x) => `${esc(x.name || "")}${x.birthday ? " (" + new Date(x.birthday).toLocaleDateString("ru-RU") + ")" : ""}`).join(", ")}</p>` : ""}
    ${c.note ? `<p class="muted">${esc(c.note)}</p>` : ""}
    <div class="row gap wrap"><button class="btn primary" id="cc-cart">Kassaga olish</button><button class="btn" id="cc-edit">Tahrirlash</button>
      ${Number(c.debt) > 0 ? `<button class="btn" id="cc-debt">Qarz to'lash</button>` : ""}</div>
    ${c.reservations.filter((r) => r.status === "active").length ? `<h2>Faol bronlar</h2>${c.reservations.filter((r) => r.status === "active").map((r) =>
      `<div class="row gap">Bron #${r.id} · avans ${fmt(r.prepaid)}${r.due_date ? " · " + r.due_date : ""} <button class="btn" data-rcart="${r.id}">Kassaga</button></div>`).join("")}` : ""}
    ${c.promos.length ? `<h2>Promo-kodlar</h2><p>${c.promos.map((p) => `<span class="badge ${p.used ? "" : "green"}">${esc(p.code)} ${p.kind === "percent" ? p.value + "%" : fmt(p.value)}</span>`).join(" ")}</p>` : ""}
    <h2>Xaridlar</h2>${c.receipts.length ? `<table class="tbl"><tr><th>Chek</th><th>Vaqt</th><th>Tovarlar</th><th class="r">Summa</th></tr>
      ${c.receipts.map((r) => `<tr class="click" data-open="${r.id}"><td>#${r.id}</td><td>${K.dt(r.created_at)}</td><td><small>${esc(r.items || "")}</small></td><td class="r">${fmt(r.total)}${r.status === "returned" ? ` <span class="badge red">qaytgan</span>` : ""}</td></tr>`).join("")}</table>` : `<p class="muted">Hali xarid yo'q</p>`}`);
  $("#cc-cart").onclick = () => { const t = K.cur(); t.customer = { id: c.id, full_name: c.full_name, phone: c.phone, points: c.points, debt: c.debt, level: c.level };
    K.saveTabs(); K.d2.close(); K.goPage("kassa"); K.renderCart(); K.renderTabs(); };
  $("#cc-edit").onclick = () => customerForm(c);
  if ($("#cc-debt")) $("#cc-debt").onclick = () => { K.d2.close(); K.openDebt(c); };
  $("#d2-body").onclick = (e) => {
    const o = e.target.closest("[data-open]"); if (o) return K.openReceipt(Number(o.dataset.open));
    const r = e.target.closest("[data-rcart]"); if (r) { K.d2.close(); reservationToCart(Number(r.dataset.rcart)); }
  };
}
async function loadReservations() {
  const { data, error } = await sb.from("reservations").select("id,created_at,due_date,prepaid,status,filial_id,note,customers(full_name,phone),reservation_items(name,qty,price)")
    .eq("status", "active").order("due_date");
  const box = $("#mj-bron");
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const today = K.todayStr();
  box.innerHTML = data.length ? `<table class="tbl"><tr><th>№</th><th>Mijoz</th><th>Tovarlar</th><th class="r">Summa</th><th class="r">Avans</th><th>Olib ketish</th><th></th></tr>
    ${data.map((r) => { const tot = r.reservation_items.reduce((a, i) => a + i.qty * i.price, 0); return `<tr><td>${r.id}</td>
      <td>${esc(r.customers?.full_name || "")}<br><small>${esc(r.customers?.phone || "")}</small></td>
      <td><small>${r.reservation_items.map((i) => `${esc(i.name)} ×${fmt(i.qty)}`).join("<br>")}</small>${r.note ? `<br><small class="muted">${esc(r.note)}</small>` : ""}</td>
      <td class="r">${fmt(tot)}</td><td class="r">${fmt(r.prepaid)}</td>
      <td>${r.due_date ? `<span class="badge ${r.due_date < today ? "red" : ""}">${r.due_date}</span>` : ""}</td>
      <td class="row gap">${r.filial_id === filialId() ? `<button class="btn primary" data-rcart="${r.id}">Sotish</button>` : `<span class="muted small">boshqa filial</span>`}
        <button class="btn" data-rcancel="${r.id}" data-prepaid="${r.prepaid}">Bekor</button></td></tr>`; }).join("")}</table>`
    : `<p class="muted">Faol bron yo'q</p>`;
}
$("#mj-bron").addEventListener("click", async (e) => {
  const s = e.target.closest("[data-rcart]"); if (s) return reservationToCart(Number(s.dataset.rcart));
  const c = e.target.closest("[data-rcancel]"); if (!c) return;
  const prepaid = Number(c.dataset.prepaid);
  if (prepaid && !K.needShift()) return;
  let method = "naqd";
  if (prepaid) {
    method = await K.modal({ title: "Bronni bekor qilish", ok: "Bekor qilish va pulni qaytarish", danger: true,
      body: `<p class="mdl-text">Avans <b>${fmt(prepaid)} so'm</b> mijozga qaytariladi, tovar qoldiqqa qaytadi.</p>
        <label>Pul qaytarish usuli<select name="m">${K.moneyMethods().map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join("")}</select></label>`,
      onOk: (f) => f.m.value });
    if (!method) return;
  } else if (!(await K.uiConfirm("Bron bekor qilinadi, tovar qoldiqqa qaytadi.", { title: "Bronni bekor qilish", ok: "Bekor qilish", danger: true }))) return;
  const { error } = await sb.rpc("reservation_cancel", { p_id: Number(c.dataset.rcancel), p_shift: S.shift?.id ?? null, p_refund_method: method });
  if (error) return toast(errText(error), true);
  toast("Bron bekor qilindi"); loadReservations(); K.loadCatalog();
});
async function loadBirthdays() {
  const rows = await fetchRows("customers", "id,full_name,phone,telegram_id,children", (q) => q.neq("children", "[]"));
  const now = new Date(); now.setHours(0, 0, 0, 0); const list = [];
  for (const c of rows) for (const ch of c.children || []) {
    if (!ch.birthday) continue; const b = new Date(ch.birthday);
    let nb = new Date(now.getFullYear(), b.getMonth(), b.getDate()); if (nb < now) nb.setFullYear(nb.getFullYear() + 1);
    const days = Math.round((nb - now) / 864e5); if (days > 45) continue;
    list.push({ c, ch, nb, days, age: nb.getFullYear() - b.getFullYear() });
  }
  list.sort((a, b) => a.days - b.days);
  $("#mj-tkun").innerHTML = list.length ? `<p class="muted small">Telegram ulangan mijozlarga tug'ilgan kundan ${S.settings.birthday_promo?.days_before ?? 7} kun oldin promo-kod avtomatik boradi.</p>
    <table class="tbl"><tr><th>Bola</th><th>Yoshi</th><th>Sana</th><th>Qolgan</th><th>Ota-ona</th><th>Telefon</th><th></th></tr>
    ${list.map((x) => `<tr class="click" data-cid="${x.c.id}"><td><b>${esc(x.ch.name || "")}</b> ${x.ch.gender ? `<small>(${esc(x.ch.gender)})</small>` : ""}</td><td>${x.age}</td>
      <td>${x.nb.toLocaleDateString("ru-RU")}</td><td>${x.days ? x.days + " kun" : "<b>bugun</b>"}</td><td>${esc(x.c.full_name)}</td><td>${esc(x.c.phone || "")}</td>
      <td>${x.c.telegram_id ? `<span class="badge blue">Telegram</span>` : `<span class="muted small">qo'ng'iroq qiling</span>`}</td></tr>`).join("")}</table>`
    : `<p class="muted">Yaqin 45 kunda tug'ilgan kun yo'q. Mijoz kartasiga bolalar ma'lumotini kiriting.</p>`;
}
$("#mj-tkun").addEventListener("click", (e) => { const tr = e.target.closest("[data-cid]"); if (tr) openCustomer(Number(tr.dataset.cid)); });

// ================= OMBOR =================
seg("#om-seg", (v) => omTab(v));
function omTab(v) {
  $$("#p-ombor .ad").forEach((s) => (s.hidden = s.id !== "om-" + v));
  ({ qoldiq: loadStock, inv: loadInv, kochir: loadTransfers, chiqim: loadWriteoffs, yorliq: renderLabels })[v]?.();
}
K.pageHooks.ombor = async () => { await ensureCatalog(); omTab(segVal("#om-seg") || "qoldiq"); };

let STOCK = new Map();
async function loadStock() {
  const box = $("#om-list"); box.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  try {
    const rows = await fetchRows("stock", "product_id,qty,reserved,min_qty,shelf", (q) => q.eq("filial_id", filialId()));
    STOCK = new Map(rows.map((r) => [r.product_id, r]));
  } catch (e) { box.innerHTML = `<p class="err">${esc(errText(e))}</p>`; return; }
  renderStock();
}
function stockRows() {
  const q = $("#om-q").value.trim(); const only = $("#om-only").checked;
  const pid = S.byBarcode?.get(q);
  let list = pid ? [S.products.get(pid)] : q ? K.search(q) : S.list;
  return list.filter(Boolean).map((p) => ({ p, s: STOCK.get(p.id) || { qty: 0, reserved: 0, min_qty: null, shelf: null } }))
    .filter((x) => !only || Number(x.s.qty) > 0);
}
function renderStock() {
  const rows = stockRows(); const mgr = can("rahbar", "mudir");
  const show = rows.slice(0, 300);
  const dflt = Number(S.settings.low_stock_default ?? 2);
  $("#om-list").innerHTML = `<p class="muted small">${rows.length} ta tovar${rows.length > 300 ? " (birinchi 300 tasi ko'rsatildi — qidiruvdan foydalaning)" : ""}</p>
    <table class="tbl"><tr><th>Tovar</th><th class="r">Qoldiq</th><th class="r">Bron</th><th>Min</th><th>Tokcha</th><th class="r">Narx</th><th>Kafolat, oy</th></tr>
    ${show.map(({ p, s }) => { const free = Number(s.qty) - Number(s.reserved); const low = free <= Number(s.min_qty ?? dflt);
      return `<tr data-pid="${p.id}"><td>${esc(p.name)}<br><small class="muted">${esc(p.sku || "")}</small></td>
      <td class="r"><b style="${low ? "color:var(--red)" : ""}">${fmt(s.qty)}</b></td><td class="r">${Number(s.reserved) ? fmt(s.reserved) : ""}</td>
      <td>${mgr ? `<input type="number" min="0" data-min value="${s.min_qty ?? ""}" placeholder="${dflt}" style="width:70px">` : esc(s.min_qty ?? "")}</td>
      <td><input data-shelf value="${esc(s.shelf || "")}" style="width:80px" ${can("omborchi", "mudir", "rahbar") ? "" : "disabled"}></td>
      <td class="r">${p.price != null ? fmt(p.price) : "—"}</td>
      <td>${mgr ? `<input type="number" min="0" data-war value="${p.warranty_months ?? ""}" style="width:70px">` : esc(p.warranty_months ?? "")}</td></tr>`; }).join("")}</table>`;
}
let omT; $("#om-q").addEventListener("input", () => { clearTimeout(omT); omT = setTimeout(renderStock, 200); });
$("#om-only").onchange = renderStock;
$("#om-xls").onclick = () => exportRows("Qoldiq", ["Tovar", "Artikul", "Qoldiq", "Bron", "Min", "Tokcha", "Narx", "Kafolat (oy)"],
  stockRows().map(({ p, s }) => [p.name, p.sku, s.qty, s.reserved, s.min_qty, s.shelf, p.price, p.warranty_months]));
$("#om-list").addEventListener("change", async (e) => {
  const tr = e.target.closest("[data-pid]"); if (!tr) return; const pid = Number(tr.dataset.pid); let r;
  if (e.target.dataset.min !== undefined) r = await sb.rpc("set_min_qty", { p_product: pid, p_filial: filialId(), p_min: e.target.value === "" ? null : Number(e.target.value) });
  else if (e.target.dataset.war !== undefined) { r = await sb.rpc("set_warranty", { p_product: pid, p_months: Number(e.target.value) || 0 }); if (!r.error) S.products.get(pid).warranty_months = Number(e.target.value) || null; }
  else if (e.target.dataset.shelf !== undefined) { r = await sb.from("stock").update({ shelf: e.target.value || null }).eq("product_id", pid).eq("filial_id", filialId()); if (!r.error) S.products.get(pid).shelf = e.target.value; }
  else return;
  if (r.error) toast(errText(r.error), true); else toast("Saqlandi");
});

// ---- inventarizatsiya ----
let INV = null;
async function loadInv() {
  const box = $("#om-inv");
  const { data: open } = await sb.from("inventories").select("*").eq("filial_id", filialId()).eq("status", "open").maybeSingle();
  INV = open;
  const { data: hist } = await sb.from("inventories").select("id,kind,status,created_at,finished_at,diff_qty,diff_cost,diff_sum,note").eq("filial_id", filialId()).neq("status", "open").order("id", { ascending: false }).limit(20);
  const histHtml = `<div class="card"><h2>Oldingi inventarizatsiyalar</h2>${hist?.length ? `<table class="tbl"><tr><th>№</th><th>Turi</th><th>Sana</th><th>Holat</th><th class="r">Farq, dona</th>${can("rahbar") ? `<th class="r">Farq, tannarx</th>` : ""}<th class="r">Farq, narx</th><th>Izoh</th></tr>
    ${hist.map((i) => `<tr><td>${i.id}</td><td>${i.kind === "full" ? "To'liq" : "Qisman"}</td><td>${K.dt(i.created_at)}</td><td>${i.status === "done" ? "yakunlangan" : "bekor"}</td>
      <td class="r">${fmt(i.diff_qty)}</td>${can("rahbar") ? `<td class="r">${fmt(i.diff_cost)}</td>` : ""}<td class="r">${fmt(i.diff_sum)}</td><td>${esc(i.note || "")}</td></tr>`).join("")}</table>` : `<p class="muted">Hali yo'q</p>`}</div>`;
  if (!open) {
    box.innerHTML = (can("rahbar", "mudir", "omborchi") ? `<form id="inv-start" class="card row gap wrap end">
      <label>Turi<select name="kind"><option value="full">To'liq (sanalmagan tovar 0 bo'ladi)</option><option value="partial">Qisman (faqat sanalganlar)</option></select></label>
      <label class="grow">Izoh<input name="note" placeholder="masalan: boshlang'ich qoldiq"></label><button class="btn primary">Inventarizatsiyani boshlash</button></form>
      <div class="card small muted">Birinchi marta <b>to'liq</b> inventarizatsiya qiling — bu kassaning boshlang'ich qoldig'i bo'ladi. Sanash vaqtida bir nechta xodim bir vaqtda skanerlashi mumkin.</div>`
      : `<div class="card muted">Ochiq inventarizatsiya yo'q.</div>`) + histHtml;
    $("#inv-start")?.addEventListener("submit", async (e) => {
      e.preventDefault(); const f = e.target;
      if (f.kind.value === "full" && !(await K.uiConfirm("To'liq inventarizatsiyada sanalmagan tovarlar qoldig'i 0 ga tushadi.", { title: "To'liq inventarizatsiya", ok: "Boshlash" }))) return;
      const { error } = await sb.rpc("inv_start", { p_kind: f.kind.value, p_note: f.note.value });
      if (error) return toast(errText(error), true); loadInv();
    });
    return;
  }
  box.innerHTML = `<div class="card">
      <div class="row between wrap gap"><h2>Inventarizatsiya #${open.id} · ${open.kind === "full" ? "to'liq" : "qisman"} · ${K.dt(open.created_at)}</h2>
        <div class="row gap">${can("rahbar", "mudir") ? `<button class="btn primary" id="inv-finish">Yakunlash</button><button class="btn" id="inv-cancel">Bekor qilish</button>` : ""}
        <button class="btn" id="inv-xls">Excel</button></div></div>
      <div class="row gap wrap end"><label class="grow">Skanerlang (har skaner +1) yoki nomini yozing<input id="inv-q" autocomplete="off"></label>
        <label class="row gap small"><input type="checkbox" id="inv-set"> Sonini qo'lda kiritish</label></div>
      <div id="inv-sugg" class="row gap wrap"></div>
      <div class="kv" id="inv-sum"></div>
    </div><div class="card" id="inv-items"></div>` + histHtml;
  productPicker("#inv-q", "#inv-sugg", async (p) => {
    let qty = 1, mode = "add";
    if ($("#inv-set").checked) { const v = await K.uiPrompt("Sanalgan son", { title: p.name, type: "number", inputmode: "numeric" }); if (v == null) return; qty = Number(v); mode = "set"; }
    const { data, error } = await sb.rpc("inv_count", { p_inv: open.id, p_product: p.id, p_qty: qty, p_mode: mode });
    if (error) return toast(errText(error), true);
    toast(`${p.name}: ${fmt(data)} dona`); beep(); loadInvItems();
  });
  $("#inv-finish")?.addEventListener("click", async () => {
    if (!(await K.uiConfirm("Inventarizatsiya yakunlanadi va qoldiqlar sanalgan songa o'zgaradi.", { title: "Inventarizatsiyani yakunlash", ok: "Yakunlash" }))) return;
    const { data, error } = await sb.rpc("inv_finish", { p_inv: open.id });
    if (error) return toast(errText(error), true);
    toast(`Yakunlandi: ${data.changed} ta tovar o'zgardi, farq ${fmt(data.diff_sum)} so'm`); await K.loadCatalog(); loadInv();
  });
  $("#inv-cancel")?.addEventListener("click", async () => { if (!(await K.uiConfirm("Sanalganlar saqlanmaydi.", { title: "Inventarizatsiyani bekor qilish", ok: "Bekor qilish", danger: true }))) return;
    const { error } = await sb.rpc("inv_cancel", { p_inv: open.id }); if (error) return toast(errText(error), true); loadInv(); });
  $("#inv-xls").onclick = () => exportTables("Inventarizatsiya " + open.id, $$("#inv-items table").map((el) => ({ el, name: "Sanash" })));
  $("#inv-q").focus(); loadInvItems();
}
async function loadInvItems() {
  if (!INV) return;
  const rows = await fetchRows("inventory_items", "product_id,expected,counted,updated_at", (q) => q.eq("inventory_id", INV.id).order("updated_at", { ascending: false }));
  let plus = 0, minus = 0;
  rows.forEach((r) => { const d = r.counted - r.expected; const pr = S.products.get(r.product_id)?.price || 0; if (d > 0) plus += d * pr; else minus += d * pr; });
  $("#inv-sum").innerHTML = `<div><span class="muted">Sanalgan tovar</span><b>${rows.length}</b></div><div><span class="muted">Ortiqcha (narxda)</span><b>${fmt(plus)}</b></div>
    <div><span class="muted">Kamomad (narxda)</span><b style="color:var(--red)">${fmt(minus)}</b></div><div><span class="muted">Jami dona</span><b>${fmt(rows.reduce((a, r) => a + Number(r.counted), 0))}</b></div>`;
  $("#inv-items").innerHTML = rows.length ? `<table class="tbl"><tr><th>Tovar</th><th class="r">Hisobda edi</th><th class="r">Sanaldi</th><th class="r">Farq</th><th></th></tr>
    ${rows.map((r) => { const d = r.counted - r.expected; return `<tr><td>${esc(S.products.get(r.product_id)?.name || r.product_id)}</td><td class="r">${fmt(r.expected)}</td>
      <td class="r"><b>${fmt(r.counted)}</b></td><td class="r" style="color:${d < 0 ? "var(--red)" : d > 0 ? "var(--green)" : "inherit"}">${d > 0 ? "+" : ""}${fmt(d)}</td>
      <td><button class="btn link" data-fix="${r.product_id}">tuzatish</button></td></tr>`; }).join("")}</table>` : `<p class="muted">Hali hech narsa sanalmagan</p>`;
}
$("#om-inv").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-fix]"); if (!b || !INV) return;
  const v = await K.uiPrompt("To'g'ri son", { title: "Sonni tuzatish", type: "number", inputmode: "numeric" }); if (v == null) return;
  const { error } = await sb.rpc("inv_count", { p_inv: INV.id, p_product: Number(b.dataset.fix), p_qty: Number(v), p_mode: "set" });
  if (error) return toast(errText(error), true); loadInvItems();
});
function beep() { try { const a = new AudioContext(); const o = a.createOscillator(); o.frequency.value = 880; o.connect(a.destination); o.start(); o.stop(a.currentTime + 0.07); } catch {} }

// ---- ko'chirish ----
let TR_ITEMS = [];
async function loadTransfers() {
  await K.ensureFilials(); const F = K.getFilials();
  const { data } = await sb.from("transfers").select("id,from_filial,to_filial,status,note,created_at,received_at,transfer_items(product_id,name,qty,qty_received)").order("id", { ascending: false }).limit(60);
  const fn = (id) => F.find((f) => f.id === id)?.name || id;
  const incoming = (data || []).filter((t) => t.status === "sent" && (t.to_filial === filialId() || can("rahbar")));
  const canSend = can("rahbar", "mudir", "omborchi");
  $("#om-kochir").innerHTML = (incoming.length ? `<div class="card"><h2>Qabul qilish kutilmoqda</h2>${incoming.map((t) => `<div class="row between wrap gap" style="padding:6px 0;border-top:1px solid var(--line)">
      <span><b>#${t.id}</b> ${esc(fn(t.from_filial))} → ${esc(fn(t.to_filial))} · ${t.transfer_items.length} xil, ${fmt(t.transfer_items.reduce((a, i) => a + Number(i.qty), 0))} dona · ${K.dt(t.created_at)}</span>
      <span class="row gap"><button class="btn primary" data-recv="${t.id}">Qabul qilish</button>${can("rahbar", "mudir") ? `<button class="btn" data-trcancel="${t.id}">Bekor</button>` : ""}</span></div>`).join("")}</div>` : "")
    + (canSend ? `<form id="tr-form" class="card col gap"><h2>Yangi ko'chirish</h2>
      <div class="row gap wrap end">${can("rahbar") ? `<label>Qayerdan<select name="from">${F.map((f) => `<option value="${f.id}" ${f.id === filialId() ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select></label>` : ""}
        <label>Qayerga<select name="to">${F.filter((f) => f.id !== filialId()).map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select></label>
        <label class="grow">Tovar (skaner yoki nom)<input id="tr-q" autocomplete="off"></label></div>
      <div id="tr-sugg" class="row gap wrap"></div><table class="tbl" id="tr-items"></table>
      <div class="row gap"><label class="grow">Izoh<input name="note"></label><button class="btn primary">Jo'natish</button></div></form>` : "")
    + `<div class="card"><h2>Tarix</h2><table class="tbl"><tr><th>№</th><th>Yo'nalish</th><th>Tovarlar</th><th>Holat</th><th>Sana</th></tr>
      ${(data || []).map((t) => `<tr><td>${t.id}</td><td>${esc(fn(t.from_filial))} → ${esc(fn(t.to_filial))}</td>
        <td><small>${t.transfer_items.map((i) => `${esc(i.name)} ×${fmt(i.qty)}${i.qty_received != null && Number(i.qty_received) !== Number(i.qty) ? ` <b style="color:var(--red)">(keldi ${fmt(i.qty_received)})</b>` : ""}`).join("<br>")}</small></td>
        <td>${{ sent: `<span class="badge blue">yo'lda</span>`, received: `<span class="badge green">qabul qilindi</span>`, cancelled: `<span class="badge">bekor</span>` }[t.status]}</td><td>${K.dt(t.created_at)}</td></tr>`).join("")}</table></div>`;
  TR_ITEMS = []; renderTrItems();
  if (canSend) {
    productPicker("#tr-q", "#tr-sugg", (p) => { const x = TR_ITEMS.find((i) => i.product_id === p.id); if (x) x.qty++; else TR_ITEMS.push({ product_id: p.id, name: p.name, qty: 1 }); renderTrItems(); });
    $("#tr-form").onsubmit = async (e) => {
      e.preventDefault(); const f = e.target; if (!TR_ITEMS.length) return toast("Tovar qo'shing", true);
      const { data: id, error } = await sb.rpc("transfer_send", { p: { from_filial: f.from ? Number(f.from.value) : null, to_filial: Number(f.to.value), note: f.note.value,
        items: TR_ITEMS.map((i) => ({ product_id: i.product_id, qty: i.qty })) } });
      if (error) return toast(errText(error), true);
      K.printSlip("KO'CHIRISH #" + id, [["Qayerga", fn(Number(f.to.value))], ...TR_ITEMS.map((i) => [i.name, "× " + i.qty])]);
      toast(`Ko'chirish #${id} jo'natildi`); await K.loadCatalog(); loadTransfers();
    };
  }
}
function renderTrItems() {
  const t = $("#tr-items"); if (!t) return;
  t.innerHTML = TR_ITEMS.length ? `<tr><th>Tovar</th><th>Soni</th><th class="r">Qoldiq</th><th></th></tr>` + TR_ITEMS.map((i, k) =>
    `<tr><td>${esc(i.name)}</td><td><input type="number" min="1" value="${i.qty}" data-trq="${k}" style="width:80px"></td><td class="r">${fmt(S.products.get(i.product_id)?.qty)}</td>
     <td><button type="button" class="btn link" data-trrm="${k}">✕</button></td></tr>`).join("") : "";
}
$("#om-kochir").addEventListener("input", (e) => { if (e.target.dataset.trq) TR_ITEMS[e.target.dataset.trq].qty = Math.max(1, Number(e.target.value) || 1); });
$("#om-kochir").addEventListener("click", async (e) => {
  const rm = e.target.closest("[data-trrm]"); if (rm) { TR_ITEMS.splice(Number(rm.dataset.trrm), 1); return renderTrItems(); }
  const c = e.target.closest("[data-trcancel]");
  if (c) { if (!(await K.uiConfirm("Tovar jo'natgan filialga qaytadi.", { title: "Ko'chirishni bekor qilish", ok: "Bekor qilish", danger: true }))) return;
    const { error } = await sb.rpc("transfer_cancel", { p_id: Number(c.dataset.trcancel) }); if (error) return toast(errText(error), true); return loadTransfers(); }
  const r = e.target.closest("[data-recv]"); if (!r) return;
  const { data: t } = await sb.from("transfers").select("id,transfer_items(product_id,name,qty)").eq("id", Number(r.dataset.recv)).single();
  K.openD2(`Ko'chirish #${t.id} ni qabul qilish`, `<form id="rcv-f" class="col gap"><p class="muted small">Har bir tovarni sanab, kelgan sonini yozing. Farq bo'lsa rahbarga xabar boradi.</p>
    <table class="tbl"><tr><th>Tovar</th><th class="r">Jo'natildi</th><th>Keldi</th></tr>${t.transfer_items.map((i) => `<tr><td>${esc(i.name)}</td><td class="r">${fmt(i.qty)}</td>
    <td><input type="number" min="0" value="${i.qty}" data-rq="${i.product_id}" style="width:90px"></td></tr>`).join("")}</table>
    <div class="row end"><button class="btn primary big">Qabul qilish</button></div></form>`);
  $("#rcv-f").onsubmit = async (ev) => {
    ev.preventDefault();
    const items = $$("#rcv-f [data-rq]").map((x) => ({ product_id: Number(x.dataset.rq), qty_received: Number(x.value) || 0 }));
    const { data, error } = await sb.rpc("transfer_receive", { p_id: t.id, p_items: items });
    if (error) return toast(errText(error), true);
    K.d2.close(); toast(data.diff ? `Qabul qilindi, farq ${fmt(data.diff)} dona — rahbarga xabar berildi` : "Qabul qilindi"); await K.loadCatalog(); loadTransfers();
  };
});

// ---- hisobdan chiqarish ----
let WO_ITEMS = [], WO_PHOTO = "";
async function loadWriteoffs() {
  const { data } = await sb.from("writeoffs").select("id,filial_id,status,reason,photo,total_cost,created_at,decided_at,writeoff_items(name,qty,cost)").order("id", { ascending: false }).limit(60);
  const pend = (data || []).filter((w) => w.status === "pending");
  $("#om-chiqim").innerHTML = `<form id="wo-form" class="card col gap"><h2>Hisobdan chiqarish so'rovi</h2>
      <div class="row gap wrap end"><label class="grow">Tovar (skaner yoki nom)<input id="wo-q" autocomplete="off"></label>
        <label>Sabab<select name="reason"><option>Singan / buzilgan</option><option>Nuqsonli (zavod)</option><option>Yo'qolgan</option><option>Namuna / vitrina</option><option>Muddati o'tgan</option><option>Boshqa</option></select></label>
        <label>Rasm (ixtiyoriy)<input type="file" name="photo" accept="image/*" capture="environment"></label></div>
      <div id="wo-sugg" class="row gap wrap"></div><table class="tbl" id="wo-items"></table>
      <div class="row gap"><label class="grow">Izoh<input name="note"></label><button class="btn primary">So'rov yuborish</button></div>
      <p class="muted small">Qoldiqdan faqat rahbar tasdiqlagandan keyin chiqariladi.</p></form>
    ${pend.length ? `<div class="card"><h2>Tasdiq kutilmoqda</h2>${woTable(pend, can("rahbar"))}</div>` : ""}
    <div class="card"><h2>Tarix</h2>${woTable((data || []).filter((w) => w.status !== "pending"), false)}</div>`;
  WO_ITEMS = []; WO_PHOTO = ""; renderWoItems();
  productPicker("#wo-q", "#wo-sugg", (p) => { const x = WO_ITEMS.find((i) => i.product_id === p.id); if (x) x.qty++; else WO_ITEMS.push({ product_id: p.id, name: p.name, qty: 1 }); renderWoItems(); });
  $("#wo-form").photo.onchange = async (e) => { const f = e.target.files[0]; if (f) WO_PHOTO = await shrinkImage(f, 640, false, "image/jpeg", 0.6); };
  $("#wo-form").onsubmit = async (e) => {
    e.preventDefault(); const f = e.target; if (!WO_ITEMS.length) return toast("Tovar qo'shing", true);
    const { error } = await sb.rpc("writeoff_create", { p: { reason: f.reason.value + (f.note.value ? ": " + f.note.value : ""), photo: WO_PHOTO,
      items: WO_ITEMS.map((i) => ({ product_id: i.product_id, qty: i.qty })) } });
    if (error) return toast(errText(error), true); toast("So'rov rahbarga yuborildi"); loadWriteoffs();
  };
}
function woTable(list, decide) {
  return list.length ? `<table class="tbl"><tr><th>№</th><th>Sana</th><th>Tovarlar</th><th>Sabab</th>${can("rahbar") ? `<th class="r">Tannarx</th>` : ""}<th>Holat</th><th></th></tr>
    ${list.map((w) => `<tr><td>${w.id}</td><td>${K.dt(w.created_at)}</td><td><small>${w.writeoff_items.map((i) => `${esc(i.name)} ×${fmt(i.qty)}`).join("<br>")}</small></td>
      <td>${esc(w.reason)}${w.photo ? `<br><a href="#" data-photo="${w.id}">rasm</a>` : ""}</td>${can("rahbar") ? `<td class="r">${fmt(w.total_cost)}</td>` : ""}
      <td>${{ pending: `<span class="badge blue">kutilmoqda</span>`, approved: `<span class="badge red">chiqarildi</span>`, rejected: `<span class="badge">rad etildi</span>` }[w.status]}</td>
      <td>${decide ? `<span class="row gap"><button class="btn primary" data-wo="${w.id}" data-ok="1">Tasdiqlash</button><button class="btn" data-wo="${w.id}" data-ok="0">Rad etish</button></span>` : ""}</td></tr>`).join("")}</table>`
    : `<p class="muted">Yo'q</p>`;
}
function renderWoItems() {
  const t = $("#wo-items"); if (!t) return;
  t.innerHTML = WO_ITEMS.length ? `<tr><th>Tovar</th><th>Soni</th><th></th></tr>` + WO_ITEMS.map((i, k) =>
    `<tr><td>${esc(i.name)}</td><td><input type="number" min="1" value="${i.qty}" data-woq="${k}" style="width:80px"></td><td><button type="button" class="btn link" data-worm="${k}">✕</button></td></tr>`).join("") : "";
}
$("#om-chiqim").addEventListener("input", (e) => { if (e.target.dataset.woq) WO_ITEMS[e.target.dataset.woq].qty = Math.max(1, Number(e.target.value) || 1); });
$("#om-chiqim").addEventListener("click", async (e) => {
  const rm = e.target.closest("[data-worm]"); if (rm) { WO_ITEMS.splice(Number(rm.dataset.worm), 1); return renderWoItems(); }
  const ph = e.target.closest("[data-photo]");
  if (ph) { e.preventDefault(); const { data } = await sb.from("writeoffs").select("photo").eq("id", Number(ph.dataset.photo)).single(); return K.openD2("Rasm", `<img src="${esc(data.photo)}" style="max-width:100%">`); }
  const b = e.target.closest("[data-wo]"); if (!b) return;
  const ok = b.dataset.ok === "1";
  if (!(await K.uiConfirm(ok ? "Tovar qoldiqdan chiqariladi." : "Hisobdan chiqarish so'rovi rad etiladi.", { title: ok ? "Hisobdan chiqarish" : "So'rovni rad etish", ok: ok ? "Tasdiqlash" : "Rad etish", danger: !ok }))) return;
  const { error } = await sb.rpc("writeoff_decide", { p_id: Number(b.dataset.wo), p_approve: ok });
  if (error) return toast(errText(error), true); toast(ok ? "Hisobdan chiqarildi" : "Rad etildi"); await K.loadCatalog(); loadWriteoffs();
});

// ---- narx yorliqlari ----
let LABELS = [];
let labelsInit = false;
function renderLabels() {
  if (!labelsInit) {
    labelsInit = true;
    productPicker("#yl-q", "#yl-sugg", (p) => { const x = LABELS.find((i) => i.id === p.id); if (x) x.n++; else LABELS.push({ id: p.id, n: 1 }); renderLabels(); });
  }
  $("#yl-items").innerHTML = LABELS.length ? `<tr><th>Tovar</th><th class="r">Narx</th><th>Nechta</th><th></th></tr>` + LABELS.map((l, k) => { const p = S.products.get(l.id);
    return `<tr><td>${esc(p?.name)}</td><td class="r">${p?.price != null ? fmt(p.price) : "<b style='color:var(--red)'>narx yo'q</b>"}</td>
      <td><input type="number" min="1" value="${l.n}" data-yln="${k}" style="width:70px"></td><td><button class="btn link" data-ylrm="${k}">✕</button></td></tr>`; }).join("")
    : `<tr><td class="muted">Tovarlarni skanerlang yoki qidiring. Narxi o'zgargan tovarlarni bitta tugma bilan qo'shish mumkin.</td></tr>`;
}
$("#yl-items").addEventListener("input", (e) => { if (e.target.dataset.yln) LABELS[e.target.dataset.yln].n = Math.max(1, Number(e.target.value) || 1); });
$("#yl-items").addEventListener("click", (e) => { const b = e.target.closest("[data-ylrm]"); if (b) { LABELS.splice(Number(b.dataset.ylrm), 1); renderLabels(); } });
$("#yl-low").onclick = async () => {
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const { data } = await sb.from("store_prices").select("product_id").eq("filial_id", filialId()).gte("updated_at", since).limit(500);
  (data || []).forEach((r) => { if (!LABELS.find((l) => l.id === r.product_id)) LABELS.push({ id: r.product_id, n: 1 }); });
  renderLabels(); toast(`${data?.length || 0} ta tovar qo'shildi`);
};
// yorliq o'lchami: tanlov va o'zim kiritgan o'lcham eslab qolinadi
try { const sv = JSON.parse(localStorage.getItem("kp_lbl") || "{}"); if (sv.size) $("#yl-size").value = sv.size; if (sv.w) $("#yl-w").value = sv.w; if (sv.h) $("#yl-h").value = sv.h; } catch { /* yo'q */ }
const lblSave = () => { $("#yl-custom").hidden = $("#yl-size").value !== "custom"; try { localStorage.setItem("kp_lbl", JSON.stringify({ size: $("#yl-size").value, w: $("#yl-w").value, h: $("#yl-h").value })); } catch { /* yo'q */ } };
["#yl-size", "#yl-w", "#yl-h"].forEach((s) => $(s).addEventListener("change", lblSave)); lblSave();
$("#yl-print").onclick = async () => {
  const list = LABELS.map((l) => ({ p: S.products.get(l.id), n: l.n })).filter((x) => x.p?.price != null);
  if (!list.length) return toast("Narxi bor tovar tanlanmagan", true);
  await loadScript(BC_URL);
  const size = $("#yl-size").value;
  const barcodeOf = (p) => [...S.byBarcode.entries()].find(([, id]) => id === p.id)?.[0] || String(p.id).padStart(8, "0");
  const cards = list.flatMap(({ p, n }) => Array.from({ length: n }, () => p)).map((p) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    try { window.JsBarcode(svg, barcodeOf(p), { format: "CODE128", height: 28, width: 1.3, fontSize: 10, margin: 0 }); } catch { /* noto'g'ri kod */ }
    return `<div class="lbl"><div class="lbl-shop">KIDDY TOYS</div><div class="lbl-nm">${esc(p.name)}</div>
      <div class="lbl-pr">${fmt(p.price)} <small>so'm</small></div><div class="lbl-bc">${svg.outerHTML}</div></div>`;
  }).join("");
  let page, extra = "", cls = "s-" + size;
  if (size === "A4") page = "A4";
  else {
    const [w, h] = size === "custom" ? [Number($("#yl-w").value), Number($("#yl-h").value)] : size.split("x").map(Number);
    if (!(w >= 15 && w <= 120 && h >= 10 && h <= 120)) return toast("O'lcham 15–120 mm oralig'ida bo'lsin", true);
    page = `${w}mm ${h}mm`; cls = "s-roll";
    const pr = Math.max(9, Math.min(20, Math.round(Math.min(w * 0.3, h * 0.45)))); const small = h < 25;
    extra = `.s-roll .lbl{width:${w}mm;height:${h}mm;page-break-after:always;break-after:page;padding:${small ? "0.8mm 1mm" : "1.5mm 2mm"}}
      .s-roll .lbl-pr{font-size:${pr}pt} .s-roll .lbl-nm{font-size:${small ? 6.5 : 8}pt} .s-roll .lbl-shop{${small ? "display:none" : ""}}
      .s-roll .lbl-bc svg{max-height:${Math.max(5, h * 0.3)}mm}`;
  }
  $("#print-area").innerHTML = `<style>@page{size:${page};margin:${size === "A4" ? "8mm" : "0"}}${extra}</style><div class="labels ${cls}">${cards}</div>`;
  $("#print-area").classList.add("lbl-mode");
  setTimeout(() => { K.printArea(); setTimeout(() => $("#print-area").classList.remove("lbl-mode"), 2500); }, 100);
};

// ================= CHEK (shablon bilan) =================
async function qrData(text, cell = 3) {
  await loadScript(QR_URL);
  const q = window.qrcode(0, "M"); q.addData(text); q.make(); return q.createDataURL(cell, 0);
}
const rateUrl = (id, token) => new URL(`baho.html?r=${id}&t=${token}`, location.href).href;
async function receiptHtml(t, c, id, pts, opt = {}) {
  const T = S.settings.receipt_template || {};
  const sub = t.items.reduce((s, i) => s + i.price * i.qty, 0);
  const disc = Math.min(t.discount || 0, sub); const promo = t.promo_disc || 0;
  const total = sub - disc - promo; const date = new Date(opt.date || Date.now());
  const qrs = [];
  if (T.rate_qr !== false && id && opt.token) qrs.push({ label: "Sotuvchini baholang", img: await qrData(rateUrl(id, opt.token)) });
  for (const q of T.qr || []) if (q.url) qrs.push({ label: q.label, img: await qrData(q.url) });
  const war = t.items.filter((i) => i.warranty);
  return `${T.bg ? `<img class="r-bg" src="${T.bg}" style="opacity:${Number(T.bg_opacity ?? 0.08)}">` : ""}
    ${T.logo ? `<div class="r-c"><img class="r-logo" src="${T.logo}"></div>` : `<div class="r-c r-big">KIDDY TOYS</div>`}
    <div class="r-c">${esc(S.filial?.name || "")}${S.filial?.phone ? " · " + esc(S.filial.phone) : ""}</div>
    ${T.header ? `<div class="r-c r-pre">${esc(T.header)}</div>` : ""}
    ${opt.copy ? `<div class="r-c r-big">NUSXA</div>` : ""}
    <div class="r-c">Chek ${id ? "#" + id : "(offlayn)"} · ${date.toLocaleString("ru-RU")}</div>
    <div class="r-c">Kassir: ${esc(opt.cashier || S.me?.full_name || "")}</div>
    <div class="r-hr"></div>
    ${t.items.map((i) => `<div>${esc(i.name)}</div><div class="r-row"><span>${i.qty} × ${fmt(i.price)}</span><span>${fmt(i.qty * i.price)}</span></div>${i.disc ? `<div class="r-row r-sm"><span>  chegirma</span><span>−${fmt(i.disc)}</span></div>` : ""}`).join("")}
    <div class="r-hr"></div>
    ${disc ? `<div class="r-row"><span>Chegirma</span><span>−${fmt(disc)}</span></div>` : ""}
    ${promo ? `<div class="r-row"><span>Promo ${esc(t.promo?.code || "")}</span><span>−${fmt(promo)}</span></div>` : ""}
    <div class="r-row r-big"><span>JAMI</span><span>${fmt(total)}</span></div>
    ${(c.pays || []).map((p) => `<div class="r-row"><span>${esc(p.method === "avans" ? "Avans (bron)" : K.typeName(p.method))}${p.method === "usd" ? ` $${p.given}` : ""}</span><span>${fmt(p.amount_uzs)}</span></div>`).join("")}
    ${c.change ? `<div class="r-row"><span>Qaytim</span><span>${fmt(c.change)}</span></div>` : ""}
    ${t.customer ? `<div class="r-row"><span>${esc(t.customer.full_name)}</span><span>+${fmt(pts || 0)} ball</span></div>` : ""}
    ${war.length ? `<div class="r-hr"></div><div class="r-c">KAFOLAT</div>${war.map((i) => { const d = new Date(date); d.setMonth(d.getMonth() + Number(i.warranty));
      return `<div class="r-row"><span>${esc(i.name.slice(0, 22))}</span><span>${d.toLocaleDateString("ru-RU")} gacha</span></div>`; }).join("")}` : ""}
    <div class="r-hr"></div>
    ${T.footer ? `<div class="r-c r-pre">${esc(T.footer)}</div>` : `<div class="r-c">Xaridingiz uchun rahmat!</div>`}
    ${qrs.length ? `<div class="r-qrs">${qrs.map((q) => `<div><img src="${q.img}"><div>${esc(q.label || "")}</div></div>`).join("")}</div>` : ""}`;
}
K.printReceipt = async (t, c, id, pts, opt = {}) => {
  const area = $("#print-area"); area.classList.remove("lbl-mode");
  try { area.innerHTML = await receiptHtml(t, c, id, pts, opt); }
  catch (e) { toast("Chek shablonida xato: " + errText(e), true); }
  const imgs = $$("img", area);
  await Promise.all(imgs.map((im) => (im.complete ? 0 : new Promise((r) => { im.onload = im.onerror = r; }))));
  setTimeout(() => K.printArea(), 50);
};

// ================= ADMIN: chek shabloni =================
let TPL = null;
K.adminHooks.shablon = () => {
  TPL = JSON.parse(JSON.stringify(S.settings.receipt_template || {}));
  const f = $("#tp-form");
  f.header.value = TPL.header || ""; f.footer.value = TPL.footer || ""; f.rate_qr.checked = TPL.rate_qr !== false;
  f.bg_opacity.value = TPL.bg_opacity ?? 0.08; TPL.qr ||= [];
  f.width.value = String(TPL.width || 80); f.font.value = TPL.font || "m";
  renderTplQr(); tplPreview();
};
function renderTplQr() {
  $("#tp-qr").innerHTML = TPL.qr.map((q, k) => `<div class="row gap" style="margin-bottom:6px"><input placeholder="Yozuv (Instagram)" value="${esc(q.label || "")}" data-ql="${k}">
    <input class="grow" placeholder="https://instagram.com/kiddytoys_uz" value="${esc(q.url || "")}" data-qu="${k}"><button type="button" class="btn link" data-qrm="${k}">✕</button></div>`).join("");
}
async function tplPreview() {
  $("#tp-logo").src = TPL.logo || ""; $("#tp-logo").hidden = !TPL.logo; $("#tp-bg").src = TPL.bg || ""; $("#tp-bg").hidden = !TPL.bg;
  const saved = S.settings.receipt_template; S.settings.receipt_template = TPL;
  const demo = { items: [{ name: "LEGO Classic 11014", qty: 1, price: 289000, warranty: 0 }, { name: "Radio boshqariladigan mashina", qty: 1, price: 450000, warranty: 6 }],
    discount: 0, promo_disc: 0, customer: { full_name: "Malika A." } };
  $("#tp-preview").dataset.w = TPL.width || 80; $("#tp-preview").dataset.f = TPL.font || "m";
  try { $("#tp-preview").innerHTML = await receiptHtml(demo, { pays: [{ method: "naqd", amount_uzs: 739000 }], change: 11000 }, 1024, 739, { token: "demo" }); }
  finally { S.settings.receipt_template = saved; }
}
$("#tp-form").addEventListener("input", (e) => {
  const f = $("#tp-form"); const k = e.target.dataset;
  if (k.ql) TPL.qr[k.ql].label = e.target.value; else if (k.qu) TPL.qr[k.qu].url = e.target.value;
  else { TPL.header = f.header.value; TPL.footer = f.footer.value; TPL.rate_qr = f.rate_qr.checked; TPL.bg_opacity = Number(f.bg_opacity.value); TPL.width = Number(f.width.value); TPL.font = f.font.value; }
  clearTimeout(tplPreview.t); tplPreview.t = setTimeout(tplPreview, 300);
});
$("#tp-form").addEventListener("change", async (e) => {
  if (e.target.tagName === "SELECT") { TPL[e.target.name] = e.target.name === "width" ? Number(e.target.value) : e.target.value; return tplPreview(); }
  if (e.target.type !== "file" || !e.target.files[0]) return;
  try { TPL[e.target.name] = await shrinkImage(e.target.files[0], e.target.name === "logo" ? 300 : 384, true, e.target.name === "logo" ? "image/png" : "image/jpeg", 0.7); }
  catch (err) { return toast(errText(err), true); }
  tplPreview();
});
$("#tp-form").addEventListener("click", (e) => {
  if (e.target.id === "tp-qr-add") { TPL.qr.push({ label: "", url: "" }); renderTplQr(); }
  else if (e.target.dataset.qrm !== undefined) { TPL.qr.splice(Number(e.target.dataset.qrm), 1); renderTplQr(); tplPreview(); }
  else if (e.target.id === "tp-logo-x") { TPL.logo = null; tplPreview(); }
  else if (e.target.id === "tp-bg-x") { TPL.bg = null; tplPreview(); }
});
$("#tp-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { error } = await sb.rpc("kp_setting_save", { p_key: "receipt_template", p_value: TPL });
  if (error) return toast(errText(error), true);
  S.settings.receipt_template = JSON.parse(JSON.stringify(TPL)); toast("Chek shabloni saqlandi");
});
$("#tp-test").onclick = async () => {
  const saved = S.settings.receipt_template; S.settings.receipt_template = TPL;
  await K.printReceipt({ items: [{ name: "Sinov tovar", qty: 1, price: 10000, warranty: 3 }], discount: 0, customer: null }, { pays: [{ method: "naqd", amount_uzs: 10000 }], change: 0 }, 1, 0, { token: "demo" });
  S.settings.receipt_template = saved;
};

// ================= ADMIN: promo-kodlar =================
K.adminHooks.promo = loadPromos;
async function loadPromos() {
  const { data, error } = await sb.from("promo_codes").select("*").order("created_at", { ascending: false }).limit(300);
  if (error) return ($("#pr-list").innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const src = { manual: "qo'lda", kiddytv: "Kiddy TV", birthday: "tug'ilgan kun" };
  $("#pr-list").innerHTML = `<div class="row between"><h2>Promo-kodlar (${data.length})</h2><button class="btn" id="pr-xls">Excel</button></div>
    <table class="tbl"><tr><th>Kod</th><th>Manba</th><th>Chegirma</th><th class="r">Min. xarid</th><th>Ishlatildi</th><th>Muddat</th><th>Izoh</th><th>Faol</th></tr>
    ${data.map((p) => `<tr><td><b>${esc(p.code)}</b></td><td>${esc(src[p.source] || p.source)}</td><td>${p.kind === "percent" ? p.value + "%" : fmt(p.value) + " so'm"}</td>
      <td class="r">${fmt(p.min_sum)}</td><td>${p.used_count}/${p.max_uses}</td><td>${p.valid_until ? new Date(p.valid_until).toLocaleDateString("ru-RU") : "—"}</td>
      <td><small>${esc(p.note || "")}</small></td><td><input type="checkbox" data-pc="${esc(p.code)}" ${p.active ? "checked" : ""}></td></tr>`).join("")}</table>`;
  $("#pr-xls").onclick = () => exportTables("Promo-kodlar", $$("#pr-list table").map((el) => ({ el, name: "Promo" })));
}
$("#pr-list").addEventListener("change", async (e) => {
  if (!e.target.dataset.pc) return;
  const { error } = await sb.rpc("promo_toggle", { p_code: e.target.dataset.pc, p_active: e.target.checked });
  if (error) toast(errText(error), true); else toast("Saqlandi");
});
$("#pr-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target;
  const { data, error } = await sb.rpc("promo_create", { p: { code: f.code.value || null, kind: f.kind.value, value: Number(f.value.value), min_sum: Number(f.min_sum.value) || 0,
    max_uses: Number(f.max_uses.value) || 1, valid_days: Number(f.valid_days.value) || null, note: f.note.value } });
  if (error) return toast(errText(error), true);
  toast("Yaratildi: " + data); f.code.value = ""; f.note.value = ""; loadPromos();
});

// ================= ADMIN: tahlil =================
seg("#th-seg", () => loadTahlil());
K.adminHooks.tahlil = () => { const f = $("#th-f"); if (!f.from.value) { f.from.value = K.todayStr(30); f.to.value = K.todayStr(); } K.ensureFilials(); loadTahlil(); };
$("#th-f").addEventListener("submit", (e) => { e.preventDefault(); loadTahlil(); });
$("#th-xls").onclick = () => exportTables("Tahlil " + segVal("#th-seg"), $$("#th-out table").map((el, i) => ({ el, name: i ? "Batafsil" : segVal("#th-seg") })));
async function loadTahlil() {
  const v = segVal("#th-seg"), f = K.fval($("#th-f")), out = $("#th-out");
  $$(".th-date").forEach((l) => (l.hidden = ["kam", "olik"].includes(v)));
  out.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const err = (e) => (out.innerHTML = `<p class="err">${esc(errText(e))}</p>`);
  const R = can("rahbar");
  if (v === "kam") {
    const { data, error } = await sb.rpc("low_stock", { p_filial: f.filial }); if (error) return err(error);
    const sum = data.reduce((a, x) => a + Number(x.suggest) * Number(x.cost || 0), 0);
    out.innerHTML = `<p class="muted small">So'nggi 30 kunlik sotuvga qarab ${S.settings.order_cover_days ?? 21} kunlik zaxira hisoblandi. «Buyurtma» ustunini iBox'dagi buyurtmaga o'tkazing.${R ? ` Taxminiy summa (tannarx): <b>${fmt(sum)}</b>` : ""}</p>
      ${data.length ? `<table class="tbl"><tr><th>Tovar</th>${R ? "<th>Filial</th>" : ""}<th class="r">Bo'sh qoldiq</th><th class="r">Min</th><th class="r">30 kunda sotildi</th><th class="r">Kuniga</th><th class="r">Buyurtma</th>${R ? `<th class="r">Tannarx</th>` : ""}</tr>
      ${data.map((x) => `<tr><td>${esc(x.name)}</td>${R ? `<td>${esc(x.filial)}</td>` : ""}<td class="r"><b style="color:var(--red)">${fmt(x.qty - x.reserved)}</b></td><td class="r">${fmt(x.min_qty)}</td>
        <td class="r">${fmt(x.sold_30)}</td><td class="r">${x.per_day}</td><td class="r"><b>${fmt(x.suggest)}</b></td>${R ? `<td class="r">${fmt(x.cost)}</td>` : ""}</tr>`).join("")}</table>` : `<p class="muted">Kam qolgan tovar yo'q 👍</p>`}`;
  } else if (v === "olik") {
    const { data, error } = await sb.rpc("dead_stock", { p_filial: f.filial, p_days: null }); if (error) return err(error);
    const tot = data.reduce((a, x) => a + Number(x.price_sum || 0), 0);
    out.innerHTML = `<p class="muted small">${S.settings.dead_stock_days ?? 60} kundan beri sotilmagan tovarlar: <b>${data.length}</b> ta, do'kon narxida <b>${fmt(tot)}</b> so'm. Chegirmaga chiqarish yoki boshqa filialga ko'chirishni o'ylab ko'ring.</p>
      ${data.length ? `<table class="tbl"><tr><th>Tovar</th><th>Filial</th><th class="r">Qoldiq</th><th>Oxirgi sotuv</th><th class="r">Kun</th>${R ? `<th class="r">Tannarx</th>` : ""}<th class="r">Narxda</th></tr>
      ${data.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.filial)}</td><td class="r">${fmt(x.qty)}</td><td>${x.last_sale ? K.dt(x.last_sale) : "hech qachon"}</td><td class="r">${x.days}</td>
        ${R ? `<td class="r">${fmt(x.cost_sum)}</td>` : ""}<td class="r">${fmt(x.price_sum)}</td></tr>`).join("")}</table>` : `<p class="muted">Yo'q 👍</p>`}`;
  } else if (v === "abc") {
    const { data, error } = await sb.rpc("abc_report", { p_from: f.from, p_to: f.to, p_filial: f.filial }); if (error) return err(error);
    const cnt = (c) => data.filter((x) => x.cls === c); const s = (a) => a.reduce((t, x) => t + Number(x.revenue), 0);
    out.innerHTML = `<div class="kv cards">${["A", "B", "C"].map((c) => `<div><span class="muted">${c} guruh</span><b>${cnt(c).length} ta tovar</b><small class="muted">${fmt(s(cnt(c)))} so'm · ${{ A: "daromadning 80%i — doim bo'lsin", B: "keyingi 15%", C: "oxirgi 5% — kamaytirish mumkin" }[c]}</small></div>`).join("")}</div>
      <table class="tbl"><tr><th>Guruh</th><th>Tovar</th><th class="r">Soni</th><th class="r">Daromad</th>${R ? `<th class="r">Foyda</th>` : ""}<th class="r">Ulush %</th><th class="r">Jamlanma %</th></tr>
      ${data.map((x) => `<tr><td><span class="badge ${x.cls === "A" ? "green" : x.cls === "B" ? "blue" : ""}">${x.cls}</span></td><td>${esc(x.name)}</td><td class="r">${fmt(x.qty)}</td>
        <td class="r">${fmt(x.revenue)}</td>${R ? `<td class="r">${fmt(x.profit)}</td>` : ""}<td class="r">${x.share}</td><td class="r">${x.cum_share}</td></tr>`).join("")}</table>`;
  } else if (v === "kamomad") {
    const { data, error } = await sb.rpc("shift_history", { p_from: f.from, p_to: f.to, p_filial: f.filial }); if (error) return err(error);
    const by = {}; data.forEach((x) => { const k = x.cashier || "?"; by[k] ||= { n: 0, minus: 0, plus: 0, cnt: 0 }; by[k].n++; const d = Number(x.diff_uzs || 0); if (d < 0) { by[k].minus += d; by[k].cnt++; } else by[k].plus += d; });
    out.innerHTML = `<h2>Kassirlar bo'yicha</h2><table class="tbl"><tr><th>Kassir</th><th class="r">Smenalar</th><th class="r">Kamomadli</th><th class="r">Jami kamomad</th><th class="r">Jami ortiqcha</th></tr>
      ${Object.entries(by).map(([k, x]) => `<tr><td>${esc(k)}</td><td class="r">${x.n}</td><td class="r">${x.cnt}</td><td class="r" style="color:var(--red)">${fmt(x.minus)}</td><td class="r">${fmt(x.plus)}</td></tr>`).join("")}</table>
      <h2 style="margin-top:14px">Smenalar</h2><table class="tbl"><tr><th>№</th><th>Filial</th><th>Kassir</th><th>Yopildi</th><th class="r">Kutilgan</th><th class="r">Sanaldi</th><th class="r">Farq</th><th class="r">Farq $</th><th>Izoh</th></tr>
      ${data.map((x) => `<tr><td>${x.id}</td><td>${esc(x.filial)}</td><td>${esc(x.cashier || "")}</td><td>${K.dt(x.closed_at)}</td><td class="r">${fmt(x.expected_uzs)}</td><td class="r">${fmt(x.counted_uzs)}</td>
        <td class="r" style="color:${Number(x.diff_uzs) < 0 ? "var(--red)" : "inherit"}"><b>${fmt(x.diff_uzs)}</b></td><td class="r">${Number(x.diff_usd) ? x.diff_usd : ""}</td><td><small>${esc(x.note || "")}</small></td></tr>`).join("")}</table>`;
  } else if (v === "baho") {
    const { data, error } = await sb.rpc("ratings_report", { p_from: f.from, p_to: f.to }); if (error) return err(error);
    out.innerHTML = data.length ? `<table class="tbl"><tr><th>Xodim</th><th class="r">Baholar</th><th class="r">O'rtacha</th><th class="r">Past (1–2★)</th><th>Izohlar</th></tr>
      ${data.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.cnt}</td><td class="r"><b>${x.avg}★</b></td><td class="r">${x.low}</td>
        <td><small>${(x.comments || []).slice(0, 5).map((c) => `${c.stars}★ ${esc(c.text)}`).join("<br>")}</small></td></tr>`).join("")}</table>` : `<p class="muted">Bu davrda baho yo'q. Chekdagi QR orqali mijozlar baho beradi.</p>`;
  }
}

// ================= ADMIN: Telegram va Kiddy TV =================
K.adminHooks.telegram = async () => {
  const n = S.settings.tg_notify || {}; const f = $("#tg-form");
  ["alerts", "smena", "low_stock", "daily"].forEach((k) => (f[k].checked = n[k] !== false));
  const { data } = await sb.from("tg_admins").select("chat_id,name,created_at");
  $("#tg-admins").innerHTML = data?.length ? data.map((a) => `<div class="row gap">👤 ${esc(a.name || a.chat_id)} <small class="muted">${K.dt(a.created_at)}</small>
    <button class="btn link" data-tgrm="${a.chat_id}">olib tashlash</button></div>`).join("") : `<p class="muted small">Hali hech kim ulanmagan</p>`;
};
async function tgCall(action) {
  const { data, error } = await sb.functions.invoke("kassa-bot", { body: { action } });
  if (error) { let m = errText(error); try { m = (await error.context.json()).error || m; } catch {} throw new Error(m); }
  return data;
}
$("#tg-setup").onclick = async () => { try { const r = await tgCall("setup"); $("#tg-out").textContent = r.ok ? `✅ Bot ulandi: @${r.bot}` : "Xato: " + r.description; } catch (e) { $("#tg-out").textContent = errText(e); } };
$("#tg-status").onclick = async () => { try { const r = await tgCall("status"); $("#tg-out").textContent = `Bot: @${r.bot || "?"} · webhook: ${r.webhook ? "ulangan" : "ulanmagan"}${r.last_error ? " · oxirgi xato: " + r.last_error : ""}`; } catch (e) { $("#tg-out").textContent = errText(e); } };
$("#tg-test").onclick = async () => { try { const r = await tgCall("test"); $("#tg-out").textContent = `Yuborildi: ${r.sent} ta`; } catch (e) { $("#tg-out").textContent = errText(e); } };
$("#tg-code").onclick = async () => {
  const { data, error } = await sb.rpc("tg_admin_code"); if (error) return toast(errText(error), true);
  $("#tg-out").innerHTML = `Botga yozing: <b>/admin ${esc(data)}</b> (kod bir marta ishlaydi)`;
};
$("#tg-admins").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-tgrm]"); if (!b) return;
  const { error } = await sb.rpc("tg_admin_remove", { p_chat: Number(b.dataset.tgrm) }); if (error) return toast(errText(error), true); K.adminHooks.telegram();
});
$("#tg-form").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target; const v = Object.fromEntries(["alerts", "smena", "low_stock", "daily"].map((k) => [k, f[k].checked]));
  const { error } = await sb.rpc("kp_setting_save", { p_key: "tg_notify", p_value: v }); if (error) return toast(errText(error), true);
  S.settings.tg_notify = v; toast("Saqlandi");
});
$("#ktv-key").onclick = async () => {
  const { data, error } = await sb.rpc("kp_promo_api_key"); if (error) return toast(errText(error), true);
  const url = `${new URL(sb.supabaseUrl || "https://jabbjwexqkbfksolrxnv.supabase.co").origin}/functions/v1/promo-api`;
  $("#ktv-out").textContent = `Manzil:  ${url}\nKalit:   ${data}\n\nKiddy TV'dagi so'rov namunasi:\nPOST ${url}\nx-api-key: ${data}\n{"action":"create","kind":"sum","value":20000,"valid_days":30,"phone":"+998901234567","note":"500 yulduz"}\n→ {"code":"K1A2B3C4","valid_until":"..."}\n\nKalitni hech kimga bermang — faqat Kiddy TV sozlamasiga yoziladi.`;
};

// ================= sotuvdan keyin: baho uchun token chekka tushadi (app.js finishSale) =================
