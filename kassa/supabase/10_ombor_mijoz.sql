-- =====================================================================
-- Kiddy POS — 10: ombor (inventarizatsiya, ko'chirish, hisobdan chiqarish),
-- mijozlar (darajalar, bron, promo-kodlar, baho), tahlil, Telegram navbati
-- O'rnatish: 09 dan keyin. Qayta ishga tushirsa ham xavfsiz.
-- =====================================================================
create extension if not exists pgcrypto with schema extensions;

insert into pos_settings (key, value) values
  ('loyalty_levels', '[{"name":"Bronza","min":0,"mult":1},{"name":"Kumush","min":3000000,"mult":1.5},{"name":"Oltin","min":10000000,"mult":2}]'),
  ('low_stock_default', '2'),          -- kam qoldiq chegarasi (tovarga alohida qo'yilmagan bo'lsa)
  ('order_cover_days', '21'),          -- avtobuyurtma: necha kunlik zaxira
  ('dead_stock_days', '60'),           -- sotilmay yotgan: necha kun
  ('birthday_promo', '{"kind":"percent","value":10,"days_before":7,"valid_days":14}'),
  ('receipt_template', '{"header":"Xaridingiz uchun rahmat!","footer":"Tovarni 14 kun ichida chek bilan qaytarish mumkin.","logo":null,"bg":null,"bg_opacity":0.08,"qr":[],"rate_qr":true}'),
  ('tg_notify', '{"alerts":true,"smena":true,"low_stock":true,"daily":true}')
on conflict (key) do nothing;

alter table stock add column if not exists reserved numeric not null default 0;
alter table stock add column if not exists min_qty numeric;
alter table customers add column if not exists total_spent numeric not null default 0;
alter table customers add column if not exists note text;
alter table receipts add column if not exists promo_code text;
alter table receipts add column if not exists promo_discount numeric not null default 0;
alter table receipts add column if not exists reservation_id bigint;
alter table receipts add column if not exists rate_token text default encode(extensions.gen_random_bytes(5), 'hex');
alter table receipts add column if not exists rating int check (rating between 1 and 5);
alter table receipts add column if not exists rating_comment text;
alter table receipts add column if not exists rated_at timestamptz;
grant update (min_qty) on stock to authenticated;
grant update (note) on customers to authenticated;

-- ---------------- jadvallar ----------------
create table if not exists inventories (
  id          bigserial primary key,
  filial_id   int not null references filials(id),
  kind        text not null default 'partial' check (kind in ('full','partial')),
  status      text not null default 'open' check (status in ('open','done','cancelled')),
  note        text,
  created_by  uuid references staff(user_id),
  created_at  timestamptz not null default now(),
  finished_by uuid references staff(user_id),
  finished_at timestamptz,
  diff_qty    numeric, diff_cost numeric, diff_sum numeric
);
create table if not exists inventory_items (
  inventory_id bigint references inventories(id) on delete cascade,
  product_id   bigint references products(id),
  expected     numeric not null default 0,
  counted      numeric not null default 0,
  updated_at   timestamptz not null default now(),
  primary key (inventory_id, product_id)
);
create table if not exists transfers (
  id           bigserial primary key,
  from_filial  int not null references filials(id),
  to_filial    int not null references filials(id),
  status       text not null default 'sent' check (status in ('sent','received','cancelled')),
  note         text,
  created_by   uuid references staff(user_id),
  created_at   timestamptz not null default now(),
  received_by  uuid references staff(user_id),
  received_at  timestamptz
);
create table if not exists transfer_items (
  transfer_id  bigint references transfers(id) on delete cascade,
  product_id   bigint references products(id),
  name         text,
  qty          numeric not null,
  qty_received numeric,
  primary key (transfer_id, product_id)
);
create table if not exists writeoffs (
  id          bigserial primary key,
  filial_id   int not null references filials(id),
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  reason      text not null,
  photo       text,                    -- kichik rasm (data URL)
  total_cost  numeric,
  created_by  uuid references staff(user_id),
  created_at  timestamptz not null default now(),
  decided_by  uuid references staff(user_id),
  decided_at  timestamptz
);
create table if not exists writeoff_items (
  writeoff_id bigint references writeoffs(id) on delete cascade,
  product_id  bigint references products(id),
  name        text,
  qty         numeric not null,
  cost        numeric,
  primary key (writeoff_id, product_id)
);
create table if not exists reservations (
  id          bigserial primary key,
  client_uuid uuid unique,
  filial_id   int not null references filials(id),
  customer_id bigint not null references customers(id),
  status      text not null default 'active' check (status in ('active','sold','cancelled')),
  prepaid     numeric not null default 0,
  due_date    date,
  note        text,
  receipt_id  bigint references receipts(id),
  created_by  uuid references staff(user_id),
  created_at  timestamptz not null default now(),
  closed_at   timestamptz
);
create table if not exists reservation_items (
  reservation_id bigint references reservations(id) on delete cascade,
  product_id     bigint references products(id),
  name           text,
  qty            numeric not null,
  price          numeric not null,
  primary key (reservation_id, product_id)
);
create table if not exists reservation_payments (
  id             bigserial primary key,
  reservation_id bigint references reservations(id),
  filial_id      int not null references filials(id),
  shift_id       bigint references shifts(id),
  cashier_id     uuid references staff(user_id),
  method         text not null,
  amount_uzs     numeric not null,      -- manfiy = avans qaytarildi
  given          numeric,
  change_uzs     numeric not null default 0,
  created_at     timestamptz not null default now()
);
create table if not exists promo_codes (
  code         text primary key,
  kind         text not null default 'sum' check (kind in ('sum','percent')),
  value        numeric not null check (value > 0),
  min_sum      numeric not null default 0,
  valid_until  timestamptz,
  max_uses     int not null default 1,
  used_count   int not null default 0,
  source       text not null default 'manual',     -- manual | kiddytv | birthday
  customer_id  bigint references customers(id),
  filial_id    int references filials(id),
  note         text,
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create table if not exists tg_admins (
  chat_id    bigint primary key,
  name       text,
  created_at timestamptz not null default now()
);
create table if not exists tg_outbox (
  id         bigserial primary key,
  chat_id    bigint not null,
  text       text not null,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  error      text
);
create table if not exists birthday_sent (
  customer_id bigint references customers(id) on delete cascade,
  child       text,
  year        int,
  primary key (customer_id, child, year)
);

do $$ declare t text; begin
  foreach t in array array['inventories','inventory_items','transfers','transfer_items','writeoffs','writeoff_items',
    'reservations','reservation_items','reservation_payments','promo_codes','tg_admins','tg_outbox','birthday_sent'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
drop policy if exists kp_inv_read on inventories;          create policy kp_inv_read on inventories for select to authenticated using (can_see_filial(filial_id));
drop policy if exists kp_invi_read on inventory_items;     create policy kp_invi_read on inventory_items for select to authenticated using (exists (select 1 from inventories i where i.id = inventory_id));
drop policy if exists kp_tr_read on transfers;             create policy kp_tr_read on transfers for select to authenticated using (can_see_filial(from_filial) or can_see_filial(to_filial));
drop policy if exists kp_tri_read on transfer_items;       create policy kp_tri_read on transfer_items for select to authenticated using (exists (select 1 from transfers t where t.id = transfer_id));
drop policy if exists kp_wo_read on writeoffs;             create policy kp_wo_read on writeoffs for select to authenticated using (can_see_filial(filial_id));
drop policy if exists kp_woi_read on writeoff_items;       create policy kp_woi_read on writeoff_items for select to authenticated using (exists (select 1 from writeoffs w where w.id = writeoff_id));
drop policy if exists kp_res_read on reservations;         create policy kp_res_read on reservations for select to authenticated using (is_staff());
drop policy if exists kp_resi_read on reservation_items;   create policy kp_resi_read on reservation_items for select to authenticated using (exists (select 1 from reservations r where r.id = reservation_id));
drop policy if exists kp_resp_read on reservation_payments; create policy kp_resp_read on reservation_payments for select to authenticated using (can_see_filial(filial_id));
drop policy if exists kp_promo_read on promo_codes;        create policy kp_promo_read on promo_codes for select to authenticated using (is_manager());
drop policy if exists kp_tga_read on tg_admins;            create policy kp_tga_read on tg_admins for select to authenticated using (my_role() = 'rahbar');
grant select on inventories, inventory_items, transfers, transfer_items, writeoffs, writeoff_items,
  reservations, reservation_items, reservation_payments, promo_codes, tg_admins to authenticated;

-- ---------------- yordamchilar ----------------
create or replace function _jwt_role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role', '')
$$;

create or replace function _stock_add(p_product bigint, p_filial int, p_delta numeric, p_reason text, p_ref bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_delta = 0 then return; end if;
  insert into stock (product_id, filial_id, qty) values (p_product, p_filial, p_delta)
    on conflict (product_id, filial_id) do update set qty = stock.qty + p_delta;
  insert into stock_moves (product_id, filial_id, qty_delta, reason, ref_id, created_by)
  values (p_product, p_filial, p_delta, p_reason, p_ref, auth.uid());
end $$;

-- Telegram: rahbarlarga xabar navbatga qo'yiladi (yuborishni kassa-bot funksiyasi qiladi)
create or replace function _tg_admins(p_text text, p_kind text default 'alerts') returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce((select (value->>p_kind)::boolean from pos_settings where key = 'tg_notify'), true) is not true then return; end if;
  insert into tg_outbox (chat_id, text) select chat_id, p_text from tg_admins;
end $$;

create or replace function _level_for(p_spent numeric) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select l from jsonb_array_elements((select value from pos_settings where key = 'loyalty_levels')) l
                   where (l->>'min')::numeric <= p_spent order by (l->>'min')::numeric desc limit 1),
                  '{"name":"Bronza","mult":1}'::jsonb)
$$;

-- ================= INVENTARIZATSIYA =================
create or replace function inv_start(p_kind text, p_note text) returns bigint
language plpgsql security definer set search_path = public as $$
declare v bigint; f int := my_filial();
begin
  if my_role() not in ('rahbar','mudir','omborchi') then raise exception 'Inventarizatsiyaga ruxsat yo''q'; end if;
  if f is null then raise exception 'Filialingiz belgilanmagan'; end if;
  if exists (select 1 from inventories where filial_id = f and status = 'open') then
    raise exception 'Bu filialda ochiq inventarizatsiya bor — avval uni yakunlang';
  end if;
  insert into inventories (filial_id, kind, note, created_by) values (f, coalesce(p_kind,'partial'), p_note, auth.uid()) returning id into v;
  perform _audit('Inventarizatsiya boshlandi', 'orta', f, jsonb_build_object('id', v, 'tur', p_kind));
  return v;
end $$;

-- p_mode: 'add' (skaner: +qty) yoki 'set' (aniq son)
create or replace function inv_count(p_inv bigint, p_product bigint, p_qty numeric, p_mode text default 'add')
returns numeric language plpgsql security definer set search_path = public as $$
declare i inventories; v numeric;
begin
  select * into i from inventories where id = p_inv;
  if not found or i.status <> 'open' or not can_see_filial(i.filial_id) then raise exception 'Inventarizatsiya topilmadi yoki yopilgan'; end if;
  if my_role() not in ('rahbar','mudir','omborchi','kassir') then raise exception 'Ruxsat yo''q'; end if;
  insert into inventory_items (inventory_id, product_id, expected, counted)
  values (p_inv, p_product, coalesce((select qty from stock where product_id = p_product and filial_id = i.filial_id), 0),
          greatest(p_qty, 0))
  on conflict (inventory_id, product_id) do update
    set counted = greatest(case when p_mode = 'set' then p_qty else inventory_items.counted + p_qty end, 0), updated_at = now()
  returning counted into v;
  return v;
end $$;

create or replace function inv_finish(p_inv bigint) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i inventories; r record; d numeric; dq numeric := 0; dc numeric := 0; ds numeric := 0; n int := 0;
begin
  if my_role() not in ('rahbar','mudir') then raise exception 'Yakunlashni mudir yoki rahbar qiladi'; end if;
  select * into i from inventories where id = p_inv for update;
  if not found or i.status <> 'open' or not can_see_filial(i.filial_id) then raise exception 'Inventarizatsiya topilmadi yoki yopilgan'; end if;
  -- sanalgan tovarlar: sanalgan son bilan hozirgi qoldiq farqi
  for r in select ii.product_id, ii.counted, coalesce(s.qty, 0) cur, p.cost_price, sp.price
           from inventory_items ii join products p on p.id = ii.product_id
           left join stock s on s.product_id = ii.product_id and s.filial_id = i.filial_id
           left join store_prices sp on sp.product_id = ii.product_id and sp.filial_id = i.filial_id
           where ii.inventory_id = p_inv loop
    d := r.counted - r.cur;
    if d <> 0 then
      perform _stock_add(r.product_id, i.filial_id, d, 'inventory', p_inv);
      dq := dq + d; dc := dc + d * coalesce(r.cost_price, 0); ds := ds + d * coalesce(r.price, 0); n := n + 1;
    end if;
  end loop;
  -- to'liq inventarizatsiya: sanalmagan tovarlar 0 ga tushadi
  if i.kind = 'full' then
    for r in select s.product_id, s.qty cur, p.cost_price, sp.price from stock s join products p on p.id = s.product_id
             left join store_prices sp on sp.product_id = s.product_id and sp.filial_id = s.filial_id
             where s.filial_id = i.filial_id and s.qty <> 0
               and not exists (select 1 from inventory_items ii where ii.inventory_id = p_inv and ii.product_id = s.product_id) loop
      perform _stock_add(r.product_id, i.filial_id, -r.cur, 'inventory', p_inv);
      dq := dq - r.cur; dc := dc - r.cur * coalesce(r.cost_price, 0); ds := ds - r.cur * coalesce(r.price, 0); n := n + 1;
    end loop;
  end if;
  update inventories set status = 'done', finished_by = auth.uid(), finished_at = now(), diff_qty = dq, diff_cost = dc, diff_sum = ds where id = p_inv;
  perform _audit('Inventarizatsiya yakunlandi', case when dc < 0 then 'yuqori' else 'orta' end, i.filial_id,
    jsonb_build_object('id', p_inv, 'farqli_tovar', n, 'farq_dona', dq, 'farq_tannarx', dc, 'farq_narx', ds));
  return jsonb_build_object('changed', n, 'diff_qty', dq, 'diff_cost', dc, 'diff_sum', ds);
end $$;

create or replace function inv_cancel(p_inv bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_role() not in ('rahbar','mudir') then raise exception 'Ruxsat yo''q'; end if;
  update inventories set status = 'cancelled', finished_by = auth.uid(), finished_at = now()
  where id = p_inv and status = 'open' and can_see_filial(filial_id);
end $$;

-- ================= KO'CHIRISH =================
-- p = { to_filial, note, items:[{product_id, qty}] }
create or replace function transfer_send(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare f int := my_filial(); v bigint; it jsonb; nm text;
begin
  if my_role() not in ('rahbar','mudir','omborchi') then raise exception 'Ko''chirishga ruxsat yo''q'; end if;
  if (p->>'from_filial') is not null and my_role() = 'rahbar' then f := (p->>'from_filial')::int; end if;
  if f is null or f = (p->>'to_filial')::int then raise exception 'Filiallar noto''g''ri'; end if;
  if jsonb_array_length(coalesce(p->'items','[]')) = 0 then raise exception 'Tovar tanlanmagan'; end if;
  insert into transfers (from_filial, to_filial, note, created_by) values (f, (p->>'to_filial')::int, p->>'note', auth.uid()) returning id into v;
  for it in select * from jsonb_array_elements(p->'items') loop
    if (it->>'qty')::numeric <= 0 then raise exception 'Soni noto''g''ri'; end if;
    select name into nm from products where id = (it->>'product_id')::bigint;
    insert into transfer_items (transfer_id, product_id, name, qty) values (v, (it->>'product_id')::bigint, nm, (it->>'qty')::numeric);
    perform _stock_add((it->>'product_id')::bigint, f, -(it->>'qty')::numeric, 'transfer_out', v);
  end loop;
  perform _audit('Tovar jo''natildi', 'orta', f, jsonb_build_object('kochirish', v, 'qayerga', p->>'to_filial'));
  perform _tg_admins('🚚 Ko''chirish #' || v || ': ' || (select name from filials where id = f) || ' → ' ||
                     (select name from filials where id = (p->>'to_filial')::int) || ', ' || jsonb_array_length(p->'items') || ' xil tovar', 'alerts');
  return v;
end $$;

-- p_items: [{product_id, qty_received}] — berilmasa, jo'natilgan son qabul qilinadi
create or replace function transfer_receive(p_id bigint, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t transfers; r record; q numeric; diff numeric := 0;
begin
  select * into t from transfers where id = p_id for update;
  if not found or t.status <> 'sent' then raise exception 'Ko''chirish topilmadi yoki qabul qilingan'; end if;
  if not can_see_filial(t.to_filial) or my_role() not in ('rahbar','mudir','omborchi','kassir') then raise exception 'Bu ko''chirishni qabul qila olmaysiz'; end if;
  for r in select * from transfer_items where transfer_id = p_id loop
    q := coalesce((select (x->>'qty_received')::numeric from jsonb_array_elements(coalesce(p_items,'[]')) x
                   where (x->>'product_id')::bigint = r.product_id), r.qty);
    update transfer_items set qty_received = q where transfer_id = p_id and product_id = r.product_id;
    perform _stock_add(r.product_id, t.to_filial, q, 'transfer_in', p_id);
    diff := diff + (q - r.qty);
  end loop;
  update transfers set status = 'received', received_by = auth.uid(), received_at = now() where id = p_id;
  perform _audit('Ko''chirish qabul qilindi', case when diff <> 0 then 'yuqori' else 'past' end, t.to_filial,
    jsonb_build_object('kochirish', p_id, 'farq_dona', diff));
  return jsonb_build_object('diff', diff);
end $$;

create or replace function transfer_cancel(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare t transfers; r record;
begin
  select * into t from transfers where id = p_id for update;
  if not found or t.status <> 'sent' then raise exception 'Bekor qilib bo''lmaydi'; end if;
  if not (my_role() = 'rahbar' or (my_role() = 'mudir' and t.from_filial = my_filial())) then raise exception 'Ruxsat yo''q'; end if;
  for r in select * from transfer_items where transfer_id = p_id loop
    perform _stock_add(r.product_id, t.from_filial, r.qty, 'transfer_cancel', p_id);
  end loop;
  update transfers set status = 'cancelled' where id = p_id;
  perform _audit('Ko''chirish bekor qilindi', 'orta', t.from_filial, jsonb_build_object('kochirish', p_id));
end $$;

-- ================= HISOBDAN CHIQARISH =================
-- p = { reason, photo, items:[{product_id, qty}] }
create or replace function writeoff_create(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare f int := my_filial(); v bigint; it jsonb; nm text; c numeric; tot numeric := 0;
begin
  if my_role() not in ('rahbar','mudir','omborchi','kassir') then raise exception 'Ruxsat yo''q'; end if;
  if coalesce(trim(p->>'reason'),'') = '' then raise exception 'Sababini yozing'; end if;
  if jsonb_array_length(coalesce(p->'items','[]')) = 0 then raise exception 'Tovar tanlanmagan'; end if;
  if length(coalesce(p->>'photo','')) > 400000 then raise exception 'Rasm juda katta'; end if;
  insert into writeoffs (filial_id, reason, photo, created_by) values (f, p->>'reason', nullif(p->>'photo',''), auth.uid()) returning id into v;
  for it in select * from jsonb_array_elements(p->'items') loop
    select name, cost_price into nm, c from products where id = (it->>'product_id')::bigint;
    insert into writeoff_items (writeoff_id, product_id, name, qty, cost) values (v, (it->>'product_id')::bigint, nm, (it->>'qty')::numeric, c);
    tot := tot + coalesce(c,0) * (it->>'qty')::numeric;
  end loop;
  update writeoffs set total_cost = tot where id = v;
  perform _tg_admins('🗑 Hisobdan chiqarish so''rovi #' || v || ' (' || (select name from filials where id = f) || '): ' ||
                     (p->>'reason') || '. Tasdiqlash: kassa → Ombor → Hisobdan chiqarish', 'alerts');
  return v;
end $$;

create or replace function writeoff_decide(p_id bigint, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare w writeoffs; r record;
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Faqat rahbar tasdiqlaydi'; end if;
  select * into w from writeoffs where id = p_id for update;
  if not found or w.status <> 'pending' then raise exception 'So''rov topilmadi yoki ko''rib chiqilgan'; end if;
  if p_approve then
    for r in select * from writeoff_items where writeoff_id = p_id loop
      perform _stock_add(r.product_id, w.filial_id, -r.qty, 'writeoff', p_id);
    end loop;
  end if;
  update writeoffs set status = case when p_approve then 'approved' else 'rejected' end, decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform _audit(case when p_approve then 'Hisobdan chiqarildi' else 'Hisobdan chiqarish rad etildi' end, 'yuqori', w.filial_id,
    jsonb_build_object('id', p_id, 'tannarx', w.total_cost, 'sabab', w.reason));
end $$;

-- ================= BRON (AVANS) =================
-- p = { client_uuid, shift_id, customer_id, due_date, note, items:[{product_id, qty}], payments:[{method, amount_uzs, given, change_uzs}] }
create or replace function reservation_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s shifts; v bigint; it jsonb; pay jsonb; nm text; pr numeric; av numeric; tot numeric := 0; paid numeric := 0;
  v_uuid uuid := nullif(p->>'client_uuid','')::uuid;
begin
  if my_role() not in ('rahbar','mudir','kassir') then raise exception 'Ruxsat yo''q'; end if;
  if v_uuid is not null then
    select id into v from reservations where client_uuid = v_uuid;
    if found then return jsonb_build_object('id', v, 'duplicate', true); end if;
  end if;
  s := _check_shift((p->>'shift_id')::bigint);
  if (p->>'customer_id') is null then raise exception 'Bron uchun mijoz tanlang'; end if;
  if jsonb_array_length(coalesce(p->'items','[]')) = 0 then raise exception 'Tovar tanlanmagan'; end if;
  insert into reservations (client_uuid, filial_id, customer_id, due_date, note, created_by)
  values (v_uuid, s.filial_id, (p->>'customer_id')::bigint, nullif(p->>'due_date','')::date, p->>'note', auth.uid()) returning id into v;
  for it in select * from jsonb_array_elements(p->'items') loop
    select p2.name, sp.price into nm, pr from products p2 left join store_prices sp on sp.product_id = p2.id and sp.filial_id = s.filial_id
      where p2.id = (it->>'product_id')::bigint;
    if pr is null then raise exception 'Tovar narxi yo''q: %', nm; end if;
    select coalesce(qty,0) - coalesce(reserved,0) into av from stock where product_id = (it->>'product_id')::bigint and filial_id = s.filial_id;
    if coalesce(av,0) < (it->>'qty')::numeric then raise exception '"%" yetarli emas (bo''sh qoldiq: %)', nm, coalesce(av,0); end if;
    insert into reservation_items (reservation_id, product_id, name, qty, price) values (v, (it->>'product_id')::bigint, nm, (it->>'qty')::numeric, pr);
    update stock set reserved = reserved + (it->>'qty')::numeric where product_id = (it->>'product_id')::bigint and filial_id = s.filial_id;
    tot := tot + pr * (it->>'qty')::numeric;
  end loop;
  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    if (pay->>'amount_uzs')::numeric <= 0 then continue; end if;
    if not (pay->>'method' = 'usd' or _valid_money_method(pay->>'method')) then raise exception 'To''lov turi noto''g''ri'; end if;
    insert into reservation_payments (reservation_id, filial_id, shift_id, cashier_id, method, amount_uzs, given, change_uzs)
    values (v, s.filial_id, s.id, auth.uid(), pay->>'method', (pay->>'amount_uzs')::numeric, nullif(pay->>'given','')::numeric,
            coalesce(nullif(pay->>'change_uzs','')::numeric, 0));
    paid := paid + (pay->>'amount_uzs')::numeric;
  end loop;
  if paid > tot then raise exception 'Avans tovar summasidan ko''p'; end if;
  update reservations set prepaid = paid where id = v;
  perform _audit('Bron qilindi', 'past', s.filial_id, jsonb_build_object('bron', v, 'summa', tot, 'avans', paid));
  return jsonb_build_object('id', v, 'total', tot, 'prepaid', paid);
end $$;

create or replace function reservation_cancel(p_id bigint, p_shift bigint, p_refund_method text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare rv reservations; s shifts; r record;
begin
  select * into rv from reservations where id = p_id for update;
  if not found or rv.status <> 'active' then raise exception 'Bron topilmadi yoki yopilgan'; end if;
  if my_role() not in ('rahbar','mudir') and not (my_role() = 'kassir' and rv.prepaid = 0) then
    raise exception 'Avansli bronni mudir yoki rahbar bekor qiladi';
  end if;
  for r in select * from reservation_items where reservation_id = p_id loop
    update stock set reserved = greatest(reserved - r.qty, 0) where product_id = r.product_id and filial_id = rv.filial_id;
  end loop;
  if rv.prepaid > 0 then
    s := _check_shift(p_shift);
    if not _valid_money_method(coalesce(p_refund_method,'naqd')) then raise exception 'Usul noto''g''ri'; end if;
    insert into reservation_payments (reservation_id, filial_id, shift_id, cashier_id, method, amount_uzs)
    values (p_id, s.filial_id, s.id, auth.uid(), coalesce(p_refund_method,'naqd'), -rv.prepaid);
  end if;
  update reservations set status = 'cancelled', closed_at = now() where id = p_id;
  perform _audit('Bron bekor qilindi', 'orta', rv.filial_id, jsonb_build_object('bron', p_id, 'avans_qaytarildi', rv.prepaid));
  return jsonb_build_object('refund', rv.prepaid);
end $$;

-- ================= PROMO-KODLAR =================
create or replace function promo_check(p_code text, p_sum numeric) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare pc promo_codes; d numeric;
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  select * into pc from promo_codes where code = upper(trim(p_code));
  if not found or not pc.active then raise exception 'Promo-kod topilmadi'; end if;
  if pc.used_count >= pc.max_uses then raise exception 'Promo-kod ishlatilgan'; end if;
  if pc.valid_until is not null and pc.valid_until < now() then raise exception 'Promo-kod muddati tugagan'; end if;
  if pc.filial_id is not null and pc.filial_id <> my_filial() then raise exception 'Bu promo-kod boshqa filial uchun'; end if;
  if p_sum < pc.min_sum then raise exception 'Promo-kod % so''mdan ortiq xaridga', pc.min_sum; end if;
  d := case when pc.kind = 'percent' then round(p_sum * least(pc.value, 100) / 100) else least(pc.value, p_sum) end;
  return jsonb_build_object('code', pc.code, 'kind', pc.kind, 'value', pc.value, 'discount', d, 'source', pc.source,
    'customer_id', pc.customer_id, 'note', pc.note);
end $$;

create or replace function promo_create(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare c text := upper(nullif(trim(p->>'code'),''));
begin
  -- rahbar yoki server (Edge Function / cron). Oddiy foydalanuvchi kod yarata olmaydi.
  if my_role() is distinct from 'rahbar' and _jwt_role() in ('authenticated','anon') then
    raise exception 'Faqat rahbar';
  end if;
  if c is null then c := 'K' || upper(encode(extensions.gen_random_bytes(4), 'hex')); end if;
  if c !~ '^[A-Z0-9-]{4,20}$' then raise exception 'Kod: 4–20 ta lotin harf/raqam'; end if;
  insert into promo_codes (code, kind, value, min_sum, valid_until, max_uses, source, customer_id, filial_id, note)
  values (c, coalesce(p->>'kind','sum'), (p->>'value')::numeric, coalesce((p->>'min_sum')::numeric, 0),
          coalesce(nullif(p->>'valid_until','')::timestamptz, case when (p->>'valid_days') is not null then now() + make_interval(days => (p->>'valid_days')::int) end),
          coalesce((p->>'max_uses')::int, 1), coalesce(p->>'source','manual'), nullif(p->>'customer_id','')::bigint,
          nullif(p->>'filial_id','')::int, p->>'note');
  return c;
end $$;

create or replace function promo_toggle(p_code text, p_active boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Faqat rahbar'; end if;
  update promo_codes set active = p_active where code = p_code;
end $$;

-- ================= SOTUV (promo, daraja, bron avansi bilan) =================
create or replace function sell(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s shifts; r app_role := my_role(); rid bigint; it jsonb; pay jsonb;
  v_price numeric; v_cost numeric; v_name text; v_qty numeric;
  v_sub numeric := 0; v_cost_total numeric := 0; v_disc numeric; v_total numeric;
  v_paid numeric := 0; v_limit numeric; v_pts_used int; v_pts_add int; v_cust customers;
  v_nasiya numeric := 0; v_uuid uuid := nullif(p->>'client_uuid','')::uuid;
  v_promo record; v_pcode text; v_promo_disc numeric := 0; v_lvl jsonb; v_avans numeric := 0; v_res reservations; ri record;
  v_token text;
begin
  if r is null or r not in ('rahbar','mudir','kassir') then raise exception 'Sotuvga ruxsat yo''q'; end if;
  if v_uuid is not null then
    select id into rid from receipts where client_uuid = v_uuid;
    if found then return jsonb_build_object('id', rid, 'duplicate', true); end if;
  end if;
  s := _check_shift((p->>'shift_id')::bigint);
  if jsonb_array_length(coalesce(p->'items','[]')) = 0 then raise exception 'Chek bo''sh'; end if;

  for it in select * from jsonb_array_elements(p->'items') loop
    v_qty := (it->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Soni noto''g''ri'; end if;
    select sp.price, pr.cost_price into v_price, v_cost
      from products pr left join store_prices sp on sp.product_id = pr.id and sp.filial_id = s.filial_id
      where pr.id = (it->>'product_id')::bigint;
    if v_price is null then raise exception 'Tovarga do''kon narxi qo''yilmagan (id %)', it->>'product_id'; end if;
    v_sub := v_sub + v_price * v_qty;
    v_cost_total := v_cost_total + coalesce(v_cost, 0) * v_qty;
  end loop;

  v_disc := greatest(coalesce((p->>'discount')::numeric, 0), 0);
  v_limit := coalesce((select (value->>r::text)::numeric from pos_settings where key = 'discount_limit'), 0);
  if v_disc > round(v_sub * v_limit / 100) then raise exception 'Chegirma limitdan oshdi (% %%)', v_limit; end if;

  -- promo-kod (Kiddy TV, tug'ilgan kun, qo'lda)
  if nullif(trim(p->>'promo_code'),'') is not null then
    select * into v_promo from promo_codes where code = upper(trim(p->>'promo_code')) for update;
    if not found or not v_promo.active then raise exception 'Promo-kod topilmadi'; end if;
    if v_promo.used_count >= v_promo.max_uses then raise exception 'Promo-kod ishlatilgan'; end if;
    if v_promo.valid_until is not null and v_promo.valid_until < now() then raise exception 'Promo-kod muddati tugagan'; end if;
    if v_promo.filial_id is not null and v_promo.filial_id <> s.filial_id then raise exception 'Bu promo-kod boshqa filial uchun'; end if;
    if v_sub - v_disc < v_promo.min_sum then raise exception 'Promo-kod % so''mdan ortiq xaridga', v_promo.min_sum; end if;
    v_pcode := v_promo.code;
    v_promo_disc := case when v_promo.kind = 'percent' then round((v_sub - v_disc) * least(v_promo.value, 100) / 100)
                         else least(v_promo.value, v_sub - v_disc) end;
  end if;

  v_total := v_sub - v_disc - v_promo_disc;
  if v_sub - v_disc < v_cost_total and r <> 'rahbar' then raise exception 'Narx tannarxdan past bo''lib qoldi'; end if;

  v_pts_used := greatest(coalesce((p->>'points_used')::int, 0), 0);
  if (p->>'customer_id') is not null then
    select * into v_cust from customers where id = (p->>'customer_id')::bigint for update;
    if not found then raise exception 'Mijoz topilmadi'; end if;
  end if;
  if v_pts_used > 0 and (v_cust.id is null or v_cust.points < v_pts_used) then raise exception 'Ball yetarli emas'; end if;

  -- bron
  if (p->>'reservation_id') is not null then
    select * into v_res from reservations where id = (p->>'reservation_id')::bigint for update;
    if not found or v_res.status <> 'active' then raise exception 'Bron topilmadi yoki yopilgan'; end if;
    if v_res.filial_id <> s.filial_id then raise exception 'Bron boshqa filialda'; end if;
  end if;

  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    v_paid := v_paid + (pay->>'amount_uzs')::numeric;
    if pay->>'method' = 'nasiya' then v_nasiya := v_nasiya + (pay->>'amount_uzs')::numeric; end if;
    if pay->>'method' = 'avans' then v_avans := v_avans + (pay->>'amount_uzs')::numeric; end if;
    if pay->>'method' = 'ball' and (pay->>'amount_uzs')::numeric <> v_pts_used then raise exception 'Ball to''lovi noto''g''ri'; end if;
    if pay->>'method' = 'usd' and s.usd_rate is null then raise exception 'Dollar kursi qo''yilmagan'; end if;
  end loop;
  if abs(v_paid - v_total) > 1 then raise exception 'To''lov summasi chek summasiga teng emas (% / %)', v_paid, v_total; end if;
  if v_avans > 0 and (v_res.id is null or v_avans > v_res.prepaid) then raise exception 'Avans summasi noto''g''ri'; end if;
  if v_nasiya > 0 then
    if v_cust.id is null then raise exception 'Nasiya uchun mijoz tanlang'; end if;
    if r = 'kassir' and _setting_txt('nasiya_kassir', 'true') <> 'true' then raise exception 'Kassir qarzga bera olmaydi (Admin → Sozlamalar)'; end if;
  end if;

  v_lvl := _level_for(coalesce(v_cust.total_spent, 0));
  v_pts_add := floor((v_total - v_pts_used) / 1000 * _setting_num('points_per_1000', 1) * coalesce((v_lvl->>'mult')::numeric, 1));

  insert into receipts (client_uuid, filial_id, shift_id, cashier_id, seller_id, customer_id,
                        subtotal, discount, total, usd_rate, points_added, points_used, promo_code, promo_discount, reservation_id)
  values (v_uuid, s.filial_id, s.id, auth.uid(), nullif(p->>'seller_id','')::uuid, v_cust.id,
          v_sub, v_disc + v_promo_disc, v_total, s.usd_rate, case when v_cust.id is null then 0 else v_pts_add end, v_pts_used,
          v_pcode, v_promo_disc, v_res.id)
  returning id, rate_token into rid, v_token;

  for it in select * from jsonb_array_elements(p->'items') loop
    v_qty := (it->>'qty')::numeric;
    select pr.name, sp.price, pr.cost_price into v_name, v_price, v_cost
      from products pr join store_prices sp on sp.product_id = pr.id and sp.filial_id = s.filial_id
      where pr.id = (it->>'product_id')::bigint;
    insert into receipt_items (receipt_id, product_id, name, qty, price, cost, sum)
    values (rid, (it->>'product_id')::bigint, v_name, v_qty, v_price, v_cost, v_price * v_qty);
    perform _stock_add((it->>'product_id')::bigint, s.filial_id, -v_qty, 'sale', rid);
  end loop;

  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    insert into payments (receipt_id, method, amount_uzs, given, change_uzs)
    values (rid, pay->>'method', (pay->>'amount_uzs')::numeric,
            nullif(pay->>'given','')::numeric, coalesce(nullif(pay->>'change_uzs','')::numeric, 0));
  end loop;

  if v_pcode is not null then
    update promo_codes set used_count = used_count + 1, last_used_at = now() where code = v_pcode;
  end if;
  if v_res.id is not null then
    for ri in select * from reservation_items where reservation_id = v_res.id loop
      update stock set reserved = greatest(reserved - ri.qty, 0) where product_id = ri.product_id and filial_id = s.filial_id;
    end loop;
    update reservations set status = 'sold', receipt_id = rid, closed_at = now() where id = v_res.id;
  end if;
  if v_cust.id is not null then
    update customers set points = points - v_pts_used + v_pts_add, debt = debt + v_nasiya,
           total_spent = total_spent + v_total, level = _level_for(total_spent + v_total)->>'name'
    where id = v_cust.id;
  end if;

  if v_disc > 0 then
    perform _audit('Chegirma', case when v_disc > v_sub * 0.05 then 'yuqori' else 'past' end, s.filial_id,
      jsonb_build_object('chek', rid, 'summa', v_disc, 'foiz', round(v_disc * 100 / nullif(v_sub,0), 1)));
  end if;

  return jsonb_build_object('id', rid, 'total', v_total, 'rate_token', v_token, 'promo_discount', v_promo_disc,
    'points_added', case when v_cust.id is null then 0 else v_pts_add end, 'level', v_lvl->>'name');
end $$;

create or replace function kp_check_pay_method() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.method in ('naqd','usd','ball','nasiya','avans') then return new; end if;
  if not exists (select 1 from pay_types where code = new.method and active) then
    raise exception 'To''lov turi topilmadi yoki o''chirilgan: %', new.method;
  end if;
  return new;
end $$;

-- ================= SMENA HISOBOTI (yakuniy) =================
create or replace function shift_summary(p_shift bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s shifts; j jsonb;
begin
  select * into s from shifts where id = p_shift;
  if not found then raise exception 'Smena topilmadi'; end if;
  if s.cashier_id <> auth.uid() and not (is_manager() and can_see_filial(s.filial_id)) then raise exception 'Ruxsat yo''q'; end if;
  with m as (
    select pm.method, pm.amount_uzs amt, pm.given, pm.change_uzs from payments pm join receipts r on r.id = pm.receipt_id where r.shift_id = p_shift
    union all select method, amount_uzs, given, change_uzs from debt_payments where shift_id = p_shift
    union all select method, amount_uzs, given, change_uzs from reservation_payments where shift_id = p_shift
    union all select method, -(total - debt_part), null, 0 from returns where shift_id = p_shift and method <> 'qarz' and total > debt_part
  )
  select jsonb_build_object(
    'receipts',      (select count(*) from receipts where shift_id = p_shift),
    'total',         (select coalesce(sum(total),0) from receipts where shift_id = p_shift),
    'returns',       (select coalesce(sum(total),0) from returns where shift_id = p_shift),
    'returns_count', (select count(*) from returns where shift_id = p_shift),
    'debt_paid',     (select coalesce(sum(amount_uzs),0) from debt_payments where shift_id = p_shift),
    'avans',         (select coalesce(sum(amount_uzs),0) from reservation_payments where shift_id = p_shift),
    'naqd',          (select coalesce(sum(amt),0) from m where method = 'naqd'),
    'karta',         (select coalesce(sum(amt),0) from m where method not in ('naqd','usd','ball','nasiya','avans')),
    'by_type',       (select coalesce(jsonb_agg(jsonb_build_object('code', x.method, 'name', coalesce(t.name, x.method), 'sum', x.s) order by t.sort nulls last), '[]'::jsonb)
                      from (select method, sum(amt) s from m where method not in ('naqd','usd','ball','nasiya','avans') group by method) x
                      left join pay_types t on t.code = x.method),
    'usd_uzs',       (select coalesce(sum(amt),0) from m where method = 'usd'),
    'usd_given',     (select coalesce(sum(given),0) from m where method = 'usd'),
    'usd_change_uzs',(select coalesce(sum(change_uzs),0) from m where method = 'usd'),
    'ball',          (select coalesce(sum(amt),0) from m where method = 'ball'),
    'nasiya',        (select coalesce(sum(amt),0) from m where method = 'nasiya'),
    'expenses',      (select coalesce(sum(amount),0) from pos_expenses where shift_id = p_shift),
    'opening_cash',  s.opening_cash, 'cash_out_uzs', s.cash_out_uzs, 'cash_out_usd', s.cash_out_usd, 'usd_rate', s.usd_rate
  ) into j;
  j := j || jsonb_build_object(
    'expected_uzs', (j->>'opening_cash')::numeric + (j->>'naqd')::numeric - (j->>'usd_change_uzs')::numeric
                    - (j->>'expenses')::numeric - (j->>'cash_out_uzs')::numeric,
    'expected_usd', (j->>'usd_given')::numeric - (j->>'cash_out_usd')::numeric);
  return j;
end $$;

-- ================= MIJOZ KARTASI =================
create or replace function customer_card(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare c customers;
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  select * into c from customers where id = p_id;
  if not found then raise exception 'Mijoz topilmadi'; end if;
  return to_jsonb(c) || jsonb_build_object(
    'level_info', _level_for(c.total_spent),
    'next_level', (select l from jsonb_array_elements((select value from pos_settings where key='loyalty_levels')) l
                   where (l->>'min')::numeric > c.total_spent order by (l->>'min')::numeric limit 1),
    'visits', (select count(*) from receipts where customer_id = p_id),
    'last_visit', (select max(created_at) from receipts where customer_id = p_id),
    'receipts', (select coalesce(jsonb_agg(x order by x->>'created_at' desc), '[]') from (
        select jsonb_build_object('id', r.id, 'created_at', r.created_at, 'total', r.total, 'status', r.status,
          'items', (select string_agg(i.name || ' ×' || i.qty, ', ') from receipt_items i where i.receipt_id = r.id)) x
        from receipts r where r.customer_id = p_id order by r.created_at desc limit 30) q),
    'debt_payments', (select coalesce(jsonb_agg(jsonb_build_object('created_at', created_at, 'amount', amount_uzs, 'method', method) order by created_at desc), '[]')
        from debt_payments where customer_id = p_id),
    'reservations', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'status', status, 'prepaid', prepaid, 'due_date', due_date, 'created_at', created_at) order by created_at desc), '[]')
        from reservations where customer_id = p_id),
    'promos', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'kind', kind, 'value', value, 'valid_until', valid_until, 'used', used_count >= max_uses)), '[]')
        from promo_codes where customer_id = p_id and active));
end $$;

create or replace function customer_save(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare v bigint := nullif(p->>'id','')::bigint; ph text := nullif(regexp_replace(coalesce(p->>'phone',''), '[^0-9+]', '', 'g'), '');
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  if coalesce(trim(p->>'full_name'),'') = '' then raise exception 'Ismini yozing'; end if;
  if v is null then
    insert into customers (full_name, phone, children, note) values (trim(p->>'full_name'), ph, coalesce(p->'children','[]'), p->>'note') returning id into v;
  else
    update customers set full_name = trim(p->>'full_name'), phone = coalesce(ph, phone), children = coalesce(p->'children', children),
      note = p->>'note' where id = v;
  end if;
  return v;
exception when unique_violation then raise exception 'Bu telefon raqam boshqa mijozda bor';
end $$;

-- ================= BAHO (chekdagi QR, mijoz telefonidan) =================
create or replace function rate_receipt(p_id bigint, p_token text, p_stars int, p_comment text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r receipts;
begin
  select * into r from receipts where id = p_id and rate_token = p_token;
  if not found then raise exception 'Chek topilmadi'; end if;
  if r.rated_at is not null then raise exception 'Bu chek bo''yicha baho berilgan. Rahmat!'; end if;
  if p_stars not between 1 and 5 then raise exception 'Baho 1–5'; end if;
  update receipts set rating = p_stars, rating_comment = left(p_comment, 500), rated_at = now() where id = p_id;
  if p_stars <= 2 then
    perform _tg_admins('⚠️ Past baho (' || p_stars || '★) — chek #' || p_id || ', ' ||
      coalesce((select full_name from staff where user_id = coalesce(r.seller_id, r.cashier_id)), '') ||
      coalesce(': ' || nullif(left(p_comment, 200), ''), ''), 'alerts');
  end if;
  return jsonb_build_object('ok', true, 'seller', (select full_name from staff where user_id = coalesce(r.seller_id, r.cashier_id)));
end $$;

create or replace function receipt_public(p_id bigint, p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', r.id, 'created_at', r.created_at, 'total', r.total, 'rated', r.rated_at is not null,
    'filial', (select name from filials where id = r.filial_id),
    'seller', (select full_name from staff where user_id = coalesce(r.seller_id, r.cashier_id)))
  from receipts r where r.id = p_id and r.rate_token = p_token
$$;

-- ================= TAHLIL =================
-- kam qolgan + avtobuyurtma tavsiyasi
create or replace function low_stock(p_filial int default null) returns table
  (product_id bigint, name text, filial_id int, filial text, qty numeric, reserved numeric, min_qty numeric,
   sold_30 numeric, per_day numeric, suggest numeric, cost numeric, price numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare dflt numeric := _setting_num('low_stock_default', 2); cover numeric := _setting_num('order_cover_days', 21);
begin
  if not is_manager() and my_role() <> 'omborchi' then raise exception 'Ruxsat yo''q'; end if;
  return query
  with sold as (
    select ri.product_id, r.filial_id, sum(ri.qty - ri.returned_qty) q from receipt_items ri join receipts r on r.id = ri.receipt_id
    where r.created_at >= now() - interval '30 days' group by 1, 2)
  select s.product_id, p.name, s.filial_id, f.name, s.qty, s.reserved, coalesce(s.min_qty, dflt),
         coalesce(sd.q, 0), round(coalesce(sd.q, 0) / 30.0, 2),
         greatest(ceil(coalesce(sd.q, 0) / 30.0 * cover) - (s.qty - s.reserved), coalesce(s.min_qty, dflt) - (s.qty - s.reserved), 0),
         case when my_role() = 'rahbar' then p.cost_price end, sp.price
  from stock s join products p on p.id = s.product_id and p.active join filials f on f.id = s.filial_id
  left join sold sd on sd.product_id = s.product_id and sd.filial_id = s.filial_id
  left join store_prices sp on sp.product_id = s.product_id and sp.filial_id = s.filial_id
  where can_see_filial(s.filial_id) and (p_filial is null or s.filial_id = p_filial)
    and (s.qty - s.reserved) <= greatest(coalesce(s.min_qty, dflt), ceil(coalesce(sd.q, 0) / 30.0 * 7))
    and (coalesce(sd.q, 0) > 0 or s.min_qty is not null or s.qty > 0)
  order by coalesce(sd.q, 0) desc, s.qty;
end $$;

create or replace function dead_stock(p_filial int default null, p_days int default null) returns table
  (product_id bigint, name text, filial text, qty numeric, last_sale timestamptz, days int, cost_sum numeric, price_sum numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare d int := coalesce(p_days, _setting_num('dead_stock_days', 60)::int);
begin
  if not is_manager() then raise exception 'Ruxsat yo''q'; end if;
  return query
  select s.product_id, p.name, f.name, s.qty, ls.t, (extract(day from now() - coalesce(ls.t, p.created_at)))::int,
         case when my_role() = 'rahbar' then s.qty * p.cost_price end, s.qty * sp.price
  from stock s join products p on p.id = s.product_id join filials f on f.id = s.filial_id
  left join lateral (select max(r.created_at) t from receipt_items ri join receipts r on r.id = ri.receipt_id
                     where ri.product_id = s.product_id and r.filial_id = s.filial_id) ls on true
  left join store_prices sp on sp.product_id = s.product_id and sp.filial_id = s.filial_id
  where s.qty > 0 and can_see_filial(s.filial_id) and (p_filial is null or s.filial_id = p_filial)
    and coalesce(ls.t, p.created_at) < now() - make_interval(days => d)
  order by s.qty * coalesce(sp.price, 0) desc;
end $$;

create or replace function abc_report(p_from date, p_to date, p_filial int default null) returns table
  (product_id bigint, name text, qty numeric, revenue numeric, profit numeric, share numeric, cum_share numeric, cls text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not is_manager() then raise exception 'Ruxsat yo''q'; end if;
  return query
  with x as (
    select ri.product_id, max(ri.name) name, sum(ri.qty - ri.returned_qty) qty,
           sum((ri.qty - ri.returned_qty) * ri.price * r.total / nullif(r.subtotal, 0)) rev,
           sum((ri.qty - ri.returned_qty) * (ri.price * r.total / nullif(r.subtotal, 0) - coalesce(ri.cost, 0))) pr
    from receipt_items ri join receipts r on r.id = ri.receipt_id
    where r.created_at >= _d(p_from) and r.created_at < _d(p_to + 1) and can_see_filial(r.filial_id)
      and (p_filial is null or r.filial_id = p_filial)
    group by ri.product_id having sum(ri.qty - ri.returned_qty) > 0),
  y as (select x.*, rev / nullif(sum(rev) over (), 0) sh,
               sum(rev) over (order by rev desc, product_id rows unbounded preceding) / nullif(sum(rev) over (), 0) cum from x)
  select product_id, name, qty, round(rev), case when my_role() = 'rahbar' then round(pr) end, round(sh * 100, 2), round(cum * 100, 2),
         case when cum - sh < 0.8 then 'A' when cum - sh < 0.95 then 'B' else 'C' end
  from y order by rev desc;
end $$;

create or replace function shift_history(p_from date, p_to date, p_filial int default null) returns table
  (id bigint, filial text, cashier text, opened_at timestamptz, closed_at timestamptz, expected_uzs numeric, counted_uzs numeric,
   diff_uzs numeric, expected_usd numeric, counted_usd numeric, diff_usd numeric, note text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not is_manager() then raise exception 'Ruxsat yo''q'; end if;
  return query
  select s.id, f.name, st.full_name, s.opened_at, s.closed_at, s.expected_uzs, s.counted_uzs, s.counted_uzs - s.expected_uzs,
         s.expected_usd, s.counted_usd, s.counted_usd - s.expected_usd, s.note
  from shifts s join filials f on f.id = s.filial_id left join staff st on st.user_id = s.cashier_id
  where s.closed_at is not null and s.closed_at >= _d(p_from) and s.closed_at < _d(p_to + 1)
    and can_see_filial(s.filial_id) and (p_filial is null or s.filial_id = p_filial)
  order by s.closed_at desc;
end $$;

create or replace function ratings_report(p_from date, p_to date) returns table (name text, cnt bigint, avg numeric, low bigint, comments jsonb)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not is_manager() then raise exception 'Ruxsat yo''q'; end if;
  return query
  select coalesce(st.full_name, '?'), count(*), round(avg(r.rating), 2), count(*) filter (where r.rating <= 2),
         coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'stars', r.rating, 'text', r.rating_comment)) filter (where r.rating_comment <> ''), '[]')
  from receipts r left join staff st on st.user_id = coalesce(r.seller_id, r.cashier_id)
  where r.rated_at >= _d(p_from) and r.rated_at < _d(p_to + 1) and can_see_filial(r.filial_id)
  group by st.full_name order by avg(r.rating) desc;
end $$;

-- ================= TELEGRAM: hodisalar =================
create or replace function kp_audit_tg() returns trigger
language plpgsql security definer set search_path = public as $$
declare f text := (select name from filials where id = new.filial_id); who text := (select full_name from staff where user_id = new.user_id);
  sm jsonb;
begin
  if new.action = 'Smena yopildi' then
    begin
      select jsonb_build_object('total', (select coalesce(sum(total),0) from receipts where shift_id = (new.details->>'shift')::bigint),
                                'cnt', (select count(*) from receipts where shift_id = (new.details->>'shift')::bigint)) into sm;
    exception when others then sm := '{}'; end;
    perform _tg_admins('🧾 Smena yopildi — ' || coalesce(f,'') || ', ' || coalesce(who,'') || E'\n' ||
      'Savdo: ' || to_char(coalesce((sm->>'total')::numeric,0), 'FM999G999G999') || ' so''m, ' || coalesce(sm->>'cnt','0') || ' chek' || E'\n' ||
      'Kassa farqi: ' || to_char(coalesce((new.details->>'farq_uzs')::numeric,0), 'FM999G999G990') || ' so''m' ||
      case when coalesce((new.details->>'farq_usd')::numeric,0) <> 0 then ', $' || (new.details->>'farq_usd') else '' end ||
      case when coalesce((new.details->>'farq_uzs')::numeric,0) <> 0 then ' ❗' else ' ✅' end, 'smena');
  elsif new.level = 'yuqori' then
    perform _tg_admins('⚠️ ' || new.action || ' — ' || coalesce(f,'') || ', ' || coalesce(who,'') || E'\n' ||
      (select string_agg(k || ': ' || v, ', ') from jsonb_each_text(coalesce(new.details,'{}')) as e(k, v)), 'alerts');
  end if;
  return null;
end $$;
drop trigger if exists kp_audit_tg on audit_log;
create trigger kp_audit_tg after insert on audit_log for each row execute function kp_audit_tg();

-- kunlik ishlar (09:00 Toshkent): kam qoldiq, kunlik hisobot, tug'ilgan kunlar
create or replace function kp_daily_jobs() returns jsonb
language plpgsql security definer set search_path = public as $$
declare t text; n int := 0; c record; bp jsonb := (select value from pos_settings where key = 'birthday_promo'); code text;
  dbefore int; ch jsonb; bd date; nb date;
begin
  -- kechagi savdo
  select string_agg(f.name || ': ' || to_char(coalesce(x.s,0), 'FM999G999G990') || ' so''m (' || coalesce(x.c,0) || ' chek)', E'\n') into t
  from filials f left join (select filial_id, sum(total) s, count(*) c from receipts
    where created_at >= _d(current_date - 1) and created_at < _d(current_date) group by 1) x on x.filial_id = f.id;
  perform _tg_admins('📊 Kechagi savdo' || E'\n' || coalesce(t, '—'), 'daily');

  -- kam qoldiq (faqat sotilayotganlar)
  select string_agg(name || ' — ' || qty || ' dona (' || filial || ')', E'\n') into t from (
    select p.name, s.qty - s.reserved qty, f.name filial from stock s join products p on p.id = s.product_id join filials f on f.id = s.filial_id
    where (s.qty - s.reserved) <= coalesce(s.min_qty, _setting_num('low_stock_default', 2))
      and exists (select 1 from receipt_items ri join receipts r on r.id = ri.receipt_id
                  where ri.product_id = s.product_id and r.filial_id = s.filial_id and r.created_at > now() - interval '30 days')
    order by s.qty limit 30) q;
  if t is not null then perform _tg_admins('📦 Kam qolgan tovarlar:' || E'\n' || t, 'low_stock'); end if;

  -- bolalar tug'ilgan kuni: oldindan promo-kod + tabrik
  dbefore := coalesce((bp->>'days_before')::int, 7);
  for c in select * from customers where telegram_id is not null and jsonb_array_length(children) > 0 loop
    for ch in select * from jsonb_array_elements(c.children) loop
      begin bd := (ch->>'birthday')::date; exception when others then continue; end;
      if bd is null then continue; end if;
      nb := make_date(extract(year from current_date)::int, extract(month from bd)::int,
                      case when extract(month from bd) = 2 and extract(day from bd) = 29 then 28 else extract(day from bd)::int end);
      if nb < current_date then nb := (nb + interval '1 year')::date; end if;
      if nb - current_date <> dbefore then continue; end if;
      if exists (select 1 from birthday_sent where customer_id = c.id and child = coalesce(ch->>'name','') and year = extract(year from nb)) then continue; end if;
      code := promo_create(jsonb_build_object('kind', coalesce(bp->>'kind','percent'), 'value', coalesce((bp->>'value')::numeric, 10),
                'valid_until', (nb + coalesce((bp->>'valid_days')::int, 14))::text, 'source', 'birthday', 'customer_id', c.id,
                'note', 'Tug''ilgan kun: ' || coalesce(ch->>'name','')));
      insert into tg_outbox (chat_id, text) values (c.telegram_id,
        '🎉 Assalomu alaykum, ' || c.full_name || '!' || E'\n' ||
        coalesce(ch->>'name', 'Farzandingiz') || 'ning tug''ilgan kuni yaqinlashmoqda (' || to_char(nb, 'DD.MM') || ').' || E'\n' ||
        'Kiddy Toys sovg''asi: ' || case when coalesce(bp->>'kind','percent') = 'percent' then coalesce(bp->>'value','10') || '%' else coalesce(bp->>'value','') || ' so''m' end ||
        ' chegirma. Promo-kod: ' || code || E'\n' || 'Kod ' || to_char(nb + coalesce((bp->>'valid_days')::int, 14), 'DD.MM.YYYY') || ' gacha amal qiladi. Kassada aytsangiz kifoya!');
      insert into birthday_sent values (c.id, coalesce(ch->>'name',''), extract(year from nb));
      n := n + 1;
    end loop;
  end loop;
  return jsonb_build_object('birthdays', n);
end $$;

create or replace function tg_admin_code() returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Faqat rahbar'; end if;
  c := upper(encode(extensions.gen_random_bytes(4), 'hex'));
  insert into pos_settings (key, value) values ('tg_admin_code', to_jsonb(c)) on conflict (key) do update set value = excluded.value;
  return c;
end $$;

create or replace function tg_admin_remove(p_chat bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Faqat rahbar'; end if;
  delete from tg_admins where chat_id = p_chat;
end $$;

-- sozlamalar ro'yxatini kengaytiramiz
create or replace function kp_setting_save(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Faqat rahbar'; end if;
  if p_key not in ('markup_percent','price_rounding','points_per_1000','discount_limit','nasiya_kassir','return_kassir','return_days',
                   'debt_limit','quick_items','loyalty_levels','low_stock_default','order_cover_days','dead_stock_days',
                   'birthday_promo','receipt_template','tg_notify') then
    raise exception 'Bu sozlamani o''zgartirib bo''lmaydi: %', p_key;
  end if;
  if p_key = 'receipt_template' and length(p_value::text) > 600000 then raise exception 'Shablon rasmlari juda katta'; end if;
  insert into pos_settings (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value;
  perform _audit('Sozlama o''zgartirildi', 'orta', null, jsonb_build_object('kalit', p_key));
end $$;

create or replace function set_min_qty(p_product bigint, p_filial int, p_min numeric) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (is_manager() and can_see_filial(p_filial)) then raise exception 'Ruxsat yo''q'; end if;
  insert into stock (product_id, filial_id, qty, min_qty) values (p_product, p_filial, 0, p_min)
  on conflict (product_id, filial_id) do update set min_qty = p_min;
end $$;

create or replace function set_warranty(p_product bigint, p_months int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_manager() then raise exception 'Ruxsat yo''q'; end if;
  update products set warranty_months = nullif(p_months, 0) where id = p_product;
end $$;

-- ---------------- ruxsatlar ----------------
do $$ declare f text; begin
  foreach f in array array['inv_start(text,text)','inv_count(bigint,bigint,numeric,text)','inv_finish(bigint)','inv_cancel(bigint)',
    'transfer_send(jsonb)','transfer_receive(bigint,jsonb)','transfer_cancel(bigint)','writeoff_create(jsonb)','writeoff_decide(bigint,boolean)',
    'reservation_create(jsonb)','reservation_cancel(bigint,bigint,text)','promo_check(text,numeric)','promo_create(jsonb)','promo_toggle(text,boolean)',
    'sell(jsonb)','shift_summary(bigint)','customer_card(bigint)','customer_save(jsonb)','low_stock(int)','dead_stock(int,int)',
    'abc_report(date,date,int)','shift_history(date,date,int)','ratings_report(date,date)','tg_admin_code()','tg_admin_remove(bigint)',
    'kp_setting_save(text,jsonb)','set_min_qty(bigint,int,numeric)','set_warranty(bigint,int)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['_stock_add(bigint,int,numeric,text,bigint)','_tg_admins(text,text)','_level_for(numeric)','kp_audit_tg()','kp_daily_jobs()'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
  -- chekdagi QR orqali baho: kirishsiz ishlaydi, faqat chek raqami + maxfiy token bilan
  execute 'revoke execute on function rate_receipt(bigint,text,int,text) from public';
  execute 'grant execute on function rate_receipt(bigint,text,int,text) to anon, authenticated';
  execute 'revoke execute on function receipt_public(bigint,text) from public';
  execute 'grant execute on function receipt_public(bigint,text) to anon, authenticated';
end $$;
grant execute on function kp_daily_jobs(), promo_create(jsonb) to service_role;
