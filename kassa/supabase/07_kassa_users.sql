-- =====================================================================
-- Kiddy POS — kassaning alohida foydalanuvchilari
-- Kassa xodimlari xodimlar dasturidan (kiddystaf) olinmaydi; rahbar ularni
-- kassadagi "Xodimlar" sahifasida login + parol bilan o'zi yaratadi.
-- =====================================================================

alter table staff add column if not exists login text unique;

-- Avtomatik olingan xodimlarni olib tashlash (faqat rahbar qoladi)
-- (ishlatilgan bo'lsa o'chirilmaydi, faqat o'chirilgan holatga o'tadi). Qayta ishga tushirsa ham xavfsiz.
do $$
declare r record;
begin
  for r in select user_id from staff
           where login is null
             and user_id not in (select id from auth.users where email = 'sardorikromov17@gmail.com') loop
    begin
      delete from staff where user_id = r.user_id;
    exception when foreign_key_violation then
      update staff set active = false where user_id = r.user_id;
    end;
  end loop;
end $$;
update staff set login = coalesce(login, 'rahbar') where role = 'rahbar' and login is null;

-- Xodimlar dasturi (kiddystaf) triggeriga kichik o'zgarish:
-- kassa foydalanuvchilari (user_metadata.app = 'kassa') xodimlar ro'yxatiga (profiles) tushmasin.
-- Qolgan hamma holatda funksiya avvalgidek ishlaydi.
create or replace function public.new_user() returns trigger
language plpgsql security definer set search_path to 'public' as $function$
begin
  if coalesce(new.raw_user_meta_data->>'app', '') = 'kassa' then
    return new;
  end if;
  insert into public.profiles(id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', new.email));
  return new;
end
$function$;

-- Kassa foydalanuvchilari ro'yxati (faqat rahbar)
create or replace function kp_staff_list()
returns table (user_id uuid, login text, full_name text, role app_role, filial_id int, active boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Ruxsat yo''q'; end if;
  return query select s.user_id, s.login, s.full_name, s.role, s.filial_id, s.active, s.created_at
               from staff s order by s.active desc, s.filial_id nulls first, s.full_name;
end $$;
revoke execute on function kp_staff_list() from public, anon;
grant execute on function kp_staff_list() to authenticated;

-- =====================================================================
-- To'lov turlari (rahbar qo'shadi: Click, Uzcard, Humo, Visa, ...)
-- naqd, usd, ball, nasiya — tizimning o'zi, ular bu ro'yxatga kirmaydi.
-- =====================================================================
create table if not exists pay_types (
  code       text primary key check (code ~ '^[a-z0-9_]{2,30}$' and code not in ('naqd','usd','ball','nasiya')),
  name       text not null,
  active     boolean not null default true,
  sort       int not null default 100,
  created_at timestamptz not null default now()
);
alter table pay_types enable row level security;
drop policy if exists kp_pay_types_read on pay_types;
create policy kp_pay_types_read on pay_types for select to authenticated using (is_staff());
grant select on pay_types to authenticated;

insert into pay_types (code, name, sort) values
  ('uzcard','Uzcard',10), ('humo','Humo',20), ('click','Click',30),
  ('visa','Visa',40), ('mastercard','Mastercard',50), ('otkazma','Pul o''tkazmasi (perechisleniye)',60)
on conflict (code) do nothing;
insert into pay_types (code, name, active, sort) values ('karta','Karta (eski)',false,900), ('qr','QR (eski)',false,910)
on conflict (code) do nothing;

alter table payments drop constraint if exists payments_method_check;

-- to'lov turi tekshiruvi (sell() ichidagi har bir to'lov uchun)
create or replace function kp_check_pay_method() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.method in ('naqd','usd','ball','nasiya') then return new; end if;
  if not exists (select 1 from pay_types where code = new.method and active) then
    raise exception 'To''lov turi topilmadi yoki o''chirilgan: %', new.method;
  end if;
  return new;
end $$;
drop trigger if exists kp_payments_method on payments;
create trigger kp_payments_method before insert on payments for each row execute function kp_check_pay_method();

create or replace function kp_pay_type_save(p_code text, p_name text, p_active boolean, p_sort int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if my_role() is distinct from 'rahbar' then raise exception 'Faqat rahbar'; end if;
  if coalesce(trim(p_name),'') = '' then raise exception 'Nomini yozing'; end if;
  insert into pay_types (code, name, active, sort) values (lower(p_code), trim(p_name), coalesce(p_active,true), coalesce(p_sort,100))
  on conflict (code) do update set name = excluded.name, active = excluded.active, sort = excluded.sort;
  perform _audit('To''lov turi saqlandi', 'orta', null,
    jsonb_build_object('code', p_code, 'name', p_name, 'active', p_active));
end $$;
revoke execute on function kp_pay_type_save(text,text,boolean,int) from public, anon;
grant execute on function kp_pay_type_save(text,text,boolean,int) to authenticated;

-- Smena hisobotida har bir to'lov turi alohida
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
    'karta',         (select coalesce(sum(amount_uzs),0) from p where method not in ('naqd','usd','ball','nasiya')),
    'by_type',       (select coalesce(jsonb_agg(jsonb_build_object('code', x.method, 'name', coalesce(t.name, x.method), 'sum', x.s) order by t.sort nulls last), '[]'::jsonb)
                      from (select method, sum(amount_uzs) s from p where method not in ('naqd','usd','ball','nasiya') group by method) x
                      left join pay_types t on t.code = x.method),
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
