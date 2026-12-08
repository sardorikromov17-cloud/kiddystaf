-- =====================================================================
-- Kiddy POS kassa — server funksiyalari (RPC)
-- Hammasi bitta tranzaksiyada ishlaydi va rollarni o'zi tekshiradi.
-- =====================================================================

create or replace function _audit(p_action text, p_level text, p_filial int, p_details jsonb)
returns void language sql security definer set search_path = public as $$
  insert into audit_log (user_id, filial_id, action, level, details)
  values (auth.uid(), p_filial, p_action, p_level, coalesce(p_details, '{}'));
$$;

create or replace function _setting_num(k text, dflt numeric) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce((select (value #>> '{}')::numeric from pos_settings where key = k), dflt)
$$;

create or replace function _round_up(v numeric, step numeric) returns numeric
language sql immutable as $$
  select case when step is null or step <= 0 then round(v) else ceil(v / step) * step end
$$;

-- Ochiq smenani tekshirish: o'ziniki bo'lishi kerak (mudir/rahbar o'z filialidagisini ham ishlata oladi)
create or replace function _check_shift(p_shift bigint) returns shifts
language plpgsql security definer set search_path = public as $$
declare s shifts;
begin
  select * into s from shifts where id = p_shift for update;
  if not found then raise exception 'Smena topilmadi'; end if;
  if s.closed_at is not null then raise exception 'Smena yopilgan'; end if;
  if s.cashier_id <> auth.uid() and not (is_manager() and can_see_filial(s.filial_id)) then
    raise exception 'Bu smena sizniki emas';
  end if;
  return s;
end $$;

-- ---------- Smena ----------
create or replace function open_shift(p_register int, p_opening_cash numeric, p_usd_rate numeric default null)
returns bigint language plpgsql security definer set search_path = public as $$
declare f int := my_filial(); r app_role := my_role(); sid bigint;
begin
  if r is null or r not in ('rahbar','mudir','kassir') then raise exception 'Smena ochishga ruxsat yo''q'; end if;
  if f is null then raise exception 'Xodimga filial biriktirilmagan'; end if;
  select id into sid from shifts where filial_id = f and register_no = p_register and closed_at is null;
  if found then
    if (select cashier_id from shifts where id = sid) = auth.uid() then return sid; end if;
    raise exception 'Bu kassada boshqa xodimning smenasi ochiq';
  end if;
  insert into shifts (filial_id, register_no, cashier_id, opening_cash, usd_rate)
  values (f, p_register, auth.uid(), coalesce(p_opening_cash, 0), p_usd_rate)
  returning id into sid;
  perform _audit('Smena ochildi', 'past', f, jsonb_build_object('shift', sid, 'kassa', p_register, 'naqd', p_opening_cash));
  return sid;
end $$;

create or replace function set_usd_rate(p_shift bigint, p_rate numeric)
returns void language plpgsql security definer set search_path = public as $$
declare s shifts;
begin
  if p_rate is null or p_rate <= 0 then raise exception 'Kurs noto''g''ri'; end if;
  s := _check_shift(p_shift);
  update shifts set usd_rate = p_rate where id = p_shift;
  perform _audit('Kurs o''zgartirildi', 'orta', s.filial_id,
    jsonb_build_object('shift', p_shift, 'kassa', s.register_no, 'eski', s.usd_rate, 'yangi', p_rate));
end $$;

create or replace function shift_summary(p_shift bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s shifts; j jsonb;
begin
  select * into s from shifts where id = p_shift;
  if not found then raise exception 'Smena topilmadi'; end if;
  if s.cashier_id <> auth.uid() and not (is_manager() and can_see_filial(s.filial_id)) then
    raise exception 'Ruxsat yo''q';
  end if;
  with p as (
    select pm.* from payments pm join receipts r on r.id = pm.receipt_id
    where r.shift_id = p_shift and r.status = 'paid'
  )
  select jsonb_build_object(
    'receipts',      (select count(*) from receipts where shift_id = p_shift and status = 'paid'),
    'total',         (select coalesce(sum(total),0) from receipts where shift_id = p_shift and status = 'paid'),
    'naqd',          (select coalesce(sum(amount_uzs),0) from p where method = 'naqd'),
    'karta',         (select coalesce(sum(amount_uzs),0) from p where method = 'karta'),
    'qr',            (select coalesce(sum(amount_uzs),0) from p where method = 'qr'),
    'usd_uzs',       (select coalesce(sum(amount_uzs),0) from p where method = 'usd'),
    'usd_given',     (select coalesce(sum(given),0) from p where method = 'usd'),
    'usd_change_uzs',(select coalesce(sum(change_uzs),0) from p where method = 'usd'),
    'ball',          (select coalesce(sum(amount_uzs),0) from p where method = 'ball'),
    'nasiya',        (select coalesce(sum(amount_uzs),0) from p where method = 'nasiya'),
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

create or replace function add_expense(p_shift bigint, p_category text, p_note text, p_amount numeric)
returns bigint language plpgsql security definer set search_path = public as $$
declare s shifts; eid bigint;
begin
  s := _check_shift(p_shift);
  insert into pos_expenses (filial_id, shift_id, category, note, amount, created_by)
  values (s.filial_id, p_shift, p_category, p_note, p_amount, auth.uid()) returning id into eid;
  perform _audit('Xarajat', 'past', s.filial_id, jsonb_build_object('summa', p_amount, 'turi', p_category, 'izoh', p_note));
  return eid;
end $$;

create or replace function cash_out(p_shift bigint, p_uzs numeric, p_usd numeric)
returns void language plpgsql security definer set search_path = public as $$
declare s shifts;
begin
  s := _check_shift(p_shift);
  update shifts set cash_out_uzs = cash_out_uzs + coalesce(p_uzs,0),
                    cash_out_usd = cash_out_usd + coalesce(p_usd,0) where id = p_shift;
  perform _audit('Inkassatsiya', 'orta', s.filial_id, jsonb_build_object('uzs', p_uzs, 'usd', p_usd));
end $$;

create or replace function close_shift(p_shift bigint, p_counted_uzs numeric, p_counted_usd numeric, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s shifts; sm jsonb; du numeric; dd numeric;
begin
  s := _check_shift(p_shift);
  sm := shift_summary(p_shift);
  du := coalesce(p_counted_uzs,0) - (sm->>'expected_uzs')::numeric;
  dd := coalesce(p_counted_usd,0) - (sm->>'expected_usd')::numeric;
  update shifts set closed_at = now(), counted_uzs = p_counted_uzs, counted_usd = p_counted_usd,
    expected_uzs = (sm->>'expected_uzs')::numeric, expected_usd = (sm->>'expected_usd')::numeric, note = p_note
  where id = p_shift;
  perform _audit('Smena yopildi', case when du <> 0 or dd <> 0 then 'yuqori' else 'past' end, s.filial_id,
    jsonb_build_object('shift', p_shift, 'farq_uzs', du, 'farq_usd', dd, 'izoh', p_note));
  return sm || jsonb_build_object('diff_uzs', du, 'diff_usd', dd);
end $$;

-- ---------- Sotuv ----------
-- p = { client_uuid, shift_id, customer_id, seller_id, discount, points_used,
--       items:[{product_id, qty}], payments:[{method, amount_uzs, given, change_uzs}] }
create or replace function sell(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s shifts; r app_role := my_role(); rid bigint; it jsonb; pay jsonb;
  v_price numeric; v_cost numeric; v_name text; v_qty numeric;
  v_sub numeric := 0; v_cost_total numeric := 0; v_disc numeric; v_total numeric;
  v_paid numeric := 0; v_limit numeric; v_pts_used int; v_pts_add int; v_cust customers;
  v_nasiya numeric := 0; v_uuid uuid := nullif(p->>'client_uuid','')::uuid;
begin
  if r is null or r not in ('rahbar','mudir','kassir') then raise exception 'Sotuvga ruxsat yo''q'; end if;

  if v_uuid is not null then
    select id into rid from receipts where client_uuid = v_uuid;
    if found then return jsonb_build_object('id', rid, 'duplicate', true); end if;
  end if;

  s := _check_shift((p->>'shift_id')::bigint);
  if jsonb_array_length(coalesce(p->'items','[]')) = 0 then raise exception 'Chek bo''sh'; end if;

  -- summalarni serverda, do'kon narxidan hisoblaymiz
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
  if v_disc > round(v_sub * v_limit / 100) then
    raise exception 'Chegirma limitdan oshdi (% %%)', v_limit;
  end if;
  v_total := v_sub - v_disc;
  if v_total < v_cost_total and r <> 'rahbar' then
    raise exception 'Narx tannarxdan past bo''lib qoldi';
  end if;

  -- mijoz va ballar
  v_pts_used := greatest(coalesce((p->>'points_used')::int, 0), 0);
  if (p->>'customer_id') is not null then
    select * into v_cust from customers where id = (p->>'customer_id')::bigint for update;
    if not found then raise exception 'Mijoz topilmadi'; end if;
  end if;
  if v_pts_used > 0 and (v_cust.id is null or v_cust.points < v_pts_used) then
    raise exception 'Ball yetarli emas';
  end if;

  -- to'lovlar
  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    v_paid := v_paid + (pay->>'amount_uzs')::numeric;
    if pay->>'method' = 'nasiya' then v_nasiya := v_nasiya + (pay->>'amount_uzs')::numeric; end if;
    if pay->>'method' = 'ball' and (pay->>'amount_uzs')::numeric <> v_pts_used then
      raise exception 'Ball to''lovi noto''g''ri';
    end if;
    if pay->>'method' = 'usd' and s.usd_rate is null then raise exception 'Dollar kursi qo''yilmagan'; end if;
  end loop;
  if abs(v_paid - v_total) > 1 then
    raise exception 'To''lov summasi chek summasiga teng emas (% / %)', v_paid, v_total;
  end if;
  if v_nasiya > 0 then
    if v_cust.id is null then raise exception 'Nasiya uchun mijoz tanlang'; end if;
    if r = 'kassir' and coalesce((select value #>> '{}' from pos_settings where key = 'nasiya_kassir'), 'true') <> 'true' then
      raise exception 'Kassir qarzga bera olmaydi (Admin → Sozlamalar)';
    end if;
  end if;

  v_pts_add := floor((v_total - v_pts_used) / 1000 * _setting_num('points_per_1000', 1));

  insert into receipts (client_uuid, filial_id, shift_id, cashier_id, seller_id, customer_id,
                        subtotal, discount, total, usd_rate, points_added, points_used)
  values (v_uuid, s.filial_id, s.id, auth.uid(), nullif(p->>'seller_id','')::uuid, v_cust.id,
          v_sub, v_disc, v_total, s.usd_rate, case when v_cust.id is null then 0 else v_pts_add end, v_pts_used)
  returning id into rid;

  for it in select * from jsonb_array_elements(p->'items') loop
    v_qty := (it->>'qty')::numeric;
    select pr.name, sp.price, pr.cost_price into v_name, v_price, v_cost
      from products pr join store_prices sp on sp.product_id = pr.id and sp.filial_id = s.filial_id
      where pr.id = (it->>'product_id')::bigint;
    insert into receipt_items (receipt_id, product_id, name, qty, price, cost, sum)
    values (rid, (it->>'product_id')::bigint, v_name, v_qty, v_price, v_cost, v_price * v_qty);
    insert into stock (product_id, filial_id, qty) values ((it->>'product_id')::bigint, s.filial_id, -v_qty)
      on conflict (product_id, filial_id) do update set qty = stock.qty - v_qty;
    insert into stock_moves (product_id, filial_id, qty_delta, reason, ref_id, created_by)
    values ((it->>'product_id')::bigint, s.filial_id, -v_qty, 'sale', rid, auth.uid());
  end loop;

  for pay in select * from jsonb_array_elements(coalesce(p->'payments','[]')) loop
    insert into payments (receipt_id, method, amount_uzs, given, change_uzs)
    values (rid, pay->>'method', (pay->>'amount_uzs')::numeric,
            nullif(pay->>'given','')::numeric, coalesce(nullif(pay->>'change_uzs','')::numeric, 0));
  end loop;

  if v_cust.id is not null then
    update customers set points = points - v_pts_used + v_pts_add, debt = debt + v_nasiya where id = v_cust.id;
  end if;

  if v_disc > 0 then
    perform _audit('Chegirma', case when v_disc > v_sub * 0.05 then 'yuqori' else 'past' end, s.filial_id,
      jsonb_build_object('chek', rid, 'summa', v_disc, 'foiz', round(v_disc * 100 / nullif(v_sub,0), 1)));
  end if;

  return jsonb_build_object('id', rid, 'total', v_total, 'points_added',
    case when v_cust.id is null then 0 else v_pts_add end);
end $$;

-- ---------- Narx va kirim ----------
create or replace function set_store_price(p_product bigint, p_filial int, p_price numeric)
returns void language plpgsql security definer set search_path = public as $$
declare old numeric;
begin
  if my_role() is distinct from 'rahbar' and not (my_role() = 'mudir' and p_filial = my_filial()) then
    raise exception 'Narxni o''zgartirishga ruxsat yo''q';
  end if;
  select price into old from store_prices where product_id = p_product and filial_id = p_filial;
  insert into store_prices (product_id, filial_id, price, updated_by) values (p_product, p_filial, p_price, auth.uid())
  on conflict (product_id, filial_id) do update set price = excluded.price, updated_by = excluded.updated_by, updated_at = now();
  perform _audit('Narx o''zgartirildi', 'orta', p_filial,
    jsonb_build_object('tovar', p_product, 'eski', old, 'yangi', p_price));
end $$;

create or replace function accept_shipment(p_ibox_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare sh ibox_shipments; it ibox_shipment_items; mk numeric; rnd numeric; n int := 0; newp int := 0;
begin
  select * into sh from ibox_shipments where ibox_id = p_ibox_id for update;
  if not found then raise exception 'Kirim topilmadi'; end if;
  if sh.status <> 'kutilmoqda' then raise exception 'Bu kirim allaqachon qabul qilingan'; end if;
  if sh.ibox_status is distinct from _setting_num('ibox_shipment_done_status', 114)::int then
    raise exception 'Bu hujjat iBox''da hali yakunlanmagan';
  end if;
  if not (my_role() = 'rahbar' or (my_role() in ('mudir','omborchi') and my_filial() = sh.filial_id)) then
    raise exception 'Kirimni qabul qilishga ruxsat yo''q';
  end if;
  if exists (select 1 from ibox_shipment_items where shipment_id = p_ibox_id and product_id is null) then
    raise exception 'Kirimda bazada yo''q tovar bor — avval iBox sinxronini kuting';
  end if;
  mk := _setting_num('markup_percent', 40);
  rnd := _setting_num('price_rounding', 1000);
  for it in select * from ibox_shipment_items where shipment_id = p_ibox_id loop
    insert into stock (product_id, filial_id, qty) values (it.product_id, sh.filial_id, it.qty)
      on conflict (product_id, filial_id) do update set qty = stock.qty + it.qty;
    insert into stock_moves (product_id, filial_id, qty_delta, reason, ref_id, created_by)
      values (it.product_id, sh.filial_id, it.qty, 'kirim', p_ibox_id, auth.uid());
    insert into store_prices (product_id, filial_id, price, updated_by)
      values (it.product_id, sh.filial_id, _round_up(it.price * (1 + mk / 100), rnd), auth.uid())
      on conflict (product_id, filial_id) do nothing;
    if found then newp := newp + 1; end if;
    n := n + 1;
  end loop;
  update ibox_shipments set status = 'qabul_qilindi', received_by = auth.uid(), received_at = now()
   where ibox_id = p_ibox_id;
  perform _audit('Kirim qabul qilindi', 'past', sh.filial_id,
    jsonb_build_object('ibox', p_ibox_id, 'raqam', sh.number, 'tovarlar', n, 'yangi_narx', newp));
  return jsonb_build_object('items', n, 'new_prices', newp);
end $$;

-- Rahbar/mudir uchun tannarxlar (kassir ko'rmaydi)
create or replace function product_costs(p_ids bigint[])
returns table (product_id bigint, cost_price numeric)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_manager() then raise exception 'Ruxsat yo''q'; end if;
  return query select id, products.cost_price from products where id = any(p_ids);
end $$;

-- Mijozni telefon bo'yicha topish yoki yaratish
create or replace function upsert_customer(p_phone text, p_name text)
returns customers language plpgsql security definer set search_path = public as $$
declare c customers;
begin
  if not is_staff() then raise exception 'Ruxsat yo''q'; end if;
  select * into c from customers where phone = p_phone;
  if found then return c; end if;
  insert into customers (phone, full_name) values (p_phone, coalesce(nullif(p_name,''), 'Mijoz')) returning * into c;
  return c;
end $$;
