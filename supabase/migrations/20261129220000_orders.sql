-- Beställningar för decipheruf.se. Projekt: decipher-uf (eu-north-1), ref qokznrqncgklfboptvfn.

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique,
  created_at timestamptz not null default now(),
  product text not null default 'Valborgsmordet',
  qty integer not null check (qty between 1 and 10),
  unit_price integer not null,
  shipping integer not null default 0,
  total integer not null,
  email text not null,
  phone text not null,
  first_name text not null,
  last_name text not null,
  address text not null,
  address2 text,
  zip text not null,
  city text not null,
  payment_status text not null default 'test' check (payment_status in ('test','väntar','betald')),
  status text not null default 'ny' check (status in ('ny','skickad')),
  shipped_at timestamptz,
  shipped_by uuid references auth.users(id) on delete set null
);
alter table public.orders enable row level security;
create index if not exists orders_created_at_idx on public.orders (created_at desc);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

create policy admins_read_self on public.admins for select to authenticated using (user_id = auth.uid());
create policy orders_admin_select on public.orders for select to authenticated using (public.is_admin());

revoke all on public.orders from anon;
revoke insert, update, delete on public.orders from authenticated;
grant select on public.orders to authenticated;
revoke all on public.admins from anon;
grant select on public.admins to authenticated;

-- Kassan anropar denna. Priset (249 kr) och frakten med PostNord (49 kr) räknas här, inte i webbläsaren.
create or replace function public.place_order(
  p_qty integer, p_email text, p_phone text, p_first_name text, p_last_name text,
  p_address text, p_address2 text, p_zip text, p_city text, p_test boolean default true
) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_unit constant integer := 249;
  v_ship constant integer := 49;
  v_no text;
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i integer;
begin
  if p_qty is null or p_qty < 1 or p_qty > 10 then raise exception 'Ogiltigt antal'; end if;
  if p_email is null or p_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' or length(p_email) > 200 then raise exception 'Ogiltig e-post'; end if;
  if coalesce(trim(p_first_name),'') = '' or coalesce(trim(p_last_name),'') = '' or coalesce(trim(p_address),'') = '' or coalesce(trim(p_city),'') = '' then raise exception 'Uppgifter saknas'; end if;
  if p_zip is null or regexp_replace(p_zip,'\s','','g') !~ '^[0-9]{5}$' then raise exception 'Ogiltigt postnummer'; end if;
  if length(coalesce(p_phone,'')) > 30 or length(p_first_name) > 100 or length(p_last_name) > 100 or length(p_address) > 200 or length(coalesce(p_address2,'')) > 200 or length(p_city) > 100 then raise exception 'För långt värde'; end if;
  loop
    v_no := 'DEC-';
    for i in 1..6 loop
      v_no := v_no || substr(v_chars, 1 + floor(random() * length(v_chars))::int, 1);
    end loop;
    exit when not exists (select 1 from public.orders where order_no = v_no);
  end loop;
  insert into public.orders (order_no, qty, unit_price, shipping, total, email, phone, first_name, last_name, address, address2, zip, city, payment_status)
  values (v_no, p_qty, v_unit, v_ship, p_qty * v_unit + v_ship, trim(p_email), trim(coalesce(p_phone,'')), trim(p_first_name), trim(p_last_name), trim(p_address), nullif(trim(coalesce(p_address2,'')),''), trim(p_zip), trim(p_city), case when p_test then 'test' else 'väntar' end);
  return v_no;
end;
$$;
revoke all on function public.place_order(integer,text,text,text,text,text,text,text,text,boolean) from public;
grant execute on function public.place_order(integer,text,text,text,text,text,text,text,text,boolean) to anon, authenticated;

-- Adminpanelen anropar denna. Datumstämpeln sätts av servern.
create or replace function public.set_order_shipped(p_id uuid, p_shipped boolean)
returns public.orders
language plpgsql security definer set search_path = public as $$
declare v_row public.orders;
begin
  if not public.is_admin() then raise exception 'Ingen behörighet'; end if;
  update public.orders
     set status = case when p_shipped then 'skickad' else 'ny' end,
         shipped_at = case when p_shipped then now() else null end,
         shipped_by = case when p_shipped then auth.uid() else null end
   where id = p_id
  returning * into v_row;
  if v_row.id is null then raise exception 'Hittade inte beställningen'; end if;
  return v_row;
end;
$$;
revoke all on function public.set_order_shipped(uuid,boolean) from public;
grant execute on function public.set_order_shipped(uuid,boolean) to authenticated;
