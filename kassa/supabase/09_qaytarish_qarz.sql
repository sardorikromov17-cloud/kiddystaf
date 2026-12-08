-- =====================================================================
-- Kiddy POS — qaytarish, mijoz qarzini to'lash, savdolar ro'yxati, admin hisobotlari
-- O'rnatish tartibi: 02_functions.sql (yangilangan sell) -> 09_qaytarish_qarz.sql
-- =====================================================================

insert into pos_settings (key, value) values
  ('nasiya_kassir', 'true'),        -- kassir qarzga sotishi mumkinmi
  ('return_kassir', 'true'),        -- kassir chek bo'yicha qaytarish qila oladimi
  ('return_days', '14'),            -- chek bo'yicha qaytarish muddati (kun)
  ('debt_limit', '0')               -- bitta mijozga qarz limiti, so'm (0 = cheksiz)
on conflict (key) do nothing;

alter table receipt_items add column if not exists returned_qty numeric not null default 0;

create table if not exists returns (
  id           bigserial primary key,
  client_uuid  uuid unique,
  filial_id    int not null references filials(id),
  shift_id     bigint references shifts(id),
  receipt_id   bigint references receipts(id),     -- null = chek siz (tovar bo'yicha)
  customer_id  bigint references customers(id),
  cashier_id   uuid references staff(user_id),
  method       text not null,                       -- naqd | <pay_types.code> | qarz (qarzdan ayiriladi)
  total        numeric not null,
  debt_part    numeric not null default 0,           -- shundan mijoz qarzidan ayirilgani (pul qaytarilmaydi)
  reason       text,
  created_at   timestamptz not null default now()
);
alter table returns add column if not exists debt_part numeric not null default 0;
create index if not exists returns_filial_date on returns(filial_id, created_at);

create table if not exists return_items (
  id               bigserial primary key,
  return_id        bigint not null references returns(id) on delete cascade,
  receipt_item_id  bigint references receipt_items(id),
  product_id       bigint references products(id),
  name             text,
  qty              numeric not null,
  price            numeric not null,
  cost             numeric,
  sum              numeric not null
);

create table if not exists debt_payments (
  id           bigserial primary key,
  client_uuid  uuid,
  filial_id    int not null references filials(id),
  shift_id     bigint references shifts(id),
  customer_id  bigint not null references customers(id),
  cashier_id   uuid references staff(user_id),
  method       text not null,                       -- naqd | usd | <pay_types.code>
  amount_uzs   numeric not null,
  given        numeric,
  change_uzs   numeric not null default 0,
  note         text,
  created_at   timestamptz not null default now()
);
create index if not exists debt_payments_cust on debt_payments(customer_id, created_at);

alter table returns enable row level security;
alter table return_items enable row level security;
alter table debt_payments enable row level security;
drop policy if exists kp_returns_read on returns;
drop policy if exists kp_return_items_read on return_items;
drop policy if exists kp_debt_pay_read on debt_payments;
create policy kp_returns_read on returns for select to authenticated
  using (cashier_id = auth.uid() or (is_manager() and can_see_filial(filial_id)));
create policy kp_return_items_read on return_items for select to authenticated
  using (exists (select 1 from returns r where r.id = return_id));
create policy kp_debt_pay_read on debt_payments for select to authenticated
  using (cashier_id = auth.uid() or (is_manager() and can_see_filial(filial_id)));
grant select on returns, return_items, debt_payments to authenticated;

-- sana (Toshkent vaqti) -> vaqt nuqtasi
create or replace function _d(d date) returns timestamptz language sql immutable as $$
  select d::timestamp at time zone 'Asia/Tashkent'
$$;

create or replace function _setting_txt(k text, dflt text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select value #>> '{}' from pos_settings where key = k), dflt)
$$;

create or replace function _valid_money_method(m text) returns boolean
language sql stable security definer set search_path = public as $$
  select m = 'naqd' or exists (select 1 from pay_types where code = m and active)
$$;

-- ---------- Chekni topish (qaytarish uchun; o'z filiali) ----------
create or replace function receipt_lookup(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare rc receipts; j jsonb;
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  select * into rc from receipts where id = p_id;
  if not found or not can_see_filial(rc.filial_id) then raise exception 'Chek topilmadi'; end if;
  select jsonb_build_object(
    'id', rc.id, 'created_at', rc.created_at, 'filial_id', rc.filial_id, 'subtotal', rc.subtotal,
    'discount', rc.discount, 'total', rc.total, 'status', rc.status, 'points_added', rc.points_added,
    'cashier', (select full_name from staff where user_id = rc.cashier_id),
    'customer', (select jsonb_build_object('id', c.id, 'full_name', c.full_name, 'phone', c.phone, 'debt', c.debt, 'points', c.points)
                 from customers c where c.id = rc.customer_id),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'product_id', i.product_id, 'name', i.name,
                'qty', i.qty, 'returned_qty', i.returned_qty, 'price', i.price,
                'net_price', round(i.price * rc.total / nullif(rc.subtotal, 0))) order by i.id), '[]')
              from receipt_items i where i.receipt_id = rc.id),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('method', p.method, 'amount_uzs', p.amount_uzs, 'given', p.given)), '[]')
                 from payments p where p.receipt_id = rc.id),
    'days', extract(day from now() - rc.created_at)::int
  ) into j;
  return j;
end $$;

-- ---------- Qaytarish ----------
-- p = { client_uuid, shift_id, receipt_id?, customer_id?, method, reason,
--       items: [{receipt_item_id, qty}]  (chek bo'yicha)  yoki  [{product_id, qty}] (tovar bo'yicha) }
create or replace function do_return(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s shifts; r app_role := my_role(); rc receipts; it jsonb; ri receipt_items; cu customers;
  v_uuid uuid := nullif(p->>'client_uuid','')::uuid; v_method text := coalesce(p->>'method','naqd');
  v_qty numeric; v_price numeric; v_cost numeric; v_name text; v_pid bigint; v_total numeric := 0;
  rid bigint; v_pts int := 0; v_cust bigint; v_debt_part numeric := 0; v_nasiya_left numeric := 0;
begin
  if r is null or r not in ('rahbar','mudir','kassir') then raise exception 'Qaytarishga ruxsat yo''q'; end if;
  if v_uuid is not null then
    select id into rid from returns where client_uuid = v_uuid;
    if found then return jsonb_build_object('id', rid, 'duplicate', true); end if;
  end if;
  s := _check_shift((p->>'shift_id')::bigint);
  if jsonb_array_length(coalesce(p->'items','[]')) = 0 then raise exception 'Qaytariladigan tovar tanlanmagan'; end if;
  if coalesce(trim(p->>'reason'),'') = '' then raise exception 'Qaytarish sababini yozing'; end if;

  if (p->>'receipt_id') is not null then
    select * into rc from receipts where id = (p->>'receipt_id')::bigint for update;
    if not found or not can_see_filial(rc.filial_id) then raise exception 'Chek topilmadi'; end if;
    if rc.filial_id <> s.filial_id then raise exception 'Chek boshqa filialniki'; end if;
    if r = 'kassir' then
      if _setting_txt('return_kassir','true') <> 'true' then raise exception 'Kassir qaytarish qila olmaydi'; end if;
      if rc.created_at < now() - make_interval(days => _setting_num('return_days', 14)::int) then
        raise exception 'Qaytarish muddati o''tgan (% kun). Mudir qila oladi', _setting_num('return_days', 14);
      end if;
    end if;
    v_cust := rc.customer_id;
  else
    if r = 'kassir' then raise exception 'Cheksiz (tovar bo''yicha) qaytarishni faqat mudir yoki rahbar qiladi'; end if;
    v_cust := nullif(p->>'customer_id','')::bigint;
  end if;

  if v_method = 'qarz' then
    if v_cust is null then raise exception 'Qarzdan ayirish uchun mijoz kerak'; end if;
  elsif not _valid_money_method(v_method) then
    raise exception 'Qaytarish usuli noto''g''ri: %', v_method;
  end if;

  insert into returns (client_uuid, filial_id, shift_id, receipt_id, customer_id, cashier_id, method, total, reason)
  values (v_uuid, s.filial_id, s.id, rc.id, v_cust, auth.uid(), v_method, 0, p->>'reason') returning id into rid;

  for it in select * from jsonb_array_elements(p->'items') loop
    v_qty := (it->>'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Soni noto''g''ri'; end if;
    if rc.id is not null then
      select * into ri from receipt_items where id = (it->>'receipt_item_id')::bigint and receipt_id = rc.id for update;
      if not found then raise exception 'Chekda bunday tovar yo''q'; end if;
      if ri.returned_qty + v_qty > ri.qty then
        raise exception '"%" dan ko''pi bilan % dona qaytarish mumkin', ri.name, ri.qty - ri.returned_qty;
      end if;
      v_pid := ri.product_id; v_name := ri.name; v_cost := ri.cost;
      v_price := round(ri.price * rc.total / nullif(rc.subtotal, 0));   -- chegirma ulushi hisobga olinadi
      update receipt_items set returned_qty = returned_qty + v_qty where id = ri.id;
    else
      v_pid := (it->>'product_id')::bigint;
      select pr.name, pr.cost_price, sp.price into v_name, v_cost, v_price
        from products pr left join store_prices sp on sp.product_id = pr.id and sp.filial_id = s.filial_id
        where pr.id = v_pid;
      if v_name is null then raise exception 'Tovar topilmadi'; end if;
      if (it->>'price') is not null then
        if (it->>'price')::numeric > coalesce(v_price, 0) and r <> 'rahbar' then
          raise exception 'Qaytarish narxi do''kon narxidan yuqori bo''lmasin';
        end if;
        v_price := (it->>'price')::numeric;
      end if;
      if v_price is null then raise exception 'Tovar narxi yo''q: %', v_name; end if;
    end if;
    insert into return_items (return_id, receipt_item_id, product_id, name, qty, price, cost, sum)
    values (rid, ri.id, v_pid, v_name, v_qty, v_price, v_cost, v_price * v_qty);
    v_total := v_total + v_price * v_qty;
    insert into stock (product_id, filial_id, qty) values (v_pid, s.filial_id, v_qty)
      on conflict (product_id, filial_id) do update set qty = stock.qty + v_qty;
    insert into stock_moves (product_id, filial_id, qty_delta, reason, ref_id, created_by)
    values (v_pid, s.filial_id, v_qty, 'return', rid, auth.uid());
    ri := null;
  end loop;

  if v_cust is not null then
    select * into cu from customers where id = v_cust for update;
    if v_method = 'qarz' then
      if cu.debt < v_total then raise exception 'Mijoz qarzi (% so''m) qaytarish summasidan kam — boshqa usulni tanlang', cu.debt; end if;
      v_debt_part := v_total;
    elsif rc.id is not null then
      -- qarzga sotilgan chek: to'lanmagan qism avval qarzdan ayiriladi, pul faqat qolganiga qaytadi
      v_nasiya_left := coalesce((select sum(amount_uzs) from payments where receipt_id = rc.id and method = 'nasiya'), 0)
                     - coalesce((select sum(debt_part) from returns where receipt_id = rc.id and id <> rid), 0);
      v_debt_part := greatest(least(v_total, cu.debt, v_nasiya_left), 0);
    end if;
    if v_debt_part > 0 then update customers set debt = debt - v_debt_part where id = v_cust; end if;
    if rc.id is not null and rc.points_added > 0 then
      v_pts := least(rc.points_added, floor(v_total / 1000 * _setting_num('points_per_1000', 1))::int);
      update customers set points = greatest(points - v_pts, 0) where id = v_cust;
    end if;
  end if;

  update returns set total = v_total, debt_part = v_debt_part where id = rid;

  if rc.id is not null and not exists (select 1 from receipt_items where receipt_id = rc.id and returned_qty < qty) then
    update receipts set status = 'returned' where id = rc.id;
  end if;

  perform _audit('Tovar qaytarildi', 'yuqori', s.filial_id, jsonb_build_object('qaytarish', rid, 'chek', rc.id,
    'summa', v_total, 'qarzdan', v_debt_part, 'usul', v_method, 'sabab', p->>'reason'));
  return jsonb_build_object('id', rid, 'total', v_total, 'debt_part', v_debt_part, 'cash_back', v_total - v_debt_part,
                            'points_removed', v_pts);
end $$;

-- ---------- Mijoz qarzini to'lash ----------
-- p = { client_uuid, shift_id, customer_id, note, payments: [{method, amount_uzs, given, change_uzs}] }
create or replace function pay_debt(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s shifts; r app_role := my_role(); cu customers; pay jsonb; v_sum numeric := 0;
  v_uuid uuid := nullif(p->>'client_uuid','')::uuid;
begin
  if r is null or r not in ('rahbar','mudir','kassir') then raise exception 'Ruxsat yo''q'; end if;
  if v_uuid is not null and exists (select 1 from debt_payments where client_uuid = v_uuid) then
    return jsonb_build_object('duplicate', true);
  end if;
  s := _check_shift((p->>'shift_id')::bigint);
  select * into cu from customers where id = (p->>'customer_id')::bigint for update;
  if not found then raise exception 'Mijoz topilmadi'; end if;
  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    if (pay->>'amount_uzs')::numeric <= 0 then continue; end if;
    if pay->>'method' = 'usd' then
      if s.usd_rate is null then raise exception 'Dollar kursi qo''yilmagan'; end if;
    elsif not _valid_money_method(pay->>'method') then
      raise exception 'To''lov turi noto''g''ri: %', pay->>'method';
    end if;
    insert into debt_payments (client_uuid, filial_id, shift_id, customer_id, cashier_id, method, amount_uzs, given, change_uzs, note)
    values (v_uuid, s.filial_id, s.id, cu.id, auth.uid(), pay->>'method', (pay->>'amount_uzs')::numeric,
            nullif(pay->>'given','')::numeric, coalesce(nullif(pay->>'change_uzs','')::numeric, 0), p->>'note');
    v_sum := v_sum + (pay->>'amount_uzs')::numeric;
  end loop;
  if v_sum <= 0 then raise exception 'Summa kiriting'; end if;
  if v_sum > cu.debt then raise exception 'To''lov qarzdan (% so''m) ko''p', cu.debt; end if;
  update customers set debt = debt - v_sum where id = cu.id;
  perform _audit('Qarz to''landi', 'past', s.filial_id, jsonb_build_object('mijoz', cu.id, 'summa', v_sum, 'qolgan', cu.debt - v_sum));
  return jsonb_build_object('paid', v_sum, 'debt_left', cu.debt - v_sum);
end $$;

-- qarz limiti: sotuvda tekshiriladi (sell() mijoz qarzini oshirgandan keyin)
create or replace function kp_check_debt_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim numeric := _setting_num('debt_limit', 0);
begin
  if lim > 0 and new.debt > old.debt and new.debt > lim and my_role() is distinct from 'rahbar' then
    raise exception 'Mijoz qarz limiti (% so''m) dan oshadi', lim;
  end if;
  return new;
end $$;
drop trigger if exists kp_customers_debt_limit on customers;
create trigger kp_customers_debt_limit before update of debt on customers for each row execute function kp_check_debt_limit();

-- ---------- Smena hisoboti (sotuv + qarz to'lovi − qaytarish) ----------
create or replace function shift_summary(p_shift bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s shifts; j jsonb;
begin
  select * into s from shifts where id = p_shift;
  if not found then raise exception 'Smena topilmadi'; end if;
  if s.cashier_id <> auth.uid() and not (is_manager() and can_see_filial(s.filial_id)) then
    raise exception 'Ruxsat yo''q';
  end if;
  with m as (   -- smenadagi barcha pul harakati
    select pm.method, pm.amount_uzs amt, pm.given, pm.change_uzs, 'sale' src
      from payments pm join receipts r on r.id = pm.receipt_id where r.shift_id = p_shift
    union all
    select method, amount_uzs, given, change_uzs, 'debt' from debt_payments where shift_id = p_shift
    union all
    select method, -(total - debt_part), null, 0, 'return' from returns where shift_id = p_shift and method <> 'qarz' and total > debt_part
  )
  select jsonb_build_object(
    'receipts',      (select count(*) from receipts where shift_id = p_shift),
    'total',         (select coalesce(sum(total),0) from receipts where shift_id = p_shift),
    'returns',       (select coalesce(sum(total),0) from returns where shift_id = p_shift),
    'returns_count', (select count(*) from returns where shift_id = p_shift),
    'debt_paid',     (select coalesce(sum(amount_uzs),0) from debt_payments where shift_id = p_shift),
    'naqd',          (select coalesce(sum(amt),0) from m where method = 'naqd'),
    'karta',         (select coalesce(sum(amt),0) from m where method not in ('naqd','usd','ball','nasiya')),
    'by_type',       (select coalesce(jsonb_agg(jsonb_build_object('code', x.method, 'name', coalesce(t.name, x.method), 'sum', x.s) order by t.sort nulls last), '[]'::jsonb)
                      from (select method, sum(amt) s from m where method not in ('naqd','usd','ball','nasiya') group by method) x
                      left join pay_types t on t.code = x.method),
    'usd_uzs',       (select coalesce(sum(amt),0) from m where method = 'usd'),
    'usd_given',     (select coalesce(sum(given),0) from m where method = 'usd'),
    'usd_change_uzs',(select coalesce(sum(change_uzs),0) from m where method = 'usd'),
    'ball',          (select coalesce(sum(amt),0) from m where method = 'ball'),
    'nasiya',        (select coalesce(sum(amt),0) from m where method = 'nasiya'),
    'expenses',      (select coalesce(sum(amount),0) from pos_expenses where shift_id = p_shift),
    'opening_cash',  s.opening_cash,
    'cash_out_uzs',  s.cash_out_uzs,
    'cash_out_usd',  s.cash_out_usd,
    'usd_rate',      s.usd_rate
  ) into j;
  j := j || jsonb_build_object(
    'expected_uzs', (j->>'opening_cash')::numeric + (j->>'naqd')::numeric
                    - (j->>'usd_change_uzs')::numeric - (j->>'expenses')::numeric
                    - (j->>'cash_out_uzs')::numeric,
    'expected_usd', (j->>'usd_given')::numeric - (j->>'cash_out_usd')::numeric);
  return j;
end $$;

-- ---------- Savdolar ro'yxati ----------
create or replace function sales_list(p_from date, p_to date, p_filial int default null, p_q text default null,
                                      p_limit int default 200)
returns table (id bigint, created_at timestamptz, filial_id int, filial text, cashier text, customer text, phone text,
               total numeric, discount numeric, status text, items int, returned numeric, methods text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  return query
  select r.id, r.created_at, r.filial_id, f.name, st.full_name, c.full_name, c.phone, r.total, r.discount, r.status,
         (select count(*)::int from receipt_items i where i.receipt_id = r.id),
         (select coalesce(sum(rt.total),0) from returns rt where rt.receipt_id = r.id),
         (select string_agg(distinct p.method, ',') from payments p where p.receipt_id = r.id)
  from receipts r join filials f on f.id = r.filial_id
  left join staff st on st.user_id = r.cashier_id left join customers c on c.id = r.customer_id
  where r.created_at >= _d(p_from) and r.created_at < _d(p_to + 1)
    and (case when is_manager() then can_see_filial(r.filial_id) else r.cashier_id = auth.uid() end)
    and (p_filial is null or r.filial_id = p_filial)
    and (p_q is null or p_q = '' or r.id::text = p_q or c.phone like '%' || p_q || '%' or c.full_name ilike '%' || p_q || '%')
  order by r.created_at desc limit p_limit;
end $$;

-- ---------- Qaytarishlar ro'yxati: chek bo'yicha / tovar bo'yicha ----------
create or replace function returns_list(p_from date, p_to date, p_filial int default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare by_ret jsonb; by_prod jsonb;
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', rt.id, 'created_at', rt.created_at, 'receipt_id', rt.receipt_id,
           'filial', (select name from filials where id = rt.filial_id), 'cashier', (select full_name from staff where user_id = rt.cashier_id),
           'customer', (select full_name from customers where id = rt.customer_id), 'method', rt.method, 'total', rt.total, 'debt_part', rt.debt_part, 'reason', rt.reason,
           'items', (select jsonb_agg(jsonb_build_object('name', ri.name, 'qty', ri.qty, 'price', ri.price)) from return_items ri where ri.return_id = rt.id))
         order by rt.created_at desc), '[]')
    into by_ret
    from returns rt
    where rt.created_at >= _d(p_from) and rt.created_at < _d(p_to + 1)
      and (case when is_manager() then can_see_filial(rt.filial_id) else rt.cashier_id = auth.uid() end)
      and (p_filial is null or rt.filial_id = p_filial);
  select coalesce(jsonb_agg(x order by (x->>'sum')::numeric desc), '[]') into by_prod from (
    select jsonb_build_object('product_id', ri.product_id, 'name', max(ri.name), 'qty', sum(ri.qty), 'sum', sum(ri.sum),
             'times', count(distinct ri.return_id),
             'reasons', string_agg(distinct rt.reason, '; ')) x
    from return_items ri join returns rt on rt.id = ri.return_id
    where rt.created_at >= _d(p_from) and rt.created_at < _d(p_to + 1)
      and (case when is_manager() then can_see_filial(rt.filial_id) else rt.cashier_id = auth.uid() end)
      and (p_filial is null or rt.filial_id = p_filial)
    group by ri.product_id) q;
  return jsonb_build_object('by_return', by_ret, 'by_product', by_prod);
end $$;

-- ---------- Admin hisoboti ----------
create or replace function admin_report(p_from date, p_to date, p_filial int default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j jsonb; show_cost boolean := my_role() = 'rahbar';
begin
  if not is_manager() then raise exception 'Faqat rahbar yoki mudir'; end if;
  create temp table if not exists _r on commit drop as select * from receipts limit 0;
  truncate _r;
  insert into _r select * from receipts r
    where r.created_at >= _d(p_from) and r.created_at < _d(p_to + 1) and can_see_filial(r.filial_id)
      and (p_filial is null or r.filial_id = p_filial);
  select jsonb_build_object(
    'sales',      (select coalesce(sum(total),0) from _r),
    'receipts',   (select count(*) from _r),
    'avg',        (select coalesce(round(avg(total)),0) from _r),
    'discount',   (select coalesce(sum(discount),0) from _r),
    'cost',       case when show_cost then (select coalesce(sum(i.cost * i.qty),0) from receipt_items i join _r on _r.id = i.receipt_id) end,
    'returns',    (select coalesce(sum(total),0) from returns rt where rt.created_at >= _d(p_from) and rt.created_at < _d(p_to + 1)
                     and can_see_filial(rt.filial_id) and (p_filial is null or rt.filial_id = p_filial)),
    'returns_cost', case when show_cost then (select coalesce(sum(ri.cost * ri.qty),0) from return_items ri join returns rt on rt.id = ri.return_id
                     where rt.created_at >= _d(p_from) and rt.created_at < _d(p_to + 1) and can_see_filial(rt.filial_id) and (p_filial is null or rt.filial_id = p_filial)) end,
    'nasiya',     (select coalesce(sum(p.amount_uzs),0) from payments p join _r on _r.id = p.receipt_id where p.method = 'nasiya'),
    'debt_paid',  (select coalesce(sum(amount_uzs),0) from debt_payments d where d.created_at >= _d(p_from) and d.created_at < _d(p_to + 1)
                     and can_see_filial(d.filial_id) and (p_filial is null or d.filial_id = p_filial)),
    'debt_total', (select coalesce(sum(debt),0) from customers where debt > 0),
    'expenses',   (select coalesce(sum(amount),0) from pos_expenses e where e.created_at >= _d(p_from) and e.created_at < _d(p_to + 1)
                     and can_see_filial(e.filial_id) and (p_filial is null or e.filial_id = p_filial)),
    'by_filial',  (select coalesce(jsonb_agg(x), '[]') from (select jsonb_build_object('name', f.name, 'sales', sum(_r.total), 'receipts', count(*)) x
                     from _r join filials f on f.id = _r.filial_id group by f.name order by sum(_r.total) desc) q),
    'by_method',  (select coalesce(jsonb_agg(x), '[]') from (select jsonb_build_object('method', p.method,
                     'name', coalesce(t.name, case p.method when 'naqd' then 'Naqd' when 'usd' then 'Dollar' when 'ball' then 'Ball' when 'nasiya' then 'Qarzga' else p.method end),
                     'sum', sum(p.amount_uzs)) x
                     from payments p join _r on _r.id = p.receipt_id left join pay_types t on t.code = p.method
                     group by p.method, t.name order by sum(p.amount_uzs) desc) q),
    'by_cashier', (select coalesce(jsonb_agg(x), '[]') from (select jsonb_build_object('name', coalesce(s.full_name,'?'), 'sales', sum(_r.total), 'receipts', count(*)) x
                     from _r left join staff s on s.user_id = _r.cashier_id group by s.full_name order by sum(_r.total) desc) q),
    'by_seller',  (select coalesce(jsonb_agg(x), '[]') from (select jsonb_build_object('name', s.full_name, 'sales', sum(_r.total), 'receipts', count(*)) x
                     from _r join staff s on s.user_id = _r.seller_id group by s.full_name order by sum(_r.total) desc) q),
    'top',        (select coalesce(jsonb_agg(x), '[]') from (select jsonb_build_object('name', max(i.name), 'qty', sum(i.qty), 'sum', sum(i.sum)) x
                     from receipt_items i join _r on _r.id = i.receipt_id group by i.product_id order by sum(i.sum) desc limit 15) q),
    'by_day',     (select coalesce(jsonb_agg(x order by x->>'day'), '[]') from (select jsonb_build_object('day', to_char(created_at at time zone 'Asia/Tashkent', 'YYYY-MM-DD'), 'sales', sum(total), 'receipts', count(*)) x
                     from _r group by to_char(created_at at time zone 'Asia/Tashkent', 'YYYY-MM-DD')) q)
  ) into j;
  return j;
end $$;

create or replace function debtors_list() returns table (id bigint, full_name text, phone text, debt numeric, last_sale timestamptz, last_payment timestamptz)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  return query select c.id, c.full_name, c.phone, c.debt,
    (select max(r.created_at) from receipts r where r.customer_id = c.id),
    (select max(d.created_at) from debt_payments d where d.customer_id = c.id)
  from customers c where c.debt > 0 order by c.debt desc;
end $$;

create or replace function kp_setting_save(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Faqat rahbar'; end if;
  if p_key not in ('markup_percent','price_rounding','points_per_1000','discount_limit','nasiya_kassir',
                   'return_kassir','return_days','debt_limit','quick_items') then
    raise exception 'Bu sozlamani o''zgartirib bo''lmaydi: %', p_key;
  end if;
  insert into pos_settings (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value;
  perform _audit('Sozlama o''zgartirildi', 'orta', null, jsonb_build_object('kalit', p_key, 'qiymat', p_value));
end $$;

create or replace function audit_list(p_limit int default 300)
returns table (at timestamptz, who text, filial text, action text, level text, details jsonb)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not is_manager() then raise exception 'Ruxsat yo''q'; end if;
  return query select a.at, s.full_name, f.name, a.action, a.level, a.details
  from audit_log a left join staff s on s.user_id = a.user_id left join filials f on f.id = a.filial_id
  where (a.filial_id is null and my_role() = 'rahbar') or can_see_filial(a.filial_id)
  order by a.at desc limit least(p_limit, 1000);
end $$;

do $$ declare f text; begin
  foreach f in array array['receipt_lookup(bigint)','do_return(jsonb)','pay_debt(jsonb)','sales_list(date,date,int,text,int)',
    'returns_list(date,date,int)','admin_report(date,date,int)','debtors_list()','kp_setting_save(text,jsonb)','audit_list(int)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['_d(date)','_setting_txt(text,text)','_valid_money_method(text)','kp_check_debt_limit()'] loop
    execute format('revoke execute on function %s from public, anon', f);
  end loop;
end $$;
