create table private.cv_summary_requests (
  student_id uuid primary key references public.profiles(id) on delete cascade,
  last_requested_at timestamptz not null,
  request_day date not null,
  daily_count integer not null
);

-- Reserve a request before contacting Gemini so concurrent calls share the same limits.
create function public.reserve_cv_summary_request(p_student uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  requested_at timestamptz := clock_timestamp();
  utc_day date := (requested_at at time zone 'UTC')::date;
begin
  if not exists (
    select 1 from public.profiles
    where id = p_student and role = 'student' and status = 'active'
  ) then
    return 'forbidden';
  end if;

  insert into private.cv_summary_requests as requests (student_id, last_requested_at, request_day, daily_count)
  values (p_student, requested_at, utc_day, 1)
  on conflict (student_id) do update
    set last_requested_at = excluded.last_requested_at,
        request_day = excluded.request_day,
        daily_count = case when requests.request_day = excluded.request_day then requests.daily_count + 1 else 1 end
    where requests.last_requested_at <= excluded.last_requested_at - interval '30 seconds'
      and (requests.request_day <> excluded.request_day or requests.daily_count < 20);

  if found then
    return 'allowed';
  end if;
  return 'rate_limited';
end;
$$;

revoke execute on function public.reserve_cv_summary_request(uuid) from public, anon, authenticated;
grant execute on function public.reserve_cv_summary_request(uuid) to service_role;
