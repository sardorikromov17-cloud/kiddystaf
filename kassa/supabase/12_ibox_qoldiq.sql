-- =====================================================================
-- Kiddy POS — 12: do'kon qoldig'ini iBox omboridan olish (boshlang'ich qoldiq)
-- import_stock: faqat server (ibox-sync). kp_ibox_call: SQL'dan ibox-sync'ni chaqirish.
-- =====================================================================
create or replace function import_stock(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f int := (p->>'filial_id')::int; inv bigint; r record; d numeric; n int := 0; missing int := 0; dq numeric := 0;
begin
  if f is null then raise exception 'filial_id kerak'; end if;
  insert into inventories (filial_id, kind, status, note, finished_at)
  values (f, case when coalesce((p->>'replace')::boolean, true) then 'full' else 'partial' end, 'done', p->>'note', now())
  returning id into inv;
  for r in select pr.id product_id, sum((x->>'qty')::numeric) qty
           from jsonb_array_elements(p->'rows') x join products pr on pr.ibox_id = (x->>'ibox_id')::int group by pr.id loop
    d := r.qty - coalesce((select qty from stock where product_id = r.product_id and filial_id = f), 0);
    insert into inventory_items (inventory_id, product_id, expected, counted)
    values (inv, r.product_id, r.qty - d, r.qty);
    if d <> 0 then perform _stock_add(r.product_id, f, d, 'ibox_import', inv); n := n + 1; dq := dq + d; end if;
  end loop;
  select count(*) into missing from jsonb_array_elements(p->'rows') x
    where not exists (select 1 from products pr where pr.ibox_id = (x->>'ibox_id')::int);
  if coalesce((p->>'replace')::boolean, true) then
    for r in select s.product_id, s.qty from stock s where s.filial_id = f and s.qty <> 0
             and not exists (select 1 from inventory_items ii where ii.inventory_id = inv and ii.product_id = s.product_id) loop
      perform _stock_add(r.product_id, f, -r.qty, 'ibox_import', inv); n := n + 1; dq := dq - r.qty;
    end loop;
  end if;
  update inventories set diff_qty = dq where id = inv;
  insert into audit_log (action, level, filial_id, details)
  values ('iBox qoldig''i yuklandi', 'orta', f, jsonb_build_object('inventarizatsiya', inv, 'ozgargan', n, 'topilmagan', missing));
  return jsonb_build_object('inventory_id', inv, 'changed', n, 'missing_products', missing, 'diff_qty', dq);
end $$;
revoke execute on function import_stock(jsonb) from public, anon, authenticated;
grant execute on function import_stock(jsonb) to service_role;

create or replace function kp_ibox_call(p_body jsonb) returns bigint
language sql security definer set search_path = public, vault, net as $$
  select net.http_post(
    url     := 'https://jabbjwexqkbfksolrxnv.supabase.co/functions/v1/ibox-sync',
    headers := jsonb_build_object('Content-Type', 'application/json',
                 'x-sync-key', (select decrypted_secret from vault.decrypted_secrets where name = 'kp_sync_key')),
    body    := p_body, timeout_milliseconds := 150000)
$$;
revoke execute on function kp_ibox_call(jsonb) from public, anon, authenticated;
