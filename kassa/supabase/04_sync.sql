-- =====================================================================
-- Kiddy POS kassa — iBox sinxroni uchun yordamchi funksiyalar
-- Faqat service_role (Edge Function) chaqiradi.
-- =====================================================================

alter table ibox_shipments add column if not exists ibox_status int;

-- Tovarlar paketini yozish: [{ibox_id,name,sku,category_name,group_name,brand_name,unit,
--                              photo_url,photos,vat_percent,active,ibox_updated_at,barcodes:[...]}]
create or replace function sync_products(p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into products (ibox_id, name, sku, category_name, group_name, brand_name, unit,
                        photo_url, photos, vat_percent, active, ibox_updated_at)
  select (x->>'ibox_id')::int, x->>'name', x->>'sku', x->>'category_name', x->>'group_name',
         x->>'brand_name', coalesce(x->>'unit','dn'), x->>'photo_url', coalesce(x->'photos','[]'),
         nullif(x->>'vat_percent','')::numeric, coalesce((x->>'active')::boolean, true),
         nullif(x->>'ibox_updated_at','')::timestamptz
  from jsonb_array_elements(p) x
  on conflict (ibox_id) do update set
    name = excluded.name, sku = excluded.sku, category_name = excluded.category_name,
    group_name = excluded.group_name, brand_name = excluded.brand_name, unit = excluded.unit,
    photo_url = excluded.photo_url, photos = excluded.photos, vat_percent = excluded.vat_percent,
    active = excluded.active, ibox_updated_at = excluded.ibox_updated_at;
  get diagnostics n = row_count;

  -- shtrix-kodlar: bitta kod bitta tovarga
  insert into product_barcodes (barcode, product_id)
  select distinct on (b) b, pr.id
  from jsonb_array_elements(p) x
  cross join lateral jsonb_array_elements_text(coalesce(x->'barcodes','[]')) b
  join products pr on pr.ibox_id = (x->>'ibox_id')::int
  where b <> ''
  on conflict (barcode) do update set product_id = excluded.product_id;

  -- kirimdagi bog'lanmagan tovarlarni ulash
  update ibox_shipment_items i set product_id = pr.id
    from products pr where i.product_id is null and pr.ibox_id = i.product_ibox_id;
  return n;
end $$;

-- "faqat so'm prays" narxlari: [{ibox_id, price}] — o'zgarganlari cost_changes'ga yoziladi
create or replace function sync_costs(p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  with src as (
    select (x->>'ibox_id')::int as ibox_id, (x->>'price')::numeric as price
    from jsonb_array_elements(p) x where x->>'price' is not null
  ), ch as (
    select pr.id, pr.cost_price as old_cost, src.price as new_cost
    from products pr join src on src.ibox_id = pr.ibox_id
    where pr.cost_price is distinct from src.price
  ), log as (
    insert into cost_changes (product_id, old_cost, new_cost)
    select id, old_cost, new_cost from ch where old_cost is not null
  )
  update products pr set cost_price = ch.new_cost, cost_updated_at = now()
    from ch where pr.id = ch.id;
  get diagnostics n = row_count;
  return n;
end $$;

-- Korxonalararo sotuv hujjatlari: [{ibox_id, org_id, number, date, total, status, items:[{product_ibox_id,name,qty,price}]}]
-- Mavjud hujjat holati (qabul qilingan) o'zgartirilmaydi.
create or replace function sync_shipments(p jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare x jsonb; f int; n int := 0;
begin
  for x in select * from jsonb_array_elements(p) loop
    select id into f from filials where ibox_org_id = (x->>'org_id')::int;
    continue when f is null;
    insert into ibox_shipments (ibox_id, filial_id, number, doc_date, total, ibox_status)
    values ((x->>'ibox_id')::bigint, f, x->>'number', (x->>'date')::timestamptz,
            (x->>'total')::numeric, (x->>'status')::int)
    on conflict (ibox_id) do update set ibox_status = excluded.ibox_status, total = excluded.total
      where ibox_shipments.status = 'kutilmoqda';
    if found then
      -- qabul qilinmagan hujjat tarkibini yangilaymiz (iBox'da tahrirlangan bo'lishi mumkin)
      delete from ibox_shipment_items where shipment_id = (x->>'ibox_id')::bigint
        and (select status from ibox_shipments where ibox_id = (x->>'ibox_id')::bigint) = 'kutilmoqda';
      insert into ibox_shipment_items (shipment_id, product_ibox_id, product_id, name, qty, price)
      select (x->>'ibox_id')::bigint, (i->>'product_ibox_id')::int, pr.id, i->>'name',
             sum((i->>'qty')::numeric), max((i->>'price')::numeric)
      from jsonb_array_elements(x->'items') i
      left join products pr on pr.ibox_id = (i->>'product_ibox_id')::int
      where (select status from ibox_shipments where ibox_id = (x->>'ibox_id')::bigint) = 'kutilmoqda'
      group by (i->>'product_ibox_id')::int, pr.id, i->>'name'
      on conflict (shipment_id, product_ibox_id) do nothing;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

revoke execute on function sync_products(jsonb), sync_costs(jsonb), sync_shipments(jsonb)
  from public, anon, authenticated;
grant execute on function sync_products(jsonb), sync_costs(jsonb), sync_shipments(jsonb) to service_role;
