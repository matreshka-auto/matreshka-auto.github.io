-- Run once in the site's Supabase SQL editor before deploying the client.
-- Stops on a name collision. Does not change the existing catalog or profiles.
begin;

create table public.ma_car_listings (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  server integer not null references public.servers(id),
  price bigint not null check (price between 1 and 999999999999),
  pts smallint not null check (pts between 1 and 99),
  mileage text not null default '' check (char_length(mileage) <= 40),
  condition text not null check (condition in ('Идеальное', 'Хорошее', 'Среднее', 'Требует ремонта')),
  tuning text not null default '' check (char_length(tuning) <= 1000),
  contact text not null default '' check (char_length(contact) <= 80),
  photo text check (
    photo is null or (
      octet_length(photo) <= 160000
      and photo like 'data:image/jpeg;base64,/9j/%'
      and substring(photo from 24) !~ '[^A-Za-z0-9+/=]'
    )
  )
);

create index ma_car_listings_recent on public.ma_car_listings (created_at desc, id desc);
create index ma_car_listings_server_recent on public.ma_car_listings (server, created_at desc, id desc);
create index ma_car_listings_seller on public.ma_car_listings (seller_id);

alter table public.ma_car_listings enable row level security;
revoke all on public.ma_car_listings from public, anon, authenticated;

-- Require an explicit field list. The seller's account UUID is private.
grant select (id, created_at, name, server, price, pts, mileage, condition, tuning, contact, photo)
  on public.ma_car_listings to anon, authenticated;
grant insert (name, server, price, pts, mileage, condition, tuning, contact, photo)
  on public.ma_car_listings to authenticated;

create policy "Visitors can read published cars"
  on public.ma_car_listings for select to anon, authenticated using (true);

create policy "Members can publish their own cars"
  on public.ma_car_listings for insert to authenticated
  with check (
    seller_id = (select auth.uid())
    and (select (auth.jwt() ->> 'is_anonymous')::boolean) is false
  );

notify pgrst, 'reload schema';
commit;
