-- =====================================================================
-- Kiddy POS — Telegram yuborish (har daqiqada) va kunlik ishlar (09:00 Toshkent = 04:00 UTC)
-- 05_cron.sql dagi kp_sync_key kaliti ishlatiladi.
-- =====================================================================
create or replace function kp_run_tg_flush() returns bigint
language sql security definer set search_path = public, vault, net as $$
  select net.http_post(
    url     := 'https://jabbjwexqkbfksolrxnv.supabase.co/functions/v1/kassa-bot',
    headers := jsonb_build_object('Content-Type', 'application/json',
                 'x-sync-key', (select decrypted_secret from vault.decrypted_secrets where name = 'kp_sync_key')),
    body    := '{"action":"flush"}'::jsonb,
    timeout_milliseconds := 30000)
  where exists (select 1 from public.tg_outbox where sent_at is null and error is null)
$$;
revoke execute on function kp_run_tg_flush() from public, anon, authenticated;

select cron.unschedule('kp-tg-flush') where exists (select 1 from cron.job where jobname = 'kp-tg-flush');
select cron.schedule('kp-tg-flush', '* * * * *', 'select kp_run_tg_flush()');
select cron.unschedule('kp-daily') where exists (select 1 from cron.job where jobname = 'kp-daily');
select cron.schedule('kp-daily', '0 4 * * *', 'select kp_daily_jobs()');

-- Edge Function'lar uchun sync kalitini o'qish (faqat server)
create or replace function kp_get_sync_key() returns text
language sql stable security definer set search_path = public, vault as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'kp_sync_key'
$$;
revoke execute on function kp_get_sync_key() from public, anon, authenticated;
grant execute on function kp_get_sync_key() to service_role;

-- Kiddy TV uchun API kaliti (rahbar Admin → Kiddy TV bo'limida ko'radi)
select vault.create_secret(replace(gen_random_uuid()::text, '-', ''), 'kp_promo_api_key', 'Kiddy POS: Kiddy TV promo API kaliti')
where not exists (select 1 from vault.secrets where name = 'kp_promo_api_key');

create or replace function kp_promo_api_key() returns text
language plpgsql stable security definer set search_path = public, vault as $$
begin
  if my_role() is distinct from 'rahbar' and _jwt_role() in ('authenticated','anon') then raise exception 'Faqat rahbar'; end if;
  return (select decrypted_secret from vault.decrypted_secrets where name = 'kp_promo_api_key');
end $$;
revoke execute on function kp_promo_api_key() from public, anon;
grant execute on function kp_promo_api_key() to authenticated, service_role;
