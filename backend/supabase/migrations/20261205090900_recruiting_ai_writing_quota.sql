alter table private.cv_summary_requests rename to ai_writing_requests;
alter table private.ai_writing_requests rename column student_id to user_id;
alter table private.ai_writing_requests
  add column feature text not null default 'cv-summary' check (feature in ('cv-summary', 'job-description')),
  drop constraint cv_summary_requests_pkey,
  add primary key (user_id, feature);
alter table private.ai_writing_requests alter column feature drop default;

-- Reserve before calling Gemini. Concurrent calls share each user's quota for that feature.
create function public.reserve_ai_writing_request(p_user uuid, p_feature text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  requested_at timestamptz := clock_timestamp();
  utc_day date := (requested_at at time zone 'UTC')::date;
  required_role public.user_role := case p_feature
    when 'cv-summary' then 'student'::public.user_role
    when 'job-description' then 'employer'::public.user_role
  end;
begin
  if required_role is null or not exists (
    select 1 from public.profiles
    where id = p_user and role = required_role and status = 'active'
  ) then
    return 'forbidden';
  end if;

  insert into private.ai_writing_requests as requests (user_id, feature, last_requested_at, request_day, daily_count)
  values (p_user, p_feature, requested_at, utc_day, 1)
  on conflict (user_id, feature) do update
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

revoke execute on function public.reserve_ai_writing_request(uuid, text) from public, anon, authenticated;
grant execute on function public.reserve_ai_writing_request(uuid, text) to service_role;

-- Keep the RPC used by the currently deployed CV function available during rollout.
create or replace function public.reserve_cv_summary_request(p_student uuid)
returns text language sql security definer set search_path = '' as $$
  select public.reserve_ai_writing_request(p_student, 'cv-summary')
$$;
