-- ============================================================
-- ParkMaster Presentation & Production Supabase Setup
-- Run this entire script once in Supabase -> SQL Editor -> Run
-- Safe to run on an existing ParkMaster database or a fresh one.
-- ============================================================

-- 1. Tables
create table if not exists public.app_meta (
  key text primary key,
  revenue integer not null default 1850,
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
  driver_name text,
  driver_phone text,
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
  driver_name text,
  driver_phone text,
  slot_code text not null,
  amount integer not null,
  tx_time text not null,
  created_at timestamptz not null default now()
);

-- Ensure columns exist if upgrading from an older schema
alter table public.slots add column if not exists driver_name text;
alter table public.slots add column if not exists driver_phone text;
alter table public.transactions add column if not exists driver_name text;
alter table public.transactions add column if not exists driver_phone text;

-- 2. Enable Row Level Security (reads via server proxy; writes via atomic RPCs)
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

drop function if exists public.book_slot(text, text, text, integer, text, text);

-- 3. Seed / Reset Realistic Sample Data RPC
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
  values ('singleton', 1850, 'lot-1');

  -- Lot 1: Central Tech Park Lot (15 slots, ₹50/hr)
  insert into public.lots (id, name, rate, created_at)
  values ('lot-1', 'Central Tech Park Lot', 50, now() - interval '2 minutes');

  for i in 1..15 loop
    v_code := 'A-' || lpad(i::text, 2, '0');
    if i = 2 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, driver_name, driver_phone, hours, check_in, pass_id)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'occupied', 'KA-03-HB-7741', 'Aarav Sharma', '9845011223', 2, '07:30 PM', '#PM-4821');
    elsif i = 5 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, driver_name, driver_phone, hours, check_in, pass_id)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'reserved', 'KA-51-MN-3310', 'Priya Nair', '9900123456', 3, '09:15 PM', '#PM-7315');
    elsif i = 8 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, driver_name, driver_phone, hours, check_in, pass_id)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'occupied', 'KA-01-MG-2048', 'Karthik Rao', '9741238901', 4, '06:45 PM', '#PM-3190');
    elsif i = 12 then
      insert into public.slots (id, lot_id, code, slot_order, status)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'maintenance');
    else
      insert into public.slots (id, lot_id, code, slot_order, status)
      values ('lot-1::' || v_code, 'lot-1', v_code, i, 'available');
    end if;
  end loop;

  -- Lot 2: Campus Main Gate Plaza (12 slots, ₹30/hr)
  insert into public.lots (id, name, rate, created_at)
  values ('lot-2', 'Campus Main Gate Plaza', 30, now() - interval '1 minute');

  for i in 1..12 loop
    v_code := 'B-' || lpad(i::text, 2, '0');
    if i = 1 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, driver_name, driver_phone, hours, check_in, pass_id)
      values ('lot-2::' || v_code, 'lot-2', v_code, i, 'occupied', 'KA-05-DK-8890', 'Sneha Patel', '9886543210', 3, '08:00 PM', '#PM-6402');
    elsif i = 4 then
      insert into public.slots (id, lot_id, code, slot_order, status, vehicle, driver_name, driver_phone, hours, check_in, pass_id)
      values ('lot-2::' || v_code, 'lot-2', v_code, i, 'reserved', 'KA-04-TR-5519', 'Vikram Verma', '9611223344', 2, '09:30 PM', '#PM-8294');
    else
      insert into public.slots (id, lot_id, code, slot_order, status)
      values ('lot-2::' || v_code, 'lot-2', v_code, i, 'available');
    end if;
  end loop;

  insert into public.transactions (id, lot_id, vehicle, driver_name, driver_phone, slot_code, amount, tx_time, created_at)
  values
    ('TX-104', 'lot-1', 'KA-01-EQ-9012', 'Rohan Mehta', '9845123456', 'A-07', 200, '05:45 PM', now() - interval '10 minutes'),
    ('TX-103', 'lot-2', 'KA-02-AB-1190', 'Divya Menon', '9980112233', 'B-03', 120, '04:20 PM', now() - interval '25 minutes'),
    ('TX-102', 'lot-1', 'KA-05-MJ-4821', 'Ananya Iyer', '9739001122', 'A-03', 150, '02:15 PM', now() - interval '45 minutes'),
    ('TX-101', 'lot-1', 'KA-03-ZN-4410', 'Siddharth K', '9880998877', 'A-09', 100, '11:30 AM', now() - interval '90 minutes');
end;
$$;

-- 4. Seed realistic demo data right now
select public.reset_demo();

-- 5. Atomic Book Slot RPC
create or replace function public.book_slot(
  p_lot_id text,
  p_slot_code text,
  p_vehicle text,
  p_hours integer,
  p_status text default 'reserved',
  p_time_label text default null,
  p_driver_name text default null,
  p_driver_phone text default null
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
  v_clean_name text;
  v_clean_phone text;
  v_target_status text;
  v_time text;
begin
  v_clean_vehicle := upper(trim(coalesce(p_vehicle, '')));
  if v_clean_vehicle = '' then
    raise exception 'Vehicle registration number is required.';
  end if;

  v_clean_name := nullif(left(trim(coalesce(p_driver_name, '')), 60), '');
  v_clean_phone := nullif(left(trim(coalesce(p_driver_phone, '')), 20), '');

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
      driver_name = v_clean_name,
      driver_phone = v_clean_phone,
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
    'driverName', v_slot.driver_name,
    'driverPhone', v_slot.driver_phone,
    'hours', v_slot.hours,
    'amount', v_slot.hours * v_lot.rate,
    'status', v_slot.status,
    'time', v_time
  );
end;
$$;

-- 6. Find Active Booking by Pass ID or Vehicle Number (Driver Lookup)
create or replace function public.find_booking(
  p_query text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_q text;
  v_q_pass text;
  v_row record;
begin
  v_q := upper(trim(coalesce(p_query, '')));
  if v_q = '' then
    raise exception 'Enter your Pass ID or Vehicle Number.';
  end if;

  v_q_pass := case when left(v_q, 1) = '#' then v_q else '#' || v_q end;

  select s.*, l.name as lot_name, l.rate as lot_rate
  into v_row
  from public.slots s
  join public.lots l on l.id = s.lot_id
  where s.status in ('reserved', 'occupied')
    and (upper(coalesce(s.pass_id, '')) = v_q or upper(coalesce(s.pass_id, '')) = v_q_pass or upper(coalesce(s.vehicle, '')) = v_q)
  order by s.updated_at desc
  limit 1;

  if not found then
    raise exception 'No active reservation or parking session found for "%".', v_q;
  end if;

  return jsonb_build_object(
    'passId', v_row.pass_id,
    'lotId', v_row.lot_id,
    'lotName', v_row.lot_name,
    'slotCode', v_row.code,
    'vehicle', v_row.vehicle,
    'driverName', v_row.driver_name,
    'driverPhone', v_row.driver_phone,
    'hours', v_row.hours,
    'amount', greatest(coalesce(v_row.hours, 1), 1) * v_row.lot_rate,
    'status', v_row.status,
    'time', v_row.check_in
  );
end;
$$;

-- 7. Check-In RPC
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

-- 8. Cancel Booking RPC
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
      driver_name = null,
      driver_phone = null,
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

-- 9. Check-Out & Collect Payment RPC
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

  insert into public.transactions (id, lot_id, vehicle, driver_name, driver_phone, slot_code, amount, tx_time)
  values (
    'TX-' || floor(1000 + random() * 9000)::int::text || '-' || floor(random() * 100)::int::text,
    v_lot.id,
    coalesce(v_slot.vehicle, 'WALK-IN'),
    v_slot.driver_name,
    v_slot.driver_phone,
    v_slot.code,
    v_amount,
    v_time
  );

  update public.slots
  set status = 'available',
      vehicle = null,
      driver_name = null,
      driver_phone = null,
      hours = 0,
      check_in = null,
      pass_id = null,
      updated_at = now()
  where id = v_slot.id;

  return v_amount;
end;
$$;

-- 10. Maintenance Toggle RPC (Owner)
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

-- 11. Create, Update & Delete Lot RPCs (Owner)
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

create or replace function public.update_lot(
  p_lot_id text,
  p_name text,
  p_rate integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  if trim(coalesce(p_name, '')) = '' then
    raise exception 'Lot name is required.';
  end if;
  if p_rate is null or p_rate < 10 or p_rate > 1000 then
    raise exception 'Hourly rate must be between 10 and 1000.';
  end if;

  update public.lots
  set name = left(trim(p_name), 60),
      rate = p_rate
  where id = p_lot_id;

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    raise exception 'Parking lot not found.';
  end if;
end;
$$;

create or replace function public.delete_lot(
  p_lot_id text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lot_count integer;
  v_busy_count integer;
  v_next_lot text;
begin
  select count(*) into v_lot_count from public.lots;
  if v_lot_count <= 1 then
    raise exception 'Cannot delete the only remaining parking lot.';
  end if;

  select count(*) into v_busy_count
  from public.slots
  where lot_id = p_lot_id and status in ('reserved', 'occupied');

  if v_busy_count > 0 then
    raise exception 'Cannot delete lot while % slot(s) are reserved or occupied.', v_busy_count;
  end if;

  delete from public.lots where id = p_lot_id;

  select id into v_next_lot from public.lots order by created_at asc limit 1;
  update public.app_meta set active_lot_id = v_next_lot where key = 'singleton';
  return v_next_lot;
end;
$$;

-- 12. Grant execute to server proxy
grant execute on function public.reset_demo() to anon, authenticated;
grant execute on function public.book_slot(text, text, text, integer, text, text, text, text) to anon, authenticated;
grant execute on function public.find_booking(text) to anon, authenticated;
grant execute on function public.checkin_slot(text, text, text, boolean, text) to anon, authenticated;
grant execute on function public.cancel_booking(text, text, text, boolean) to anon, authenticated;
grant execute on function public.checkout_slot(text, text, text, boolean, text) to anon, authenticated;
grant execute on function public.set_slot_maintenance(text, text, text) to anon, authenticated;
grant execute on function public.create_lot(text, integer, integer) to anon, authenticated;
grant execute on function public.update_lot(text, text, integer) to anon, authenticated;
grant execute on function public.delete_lot(text) to anon, authenticated;
