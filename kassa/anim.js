// Kiddy Kassa — yengil «suyuq» animatsiyalar (faqat transform/opacity; harakat kamaytirilgan qurilmalarda o'chadi)
(() => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const root = document.documentElement; root.classList.add("anim");
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  const NUM = /-?\d(?:[\d\s\u00a0]*\d)?(?:[.,]\d+)?/;
  const parse = (s) => Number(String(s).replace(/[\s\u00a0]/g, "").replace(",", "."));
  const fmt = (n, dec) => (dec ? n.toFixed(dec) : Math.round(n).toLocaleString("ru-RU").replace(/,/g, " ")).replace(/\u00a0/g, " ");

  // 1) Raqamlar «oqib kiradi»: matndagi son eski qiymatdan yangisiga sanaladi
  // o'zimiz yozgan matn el.__w da; boshqa har qanday yozuv — yangi qiymat (animatsiya o'sha joydan davom etadi)
  const last = new WeakMap(), run = new WeakMap();
  const put = (el, t) => { el.__w = t; el.textContent = t; };
  function countTo(el, from, text) {
    const prev = run.get(el); if (prev) { cancelAnimationFrame(prev.raf); run.delete(el); }
    const m = text.match(NUM); if (!m) { last.set(el, NaN); return; }
    const to = parse(m[0]);
    if (!isFinite(to) || !isFinite(from) || from === to) { last.set(el, to); el.classList.remove("num-run"); return; }
    const dec = (m[0].split(/[.,]/)[1] || "").length, pre = text.slice(0, m.index), suf = text.slice(m.index + m[0].length);
    const t0 = performance.now(), dur = Math.min(700, 320 + Math.log10(Math.abs(to - from) + 1) * 60);
    const st = { raf: 0, cur: from }; run.set(el, st); el.classList.add("num-run");
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur); st.cur = from + (to - from) * ease(k);
      if (k < 1) { put(el, pre + fmt(st.cur, dec) + suf); st.raf = requestAnimationFrame(step); }
      else { put(el, text); run.delete(el); el.classList.remove("num-run"); last.set(el, to); }
    };
    st.raf = requestAnimationFrame(step);
  }
  const COUNT = "#t-total, #zal-total, .kpi b, .ib-kpi b:not(.sm), .sum-big, .rt-sum";
  function watchNum(el, fromZero) {
    const t = el.textContent, m = t.match(NUM); const v = m ? parse(m[0]) : NaN;
    if (fromZero && isFinite(v) && v > 0) countTo(el, 0, t); else last.set(el, v);
  }

  // 2) Chekka yangi tovar: qator suyuq to'lqin bilan kiradi; soni o'zgarsa — yengil puls
  let prevCart = new Map();
  function cartChanged(cart) {
    const now = new Map();
    cart.querySelectorAll(".ci").forEach((row) => {
      const name = row.querySelector(".nm")?.firstChild?.textContent || "";
      const q = Number(row.querySelector(".qty input")?.value || 0);
      now.set(name, q);
      if (!prevCart.has(name)) row.classList.add("ci-in");
      else if (prevCart.get(name) !== q) row.classList.add("ci-pulse");
    });
    prevCart = now;
  }

  // Birinchi ochilishda suyuq «tomchi» ekranni to'ldirib, kassani ochib beradi (sessiyada bir marta)
  let intro = false;
  function liquidIntro() {
    if (intro || sessionStorage.getItem("kp_intro")) return; intro = true; sessionStorage.setItem("kp_intro", 1);
    const o = document.createElement("div"); o.className = "liquid-intro"; o.innerHTML = "<span></span>";
    document.body.appendChild(o); setTimeout(() => o.remove(), 1300);
  }

  // 3) Tovarlar ro'yxati: qidiruv o'zgarganda kartochkalar navbat bilan ko'tarilib chiqadi
  let lastQ = null;
  function gridChanged(grid) {
    const q = document.getElementById("q")?.value ?? "";
    if (q === lastQ && grid.dataset.animDone) return;
    lastQ = q; grid.dataset.animDone = 1; if (grid.children.length) liquidIntro();
    [...grid.children].slice(0, 30).forEach((c, i) => { c.style.setProperty("--d", i * 18 + "ms"); c.classList.remove("rise"); void c.offsetWidth; c.classList.add("rise"); });
  }

  // 4) Grafik ustunlari pastdan o'sib chiqadi
  function chartIn(svg) {
    svg.querySelectorAll("rect").forEach((r, i) => { r.style.setProperty("--d", i * 22 + "ms"); r.classList.add("bar-grow"); });
  }

  const mo = new MutationObserver((list) => {
    const seenCart = new Set();
    for (const m of list) {
      const t = m.target.nodeType === 3 ? m.target.parentElement : m.target;
      if (!t) continue;
      if (t.id === "cart" && !seenCart.has(t)) { seenCart.add(t); cartChanged(t); }
      if (t.id === "grid" && m.type === "childList") gridChanged(t);
      if (t.matches?.(COUNT) && t.textContent !== t.__w) { // tashqi yozuv: dastur yangi qiymat qo'ydi
        const text = t.textContent, st = run.get(t), old = st ? st.cur : last.get(t);
        if (old != null && isFinite(old)) countTo(t, old, text); else watchNum(t, false);
      }
      for (const n of m.addedNodes || []) {
        if (n.nodeType !== 1) continue;
        if (n.matches?.("svg.chart")) chartIn(n); else n.querySelectorAll?.("svg.chart").forEach(chartIn);
        const nums = n.matches?.(COUNT) ? [n] : [...(n.querySelectorAll?.(COUNT) || [])];
        nums.forEach((el) => { if (!run.has(el)) watchNum(el, !el.closest("#cart, .totals")); });
      }
    }
  });
  const start = () => {
    mo.observe(document.body, { subtree: true, childList: true, characterData: true });
    document.querySelectorAll(COUNT).forEach((el) => watchNum(el, false));
  };
  if (document.body) start(); else addEventListener("DOMContentLoaded", start);

  // 5) Bosilganda suyuq tomchi (tovar kartochkasi, asosiy tugmalar)
  addEventListener("pointerdown", (e) => {
    const el = e.target.closest(".prod, .btn.primary, .pay-btn, .nav");
    if (!el || el.disabled) return;
    const r = el.getBoundingClientRect(), d = document.createElement("i");
    d.className = "drop"; d.style.left = e.clientX - r.left + "px"; d.style.top = e.clientY - r.top + "px";
    if (getComputedStyle(el).position === "static") el.style.position = "relative";
    el.appendChild(d); setTimeout(() => d.remove(), 650);
  }, { passive: true });

  // 6) Sahifa almashganda yumshoq paydo bo'lish
  const pageMo = new MutationObserver((list) => {
    for (const m of list) if (m.attributeName === "hidden" && !m.target.hidden && (m.target.classList.contains("page") || m.target.classList.contains("ad"))) {
      m.target.classList.remove("page-in"); void m.target.offsetWidth; m.target.classList.add("page-in");
    }
  });
  const watchPages = () => document.querySelectorAll(".page, .ad").forEach((p) => pageMo.observe(p, { attributes: true, attributeFilter: ["hidden"] }));
  if (document.readyState !== "loading") watchPages(); else addEventListener("DOMContentLoaded", watchPages);
})();
