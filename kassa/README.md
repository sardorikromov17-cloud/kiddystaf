# Kiddy POS kassa — 1-bosqich

Bu bosqichda ishlaydi:
- **Kirish** (email + parol), **rollar**: rahbar, mudir, kassir, omborchi, sotuvchi
- **Smena**: ochish (kassa raqami, boshlang'ich naqd, dollar kursi), xarajat, inkassatsiya, yopish (so'm va dollar alohida sanaladi, farq hisoblanadi)
- **Kassa**: shtrix-kod skaneri yoki nom bo'yicha qidiruv, tovar kartochkalari (rasm, narx, qoldiq, tokcha), tezkor tugmalar
- **Bir nechta ochiq chek** (9 tagacha): F9 — yangi, Ctrl+1…9 — almashish; kompyuter o'chib qolsa ham saqlanadi
- **Mijoz** telefon bo'yicha (yo'q bo'lsa yaratiladi), ballar, **maslahatchi** tanlash
- **Chegirma** — rol limiti bilan (kassir 5%, mudir 15%); narx tannarxdan pastga tushmaydi
- **To'lov**: naqd, karta, QR, **dollar** (kassir kursi bilan, qaytim so'mda), ball, nasiya (faqat mudir/rahbar); aralash to'lov
- **80 mm chek** chop etish
- **Internet uzilsa** — chek navbatga qo'yiladi va keyin avtomatik yuboriladi (ikki marta yozilmaydi)
- **iBox'dan avtomatik**: tovarlar, rasmlar, shtrix-kodlar, "faqat so'm prays" tannarxi, ikkala do'konga korxonalararo sotuvlar → **kirim** (omborchi qabul qiladi; yangi tovarga narx avtomatik: so'm prays + 40%, 1000 ga yaxlitlab)
- **Harakatlar jurnali**: smena, kurs, chegirma, narx, xarajat, kirim — o'chirib bo'lmaydi

Keyingi bosqichlarda: hisobotlar, mijozlar sahifasi, sodiqlik darajalari, Kiddy TV kuponlari, chek shabloni muharriri, rahbar Telegram boti, mobil versiya va boshqalar (dizayndagi barcha ekranlar).

---

## O'rnatish

### 1. Supabase bazasi
Supabase → **SQL Editor** → quyidagi fayllarni **shu tartibda** ishga tushiring:

1. `supabase/01_schema.sql` — jadvallar
2. `supabase/02_functions.sql` — sotuv, smena, kirim funksiyalari
3. `supabase/03_rls.sql` — ruxsatlar
4. `supabase/04_sync.sql` — iBox sinxroni funksiyalari

> ⚠️ Agar loyihada allaqachon `staff`, `products`, `customers`, `shifts` nomli jadvallar bo'lsa (masalan, xodimlar dasturidan), avval menga ayting — nomlar to'qnashmasligi kerak.

### 2. iBox sinxroni (Edge Function)
1. iBox'da **yangi access token** yarating (eskisi chatda ochiq yozilgan edi), eskisini o'chiring.
2. Supabase → **Edge Functions → Secrets** ga qo'shing:
   - `IBOX_TOKEN` = yangi token
   - `IBOX_HOST` = `kiddytoys.ibox.io`
   - `IBOX_FILIAL_ID` = `10`
3. Supabase → **Edge Functions → Deploy a new function** → nomi `ibox-sync` → `supabase/functions/ibox-sync/index.ts` ichidagi kodni joylang → Deploy.
4. Birinchi to'liq sinxron (Edge Function sahifasidagi **Test** tugmasi, yoki terminalda):
   ```
   curl -X POST https://<PROJECT_REF>.supabase.co/functions/v1/ibox-sync \
     -H "Authorization: Bearer <SERVICE_ROLE_KEY>" -H "Content-Type: application/json" -d '{"full":true}'
   ```
   Javobda `"ok": true` va nechta tovar yuklangani chiqadi.
5. **Database → Extensions**: `pg_cron` va `pg_net` ni yoqing, so'ng `supabase/05_cron.sql` dagi `<PROJECT_REF>` va `<SERVICE_ROLE_KEY>` ni almashtirib ishga tushiring — sinxron har 10 daqiqada o'zi ishlaydi.
6. `supabase/06_boshlangich_narxlar.sql` — do'konlardagi mavjud tovarlarga boshlang'ich narx qo'yadi (bir marta).

### 3. Xodimlar
1. Supabase → **Authentication → Users → Add user**: email va parol (har bir xodimga).
2. SQL Editor'da rol va filial bering:
   ```sql
   insert into staff (user_id, full_name, role, filial_id)
   select id, 'Dilshod S.', 'kassir', 1 from auth.users where email = 'dilshod@kiddy.uz';
   ```
   Filiallar: **1** — DO'KON AFROSIYOB PRIMARY, **2** — KIDDY ISFANDIYOR YANGISI.
   Rollar: `rahbar`, `mudir`, `kassir`, `omborchi`, `sotuvchi`.
   > 1-bosqichda kassada ishlash uchun rahbarga ham filial bering.

### 4. Kassa sayti
1. `web/config.js` ga `SUPABASE_URL` va **anon public** kalitni yozing (Settings → API). Service role kalitni bu yerga **yozmang**.
2. `web/` papkasidagi 4 faylni GitHub Pages'ga (yoki istalgan https hostingga) joylang.
3. Har bir kassa kompyuterida bir marta `https://…/index.html?kassa=1` (ikkinchi kassada `?kassa=2`) ni oching — kassa raqami eslab qolinadi.

### 5. Chek printeri (80 mm)
- Windows'da 80 mm printerni **standart printer** qiling.
- Chrome'ni so'rovsiz chop etish uchun ishga tushiring: yorliq (ярлык) → Xususiyatlar → oxiriga ` --kiosk-printing` qo'shing.
- Shtrix-kod skaneri klaviatura kabi ishlaydi — qo'shimcha sozlash kerak emas.

---

## Muhim eslatmalar
- **Qoldiq**: tovarlar soni faqat kassa orqali qabul qilingan kirimdan boshlab hisoblanadi. Do'konda hozir turgan tovarlarning boshlang'ich sonini keyingi bosqichdagi inventarizatsiya bilan kiritamiz; ungacha sotuv ishlayveradi, qoldiq manfiy ko'rinishi mumkin.
- **Dollar**: O'zbekistonda tovar uchun xorijiy valyutada to'lov olish qonun bilan taqiqlangan; fiskal chek so'mda chiqadi. Bu funksiya egasining qarori bilan qo'shilgan.
- **iBox hujjat holati**: kirim faqat iBox'da yakunlangan (holat 114) korxonalararo sotuvlar uchun qabul qilinadi.
- Sinovlar: `test/` papkasida — SQL funksiyalari haqiqiy PostgreSQL 16 da, kassa ekrani brauzerda sinab ko'rilgan.
