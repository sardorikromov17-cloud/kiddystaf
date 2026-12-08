-- =====================================================================
-- Kiddy POS kassa — ruxsatlar (Row Level Security)
-- Yozish asosan server funksiyalari (02_functions.sql) orqali bo'ladi.
-- =====================================================================

do $$ declare t text; begin
  foreach t in array array['filials','staff','pos_settings','products','product_barcodes','cost_changes',
    'store_prices','stock','stock_moves','customers','shifts','receipts','receipt_items','payments',
    'pos_expenses','ibox_shipments','ibox_shipment_items','audit_log','sync_state'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Eski siyosatlarni tozalash (qayta ishga tushirsa bo'ladi)
do $$ declare r record; begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public' and policyname like 'kp_%' loop
    execute format('drop policy %I on %I', r.policyname, r.tablename);
  end loop;
end $$;

create policy kp_filials_read  on filials  for select to authenticated using (is_staff());
create policy kp_settings_read on pos_settings for select to authenticated using (is_staff());
create policy kp_settings_edit on pos_settings for update to authenticated using (my_role() = 'rahbar');

create policy kp_staff_read on staff for select to authenticated
  using (user_id = auth.uid() or (is_staff() and can_see_filial(filial_id)) or my_role() = 'rahbar');
create policy kp_staff_write on staff for all to authenticated
  using (my_role() = 'rahbar') with check (my_role() = 'rahbar');

create policy kp_products_read on products         for select to authenticated using (is_staff());
create policy kp_barcodes_read on product_barcodes for select to authenticated using (is_staff());
create policy kp_products_edit on products for update to authenticated using (is_manager());

-- Tannarx ustunlarini kassir ko'rmasin: ustun darajasidagi ruxsat
revoke select on products from anon, authenticated;
grant select (id, ibox_id, name, sku, category_name, group_name, brand_name, unit, photo_url, photos,
              vat_percent, active, warranty_months, ibox_updated_at, created_at, updated_at)
  on products to authenticated;
revoke update on products from authenticated;
grant update (warranty_months) on products to authenticated;

create policy kp_cost_changes_read on cost_changes for select to authenticated using (is_manager());

-- Narx va qoldiq: barcha xodim ko'radi ("boshqa filialda bor" uchun ham)
create policy kp_prices_read on store_prices for select to authenticated using (is_staff());
create policy kp_stock_read  on stock        for select to authenticated using (is_staff());
create policy kp_stock_shelf on stock for update to authenticated
  using (is_manager() or my_role() = 'omborchi');
revoke update on stock from authenticated;
grant update (shelf) on stock to authenticated;

create policy kp_moves_read on stock_moves for select to authenticated
  using (is_manager() and can_see_filial(filial_id));

-- Mijozlar
create policy kp_customers_read on customers for select to authenticated using (is_staff());
create policy kp_customers_edit on customers for update to authenticated using (is_staff());
revoke update on customers from authenticated;
grant update (full_name, children, telegram_id) on customers to authenticated;

-- Smenalar, cheklar: kassir faqat o'zinikini, mudir/rahbar filial bo'yicha
create policy kp_shifts_read on shifts for select to authenticated
  using (cashier_id = auth.uid() or (is_manager() and can_see_filial(filial_id)));
create policy kp_receipts_read on receipts for select to authenticated
  using (cashier_id = auth.uid() or (is_manager() and can_see_filial(filial_id)));
create policy kp_items_read on receipt_items for select to authenticated
  using (exists (select 1 from receipts r where r.id = receipt_id));
create policy kp_payments_read on payments for select to authenticated
  using (exists (select 1 from receipts r where r.id = receipt_id));
create policy kp_expenses_read on pos_expenses for select to authenticated
  using (created_by = auth.uid() or (is_manager() and can_see_filial(filial_id)));

-- iBox kirimlari: omborchi, mudir, rahbar
create policy kp_ship_read on ibox_shipments for select to authenticated
  using (can_see_filial(filial_id) and my_role() in ('rahbar','mudir','omborchi'));
create policy kp_ship_items_read on ibox_shipment_items for select to authenticated
  using (exists (select 1 from ibox_shipments s where s.ibox_id = shipment_id));

-- Jurnal: faqat o'qish (yozuv faqat server funksiyalari orqali)
create policy kp_audit_read on audit_log for select to authenticated
  using (is_manager() and can_see_filial(filial_id));

-- RPC funksiyalarini faqat tizimga kirgan xodimlar chaqira oladi
-- (faqat o'zimizning funksiyalar — boshqa dasturlarning funksiyalariga tegmaymiz)
revoke execute on function open_shift(int, numeric, numeric), set_usd_rate(bigint, numeric),
  shift_summary(bigint), add_expense(bigint, text, text, numeric), cash_out(bigint, numeric, numeric),
  close_shift(bigint, numeric, numeric, text), sell(jsonb), set_store_price(bigint, int, numeric),
  accept_shipment(bigint), product_costs(bigint[]), upsert_customer(text, text),
  my_role(), my_filial(), is_staff(), is_manager(), can_see_filial(int),
  _audit(text, text, int, jsonb), _check_shift(bigint), _setting_num(text, numeric), _round_up(numeric, numeric)
  from anon, public;
grant execute on function open_shift(int, numeric, numeric), set_usd_rate(bigint, numeric),
  shift_summary(bigint), add_expense(bigint, text, text, numeric), cash_out(bigint, numeric, numeric),
  close_shift(bigint, numeric, numeric, text), sell(jsonb), set_store_price(bigint, int, numeric),
  accept_shipment(bigint), product_costs(bigint[]), upsert_customer(text, text),
  my_role(), my_filial(), is_staff(), is_manager(), can_see_filial(int)
  to authenticated;
revoke execute on function _audit(text, text, int, jsonb), _check_shift(bigint) from authenticated;
