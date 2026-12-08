-- =====================================================================
-- Kiddy POS — iBox sinxronini avtomatik ishga tushirish (har 10 daqiqada)
-- Kerak: pg_cron, pg_net, supabase_vault kengaytmalari.
-- Chaqiruv kaliti Vault'da avtomatik yaratiladi — hech kim uni qo'lda yozmaydi.
-- =====================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
                           'kp_sync_key', 'Kiddy POS: ibox-sync chaqiruv kaliti')
where not exists (select 1 from vault.secrets where name = 'kp_sync_key');

create or replace function kp_check_sync_key(k text) returns boolean
language sql stable security definer set search_path = public, vault as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'kp_sync_key' and decrypted_secret = k)
$$;
revoke execute on function kp_check_sync_key(text) from public, anon, authenticated;
grant execute on function kp_check_sync_key(text) to service_role;

-- Sinxronni chaqirish (p_full = true — to'liq qayta yuklash)
create or replace function kp_run_ibox_sync(p_full boolean default false) returns bigint
language sql security definer set search_path = public, vault, net as $$
  select net.http_post(
    url     := 'https://jabbjwexqkbfksolrxnv.supabase.co/functions/v1/ibox-sync',
    headers := jsonb_build_object('Content-Type', 'application/json',
                 'x-sync-key', (select decrypted_secret from vault.decrypted_secrets where name = 'kp_sync_key')),
    body    := jsonb_build_object('full', p_full),
    timeout_milliseconds := 150000)
$$;
revoke execute on function kp_run_ibox_sync(boolean) from public, anon, authenticated;

select cron.unschedule('kp-ibox-sync') where exists (select 1 from cron.job where jobname = 'kp-ibox-sync');
select cron.schedule('kp-ibox-sync', '*/10 * * * *', 'select kp_run_ibox_sync(false)');
