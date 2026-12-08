-- =====================================================================
-- Kiddy POS — PIN-kod bilan kirish
-- PIN shifrlangan holda (bcrypt) saqlanadi; 5 marta xato -> 15 daqiqa blok.
-- Jadval va funksiyalarga faqat server (Edge Function, service_role) kiradi.
-- =====================================================================
create extension if not exists pgcrypto with schema extensions;

create table if not exists kp_pins (
  user_id      uuid primary key references staff(user_id) on delete cascade,
  pin_hash     text not null,
  failed       int not null default 0,
  locked_until timestamptz,
  updated_at   timestamptz not null default now()
);
alter table kp_pins enable row level security;   -- siyosat yo'q = mijozlar umuman ko'rmaydi
revoke all on kp_pins from anon, authenticated;

create or replace function kp_pin_set(p_user uuid, p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN 4–6 ta raqam bo''lsin'; end if;
  insert into kp_pins (user_id, pin_hash) values (p_user, crypt(p_pin, gen_salt('bf', 8)))
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, failed = 0, locked_until = null, updated_at = now();
end $$;

-- to'g'ri bo'lsa ichki email qaytaradi, aks holda xato
create or replace function kp_pin_login(p_login text, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare st staff; pn kp_pins; em text;
begin
  select * into st from staff where login = lower(trim(p_login)) and active;
  if not found then raise exception 'Login yoki PIN noto''g''ri'; end if;
  select * into pn from kp_pins where user_id = st.user_id for update;
  if not found then raise exception 'Bu xodimga PIN qo''yilmagan'; end if;
  if pn.locked_until > now() then
    raise exception 'Ko''p xato. % daqiqadan keyin urinib ko''ring', ceil(extract(epoch from pn.locked_until - now()) / 60);
  end if;
  if pn.pin_hash <> crypt(p_pin, pn.pin_hash) then
    -- xato: hisoblagich (exception emas, aks holda yozuv bekor bo'lib ketadi)
    update kp_pins set
      locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' end,
      failed = case when failed + 1 >= 5 then 0 else failed + 1 end
    where user_id = st.user_id;
    insert into audit_log (user_id, filial_id, action, level, details)
    values (st.user_id, st.filial_id, 'PIN xato kiritildi', 'orta', jsonb_build_object('login', st.login));
    return null;
  end if;
  update kp_pins set failed = 0, locked_until = null where user_id = st.user_id;
  select email into em from auth.users where id = st.user_id;
  return em;
end $$;

revoke execute on function kp_pin_set(uuid, text), kp_pin_login(text, text) from public, anon, authenticated;
grant execute on function kp_pin_set(uuid, text), kp_pin_login(text, text) to service_role;

-- xodimlar dasturi akkauntidagi "rahbar" loginini bo'shatamiz (kassa rahbari shu nomni olishi mumkin)
update staff set login = null
where login is not null
  and user_id in (select id from auth.users where coalesce(raw_user_meta_data->>'app','') <> 'kassa');
