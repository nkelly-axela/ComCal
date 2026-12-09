-- =============================================================
-- migration_19_recompute_rollover_cap.sql
-- Leave Management — recompute_used_days respects the rollover cap
-- =============================================================
-- migration_18's recompute_used_days() split days between rollover
-- and standard using each request's rollover_days_used. Some of
-- those were recorded before rollover rows were capped
-- (migration_12/13), so it could put more on a rollover row than
-- the row holds (e.g. 6.5 used of 6).
--
-- Now: total used still comes from the approved requests, but the
-- rollover row takes at most its total and the rest counts against
-- the standard allowance.
--
-- Safe to run more than once. Changes no data by itself.
-- =============================================================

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
             public.get_holiday_year_label(q.start_date)  as yr,
             sum(q.days_requested)                         as total_used,
             sum(coalesce(q.rollover_days_used, 0))        as rollover_used
      from public.leave_requests q
      where q.status in ('approved', 'cancellation_pending')
      group by 1, 2, 3
    ), alloc as (
      select la.id, la.user_id, la.leave_type_id, la.year, la.used_days, la.total_days,
             coalesce(la.notes, '') like 'Rollover from%' as is_rollover,
             row_number() over (
               partition by la.user_id, la.leave_type_id, la.year,
                            coalesce(la.notes, '') like 'Rollover from%'
               order by la.id) as rn
      from public.leave_allowances la
      where la.year >= p_year
    ), split as (
      -- Rollover can't be used beyond its (capped) total; the rest
      -- counts against the standard allowance.
      select q.user_id, q.leave_type_id, q.yr, q.total_used,
             least(q.rollover_used, coalesce(ro.total_days, 0)) as rollover_should
      from req q
      left join alloc ro
        on ro.user_id = q.user_id and ro.leave_type_id = q.leave_type_id
       and ro.year = q.yr and ro.is_rollover and ro.rn = 1
    )
    select x.id, u.full_name, lt.name as leave_type, x.year, x.is_rollover, x.used_days,
           case when x.rn > 1 then 0
                when x.is_rollover then coalesce(s.rollover_should, 0)
                else coalesce(s.total_used - s.rollover_should, 0) end as should
    from alloc x
    join public.users u        on u.id  = x.user_id
    join public.leave_types lt on lt.id = x.leave_type_id
    left join split s on s.user_id = x.user_id and s.leave_type_id = x.leave_type_id and s.yr = x.year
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
