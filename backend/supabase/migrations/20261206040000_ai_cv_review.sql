-- =============================================================================
-- AI CV review: Gemini scores a CV against one job (AI_CV_REVIEW_PLAN.md).
--   * Students preview the score of their own CV on the job page (cached per
--     CV × job content fingerprint). Recruiters never see those previews.
--   * Each application gets one review of the CV that was actually submitted;
--     recruiters read it through application_reviews(), without the
--     improvements written for the student.
--   * Rows are written only by the cv-review Edge Function (service_role).
-- =============================================================================

create table public.cv_job_reviews (
  id               uuid primary key default gen_random_uuid(),
  job_id           uuid not null references public.jobs (id) on delete cascade,
  student_id       uuid not null references public.profiles (id) on delete cascade,
  cv_id            uuid references public.cvs (id) on delete set null,
  application_id   uuid unique references public.applications (id) on delete cascade,
  cv_kind          text not null check (cv_kind in ('builder', 'pdf')),
  cv_fingerprint   text not null check (cv_fingerprint ~ '^[0-9a-f]{64}$'),   -- sha256 of the normalized CV or the PDF bytes
  job_fingerprint  text not null check (job_fingerprint ~ '^[0-9a-f]{64}$'),  -- sha256 of the job fields used for scoring
  prompt_version   smallint not null check (prompt_version > 0),
  model            text not null check (char_length(model) between 1 and 100),
  score            smallint not null check (score between 0 and 100),         -- "% phù hợp"
  skill_score      smallint check (skill_score between 0 and 100),
  fit_score        smallint not null check (fit_score between 0 and 100),
  result           jsonb not null check (jsonb_typeof(result) = 'object'),
  created_at       timestamptz not null default now(),
  check (application_id is not null or cv_id is not null)
);

-- Preview cache: one row per (CV, job); a new review replaces the previous one.
create unique index cv_job_reviews_preview_key on public.cv_job_reviews (cv_id, job_id)
  where application_id is null;
create index cv_job_reviews_job_idx on public.cv_job_reviews (job_id) where application_id is not null;
create index cv_job_reviews_student_idx on public.cv_job_reviews (student_id);

alter table public.cv_job_reviews enable row level security;
revoke all on public.cv_job_reviews from anon, authenticated;
grant select on public.cv_job_reviews to authenticated;
grant all on public.cv_job_reviews to service_role;

-- Students read their own previews and the reviews of their applications.
-- Recruiters have no table policy: they use application_reviews(), which drops the student-only fields.
create policy "Students read own CV reviews" on public.cv_job_reviews for select to authenticated
  using (student_id = (select auth.uid()) or private.is_admin());

-- -----------------------------------------------------------------------------
-- Writes (service_role only, called by the cv-review Edge Function)
-- -----------------------------------------------------------------------------

/** Store a review. A preview replaces the cached one for its (CV, job); an application review is
    kept unless p_replace (recruiter rescore). Returns the stored row. */
create function public.store_cv_review(p_review jsonb, p_replace boolean default false)
returns public.cv_job_reviews language plpgsql security definer set search_path = '' as $$
declare
  v_row public.cv_job_reviews;
  v_application uuid := nullif(p_review ->> 'application_id', '')::uuid;
begin
  if v_application is not null then
    perform private.assert(exists (
      select 1 from public.applications a
      where a.id = v_application and a.job_id = (p_review ->> 'job_id')::uuid and a.student_id = (p_review ->> 'student_id')::uuid
    ), 'Đơn ứng tuyển không khớp với đánh giá');
  else
    perform private.assert(exists (
      select 1 from public.cvs c where c.id = (p_review ->> 'cv_id')::uuid and c.student_id = (p_review ->> 'student_id')::uuid
    ), 'CV không khớp với đánh giá');
  end if;

  select * into v_row from jsonb_populate_record(null::public.cv_job_reviews, p_review);
  v_row.id := gen_random_uuid();
  v_row.created_at := now();

  if v_application is null then
    insert into public.cv_job_reviews values (v_row.*)
    on conflict (cv_id, job_id) where application_id is null do update
      set cv_kind = excluded.cv_kind, cv_fingerprint = excluded.cv_fingerprint, job_fingerprint = excluded.job_fingerprint,
          prompt_version = excluded.prompt_version, model = excluded.model, score = excluded.score,
          skill_score = excluded.skill_score, fit_score = excluded.fit_score, result = excluded.result,
          created_at = excluded.created_at
    returning * into v_row;
  elsif p_replace then
    insert into public.cv_job_reviews values (v_row.*)
    on conflict (application_id) do update
      set cv_id = excluded.cv_id, cv_kind = excluded.cv_kind, cv_fingerprint = excluded.cv_fingerprint,
          job_fingerprint = excluded.job_fingerprint, prompt_version = excluded.prompt_version, model = excluded.model,
          score = excluded.score, skill_score = excluded.skill_score, fit_score = excluded.fit_score,
          result = excluded.result, created_at = excluded.created_at
    returning * into v_row;
  else
    insert into public.cv_job_reviews values (v_row.*)
    on conflict (application_id) do nothing
    returning * into v_row;
    if v_row.id is null then
      select * into v_row from public.cv_job_reviews where application_id = v_application;
    end if;
  end if;
  return v_row;
end;
$$;

revoke execute on function public.store_cv_review(jsonb, boolean) from public, anon, authenticated;
grant execute on function public.store_cv_review(jsonb, boolean) to service_role;

-- -----------------------------------------------------------------------------
-- Recruiter read path
-- -----------------------------------------------------------------------------

/** AI reviews of the applications to one job, for its company (or admin). Student-only advice is removed. */
create function public.application_reviews(p_job uuid)
returns table (application_id uuid, score smallint, skill_score smallint, fit_score smallint,
               cv_kind text, result jsonb, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.assert(private.is_company_member(private.job_company_id(p_job)) or private.is_admin(),
    'Bạn không có quyền xem ứng viên của tin này', '42501');
  return query
    select r.application_id, r.score, r.skill_score, r.fit_score, r.cv_kind, r.result - 'improvements', r.created_at
    from public.cv_job_reviews r
    join public.applications a on a.id = r.application_id
    where a.job_id = p_job;
end;
$$;

revoke execute on function public.application_reviews(uuid) from public, anon;
grant execute on function public.application_reviews(uuid) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Quotas: per-feature limits for the per-user counter, plus a per-company daily cap
-- for reviews made automatically when an application arrives.
-- -----------------------------------------------------------------------------

alter table private.ai_writing_requests drop constraint if exists ai_writing_requests_feature_check;
alter table private.ai_writing_requests add constraint ai_writing_requests_feature_check
  check (feature in ('cv-summary', 'job-description', 'cv-review', 'cv-review-employer'));

create or replace function public.reserve_ai_writing_request(p_user uuid, p_feature text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  requested_at  timestamptz := clock_timestamp();
  utc_day       date := (requested_at at time zone 'UTC')::date;
  required_role public.user_role;
  cooldown      interval;
  daily_limit   integer;
begin
  select l.role, l.cooldown, l.daily_limit into required_role, cooldown, daily_limit
  from (values
    ('cv-summary',         'student'::public.user_role,  interval '30 seconds', 20),
    ('job-description',    'employer'::public.user_role, interval '30 seconds', 20),
    ('cv-review',          'student'::public.user_role,  interval '10 seconds', 30),
    ('cv-review-employer', 'employer'::public.user_role, interval '5 seconds',  100)
  ) as l(feature, role, cooldown, daily_limit)
  where l.feature = p_feature;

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
    where requests.last_requested_at <= excluded.last_requested_at - cooldown
      and (requests.request_day <> excluded.request_day or requests.daily_count < daily_limit);

  if found then
    return 'allowed';
  end if;
  return 'rate_limited';
end;
$$;

revoke execute on function public.reserve_ai_writing_request(uuid, text) from public, anon, authenticated;
grant execute on function public.reserve_ai_writing_request(uuid, text) to service_role;

create table private.ai_company_usage (
  company_id  uuid not null references public.companies (id) on delete cascade,
  usage_day   date not null,
  daily_count integer not null,
  primary key (company_id, usage_day)
);

/** Reserve one automatic review for a company today (UTC). 'allowed' or 'rate_limited'. */
create function public.reserve_company_review(p_company uuid, p_daily_limit integer default 300)
returns text language plpgsql security definer set search_path = '' as $$
declare
  utc_day date := (clock_timestamp() at time zone 'UTC')::date;
begin
  insert into private.ai_company_usage as usage (company_id, usage_day, daily_count)
  values (p_company, utc_day, 1)
  on conflict (company_id, usage_day) do update
    set daily_count = usage.daily_count + 1
    where usage.daily_count < p_daily_limit;
  if found then
    return 'allowed';
  end if;
  return 'rate_limited';
end;
$$;

revoke execute on function public.reserve_company_review(uuid, integer) from public, anon, authenticated;
grant execute on function public.reserve_company_review(uuid, integer) to service_role;

-- -----------------------------------------------------------------------------
-- Triggers
-- -----------------------------------------------------------------------------

-- A new application asks cv-review to score the submitted CV (no-op until Vault + pg_net are set up;
-- the frontend also asks right after applying, and the function is idempotent).
create function private.applications_cv_review_hook()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.call_edge_function('cv-review', jsonb_build_object('mode', 'application', 'application_id', new.id));
  return new;
exception when others then
  raise warning 'cv review hook skipped: %', sqlerrm;
  return new;
end;
$$;

create trigger applications_cv_review_hook after insert on public.applications
  for each row execute function private.applications_cv_review_hook();

-- Deleting a CV drops its private previews; reviews attached to applications stay for the recruiter.
create function private.cvs_delete_reviews()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.cv_job_reviews where cv_id = old.id and application_id is null;
  return old;
end;
$$;

create trigger cvs_delete_reviews before delete on public.cvs
  for each row execute function private.cvs_delete_reviews();
