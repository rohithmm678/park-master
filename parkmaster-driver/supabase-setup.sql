-- ============================================================
-- ParkMaster Supabase Setup (Tables, Realtime & Atomic RPCs)
-- Run this entire script once in Supabase -> SQL Editor -> Run
-- ============================================================

-- 1. Tables
create table if not exists public.app_meta (
  key text primary key,
  revenue integer not null default 1450,
  active_lot_id text not null default 'lot-1'
);

create table if not exists public.lots (
  id text primary key,
  name text not null,
  rate integer not null check (rate >= 10 and rate <= 1000),
  created_at timestamptz not null default now()
);

create table if not exists public.slots (
  id text primary key,
  lot_id text not null references public.lots(id) on delete cascade,
  code text not null,
  slot_order integer not null,
  status text not null default 'available' check (status in ('available', 'reserved', 'occupied', 'maintenance')),
  vehicle text,
  hours integer not null default 0,
  check_in text,
  pass_id text,
  updated_at timestamptz not null default now(),
  unique (lot_id, code)
);

create table if not exists public.transactions (
  id text primary key,
  lot_id text not null references public.lots(id) on delete cascade,
  vehicle text not null,
  slot_code text not null,
  amount integer not null,
  tx_time text not null,
  created_at timestamptz not null default now()
);

-- 2. Enable Row Level Security (read-only for clients; writes happen via atomic RPCs)
alter table public.app_meta enable row level security;
alter table public.lots enable row level security;
alter table public.slots enable row level security;
alter table public.transactions enable row level security;

drop policy if exists "Public read app_meta" on public.app_meta;
create policy "Public read app_meta" on public.app_meta for select to anon, authenticated using (true);

drop policy if exists "Public read lots" on public.lots;
create policy "Public read lots" on public.lots for select to anon, authenticated using (true);

drop policy if exists "Public read slots" on public.slots;
create policy "Public read slots" on public.slots for select to anon, authenticated using (true);

drop policy if exists "Public read transactions" on public.transactions;
create policy "Public read transactions" on public.transactions for select to anon, authenticated using (true);

-- 3. Enable Realtime broadcasts on all 4 tables
alter table public.app_meta replica identity full;
alter table public.lots replica identity full;
alter table public.slots replica identity full;
alter table public.transactions replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'app_meta'
  ) then
    alter publication supabase_realtime add table public.app_meta;
  end if;
  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lots'
  ) then
    alter publication supabase_realtime add table public.lots;
  end if;
  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'slots'
  ) then
    alter publication supabase_realtime add table public.slots;
  end if;
  if not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'transactions'
  ) then
    alter publication supabase_realtime add table public.transactions;
  end if;
end $$;

-- 4. Seed & Reset RPC
create or replace function public.reset_demo()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  i integer;
  v_code text;
begin
  delete from public.transactions where true;
  delete from public.slots where true;
  delete from public.lots where true;
  delete from public.app_meta where true;

  insert into public.app_meta (key, revenue, active_lot_id)
  values ('singleton', 1450, 'lot-1');

  insert into public.lots (id, name, rate)
  values ('lot-1', 'Central Tech Park Lot', 50);

  for i in 1..15 loop
    v_code := 'A-' || lpad(i::text, 2, '0');
    if i = 2 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, hours, check_in, pass_id)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'occupied', 'KA-03-HB-7741', 2, '07:30 PM', 'OWNER-SEED-1');
    elsif i = 5 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, hours, check_in, pass_id)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'reserved', 'KA-51-MN-3310', 3, '09:30 PM', 'OWNER-SEED-2');
    elsif i = 12 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, hours, check_in, pass_id)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'maintenance', null, 0, null, null);
    else
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, hours, check_in, pass_id)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'available', null, 0, null, null);
    end if;
  end loop;

  insert into public.transactions (id, lot_id, vehicle, slot_code, amount, tx_time)
  values
    ('TX-101', 'lot-1', 'KA-05-MJ-4821', 'A-02', 100, '10:30 AM'),
    ('TX-102', 'lot-1', 'KA-01-EQ-9012', 'A-07', 150, '11:45 AM');
end;
$$;

-- 5. Atomic Book Slot RPC (Prevents double booking across concurrent users)
create or replace function public.book_slot(
  p_lot_id text,
  p_slot_code text,
  p_vehicle text,
  p_hours integer,
  p_status text default 'reserved',
  p_time_label text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lot record;
  v_slot record;
  v_pass_id text;
  v_clean_vehicle text;
  v_target_status text;
  v_time text;
begin
  v_clean_vehicle := upper(trim(coalesce(p_vehicle, '')));
  if v_clean_vehicle = '' then
    raise exception 'Vehicle registration number is required.';
  end if;

  if p_hours is null or p_hours < 1 or p_hours > 24 then
    raise exception 'Duration must be between 1 and 24 hours.';
  end if;

  v_target_status := case when p_status = 'occupied' then 'occupied' else 'reserved' end;
  v_time := coalesce(nullif(trim(p_time_label), ''), to_char(now(), 'HH12:MI AM'));
  v_pass_id := '#PM-' || floor(1000 + random() * 9000)::int::text;

  select * into v_lot from public.lots where id = p_lot_id;
  if not found then
    raise exception 'Parking lot not found.';
  end if;

  update public.slots
  set status = v_target_status,
      vehicle = left(v_clean_vehicle, 24),
      hours = p_hours,
      check_in = v_time,
      pass_id = v_pass_id,
      updated_at = now()
  where lot_id = p_lot_id
    and code = p_slot_code
    and status = 'available'
  returning * into v_slot;

  if not found then
    raise exception 'Slot % was just taken! Please pick another.', p_slot_code;
  end if;

  return jsonb_build_object(
    'passId', v_pass_id,
    'lotId', v_lot.id,
    'lotName', v_lot.name,
    'slotCode', v_slot.code,
    'vehicle', v_slot.vehicle,
    'hours', v_slot.hours,
    'amount', v_slot.hours * v_lot.rate,
    'status', v_slot.status,
    'time', v_time
  );
end;
$$;

-- 6. Check-In RPC
create or replace function public.checkin_slot(
  p_lot_id text,
  p_slot_code text,
  p_pass_id text default null,
  p_as_owner boolean default false,
  p_time_label text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_time text;
  v_updated integer;
begin
  v_time := coalesce(nullif(trim(p_time_label), ''), to_char(now(), 'HH12:MI AM'));

  update public.slots
  set status = 'occupied',
      check_in = v_time,
      updated_at = now()
  where lot_id = p_lot_id
    and code = p_slot_code
    and status = 'reserved'
    and (p_as_owner or pass_id = p_pass_id);

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Unable to check in. Reservation may have changed or pass does not match.';
  end if;
end;
$$;

-- 7. Cancel Booking RPC
create or replace function public.cancel_booking(
  p_lot_id text,
  p_slot_code text,
  p_pass_id text default null,
  p_as_owner boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  update public.slots
  set status = 'available',
      vehicle = null,
      hours = 0,
      check_in = null,
      pass_id = null,
      updated_at = now()
  where lot_id = p_lot_id
    and code = p_slot_code
    and (status = 'reserved' or (p_as_owner and status = 'occupied'))
    and (p_as_owner or pass_id = p_pass_id);

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Booking can no longer be cancelled.';
  end if;
end;
$$;

-- 8. Check-Out & Collect Payment RPC
create or replace function public.checkout_slot(
  p_lot_id text,
  p_slot_code text,
  p_pass_id text default null,
  p_as_owner boolean default false,
  p_time_label text default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lot record;
  v_slot record;
  v_amount integer;
  v_time text;
begin
  select * into v_lot from public.lots where id = p_lot_id;
  if not found then
    raise exception 'Parking lot not found.';
  end if;

  select * into v_slot
  from public.slots
  where lot_id = p_lot_id
    and code = p_slot_code
    and status = 'occupied'
    and (p_as_owner or pass_id = p_pass_id)
  for update;

  if not found then
    raise exception 'Slot is not currently occupied or pass does not match.';
  end if;

  v_amount := greatest(coalesce(v_slot.hours, 1), 1) * v_lot.rate;
  v_time := coalesce(nullif(trim(p_time_label), ''), to_char(now(), 'HH12:MI AM'));

  update public.app_meta
  set revenue = revenue + v_amount
  where key = 'singleton';

  insert into public.transactions (id, lot_id, vehicle, slot_code, amount, tx_time)
  values (
    'TX-' || floor(100 + random() * 900)::int::text || '-' || floor(random() * 100)::int::text,
    v_lot.id,
    coalesce(v_slot.vehicle, 'WALK-IN'),
    v_slot.code,
    v_amount,
    v_time
  );

  update public.slots
  set status = 'available',
      vehicle = null,
      hours = 0,
      check_in = null,
      pass_id = null,
      updated_at = now()
  where id = v_slot.id;

  return v_amount;
end;
$$;

-- 9. Maintenance Toggle RPC (Owner)
create or replace function public.set_slot_maintenance(
  p_lot_id text,
  p_slot_code text,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  if p_status = 'maintenance' then
    update public.slots
    set status = 'maintenance', updated_at = now()
    where lot_id = p_lot_id and code = p_slot_code and status = 'available';
  elsif p_status = 'available' then
    update public.slots
    set status = 'available', updated_at = now()
    where lot_id = p_lot_id and code = p_slot_code and status = 'maintenance';
  else
    raise exception 'Unsupported maintenance status.';
  end if;

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Slot state changed before update.';
  end if;
end;
$$;

-- 10. Create New Lot RPC (Owner)
create or replace function public.create_lot(
  p_name text,
  p_slot_count integer,
  p_rate integer
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lot_id text;
  v_lot_count integer;
  v_prefix text;
  i integer;
  v_code text;
begin
  if trim(coalesce(p_name, '')) = '' then
    raise exception 'Lot name is required.';
  end if;
  if p_slot_count is null or p_slot_count < 4 or p_slot_count > 60 then
    raise exception 'Total slots must be between 4 and 60.';
  end if;
  if p_rate is null or p_rate < 10 or p_rate > 1000 then
    raise exception 'Hourly rate must be between 10 and 1000.';
  end if;

  select count(*) into v_lot_count from public.lots;
  v_prefix := chr(65 + (v_lot_count % 26));
  v_lot_id := 'lot-' || extract(epoch from clock_timestamp())::bigint::text;

  insert into public.lots (id, name, rate)
  values (v_lot_id, left(trim(p_name), 60), p_rate);

  for i in 1..p_slot_count loop
    v_code := v_prefix || '-' || lpad(i::text, 2, '0');
    insert into public.slots (id, lot_id, code, slot_order, status)
    values (v_lot_id || '::' || v_code, v_lot_id, v_code, i, 'available');
  end loop;

  update public.app_meta
  set active_lot_id = v_lot_id
  where key = 'singleton';

  return v_lot_id;
end;
$$;

-- 11. Grant execute to browser clients
grant execute on function public.reset_demo() to anon, authenticated;
grant execute on function public.book_slot(text, text, text, integer, text, text) to anon, authenticated;
grant execute on function public.checkin_slot(text, text, text, boolean, text) to anon, authenticated;
grant execute on function public.cancel_booking(text, text, text, boolean) to anon, authenticated;
grant execute on function public.checkout_slot(text, text, text, boolean, text) to anon, authenticated;
grant execute on function public.set_slot_maintenance(text, text, text) to anon, authenticated;
grant execute on function public.create_lot(text, integer, integer) to anon, authenticated;

-- 12. Seed initial data if empty
do $$
begin
  if not exists (select 1 from public.lots) then
    perform public.reset_demo();
  end if;
end $$;

