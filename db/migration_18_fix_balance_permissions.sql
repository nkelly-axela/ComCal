-- =============================================================
-- migration_18_fix_balance_permissions.sql
-- Leave Management — approvals and cancellations update balances
-- =============================================================
-- Two bugs meant days used didn't always match approved leave:
--
-- 1. Approvals by a manager never deducted anything.
--    deduct_leave_allowance() runs as whoever approves, and only
--    admins may update leave_allowances (RLS). Postgres silently
--    skips rows RLS hides, so the approval succeeded but the
--    balance didn't change. Same for restore_leave_allowance().
--
-- 2. Cancelling approved leave wasn't credited back.
--    An employee asking to cancel moves the request from
--    'approved' to 'cancellation_pending'. That fired the restore
--    as the employee (silently blocked, see 1); when the manager
--    then approved the cancellation (-> 'cancelled') nothing fired.
--    Rejecting the cancellation (-> 'approved') deducted again.
--
-- Fixes:
--   - The deduct / restore triggers run with the function owner's
--     rights (security definer), so they work whoever approves.
--   - 'cancellation_pending' counts as still approved: days stay
--     used until the cancellation is approved, and rejecting it
--     neither deducts again nor re-checks the balance.
--   - Changing allowances (extras, base, leave type sync) is
--     admin-only, matching the leave_allowances policy, and refuses
--     with a clear error instead of silently doing nothing.
--   - recompute_used_days() puts existing balances right. Run it
--     as a dry run first (see the end of this file).
--
-- Supersedes the deduct / restore / prevent_overuse definitions in
-- reference_leave_rollover_logic.sql.
--
-- Safe to run more than once.
-- =============================================================


-- -------------------------------------------------------------
-- 1. Admin check
-- -------------------------------------------------------------
-- auth.uid() is null in the Supabase SQL editor, which is allowed.
-- -------------------------------------------------------------
create or replace function public.require_leave_admin()
returns void as $$
begin
  if auth.uid() is not null and not exists (
    select 1 from public.users where id = auth.uid() and role = 'admin'
  ) then
    raise exception 'Only admins can change leave allowances.';
  end if;
end;
$$ language plpgsql stable;


-- -------------------------------------------------------------
-- 2. Deduct on approval
-- -------------------------------------------------------------
-- Unchanged apart from: security definer, and coming back from
-- cancellation_pending doesn't deduct (the days were never given
-- back).
-- -------------------------------------------------------------
create or replace function public.deduct_leave_allowance()
returns trigger
security definer
set search_path = public
as $$
declare
  v_year               int;
  v_to_deduct          numeric;
  v_rollover_id        uuid;
  v_rollover_remaining numeric;
  v_rollover_take      numeric := 0;
  v_standard_id        uuid;
begin
  if new.status = 'approved'
     and old.status is distinct from 'approved'
     and old.status is distinct from 'cancellation_pending' then

    v_year      := public.get_holiday_year_label(new.start_date);
    v_to_deduct := new.days_requested;

    -- Unexpired rollover first, judged against the leave's start date.
    select id, greatest(0, total_days - used_days)
    into v_rollover_id, v_rollover_remaining
    from public.leave_allowances
    where user_id       = new.user_id
      and leave_type_id = new.leave_type_id
      and year          = v_year
      and notes like 'Rollover from%'
      and (expiry_date is null or new.start_date <= expiry_date)
    order by expiry_date asc nulls last
    limit 1;

    if v_rollover_id is not null and v_rollover_remaining > 0 then
      v_rollover_take := least(v_to_deduct, v_rollover_remaining);

      update public.leave_allowances
      set used_days = used_days + v_rollover_take
      where id = v_rollover_id;

      v_to_deduct := v_to_deduct - v_rollover_take;
    end if;

    -- The rest from the standard allowance.
    if v_to_deduct > 0 then
      select id into v_standard_id
      from public.leave_allowances
      where user_id       = new.user_id
        and leave_type_id = new.leave_type_id
        and year          = v_year
        and (notes is null or notes not like 'Rollover from%')
      order by id
      limit 1;

      if v_standard_id is not null then
        update public.leave_allowances
        set used_days = used_days + v_to_deduct
        where id = v_standard_id;
      end if;
    end if;

    -- Record the split so restore_leave_allowance can reverse it.
    update public.leave_requests
    set rollover_days_used = v_rollover_take
    where id = new.id;

  end if;
  return new;
end;
$$ language plpgsql;


-- -------------------------------------------------------------
-- 3. Restore when approved leave is cancelled or rejected
-- -------------------------------------------------------------
-- Fires when a request leaves approved / cancellation_pending for
-- anything else. approved -> cancellation_pending does nothing.
-- -------------------------------------------------------------
create or replace function public.restore_leave_allowance()
returns trigger
security definer
set search_path = public
as $$
declare
  v_year         int;
  v_rollover_amt numeric;
  v_standard_amt numeric;
  v_rollover_id  uuid;
  v_standard_id  uuid;
begin
  if old.status in ('approved', 'cancellation_pending')
     and new.status not in ('approved', 'cancellation_pending') then

    v_year         := public.get_holiday_year_label(old.start_date);
    v_rollover_amt := coalesce(old.rollover_days_used, 0);
    v_standard_amt := old.days_requested - v_rollover_amt;

    if v_rollover_amt > 0 then
      select id into v_rollover_id
      from public.leave_allowances
      where user_id       = old.user_id
        and leave_type_id = old.leave_type_id
        and year          = v_year
        and notes like 'Rollover from%'
      order by id
      limit 1;

      if v_rollover_id is not null then
        update public.leave_allowances
        set used_days = greatest(0, used_days - v_rollover_amt)
        where id = v_rollover_id;
      end if;
    end if;

    if v_standard_amt > 0 then
      select id into v_standard_id
      from public.leave_allowances
      where user_id       = old.user_id
        and leave_type_id = old.leave_type_id
        and year          = v_year
        and (notes is null or notes not like 'Rollover from%')
      order by id
      limit 1;

      if v_standard_id is not null then
        update public.leave_allowances
        set used_days = greatest(0, used_days - v_standard_amt)
        where id = v_standard_id;
      end if;
    end if;

  end if;
  return new;
end;
$$ language plpgsql;


-- -------------------------------------------------------------
-- 4. Balance check on approval
-- -------------------------------------------------------------
-- Skipped when a cancellation is rejected: those days are still
-- counted as used, so checking again would wrongly refuse.
-- -------------------------------------------------------------
create or replace function public.prevent_overuse()
returns trigger
security definer
set search_path = public
as $$
declare
  v_remaining numeric;
  v_any_row   boolean;
  v_year      int;
begin
  if old.status = 'cancellation_pending' then
    return new;
  end if;

  v_year := public.get_holiday_year_label(new.start_date);

  select
    exists(
      select 1 from public.leave_allowances
      where user_id = new.user_id and leave_type_id = new.leave_type_id and year = v_year
    ),
    coalesce(sum(total_days - used_days), 0)
  into v_any_row, v_remaining
  from public.leave_allowances
  where user_id       = new.user_id
    and leave_type_id = new.leave_type_id
    and year          = v_year
    and (
      notes is null
      or notes not like 'Rollover from%'
      or expiry_date is null
      or new.start_date <= expiry_date
    );

  if not v_any_row then
    raise exception
      'No leave allowance found for this user, leave type, and holiday year %. '
      'Please ask an admin to set up the allowance before approving.', v_year;
  end if;

  if v_remaining < new.days_requested then
    raise exception
      'Insufficient leave allowance. Requested: % day(s), Remaining: % day(s).',
      new.days_requested, v_remaining;
  end if;

  return new;
end;
$$ language plpgsql;


-- -------------------------------------------------------------
-- 5. Extras: recalculation always runs; changes are admin-only
-- -------------------------------------------------------------
create or replace function public.recalc_allowances(p_user_id uuid, p_leave_type_id uuid)
returns void
security definer
set search_path = public
as $$
  update public.leave_allowances la
  set base_days = la.base_days
  where la.user_id = p_user_id
    and la.leave_type_id = p_leave_type_id
    and coalesce(la.notes, '') not like 'Rollover from%'
$$ language sql;


drop policy if exists "Admins manage allowance extras" on public.leave_allowance_extras;
create policy "Admins manage allowance extras"
  on public.leave_allowance_extras for all
  using (exists (select 1 from public.users where id = auth.uid() and role = 'admin'));

drop policy if exists "Managers read allowance extras" on public.leave_allowance_extras;
create policy "Managers read allowance extras"
  on public.leave_allowance_extras for select
  using (exists (select 1 from public.users where id = auth.uid() and role in ('admin', 'manager')));


-- -------------------------------------------------------------
-- 6. Allowance actions refuse non-admins (from migration_17)
-- -------------------------------------------------------------
create or replace function public.add_allowance_extra(
  p_user_id       uuid,
  p_leave_type_id uuid,
  p_days          numeric,
  p_reason        text,
  p_from_year     integer,
  p_recurring     boolean,
  p_performed_by  uuid
)
returns uuid as $$
declare
  v_id uuid;
begin
  perform public.require_leave_admin();
  insert into public.leave_allowance_extras
    (user_id, leave_type_id, days, reason, from_year, to_year, created_by)
  values
    (p_user_id, p_leave_type_id, p_days, trim(p_reason), p_from_year,
     case when p_recurring then null else p_from_year end, p_performed_by)
  returning id into v_id;

  insert into public.leave_audit_log
    (user_id, leave_type_id, year, action, days_affected, new_total_days, performed_by, note)
  values
    (p_user_id, p_leave_type_id, p_from_year, 'adjusted', p_days,
     public.standard_allowance_total(p_user_id, p_leave_type_id, p_from_year), p_performed_by,
     case when p_days > 0 then '+' else '' end || p_days || ' extra days ('
       || case when p_recurring then 'every year from ' || p_from_year else p_from_year || ' only' end
       || '): ' || trim(p_reason));

  return v_id;
end;
$$ language plpgsql;

create or replace function public.remove_allowance_extra(
  p_extra_id     uuid,
  p_from_year    integer,
  p_performed_by uuid
)
returns void as $$
declare
  e public.leave_allowance_extras;
begin
  perform public.require_leave_admin();
  select * into e from public.leave_allowance_extras where id = p_extra_id;
  if not found then
    raise exception 'That extra no longer exists.';
  end if;

  if e.from_year >= p_from_year then
    delete from public.leave_allowance_extras where id = p_extra_id;
  else
    update public.leave_allowance_extras
    set to_year = p_from_year - 1
    where id = p_extra_id;
  end if;

  insert into public.leave_audit_log
    (user_id, leave_type_id, year, action, days_affected, new_total_days, performed_by, note)
  values
    (e.user_id, e.leave_type_id, p_from_year, 'adjusted', -e.days,
     public.standard_allowance_total(e.user_id, e.leave_type_id, p_from_year), p_performed_by,
     'Removed extra days from ' || p_from_year || ' onwards: ' || e.reason);
end;
$$ language plpgsql;

create or replace function public.set_allowance_base(
  p_user_id       uuid,
  p_leave_type_id uuid,
  p_year          integer,
  p_base_days     numeric,
  p_performed_by  uuid,
  p_note          text
)
returns void as $$
declare
  v_old numeric;
begin
  perform public.require_leave_admin();
  select la.base_days into v_old
  from public.leave_allowances la
  where la.user_id = p_user_id and la.leave_type_id = p_leave_type_id and la.year = p_year
    and coalesce(la.notes, '') not like 'Rollover from%';
  if not found then
    raise exception 'No allowance for that person, leave type and year.';
  end if;

  update public.leave_allowances la
  set base_days = p_base_days
  where la.user_id = p_user_id and la.leave_type_id = p_leave_type_id and la.year = p_year
    and coalesce(la.notes, '') not like 'Rollover from%';

  insert into public.leave_audit_log
    (user_id, leave_type_id, year, action, days_affected, new_total_days, performed_by, note)
  values
    (p_user_id, p_leave_type_id, p_year, 'adjusted', p_base_days - v_old,
     public.standard_allowance_total(p_user_id, p_leave_type_id, p_year), p_performed_by,
     'Base changed from ' || v_old || ' to ' || p_base_days || ' days'
       || coalesce(': ' || nullif(trim(p_note), ''), ''));
end;
$$ language plpgsql;

create or replace function public.sync_leave_type_allowances(
  p_leave_type_id uuid,
  p_from_year     integer,
  p_old_days      numeric,
  p_performed_by  uuid,
  p_apply         boolean default false
)
returns table (
  user_id    uuid,
  full_name  text,
  year       integer,
  base_days  numeric,
  total_days numeric,
  used_days  numeric,
  status     text
) as $$
declare
  v_new_days numeric;
  v_type     text;
  r          record;
begin
  select lt.max_days_per_year, lt.name into v_new_days, v_type
  from public.leave_types lt
  where lt.id = p_leave_type_id;

  if p_apply then
    perform public.require_leave_admin();
  end if;

  if v_new_days is null then
    raise exception 'This leave type has no days / year set.';
  end if;

  for r in
    select la.id, la.user_id, u.full_name, la.year, la.base_days, la.total_days, la.used_days
    from public.leave_allowances la
    join public.users u on u.id = la.user_id
    where la.leave_type_id = p_leave_type_id
      and la.year >= p_from_year
      and coalesce(la.notes, '') not like 'Rollover from%'
      and u.deleted_at is null
      and la.base_days is distinct from v_new_days
    order by la.year, u.full_name
  loop
    user_id    := r.user_id;
    full_name  := r.full_name;
    year       := r.year;
    base_days  := r.base_days;
    total_days := r.total_days;
    used_days  := r.used_days;

    if r.base_days is distinct from p_old_days then
      status := 'custom';
    elsif r.total_days - r.base_days + v_new_days < r.used_days then
      status := 'overused';
    else
      status := 'update';
      if p_apply then
        update public.leave_allowances la set base_days = v_new_days where la.id = r.id;

        insert into public.leave_audit_log
          (user_id, leave_type_id, year, action, days_affected, new_total_days, performed_by, note)
        values
          (r.user_id, p_leave_type_id, r.year, 'adjusted', v_new_days - p_old_days,
           r.total_days - r.base_days + v_new_days, p_performed_by,
           v_type || ' changed from ' || p_old_days || ' to ' || v_new_days || ' days');
      end if;
    end if;

    return next;
  end loop;
end;
$$ language plpgsql;


-- -------------------------------------------------------------
-- 7. recompute_used_days()
-- -------------------------------------------------------------
-- Sets used_days from the requests themselves, for holiday year
-- p_year onwards:
--   rollover row  = sum of rollover_days_used
--   standard row  = sum of (days_requested - rollover_days_used)
-- over requests that are approved or cancellation_pending.
-- Returns only rows that differ. p_apply = false changes nothing.
-- Each change is written to the audit log.
--
-- Dry run, then apply:
--   select * from recompute_used_days(get_holiday_year_label(current_date), false);
--   select * from recompute_used_days(get_holiday_year_label(current_date), true);
-- -------------------------------------------------------------
create or replace function public.recompute_used_days(p_year integer, p_apply boolean default false)
returns table (
  full_name   text,
  leave_type  text,
  year        integer,
  bucket      text,
  used_now    numeric,
  used_should numeric
)
security definer
set search_path = public
as $$
declare
  r record;
begin
  perform public.require_leave_admin();

  for r in
    with req as (
      select q.user_id, q.leave_type_id,
             public.get_holiday_year_label(q.start_date) as yr,
             sum(coalesce(q.rollover_days_used, 0))                   as rollover_used,
             sum(q.days_requested - coalesce(q.rollover_days_used, 0)) as standard_used
      from public.leave_requests q
      where q.status in ('approved', 'cancellation_pending')
      group by 1, 2, 3
    ), alloc as (
      select la.id, la.user_id, la.leave_type_id, la.year, la.used_days,
             coalesce(la.notes, '') like 'Rollover from%' as is_rollover,
             row_number() over (
               partition by la.user_id, la.leave_type_id, la.year,
                            coalesce(la.notes, '') like 'Rollover from%'
               order by la.id) as rn
      from public.leave_allowances la
      where la.year >= p_year
    )
    select x.id, u.full_name, lt.name as leave_type, x.year, x.is_rollover, x.used_days,
           case when x.rn > 1 then 0
                when x.is_rollover then coalesce(q.rollover_used, 0)
                else coalesce(q.standard_used, 0) end as should
    from alloc x
    join public.users u        on u.id  = x.user_id
    join public.leave_types lt on lt.id = x.leave_type_id
    left join req q on q.user_id = x.user_id and q.leave_type_id = x.leave_type_id and q.yr = x.year
    order by u.full_name, lt.name, x.year, x.is_rollover
  loop
    continue when r.used_days = r.should;

    full_name   := r.full_name;
    leave_type  := r.leave_type;
    year        := r.year;
    bucket      := case when r.is_rollover then 'rollover' else 'standard' end;
    used_now    := r.used_days;
    used_should := r.should;

    if p_apply then
      update public.leave_allowances la set used_days = r.should where la.id = r.id;

      insert into public.leave_audit_log
        (user_id, leave_type_id, year, action, days_affected, new_total_days, performed_by, note)
      select la.user_id, la.leave_type_id, la.year, 'adjusted', r.should - r.used_days,
             la.total_days, auth.uid(),
             'Days used corrected from ' || r.used_days || ' to ' || r.should
               || ' to match approved requests (' || bucket || ')'
      from public.leave_allowances la where la.id = r.id;
    end if;

    return next;
  end loop;
end;
$$ language plpgsql;
