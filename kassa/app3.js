// Kiddy POS — 3-qism: zal savati, xodimlar musobaqasi, boshqa filialda qoldiq va band, sovg'a sertifikatlari.
const K = window.KP;
const { S, sb, $, $$, esc, fmt, toast, errText, can } = K;
K.pageHooks = K.pageHooks || {};
K.adminHooks = K.adminHooks || {};
const filName = (id) => (K.getFilials?.() || []).find((f) => f.id === id)?.name || `Filial ${id}`;

// ================= BOSHQA FILIALDA QOLDIQ VA BAND =================
S.elsewhere = {};
async function loadElsewhere() {
  if (S.training) return;
  const { data, error } = await sb.rpc("stock_elsewhere");
  if (!error && data) { S.elsewhere = data; K.renderGrid0?.(); }
}
const elseList = (pid) => (S.elsewhere?.[pid] || []).filter(([, q]) => Number(q) > 0);
K.elseChip = (p) => {
  const l = elseList(p.id); if (!l.length) return "";
  const n = l.reduce((a, [, q]) => a + Number(q), 0);
  return `<button type="button" class="else-chip" data-else="${p.id}" title="Boshqa filialda ${fmt(n)} dona bor — band qilish">⇄ ${l.map(([f, q]) => `${esc(shortFil(f))}: ${fmt(q)}`).join(" · ")}</button>`;
};
const shortFil = (id) => { const n = filName(id); return n.replace(/^(DO'KON|KIDDY)\s+/i, "").split(/\s+/)[0].slice(0, 9); };
K.elseHint = (pid) => { const l = elseList(pid); return l.length ? `Bu filialda yetarli emas. ${l.map(([f, q]) => `${filName(f)}: ${fmt(q)} dona`).join(", ")} — ⇄ belgisini bosib band qilish mumkin` : ""; };
K.openElsewhere = async (pid) => {
  const p = S.products.get(pid); if (!p) return;
  await K.ensureFilials();
  const l = elseList(pid);
  if (!l.length) return toast("Boshqa filiallarda ham yo'q", true);
  let cust = K.cur()?.customer || null;
  if (!cust) { cust = await K.pickCustomer("", "Kim uchun band qilinadi?"); if (!cust) return; }
  const res = await K.modal({ title: "Boshqa filialda band qilish", ok: "Band qilish",
    body: `<p><b>${esc(p.name)}</b><br><span class="small">Mijoz: <b>${esc(cust.full_name || cust.phone)}</b> ${esc(cust.phone || "")}</span></p>
      <div class="else-list">${l.map(([f, q], i) => `<label class="else-opt"><input type="radio" name="fil" value="${f}" ${i ? "" : "checked"}><span>${esc(filName(f))}</span><b>${fmt(q)} dona bo'sh</b></label>`).join("")}</div>
      <div class="frow2"><label>Soni<input name="qty" type="number" min="1" value="1" inputmode="numeric"></label>
        <label>Necha soatga<select name="hours"><option value="24" selected>24 soat</option><option value="48">48 soat</option><option value="4">4 soat</option></select></label></div>
      <label>Izoh<input name="note" placeholder="masalan: ertaga ertalab olib ketadi"></label>
      <p class="muted small">Tovar o'sha filialda mijoz uchun ajratib qo'yiladi va rahbarga Telegramda xabar boradi. Belgilangan vaqtda olib ketilmasa, band avtomatik bekor bo'ladi.</p>`,
    onOk: (f) => {
      const fid = Number(f.fil.value || f.querySelector("[name=fil]:checked")?.value); const qty = Number(f.qty.value);
      const free = Number(l.find(([x]) => x === fid)?.[1] || 0);
      if (!(qty > 0)) throw new Error("Sonini kiriting");
      if (qty > free) throw new Error(`U filialda faqat ${fmt(free)} dona bo'sh`);
      return { filial_id: fid, qty, hours: Number(f.hours.value), note: f.note.value.trim() };
    } });
  if (!res) return;
  const { data, error } = await sb.rpc("reservation_remote", { p: { filial_id: res.filial_id, customer_id: cust.id, hours: res.hours, note: res.note,
    items: [{ product_id: pid, qty: res.qty }] } });
  if (error) return toast(errText(error), true);
  toast(`Band qilindi: ${filName(res.filial_id)}, bron #${data.id}. ${res.hours} soat ichida olib ketish kerak`);
  loadElsewhere();
};

// ================= ZAL SAVATI =================
const ZAL = { items: [], customer: null };
const zalKey = () => "kp_zal_" + (S.me?.user_id || "");
const zalSave = () => { try { localStorage.setItem(zalKey(), JSON.stringify(ZAL)); } catch { /* yo'q */ } };
let zalInit = false;
function renderZal() {
  const tot = ZAL.items.reduce((a, i) => a + (S.products.get(i.product_id)?.price || 0) * i.qty, 0);
  $("#zal-items").innerHTML = ZAL.items.length ? ZAL.items.map((i, k) => { const p = S.products.get(i.product_id) || { name: "?" };
    return `<div class="zal-it"><div class="nm">${esc(p.name)}<small>${p.price != null ? fmt(p.price) + " so'm" : "narx yo'q"}${p.shelf ? " · javon " + esc(p.shelf) : ""}${p.qty < i.qty ? ` · <span style="color:var(--red)">qoldiq ${fmt(p.qty)}</span>` : ""}</small></div>
      <div class="zal-q"><button type="button" class="btn" data-zm="${k}">−</button><b>${fmt(i.qty)}</b><button type="button" class="btn" data-zp="${k}">+</button></div></div>`; }).join("")
    : `<div class="empty"><p>Savat bo'sh</p><small>Tovarni qidiring yoki kamera bilan skanerlang</small></div>`;
  $("#zal-total").textContent = fmt(tot) + " so'm";
  $("#zal-custbox").innerHTML = ZAL.customer ? `Mijoz: <b>${esc(ZAL.customer.full_name || ZAL.customer.phone)}</b> <button type="button" class="btn link small" id="zal-cx">olib tashlash</button>` : "";
  $("#zal-qr").disabled = !ZAL.items.length;
}
K.pageHooks.zal = () => {
  if (!zalInit) {
    zalInit = true;
    try { Object.assign(ZAL, JSON.parse(localStorage.getItem(zalKey()) || "{}")); } catch { /* yo'q */ }
    K.productPicker("#zal-q", "#zal-sugg", (p) => {
      if (p.price == null) return toast(`"${p.name}" uchun narx qo'yilmagan`, true);
      const x = ZAL.items.find((i) => i.product_id === p.id); if (x) x.qty++; else ZAL.items.unshift({ product_id: p.id, qty: 1 });
      zalSave(); renderZal();
    });
    K.camButton("#zal-q", "Kamera bilan tovar qo'shish");
  }
  $("#zal-who").textContent = `${S.me?.full_name || ""} · ${S.filial?.name || ""}`;
  renderZal(); loadZalList();
};
$("#zal-items").addEventListener("click", (e) => {
  const m = e.target.closest("[data-zm]"), pl = e.target.closest("[data-zp]");
  if (pl) ZAL.items[pl.dataset.zp].qty++;
  if (m) { const k = Number(m.dataset.zm); if (--ZAL.items[k].qty <= 0) ZAL.items.splice(k, 1); }
  if (m || pl) { zalSave(); renderZal(); }
});
$("#zal-custbox").addEventListener("click", (e) => { if (e.target.id === "zal-cx") { ZAL.customer = null; zalSave(); renderZal(); } });
$("#zal-cust").onclick = async () => { const c = await K.pickCustomer($("#zal-phone").value.trim()); if (c) { ZAL.customer = { id: c.id, full_name: c.full_name, phone: c.phone }; $("#zal-phone").value = ""; zalSave(); renderZal(); } };
$("#zal-clear").onclick = async () => { if (ZAL.items.length && !(await K.uiConfirm("Savatdagi tovarlar o'chiriladi.", { title: "Savatni tozalash", ok: "Tozalash", danger: true }))) return; ZAL.items = []; ZAL.customer = null; zalSave(); renderZal(); };
$("#zal-qr").onclick = async () => {
  if (!ZAL.items.length) return;
  if (S.training) return toast("O'quv rejimida zal savati saqlanmaydi", true);
  const { data, error } = await sb.rpc("floor_cart_save", { p: { items: ZAL.items, customer_id: ZAL.customer?.id ?? null } });
  if (error) return toast(errText(error), true);
  const img = await K.qrData(data.code, 8);
  ZAL.items = []; ZAL.customer = null; zalSave(); renderZal(); loadZalList();
  await K.uiAlert("Kassaga ko'rsating", `<div class="zal-qrbox"><img src="${img}" alt="QR ${esc(data.code)}"><div class="zal-code">${esc(data.code)}</div>
    <p>${data.count} xil tovar · <b>${fmt(data.total)} so'm</b></p><p class="muted small">Kassir QR-kodni skanerlaydi yoki kodni qidiruvga yozadi — chek siz bilan (maslahatchi) ochiladi. Kod bugun amal qiladi.</p></div>`);
};
async function loadZalList() {
  const since = new Date(Date.now() - 864e5).toISOString();
  const { data } = await sb.from("floor_carts").select("id,code,total,status,created_at,items").eq("seller_id", S.me.user_id).gte("created_at", since).order("created_at", { ascending: false }).limit(30);
  const ST = { open: ["Kutilmoqda", "orange"], taken: ["Kassada olindi", "green"], cancelled: ["Bekor", ""] };
  $("#zal-list").innerHTML = (data || []).length ? data.map((c) => `<div class="zal-row"><b>${esc(c.code)}</b><span>${(c.items || []).length} xil · ${fmt(c.total)}</span>
      <span class="badge ${ST[c.status][1]}">${ST[c.status][0]}</span>${c.status === "open" ? `<button type="button" class="btn link small" data-zqr="${esc(c.code)}">QR</button><button type="button" class="btn link small" data-zcx="${c.id}">bekor</button>` : ""}</div>`).join("")
    : `<p class="muted">Bugun savat yaratilmagan</p>`;
}
$("#zal-list").addEventListener("click", async (e) => {
  const q = e.target.closest("[data-zqr]");
  if (q) { const img = await K.qrData(q.dataset.zqr, 8); return K.uiAlert("Kassaga ko'rsating", `<div class="zal-qrbox"><img src="${img}" alt=""><div class="zal-code">${esc(q.dataset.zqr)}</div></div>`); }
  const c = e.target.closest("[data-zcx]"); if (!c) return;
  const { error } = await sb.rpc("floor_cart_cancel", { p_id: Number(c.dataset.zcx) }); if (error) return toast(errText(error), true); loadZalList();
});
// kassir: ZS12345 kodi skanerlanganda yangi chek ochiladi
K.takeCart = async (code) => {
  if (S.training) return toast("O'quv rejimida zal savati olinmaydi", true);
  if (S.tabs.length >= K.MAX_TABS) return toast("Ochiq cheklar ko'p — birini yoping", true);
  const { data, error } = await sb.rpc("floor_cart_take", { p_code: code.toUpperCase() });
  if (error) return toast(errText(error), true);
  const t = K.newTab();
  t.items = (data.items || []).filter((i) => S.products.has(Number(i.product_id))).map((i) => ({ product_id: Number(i.product_id), qty: Number(i.qty) }));
  t.seller_id = data.seller_id || ""; if (data.customer) t.customer = data.customer;
  const cur0 = K.cur();
  if (cur0 && !cur0.items.length && !cur0.customer) S.tabs[S.active] = t; else S.tabs.push(t);
  K.goPage("kassa"); K.switchTab(S.tabs.indexOf(t));
  const sel = $("#seller"); if (sel && data.seller_id) { if (![...sel.options].some((o) => o.value === data.seller_id)) sel.insertAdjacentHTML("beforeend", `<option value="${esc(data.seller_id)}">${esc(data.seller || "")}</option>`); sel.value = data.seller_id; }
  K.renderCart(); K.renderTabs();
  toast(`Zal savati ${data.code}: ${t.items.length} xil tovar${data.seller ? ", maslahatchi " + data.seller : ""}`);
};

// ================= XODIMLAR MUSOBAQASI =================
const BADGE = { yulduz: ["🏆", "Oy yulduzi", "eng ko'p savdo"], chek: ["🧾", "Chek ustasi", "eng ko'p chek"], katta: ["💎", "Katta chek", "eng katta bitta xarid"], baho: ["⭐", "Mijozlar sevimlisi", "eng yuqori baho (kamida 3 ta)"] };
const ROLE_N = { rahbar: "Rahbar", mudir: "Mudir", kassir: "Kassir", sotuvchi: "Maslahatchi" };
function monthRange(m) { const [y, mo] = m.split("-").map(Number); const last = new Date(y, mo, 0).getDate();
  return { from: `${m}-01`, to: `${m}-${String(last).padStart(2, "0")}`, days: last, y, mo }; }
K.pageHooks.reyting = async () => {
  const f = $("#rt-f"); if (!f.month.value) f.month.value = K.todayStr().slice(0, 7);
  await K.ensureFilials(); $("#rt-goal").hidden = !can("rahbar");
  loadContest();
};
$("#rt-f").addEventListener("submit", (e) => { e.preventDefault(); loadContest(); });
async function loadContest() {
  const f = $("#rt-f"), out = $("#rt-out"); const r = monthRange(f.month.value || K.todayStr().slice(0, 7));
  out.innerHTML = `<p class="muted">Yuklanmoqda…</p>`;
  const { data, error } = await sb.rpc("staff_contest", { p_from: r.from, p_to: r.to, p_filial: f.filial?.value ? Number(f.filial.value) : null });
  if (error) return (out.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const now = new Date(); const isCur = now.getFullYear() === r.y && now.getMonth() + 1 === r.mo;
  const dayN = isCur ? now.getDate() : r.days; const left = r.days - dayN;
  const goal = Number(data.goal) || 0, team = Number(data.team) || 0, pct = goal ? Math.min(100, Math.round(team * 100 / goal)) : 0;
  const pace = goal && isCur ? Math.round(team / Math.max(dayN, 1) * r.days) : null;
  const perDay = goal && isCur && left > 0 && team < goal ? Math.ceil((goal - team) / left) : null;
  const rows = data.rows || []; const me = rows.find((x) => x.me);
  const top = rows.slice(0, 3);
  const podium = top.length ? `<div class="podium">${[1, 0, 2].filter((i) => top[i]).map((i) => { const x = top[i];
    return `<div class="pod p${x.rank}"><div class="pod-ava">${esc((x.name || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2))}</div>
      <b>${esc(x.name)}</b><small>${ROLE_N[x.role] || ""}</small><div class="pod-s">${x.net != null ? fmt(x.net) : ""}</div><div class="pod-n">${x.rank}</div></div>`; }).join("")}</div>` : "";
  out.innerHTML = `
    <div class="card goal">
      <div class="row between wrap"><div><span class="muted small">Jamoa maqsadi · ${r.from.slice(0, 7)}</span><h2>${goal ? `${fmt(team)} / ${fmt(goal)} so'm` : `${fmt(team)} so'm`}</h2></div>
        ${goal ? `<b class="goal-p">${pct}%</b>` : `<span class="muted small">${can("rahbar") ? "Maqsad qo'yilmagan — «Maqsadni o'zgartirish»" : "Maqsad qo'yilmagan"}</span>`}</div>
      ${goal ? `<div class="bar"><i style="width:${pct}%"></i></div>
        <p class="small muted">${isCur ? `${left} kun qoldi. ` : ""}${pace ? `Hozirgi sur'atda oy oxiriga ≈ ${fmt(pace)} so'm. ` : ""}${perDay ? `Maqsadga yetish uchun kuniga ${fmt(perDay)} so'm kerak.` : team >= goal ? "🎉 Maqsad bajarildi!" : ""}</p>` : ""}
    </div>
    ${podium}
    ${me && me.rank > 3 ? `<div class="card me-card"><b>Sizning o'rningiz: ${me.rank}</b> / ${data.staff_total} · ${fmt(me.net)} so'm · ${me.receipts} chek${top[2]?.net != null && me.net != null ? ` · top-3 gacha ${fmt(Math.max(0, top[2].net - me.net))} so'm` : ""}</div>` : ""}
    <div class="card"><table class="tbl rt-t"><tr><th>#</th><th>Xodim</th><th class="r">Savdo</th><th class="r">Cheklar</th><th class="r">O'rtacha chek</th><th class="r">Baho</th><th>Nishonlar</th></tr>
      ${rows.map((x) => `<tr class="${x.me ? "me" : ""}"><td><b>${x.rank}</b></td><td>${esc(x.name)}<br><small class="muted">${ROLE_N[x.role] || ""}${can("rahbar") && x.filial ? " · " + esc(filName(x.filial)) : ""}</small></td>
        <td class="r">${x.net != null ? fmt(x.net) : "—"}</td><td class="r">${x.receipts}</td><td class="r">${x.avg != null ? fmt(x.avg) : ""}</td>
        <td class="r">${x.rating ? `${x.rating}★ <small class="muted">(${x.rating_cnt})</small>` : ""}</td>
        <td>${(x.badges || []).map((b) => `<span class="nishon" title="${BADGE[b]?.[1]} — ${BADGE[b]?.[2]}">${BADGE[b]?.[0]} ${BADGE[b]?.[1]}</span>`).join(" ")}</td></tr>`).join("")}</table>
      ${!can("rahbar", "mudir") ? `<p class="muted small">Siz o'z natijangiz va eng yaxshi 3 talikni ko'rasiz.</p>` : ""}
      <p class="muted small">Savdo — maslahatchi biriktirilgan cheklar maslahatchiga, qolganlari kassirga yoziladi; qaytarilgan summa ayiriladi. Baho — chekdagi QR orqali mijozlar bergan baho.</p></div>`;
}
$("#rt-goal").onclick = async () => {
  await K.ensureFilials(); const fl = K.getFilials(); const g = { ...(S.settings.team_goal || {}) };
  const res = await K.modal({ title: "Oylik jamoa maqsadi", ok: "Saqlash",
    body: `<p class="muted small">Har bir filial uchun oylik savdo maqsadi (so'm). 0 — maqsad yo'q.</p>${fl.map((f) => `<label>${esc(f.name)}<input name="g${f.id}" type="number" min="0" step="1000000" value="${Number(g[f.id] || 0)}"></label>`).join("")}`,
    onOk: (f) => { const o = {}; fl.forEach((x) => { const v = Number(f["g" + x.id].value) || 0; if (v > 0) o[x.id] = v; }); return o; } });
  if (!res) return;
  const { error } = await sb.rpc("kp_setting_save", { p_key: "team_goal", p_value: res }); if (error) return toast(errText(error), true);
  S.settings.team_goal = res; toast("Maqsad saqlandi"); loadContest();
};

// ================= SOVG'A SERTIFIKATLARI =================
$("#btn-gift").onclick = async () => {
  if (S.training) return toast("O'quv rejimida sertifikat sotilmaydi", true);
  if (!K.needShift()) return;
  const methods = [{ code: "naqd", name: "Naqd" }, ...K.activeTypes()];
  const cust = K.cur()?.customer;
  const days = Number(S.settings.gift_valid_days ?? 365);
  const res = await K.modal({ title: "Sovg'a sertifikati sotish", ok: "Sotish va chop etish",
    body: `<div class="seg gift-sums">${[50000, 100000, 200000, 300000, 500000].map((v) => `<button type="button" data-gs="${v}">${fmt(v)}</button>`).join("")}</div>
      <div class="frow2"><label>Summa, so'm<input name="amount" type="number" min="1000" step="1000" required inputmode="numeric" autofocus></label>
        <label>Soni<input name="count" type="number" min="1" max="50" value="1"></label></div>
      <div class="frow2"><label>To'lov turi<select name="method">${methods.map((m) => `<option value="${esc(m.code)}">${esc(m.name)}</option>`).join("")}</select></label>
        <label>Amal qiladi, kun<input name="days" type="number" min="0" value="${days}"></label></div>
      <label>Kimga / izoh<input name="note" placeholder="masalan: Aziza uchun tug'ilgan kun sovg'asi"></label>
      ${cust ? `<label class="row gap small"><input type="checkbox" name="cust" checked> Xaridor: ${esc(cust.full_name || cust.phone)}</label>` : ""}
      <p class="muted small">Pul smenaga «Kassaga kirim — Sovg'a sertifikati» bo'lib tushadi. Sertifikat bilan keyin istalgan filialda to'lash mumkin, qoldig'i saqlanadi.</p>`,
    onOpen: (f) => { $$(".gift-sums [data-gs]").forEach((b) => (b.onclick = () => { f.amount.value = b.dataset.gs; $$(".gift-sums button").forEach((x) => x.classList.toggle("on", x === b)); })); },
    onOk: (f) => { const a = Number(f.amount.value); if (!(a >= 1000)) throw new Error("Summa kamida 1 000 so'm");
      return { amount: a, count: Math.max(1, Number(f.count.value) || 1), method: f.method.value, valid_days: Number(f.days.value) || 0, note: f.note.value.trim(), customer_id: f.cust?.checked ? cust.id : null }; } });
  if (!res) return;
  const { data, error } = await sb.rpc("gift_sell", { p: { ...res, shift_id: S.shift.id } });
  if (error) return toast(errText(error), true);
  toast(`Sotildi: ${data.codes.length} ta sertifikat × ${fmt(data.amount)} so'm`);
  printGifts(data.codes, data.amount, data.valid_until, res.note);
};
async function printGifts(codes, amount, until, note) {
  await K.loadScript(K.BC_URL);
  const T = S.settings.receipt_template || {}; const w = Number(T.width) === 58 ? 58 : 80;
  const cards = codes.map((c) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    try { window.JsBarcode(svg, c, { format: "CODE128", height: 40, width: 1.6, fontSize: 12, margin: 0 }); } catch { /* yo'q */ }
    return `<div class="gift-card"><div class="gc-logo">${T.logo ? `<img src="${T.logo}" alt="">` : "KIDDY TOYS"}</div>
      <div class="gc-t">SOVG'A SERTIFIKATI</div><div class="gc-sum">${fmt(amount)} <small>so'm</small></div>
      ${note ? `<div class="gc-note">${esc(note)}</div>` : ""}<div class="gc-bc">${svg.outerHTML}</div>
      <div class="gc-f">${until ? `Amal qiladi: ${new Date(until).toLocaleDateString("ru-RU")} gacha` : "Muddatsiz"}<br>Kiddy Toys do'konlarida xarid uchun. Naqd pulga almashtirilmaydi.</div></div>`;
  }).join("");
  $("#print-area").innerHTML = `<style>@page{size:${w}mm auto;margin:0}</style><div class="gifts" style="width:${w}mm">${cards}</div>`;
  $("#print-area").classList.add("doc-mode");
  setTimeout(() => { K.printArea(); setTimeout(() => $("#print-area").classList.remove("doc-mode"), 2500); }, 100);
}
// admin: sertifikatlar ro'yxati (Promo-kodlar bo'limida)
const prevPromo = K.adminHooks.promo;
K.adminHooks.promo = async (...a) => { await prevPromo?.(...a); loadGifts(); };
async function loadGifts() {
  const box = $("#gc-list"); if (!box) return;
  const { data, error } = await sb.from("gift_cards").select("*").order("created_at", { ascending: false }).limit(300);
  if (error) return (box.innerHTML = `<p class="err">${esc(errText(error))}</p>`);
  const act = data.filter((g) => g.status === "active");
  const ST = { active: ["faol", "green"], used: ["ishlatilgan", ""], void: ["bekor", "red"] };
  box.innerHTML = `<div class="row between wrap"><h2>Sovg'a sertifikatlari</h2><span class="muted small">Faol: <b>${act.length}</b> ta, qoldiq jami <b>${fmt(act.reduce((a, g) => a + Number(g.balance), 0))}</b> so'm (mijozlar oldidagi majburiyat)</span></div>
    ${data.length ? `<table class="tbl"><tr><th>Kod</th><th>Sotilgan</th><th>Filial</th><th class="r">Summa</th><th class="r">Qoldiq</th><th>Muddat</th><th>Holat</th><th>Izoh</th><th></th></tr>
      ${data.map((g) => `<tr><td><b>${esc(g.code)}</b></td><td>${K.dt(g.created_at)}</td><td>${esc(filName(g.filial_id))}</td><td class="r">${fmt(g.amount)}</td><td class="r">${fmt(g.balance)}</td>
        <td>${g.valid_until ? new Date(g.valid_until).toLocaleDateString("ru-RU") : "—"}</td><td><span class="badge ${ST[g.status][1]}">${ST[g.status][0]}</span></td>
        <td><small>${esc(g.note || "")}</small></td><td>${g.status === "active" ? `<button class="btn link small" data-gcv="${esc(g.code)}">bekor qilish</button>` : ""}</td></tr>`).join("")}</table>`
      : `<p class="muted">Hali sertifikat sotilmagan. Kassada «🎁 Sertifikat» tugmasi orqali sotiladi.</p>`}`;
}
$("#gc-list")?.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-gcv]"); if (!b) return;
  const why = await K.uiPrompt("Sabab", { title: `Sertifikat ${b.dataset.gcv} ni bekor qilish`, ok: "Bekor qilish", hint: "Qoldiq 0 bo'ladi, pul qaytarilmaydi (kerak bo'lsa kassadan alohida xarajat qiling)." });
  if (!why) return;
  const { error } = await sb.rpc("gift_void", { p_code: b.dataset.gcv, p_reason: why }); if (error) return toast(errText(error), true);
  toast("Bekor qilindi"); loadGifts();
});

// ilova ishga tushganda
K.afterStart = () => {
  if (!can("omborchi")) { loadElsewhere(); setInterval(loadElsewhere, 5 * 60 * 1000); }
};

// ===== kassa: tovarlar va chek orasidagi chiziqni sudrab kenglikni o'zgartirish =====
(() => {
  const sp = $("#kassa-split"), cart = document.querySelector("#p-kassa .col-cart"); if (!sp || !cart) return;
  const KEY = "kp_cart_w", MIN = 300;
  const maxW = () => Math.max(MIN, Math.round(innerWidth * 0.6));
  const apply = (w) => { if (!w) { cart.style.width = ""; return; } cart.style.width = Math.min(maxW(), Math.max(MIN, w)) + "px"; };
  try { apply(Number(localStorage.getItem(KEY)) || 0); } catch { /* yo'q */ }
  let drag = null;
  sp.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, w: cart.getBoundingClientRect().width }; sp.setPointerCapture(e.pointerId); sp.classList.add("on"); document.body.classList.add("resizing"); e.preventDefault(); });
  sp.addEventListener("pointermove", (e) => { if (drag) apply(drag.w + (e.clientX - drag.x)); });
  const end = () => { if (!drag) return; drag = null; sp.classList.remove("on"); document.body.classList.remove("resizing");
    try { localStorage.setItem(KEY, String(Math.round(cart.getBoundingClientRect().width))); } catch { /* yo'q */ } };
  sp.addEventListener("pointerup", end); sp.addEventListener("pointercancel", end);
  sp.addEventListener("dblclick", () => { apply(0); try { localStorage.removeItem(KEY); } catch { /* yo'q */ } });
  addEventListener("resize", () => { if (cart.style.width) apply(parseInt(cart.style.width, 10)); });
})();

// ===== kompyuterga ilova qilib o'rnatish (monoblok uchun) =====
(() => {
  let ev = null;
  const nav = document.querySelector("#nav-train");
  if (!nav) return;
  const b = document.createElement("button");
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  b.type = "button"; b.className = "nav"; b.id = "nav-install"; b.hidden = !!standalone;
  b.title = "Kassani shu kompyuterga ilova qilib o'rnatish — ish stolida belgisi bo'ladi, internetsiz ham ochiladi";
  b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M4 19h16"/></svg><span>O'rnatish</span>`;
  nav.insertAdjacentElement("beforebegin", b);
  addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); ev = e; b.hidden = false; b.classList.add("ready"); });
  addEventListener("appinstalled", () => { b.hidden = true; toast("Kiddy Kassa kompyuterga o'rnatildi — ish stolidagi belgidan oching"); });
  b.onclick = async () => {
    if (ev) { ev.prompt(); const r = await ev.userChoice.catch(() => null); ev = null; if (r?.outcome === "accepted") b.hidden = true; return; }
    const ua = navigator.userAgent, edge = /Edg\//.test(ua), yandex = /YaBrowser/.test(ua), chrome = /Chrome\//.test(ua) && !edge && !yandex && !/OPR\//.test(ua);
    const how = edge ? `<li>Yuqori o'ngdagi <b>⋯</b> menyu → <b>Ilovalar</b> (Apps) → <b>Ushbu saytni ilova sifatida o'rnatish</b>.</li>`
      : chrome ? `<li>Yuqori o'ngdagi <b>⋮</b> menyu → <b>Saqlash va ulashish</b> (Cast, save and share) → <b>Sahifani ilova sifatida o'rnatish</b> (Install page as app).</li>`
      : `<li>Bu brauzer (${yandex ? "Yandex" : "joriy brauzer"}) o'rnatishni to'liq qo'llamasligi mumkin. Kassani <b>Google Chrome</b> yoki <b>Microsoft Edge</b>da oching — monoblokda Edge odatda bor.</li>`;
    await K.modal({ title: "Kassani kompyuterga o'rnatish", ok: "Tushunarli", cancel: null,
      body: `<ol class="small" style="padding-left:18px;line-height:1.6">
        <li>Manzil qatorining o'ng tomonida <b>monitor va ↓ belgisi</b> bo'lsa — shuni bosing va «O'rnatish».</li>${how}
        <li>Belgi chiqmasa, sahifani <b>Ctrl+F5</b> bilan bir marta yangilang va qayta urinib ko'ring.</li>
        <li>O'rnatilgach kassani ish stolidagi <b>Kiddy Kassa</b> belgisidan oching.</li></ol>` });
  };
})();

// ===== iBox bilan aloqa (Admin → Sozlamalar) =====
(() => {
  const KIND = { sale: "Sotuv", return: "Qaytarish", debt_pay: "Qarz to'lovi", income: "Kirim", expense: "Xarajat", res_pay: "Bron avansi" };
  const tm = (t) => t ? new Date(t).toLocaleString("uz-UZ", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
  let timer = null, formSet = false;
  async function load() {
    const card = $("#ib-card"); if (!card) return;
    card.hidden = !["rahbar", "mudir"].includes(S.me?.role); if (card.hidden) return;
    const { data: st, error } = await sb.rpc("ibox_status");
    if (error) { $("#ib-stats").textContent = errText(error); return; }
    if (!st) return;
    const L = st.live || {}; const f = $("#ib-form");
    if (!formSet || !f.contains(document.activeElement)) {
      f.querySelectorAll("input[name=mode]").forEach((r) => { r.checked = r.value === (L.mode || "test"); });
      f.write.checked = !!L.write; f.stock.checked = !!L.stock; f.pause.checked = !!L.pause;
      const fils = K.getFilials?.() || [];
      $("#ib-fils").innerHTML = fils.map((x) => `<label class="ib-opt"><input type="checkbox" name="fil" value="${x.id}" ${(L.filials || []).includes(x.id) ? "checked" : ""}><span>${esc(x.name)}</span></label>`).join("");
      formSet = true;
    }
    const ro = S.me?.role !== "rahbar"; f.querySelectorAll("input,button").forEach((x) => { x.disabled = ro; });
    const b = $("#ib-badge");
    b.textContent = !L.write ? "O'chiq" : L.pause ? "⏸ To'xtatilgan — navbatda yig'ilmoqda" : L.mode === "real" ? "● Haqiqiy" : "● Sinov (qoralama)";
    b.className = "pill " + (!L.write ? "" : L.pause ? "ib-test" : L.mode === "real" ? "ib-real" : "ib-test");
    const sk = st.stock || {};
    const stk = Object.entries(sk).filter(([k]) => /^\d+$/.test(k)).map(([k, v]) => `${esc((K.getFilials?.() || []).find((x) => x.id == k)?.name || k)}: ${v.error ? "❗ " + esc(v.error) : v.skip ? esc(v.skip) : `${v.rows} xil, ${v.changed} o'zgardi`}`).join("<br>");
    $("#ib-stats").innerHTML = `
      <div class="ib-kpi"><b>${st.new}</b><span>navbatda</span></div>
      <div class="ib-kpi"><b>${st.sent_today}</b><span>bugun yuborildi</span></div>
      <div class="ib-kpi ${st.error ? "bad" : ""}"><b>${st.error}</b><span>xato</span></div>
      <div class="ib-kpi"><b class="sm">${tm(st.last_sent)}</b><span>oxirgi yuborilgan</span></div>
      <div class="ib-kpi wide"><span>Qoldiq iBox'dan: ${sk.at ? tm(sk.at) : "—"}</span><span class="small">${stk || ""}</span></div>`;
    const errs = st.errors || [];
    $("#ib-errors").innerHTML = errs.length ? `<h3>Yuborilmaganlar</h3>` + errs.map((x) => `<div class="ib-err">
        <div><b>${KIND[x.kind] || x.kind} #${x.ref_id}</b> <span class="muted small">${tm(x.created_at)} · ${x.tries} marta</span><div class="small">${esc(x.error || "")}</div></div>
        <div class="row gap"><button type="button" class="btn sm" data-ibr="${x.id}">Qayta yuborish</button><button type="button" class="btn sm ghost" data-ibs="${x.id}">O'tkazish</button></div></div>`).join("") : "";
    const rec = st.recent || [];
    $("#ib-recent").innerHTML = rec.length ? `<h3>Oxirgi yuborilganlar</h3>` + rec.map((x) => `<div class="ib-rec"><span>${KIND[x.kind] || x.kind} #${x.ref_id}</span>
        <span class="muted">${(x.ibox?.done || []).map((d) => `${esc(d.label)} №${esc(d.number ?? d.id ?? "?")}`).join(", ")}</span><span class="muted">${tm(x.sent_at)}</span></div>`).join("") : "";
    clearTimeout(timer); timer = setTimeout(() => { if (!$("#ib-card").hidden && $("#ib-card").offsetParent) load(); }, 10000);
  }
  K.loadIbox = load;
  document.addEventListener("click", async (e) => {
    const r = e.target.closest("[data-ibr],[data-ibs]"); if (!r) return;
    const skip = !!r.dataset.ibs;
    if (skip && !(await K.uiConfirm("Bu yozuv iBox'ga yuborilmaydi. iBox'da qo'lda kiritgan bo'lsangiz yoki kerak bo'lmasa — o'tkazing.", { ok: "O'tkazish" }))) return;
    const { error } = await sb.rpc("ibox_retry", { p_id: Number(r.dataset.ibr || r.dataset.ibs), p_skip: skip });
    if (error) return toast(errText(error), true);
    toast(skip ? "O'tkazildi" : "Navbatga qaytarildi — 10 soniyada yuboriladi"); load();
  });
  $("#ib-form")?.addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target;
    const mode = f.querySelector("input[name=mode]:checked")?.value || "test";
    const filials = [...f.querySelectorAll("input[name=fil]:checked")].map((x) => Number(x.value));
    if (mode === "real" && f.write.checked) {
      const ok = await K.uiConfirm(`Haqiqiy rejim: endi har bir sotuv, qaytarish va pul harakati iBox'ga YAKUNLANGAN hujjat bo'lib tushadi va iBox qoldig'i/kassasi o'zgaradi.${f.stock.checked ? " Kassa qoldig'i iBox'dan olinadi." : ""}`, { ok: "Ha, yoqish", danger: true });
      if (!ok) return;
    }
    const { error } = await sb.rpc("ibox_live_set", { p: { mode, write: f.write.checked, stock: f.stock.checked && mode === "real", filials, pause: f.pause.checked } });
    if (error) return toast(errText(error), true);
    toast("Saqlandi"); formSet = false; load();
  });
})();

// ===== iBox'ga ulash: kassa → iBox kassir tokeni =====
(() => {
  const fn = (id) => (K.getFilials?.() || []).find((x) => x.id == id)?.name || `Filial ${id}`;
  let poll = null;
  async function loadTok() {
    const box = $("#ib-tok-list"); if (!box || $("#ib-card")?.hidden) return;
    const f = $("#ib-tok-form");
    if (f && !f.fil.options.length) f.fil.innerHTML = (K.getFilials?.() || []).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
    const ro = S.me?.role !== "rahbar"; if (f) f.hidden = ro;
    const { data, error } = await sb.from("ibox_tokens").select("filial_id,register_no,label,last4,checked_at,check_ok,check_result").order("filial_id").order("register_no");
    if (error) { box.textContent = errText(error); return; }
    box.innerHTML = (data || []).length ? (data || []).map((t) => `<div class="ib-tokrow">
        <b>${esc(fn(t.filial_id))} · ${t.register_no}-kassa</b><span>${esc(t.label || "—")}</span><span class="muted">…${esc(t.last4 || "")}</span>
        <span class="${t.check_ok ? "ok" : t.check_ok === false ? "bad" : "muted"}">${esc(t.check_result || "")}</span>
        <span class="row gap"><button type="button" class="btn sm" data-tokc="${t.filial_id}:${t.register_no}">Tekshirish</button>${ro ? "" : `<button type="button" class="btn sm ghost" data-tokd="${t.filial_id}:${t.register_no}">Uzish</button>`}</span></div>`).join("")
      : `<p class="muted small">Hali ulangan kassa yo'q — hozircha umumiy kalit bilan yoziladi.</p>`;
    clearTimeout(poll);
    if ((data || []).some((t) => t.check_ok == null)) poll = setTimeout(loadTok, 3000);
  }
  const prev = K.loadIbox; K.loadIbox = async () => { await prev?.(); loadTok(); };
  $("#ib-tok-form")?.addEventListener("submit", async (e) => {
    e.preventDefault(); const f = e.target;
    const tok = f.token.value.trim(); if (!tok) return toast("Tokenni qo'ying", true);
    const { error } = await sb.rpc("ibox_token_save", { p_filial: Number(f.fil.value), p_reg: Number(f.reg.value), p_label: f.label.value, p_token: tok });
    f.token.value = "";
    if (error) return toast(errText(error), true);
    toast("Ulandi — tekshirilmoqda…"); loadTok();
  });
  document.addEventListener("click", async (e) => {
    const c = e.target.closest("[data-tokc],[data-tokd]"); if (!c) return;
    const [fil, reg] = (c.dataset.tokc || c.dataset.tokd).split(":").map(Number);
    if (c.dataset.tokd) {
      if (!(await K.uiConfirm(`${fn(fil)} · ${reg}-kassa iBox'dan uziladi (umumiy kalit bilan yozishda davom etadi).`, { ok: "Uzish", danger: true }))) return;
      const { error } = await sb.rpc("ibox_token_delete", { p_filial: fil, p_reg: reg }); if (error) return toast(errText(error), true);
    } else {
      const { error } = await sb.rpc("ibox_token_check", { p_filial: fil, p_reg: reg }); if (error) return toast(errText(error), true);
    }
    loadTok();
  });
})();

// ===== Filiallar ↔ iBox (filial, ombor, mijoz, kassalar) xaritasi =====
(() => {
  const METHODS = [["naqd", "Naqd"], ["uzcard", "Uzcard"], ["humo", "Humo"], ["click", "Click"], ["otkazma", "O'tkazma"], ["visa", "Visa"], ["mastercard", "Mastercard"], ["usd", "Dollar"]];
  let MAP = {}, FILS = [], LK = {}; // LK[iboxFilial] = lookup natijasi
  const opt = (arr) => (arr || []).map((x) => `<option value="${x.id}">${esc(x.name || "")}${x.n ? ` · ${x.n} ta hujjat` : ""}${x.active === false ? " (nofaol)" : ""}</option>`).join("");
  const num = (v) => { const n = parseInt(String(v || "").trim(), 10); return Number.isFinite(n) && n > 0 ? n : null; };
  async function loadMap() {
    const box = $("#ib-map"); if (!box || $("#ib-card")?.hidden) return;
    const ro = S.me?.role !== "rahbar"; $("#ib-fil-add").hidden = ro;
    const [{ data: st }, { data: fl }] = await Promise.all([
      sb.from("pos_settings").select("value").eq("key", "ibox_map").maybeSingle(),
      sb.from("filials").select("id,name,registers").order("id")]);
    MAP = st?.value || {}; FILS = fl || [];
    const anyIb = Number(Object.values(MAP).find((m) => m?.ibox_filial)?.ibox_filial || 7);
    const { data: g } = await sb.rpc("ibox_lookup_get", { p_ibox_filial: anyIb });
    const ibFils = g?.filials || [];
    box.innerHTML = FILS.map((f) => {
      const m = MAP[f.id] || {}; const regs = Math.max(1, f.registers || 1);
      return `<form class="ib-fil" data-fil="${f.id}">
        <div class="ib-fil-h"><b>${esc(f.name)}</b><span class="muted small">kassa filiali #${f.id}</span>
          <label class="ib-inl">Kassalar soni<input name="regs" type="number" min="1" max="9" value="${regs}" ${ro ? "disabled" : ""}></label></div>
        <div class="ib-grid">
          <label>iBox filiali<input name="ibox_filial" list="ibl-fil" value="${m.ibox_filial ?? ""}" placeholder="raqam" ${ro ? "disabled" : ""}></label>
          <button type="button" class="btn sm" data-lk="${f.id}" ${ro ? "disabled" : ""}>iBox'dan yuklash</button>
          <label>Ombor<input name="warehouse" list="ibl-wh-${f.id}" value="${m.warehouse ?? ""}" placeholder="raqam" ${ro ? "disabled" : ""}></label>
          <label>Sotuv mijozi (outlet)<input name="outlet" list="ibl-ou-${f.id}" value="${m.outlet ?? ""}" placeholder="raqam" ${ro ? "disabled" : ""}></label>
          <label>Xarajat mijozi<input name="expense_outlet" list="ibl-eo-${f.id}" value="${m.expense_outlet ?? ""}" placeholder="raqam" ${ro ? "disabled" : ""}></label>
        </div>
        <div class="ib-lkmsg small" data-msg="${f.id}"></div>
        <table class="ib-cb"><thead><tr><th>Kassa</th><th title="Bo'sh bo'lsa — yuqoridagi umumiy sotuv mijozi">iBox mijozi</th>${METHODS.map(([, n]) => `<th>${n}</th>`).join("")}</tr></thead><tbody>
          ${Array.from({ length: regs }, (_, i) => i + 1).map((r) => `<tr><td>${r}-kassa</td><td><input name="ou_${r}" list="ibl-ou-${f.id}" value="${m.outlets?.[r] ?? ""}" placeholder="${m.outlet ?? ""}" ${ro ? "disabled" : ""}></td>${METHODS.map(([k]) =>
            `<td><input name="cb_${r}_${k}" list="ibl-cb-${f.id}" value="${m.cashbox?.[r]?.[k] ?? ""}" ${ro ? "disabled" : ""}></td>`).join("")}</tr>`).join("")}
        </tbody></table>
        <datalist id="ibl-wh-${f.id}"></datalist><datalist id="ibl-ou-${f.id}"></datalist><datalist id="ibl-eo-${f.id}"></datalist><datalist id="ibl-cb-${f.id}"></datalist>
        ${ro ? "" : `<div class="row gap"><button class="btn primary sm">Saqlash</button><span class="muted small">Shu kassada ishlatiladigan har bir to'lov turiga iBox kassasini tanlang — tanlanmagan bo'lsa hujjat «Yuborilmaganlar»ga tushadi.</span></div>`}
      </form>`;
    }).join("") + `<datalist id="ibl-fil">${opt(ibFils)}</datalist>`;
    for (const f of FILS) { const ib = MAP[f.id]?.ibox_filial; if (ib) fillLk(f.id, ib, false); }
  }
  async function fillLk(fid, ib, request) {
    const msg = document.querySelector(`[data-msg="${fid}"]`); if (!msg) return;
    if (request) {
      msg.textContent = "iBox'dan o'qilmoqda…";
      const { error } = await sb.rpc("ibox_lookup_request", { p_ibox_filial: ib }); if (error) { msg.textContent = errText(error); return; }
    }
    for (let i = 0; i < (request ? 30 : 1); i++) {
      if (request) await new Promise((r) => setTimeout(r, 2000));
      const { data } = await sb.rpc("ibox_lookup_get", { p_ibox_filial: ib });
      const d = data?.data;
      if (data?.filials) { const dl = $("#ibl-fil"); if (dl) dl.innerHTML = opt(data.filials); }
      if (!d || d.loading) continue;
      LK[ib] = d;
      $(`#ibl-wh-${fid}`).innerHTML = opt(d.warehouses); $(`#ibl-ou-${fid}`).innerHTML = opt(d.outlets);
      $(`#ibl-eo-${fid}`).innerHTML = opt(d.expense_outlets); $(`#ibl-cb-${fid}`).innerHTML = opt(d.cashboxes);
      const fn = (data.filials || []).find((x) => x.id == ib)?.name;
      msg.innerHTML = d.access === false ? `<span class="bad">❗ ${esc(d.error || "Ruxsat yo'q")}</span>`
        : d.error ? `<span class="bad">❗ ${esc(d.error)}</span>`
        : `<span class="ok">✓ iBox filial ${ib}${fn ? " — " + esc(fn) : ""}: ${d.warehouses?.length || 0} ombor, ${d.cashboxes?.length || 0} kassa, ${d.outlets?.length || 0} mijoz topildi</span> <span class="muted">(maydonga bosing — ro'yxat chiqadi)</span>`;
      return;
    }
    if (request) msg.textContent = "iBox javob bermadi — keyinroq qayta urinib ko'ring";
  }
  const prev = K.loadIbox; K.loadIbox = async () => { await prev?.(); loadMap(); };
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-lk]"); if (!b) return;
    const form = b.closest("form"); const ib = num(form.ibox_filial.value);
    if (!ib) return toast("Avval iBox filial raqamini tanlang", true);
    fillLk(b.dataset.lk, ib, true);
  });
  document.addEventListener("submit", async (e) => {
    const form = e.target.closest(".ib-fil"); if (!form) return; e.preventDefault();
    const fid = form.dataset.fil, regs = Math.max(1, Math.min(9, num(form.regs.value) || 1));
    const m = { ...(MAP[fid] || {}) };
    for (const k of ["ibox_filial", "warehouse", "outlet", "expense_outlet"]) m[k] = num(form[k].value);
    if (!m.ibox_filial || !m.warehouse || !m.outlet) return toast("iBox filiali, ombor va sotuv mijozi majburiy", true);
    m.cashbox = {}; m.outlets = {};
    for (let r = 1; r <= regs; r++) { const ou = num(form[`ou_${r}`]?.value); if (ou) m.outlets[r] = ou; }
    for (let r = 1; r <= regs; r++) { m.cashbox[r] = {}; for (const [k] of METHODS) { const v = num(form[`cb_${r}_${k}`]?.value); if (v) m.cashbox[r][k] = v; } }
    if (!m.cashbox[1]?.naqd) return toast("Kamida 1-kassa uchun «Naqd» kassasini tanlang", true);
    const old = MAP[fid] || {};
    const big = old.ibox_filial && (old.ibox_filial != m.ibox_filial || old.warehouse != m.warehouse);
    if (big && !(await K.uiConfirm(`Diqqat: filial iBox'da boshqa filial/omborga o'tkaziladi (${old.ibox_filial}/${old.warehouse} → ${m.ibox_filial}/${m.warehouse}). Navbatdagi hamma hujjatlar yangi joyga ketadi, qoldiq iBox'dan yoqilgan bo'lsa — kassa qoldig'i yangi ombor bo'yicha almashadi.`, { ok: "Ha, almashtirish", danger: true }))) return;
    const next = { ...MAP, [fid]: m };
    const fRow = FILS.find((x) => x.id == fid);
    if (fRow && fRow.registers !== regs) { const { error } = await sb.rpc("kp_filial_set", { p_id: Number(fid), p_name: null, p_registers: regs }); if (error) return toast(errText(error), true); }
    const { error } = await sb.rpc("kp_setting_save", { p_key: "ibox_map", p_value: next });
    if (error) return toast(errText(error), true);
    toast("Saqlandi ✓"); loadMap();
  });
  $("#ib-fil-add")?.addEventListener("click", async () => {
    const v = await K.modal({ title: "Yangi kassa filiali", ok: "Qo'shish",
      body: `<label>Filial nomi<input name="n" placeholder="masalan, KIDDY YANGI DO'KON" autofocus></label>
        <div class="frow"><label>Kassalar soni<input name="r" type="number" min="1" max="9" value="1"></label>
        <label>Narxlar qaysi filialdan nusxalansin<select name="c">${FILS.map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join("")}</select></label></div>
        <p class="muted small">Qo'shilgach, quyida uning iBox filiali, ombori va kassalarini tanlaysiz. Xodimlarni shu filialga Admin → Xodimlar'da biriktirasiz.</p>`,
      onOk: async (f) => { const { data, error } = await sb.rpc("kp_filial_add", { p_name: f.n.value, p_registers: Number(f.r.value) || 1, p_copy_from: Number(f.c.value) || 1 }); if (error) throw error; return data; } });
    if (v) { toast("Filial qo'shildi — sahifa yangilanadi"); setTimeout(() => location.reload(), 900); }
  });
})();

// ===== yangi versiya chiqqanini kassaning o'zi aytadi (24.12: eski sahifa ochiq qolib, eski chek chiqqan edi) =====
(() => {
  const vers = (html) => [...html.matchAll(/([\w-]+\.(?:js|css))\?v=(\d+)/g)].map((m) => m[1] + m[2]).sort().join("|");
  const mine = vers(document.documentElement.outerHTML); let shown = false;
  const check = async () => {
    if (shown || document.hidden || !navigator.onLine) return;
    try {
      const r = await fetch("index.html?_ver=" + Date.now(), { cache: "no-store" }); if (!r.ok) return;
      const now = vers(await r.text()); if (!now || now === mine || shown) return;
      shown = true;
      const b = document.createElement("button"); b.type = "button"; b.id = "new-ver"; b.className = "new-ver";
      b.innerHTML = "<b>Yangi versiya tayyor</b><span>Yangilash uchun bosing — ochiq cheklar saqlanadi</span>";
      b.onclick = () => { b.disabled = true; location.reload(); };
      document.body.appendChild(b);
    } catch { /* internet yo'q — keyin tekshiramiz */ }
  };
  setTimeout(check, 20000); setInterval(check, 120000);
  document.addEventListener("visibilitychange", check);
  window.KP.checkVersion = check;
})();
