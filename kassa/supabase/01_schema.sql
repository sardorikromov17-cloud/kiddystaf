-- =====================================================================
-- Kiddy POS kassa — 1-bosqich: baza sxemasi
-- Supabase SQL Editor'da ishga tushiring (bir marta, boshidan oxirigacha).
-- =====================================================================

create extension if not exists pg_trgm;

-- ---------- Filiallar ----------
create table if not exists filials (
  id           serial primary key,
  name         text not null,
  ibox_org_id  int unique,                 -- iBox'dagi qabul qiluvchi korxona id
  address      text,
  phone        text,
  registers    int not null default 2      -- kassalar soni
);

insert into filials (id, name, ibox_org_id, registers) values
  (1, 'DO''KON AFROSIYOB PRIMARY', 2052, 2),
  (2, 'KIDDY ISFANDIYOR YANGISI', 2058, 1)
on conflict (id) do nothing;

-- ---------- Xodimlar va rollar ----------
do $$ begin
  create type app_role as enum ('rahbar','mudir','kassir','omborchi','sotuvchi');
exception when duplicate_object then null; end $$;

create table if not exists staff (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  full_name  text not null,
  role       app_role not null default 'kassir',
  filial_id  int references filials(id),   -- rahbar uchun null = barcha filiallar
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create or replace function my_role() returns app_role
language sql stable security definer set search_path = public as $$
  select role from staff where user_id = auth.uid() and active
$$;

create or replace function my_filial() returns int
language sql stable security definer set search_path = public as $$
  select filial_id from staff where user_id = auth.uid() and active
$$;

create or replace function is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from staff where user_id = auth.uid() and active)
$$;

-- rahbar hamma filialni, qolganlar faqat o'z filialini ko'radi
create or replace function can_see_filial(f int) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(my_role() = 'rahbar', false) or f = my_filial()
$$;

create or replace function is_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(my_role() in ('rahbar','mudir'), false)
$$;

-- ---------- Sozlamalar ----------
create table if not exists pos_settings (
  key   text primary key,
  value jsonb not null
);
insert into pos_settings (key, value) values
  ('markup_percent', '40'),          -- yangi tovarga ustama %
  ('price_rounding', '1000'),        -- do'kon narxini yaxlitlash
  ('ibox_cost_price_type', '11'),    -- "faqat so'm prays"
  ('points_per_1000', '1'),          -- har 1000 so'mga 1 ball
  ('discount_limit', '{"rahbar":100,"mudir":15,"kassir":5}'),
  ('quick_items', '[]'),             -- tezkor tugmalar: [{"product_id":..}]
  ('ibox_shipment_done_status', '114') -- iBox'da yakunlangan korxonalararo sotuv holati
on conflict (key) do nothing;

-- ---------- Tovarlar (iBox'dan) ----------
create table if not exists products (
  id               bigserial primary key,
  ibox_id          int unique,
  name             text not null,
  sku              text,
  category_name    text,
  group_name       text,
  brand_name       text,
  unit             text default 'dn',
  photo_url        text,
  photos           jsonb default '[]',
  vat_percent      numeric,
  active           boolean not null default true,
  cost_price       numeric,                -- iBox "faqat so'm prays" (oxirgi)
  cost_updated_at  timestamptz,
  warranty_months  int,                    -- kafolat (null = kafolatsiz)
  ibox_updated_at  timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists products_name_trgm on products using gin (name gin_trgm_ops);

create table if not exists product_barcodes (
  barcode    text primary key,
  product_id bigint not null references products(id) on delete cascade
);
create index if not exists product_barcodes_pid on product_barcodes(product_id);

-- iBox'da tannarx o'zgarganlar (faqat ma'lumot uchun; do'kon narxi o'zgarmaydi)
create table if not exists cost_changes (
  id          bigserial primary key,
  product_id  bigint references products(id) on delete cascade,
  old_cost    numeric,
  new_cost    numeric,
  changed_at  timestamptz not null default now()
);

-- Do'kon sotuv narxi — iBox'dan MUSTAQIL
create table if not exists store_prices (
  product_id  bigint references products(id) on delete cascade,
  filial_id   int references filials(id),
  price       numeric not null check (price >= 0),
  updated_by  uuid,
  updated_at  timestamptz not null default now(),
  primary key (product_id, filial_id)
);

create table if not exists stock (
  product_id bigint references products(id) on delete cascade,
  filial_id  int references filials(id),
  qty        numeric not null default 0,
  shelf      text,                         -- tokcha (masalan B-3)
  primary key (product_id, filial_id)
);

create table if not exists stock_moves (
  id         bigserial primary key,
  product_id bigint references products(id),
  filial_id  int references filials(id),
  qty_delta  numeric not null,
  reason     text not null,                -- sale | return | kirim | adjust
  ref_id     bigint,
  created_by uuid,
  created_at timestamptz not null default now()
);

-- ---------- Mijozlar ----------
create table if not exists customers (
  id          bigserial primary key,
  full_name   text not null,
  phone       text unique,
  telegram_id bigint unique,
  level       text not null default 'bronza',
  points      int not null default 0,
  debt        numeric not null default 0,
  children    jsonb not null default '[]',  -- [{"name":"Sardor","birthday":"2019-12-12"}]
  created_at  timestamptz not null default now()
);

-- ---------- Smenalar ----------
create table if not exists shifts (
  id            bigserial primary key,
  filial_id     int not null references filials(id),
  register_no   int not null default 1,
  cashier_id    uuid not null references staff(user_id),
  opened_at     timestamptz not null default now(),
  closed_at     timestamptz,
  opening_cash  numeric not null default 0,
  usd_rate      numeric,                    -- kassir belgilagan kurs
  expected_uzs  numeric,
  expected_usd  numeric,
  counted_uzs   numeric,
  counted_usd   numeric,
  cash_out_uzs  numeric not null default 0, -- inkassatsiya
  cash_out_usd  numeric not null default 0,
  note          text
);
create unique index if not exists one_open_shift_per_register
  on shifts (filial_id, register_no) where closed_at is null;

-- ---------- Cheklar ----------
create table if not exists receipts (
  id           bigserial primary key,
  client_uuid  uuid unique,                 -- offline navbatda takrorlanmasligi uchun
  filial_id    int not null references filials(id),
  shift_id     bigint references shifts(id),
  cashier_id   uuid references staff(user_id),
  seller_id    uuid references staff(user_id),  -- maslahatchi
  customer_id  bigint references customers(id),
  status       text not null default 'paid',    -- paid | returned
  subtotal     numeric not null,
  discount     numeric not null default 0,
  total        numeric not null,
  usd_rate     numeric,
  points_added int not null default 0,
  points_used  int not null default 0,
  created_at   timestamptz not null default now()
);
create index if not exists receipts_shift on receipts(shift_id);
create index if not exists receipts_filial_date on receipts(filial_id, created_at);

create table if not exists receipt_items (
  id          bigserial primary key,
  receipt_id  bigint not null references receipts(id) on delete cascade,
  product_id  bigint references products(id),
  name        text not null,
  qty         numeric not null check (qty > 0),
  price       numeric not null,
  cost        numeric,
  sum         numeric not null
);

create table if not exists payments (
  id           bigserial primary key,
  receipt_id   bigint not null references receipts(id) on delete cascade,
  method       text not null check (method in ('naqd','karta','qr','usd','ball','nasiya')),
  amount_uzs   numeric not null,          -- chekka hisoblangan qismi (so'mda)
  given        numeric,                   -- mijoz bergan (naqd: so'm, usd: dollar)
  change_uzs   numeric not null default 0 -- qaytim (so'mda)
);

-- ---------- Xarajatlar ----------
create table if not exists pos_expenses (
  id         bigserial primary key,
  filial_id  int not null references filials(id),
  shift_id   bigint references shifts(id),
  category   text not null,
  note       text,
  amount     numeric not null check (amount > 0),
  created_by uuid,
  created_at timestamptz not null default now()
);

-- ---------- iBox kirimlari (korxonalararo sotuv) ----------
create table if not exists ibox_shipments (
  ibox_id      bigint primary key,
  filial_id    int not null references filials(id),
  number       text,
  doc_date     timestamptz,
  total        numeric,
  status       text not null default 'kutilmoqda',  -- kutilmoqda | qabul_qilindi
  ibox_status  int,                                 -- iBox hujjat holati (114 = yakunlangan)
  received_by  uuid,
  received_at  timestamptz,
  created_at   timestamptz not null default now()
);

create table if not exists ibox_shipment_items (
  id               bigserial primary key,
  shipment_id      bigint not null references ibox_shipments(ibox_id) on delete cascade,
  product_ibox_id  int,
  product_id       bigint references products(id),
  name             text,
  qty              numeric not null,
  price            numeric not null,
  unique (shipment_id, product_ibox_id)
);

-- ---------- Harakatlar jurnali (o'chirib/o'zgartirib bo'lmaydi) ----------
create table if not exists audit_log (
  id         bigserial primary key,
  at         timestamptz not null default now(),
  user_id    uuid,
  filial_id  int,
  action     text not null,
  level      text not null default 'past',   -- past | orta | yuqori
  details    jsonb not null default '{}'
);

create table if not exists sync_state (
  key   text primary key,
  value text,
  updated_at timestamptz not null default now()
);

-- ---------- updated_at ----------
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists products_touch on products;
create trigger products_touch before update on products
  for each row execute function touch_updated_at();
