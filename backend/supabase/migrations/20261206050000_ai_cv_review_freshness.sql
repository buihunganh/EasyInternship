-- =============================================================================
-- AI CV review, follow-up (AI_CV_REVIEW_PLAN.md §12):
--   * jobs.content_updated_at changes only when the fields the review reads change (jobs.updated_at also moves
--     on every view count), so the job page can tell a fresh review from the table without calling cv-review.
--   * cv_job_reviews remembers the CV / job timestamps it was made from.
--   * claim_cv_review(): one Gemini call per application even when the trigger and the browser ask together.
-- =============================================================================

alter table public.jobs add column content_updated_at timestamptz not null default now();

create function private.jobs_touch_content()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.title           is distinct from old.title
  or new.description     is distinct from old.description
  or new.requirements    is distinct from old.requirements
  or new.duration_months is distinct from old.duration_months
  or new.schedule        is distinct from old.schedule
  or new.work_type       is distinct from old.work_type
  or new.city            is distinct from old.city then
    new.content_updated_at := now();
  end if;
  return new;
end;
$$;

create trigger jobs_touch_content before update on public.jobs
  for each row execute function private.jobs_touch_content();

-- Skills are part of the review input too
create function private.job_skills_touch_job()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    update public.jobs set content_updated_at = now() where id = coalesce(new.job_id, old.job_id);
  exception when others then
    -- never block a skills edit because another jobs trigger refused this bookkeeping update
    raise warning 'content_updated_at not bumped: %', sqlerrm;
  end;
  return null;
end;
$$;

create trigger job_skills_touch_job after insert or update or delete on public.job_skills
  for each row execute function private.job_skills_touch_job();

alter table public.cv_job_reviews
  add column cv_updated_at  timestamptz,   -- cvs.updated_at the preview was made (or last confirmed) from
  add column job_content_at timestamptz;   -- jobs.content_updated_at, idem

-- store_cv_review now also keeps the two timestamps
create or replace function public.store_cv_review(p_review jsonb, p_replace boolean default false)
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
          created_at = excluded.created_at, cv_updated_at = excluded.cv_updated_at, job_content_at = excluded.job_content_at
    returning * into v_row;
  elsif p_replace then
    insert into public.cv_job_reviews values (v_row.*)
    on conflict (application_id) do update
      set cv_id = excluded.cv_id, cv_kind = excluded.cv_kind, cv_fingerprint = excluded.cv_fingerprint,
          job_fingerprint = excluded.job_fingerprint, prompt_version = excluded.prompt_version, model = excluded.model,
          score = excluded.score, skill_score = excluded.skill_score, fit_score = excluded.fit_score,
          result = excluded.result, created_at = excluded.created_at,
          cv_updated_at = excluded.cv_updated_at, job_content_at = excluded.job_content_at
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

-- One in-flight Gemini review per application. A claim older than 3 minutes is considered abandoned.
create table private.cv_review_claims (
  application_id uuid primary key references public.applications (id) on delete cascade,
  claimed_at     timestamptz not null
);

/** true when the caller may review this application now; false while another call holds a fresh claim. */
create function public.claim_cv_review(p_application uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into private.cv_review_claims as c (application_id, claimed_at)
  values (p_application, clock_timestamp())
  on conflict (application_id) do update set claimed_at = excluded.claimed_at
    where c.claimed_at < excluded.claimed_at - interval '3 minutes';
  return found;
end;
$$;

create function public.release_cv_review(p_application uuid)
returns void language sql security definer set search_path = '' as $$
  delete from private.cv_review_claims where application_id = p_application
$$;

revoke execute on function public.claim_cv_review(uuid), public.release_cv_review(uuid) from public, anon, authenticated;
grant execute on function public.claim_cv_review(uuid), public.release_cv_review(uuid) to service_role;
