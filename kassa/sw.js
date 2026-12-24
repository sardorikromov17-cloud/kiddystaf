// Kiddy Kassa — internetsiz ishlash uchun Service Worker.
// Sahifa, uslub, skriptlar, kutubxonalar va tovar rasmlari kompyuterda saqlanadi.
// Baza so'rovlari (sotuv, qoldiq) hech qachon keshdan olinmaydi — ular navbat orqali ishlaydi.
const V = "kp-shell-v2";
const IMG = "kp-img-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "app2.js", "app3.js", "anim.js", "config.js", "manifest.webmanifest",
  "img/k.png", "img/k192.png", "img/kiddy.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(V).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => ![V, IMG].includes(k)).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const put = (name, req, res) => { if (res && (res.ok || res.type === "opaque")) caches.open(name).then((c) => c.put(req, res.clone())).catch(() => {}); return res; };
const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Supabase: faqat tovar rasmlari keshlanadi, qolgani doim tarmoqdan
  if (url.hostname.endsWith(".supabase.co")) {
    if (url.pathname.includes("/storage/v1/object/public/kassa-thumbs/")) {
      e.respondWith(caches.open(IMG).then((c) => c.match(req).then((hit) => hit || fetch(req).then((r) => put(IMG, req, r)))));
    }
    return;
  }
  // Sahifaning o'zi: avval tarmoq (yangilanish uchun), bo'lmasa saqlangan nusxa
  if (req.mode === "navigate") {
    e.respondWith(Promise.race([fetch(req), timeout(5000)])
      .then((r) => { put(V, "index.html", r.clone()); return r; })
      .catch(() => caches.match("index.html").then((r) => r || caches.match("./"))));
    return;
  }
  if (url.searchParams.has("_ver")) return; // versiya tekshiruvi — doim tarmoqdan, keshlanmaydi
  const sameOrigin = url.origin === self.location.origin;
  const cdn = /(^|\.)cdn\.jsdelivr\.net$|fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!sameOrigin && !cdn) return;
  // Fayllar: aynan shu versiya keshda bo'lsa — o'sha; yo'q bo'lsa tarmoq; internet yo'q bo'lsa — oxirgi saqlangan versiya
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => put(V, req, r))
    .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || Response.error()))));
});
