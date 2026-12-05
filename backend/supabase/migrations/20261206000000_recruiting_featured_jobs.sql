-- One featured public job per paid package. A new package starts with a fresh choice.
alter table private.posting_orders
  add column featured_job_id uuid references public.jobs(id) on delete set null;

create index posting_orders_featured_active on private.posting_orders (active_until)
  where featured_job_id is not null;

create view private.featureable_posting_jobs as
  select j.id, j.company_id
  from public.jobs j join public.companies c on c.id = j.company_id
  where c.verification_status = 'verified' and j.status = 'active' and j.university_id is null
    and (j.deadline is null or j.deadline > statement_timestamp());
revoke all on private.featureable_posting_jobs from public, anon, authenticated;

-- Search remains security invoker. This helper exposes only already-public job IDs.
create function private.featured_posting_jobs()
returns table (job_id uuid)
language sql stable security definer set search_path = '' as $$
  select distinct j.id
  from private.posting_orders o
  join private.featureable_posting_jobs j on j.id = o.featured_job_id and j.company_id = o.company_id
  where o.paid_at is not null and o.active_until > statement_timestamp();
$$;
revoke execute on function private.featured_posting_jobs() from public;
grant execute on function private.featured_posting_jobs() to anon, authenticated, service_role;

create function public.set_posting_feature(p_company uuid, p_user uuid, p_job uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  current_order private.posting_orders;
begin
  perform private.require_posting_manager(p_company, p_user);
  if p_job is not null then
    -- Use the job's row lock before the company lock, as the job lifecycle does.
    perform 1 from public.jobs j where j.id = p_job and j.company_id = p_company for update;
    perform private.assert(found, 'Không tìm thấy tin tuyển dụng của doanh nghiệp', 'P0002');
  end if;
  perform private.posting_lock(p_company);
  current_order := private.active_posting_order(p_company);
  perform private.assert(current_order.id is not null and current_order.paid_at is not null
    and current_order.active_until > clock_timestamp(), 'Cần gói đăng tin còn hiệu lực để làm nổi bật tin');
  if p_job is not null then
    perform private.assert(exists (
      select 1 from private.featureable_posting_jobs j where j.id = p_job and j.company_id = p_company
    ), 'Chỉ tin công khai đang nhận đơn của doanh nghiệp đã xác thực mới được làm nổi bật');
  end if;
  update private.posting_orders set featured_job_id = p_job where id = current_order.id;
end;
$$;
revoke execute on function public.set_posting_feature(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.set_posting_feature(uuid, uuid, uuid) to service_role;

create or replace function public.get_posting_billing(p_company uuid, p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  current_order private.posting_orders;
  pending_order private.posting_orders;
  featured_job jsonb;
begin
  perform private.require_posting_manager(p_company, p_user);
  current_order := private.active_posting_order(p_company);
  select * into pending_order from private.posting_orders o where o.company_id = p_company
    and o.paid_at is null and o.cancelled_at is null and o.expires_at > statement_timestamp()
    order by o.created_at desc limit 1;
  if current_order.featured_job_id is not null then
    select jsonb_build_object('id', j.id, 'title', j.title, 'visible', f.id is not null) into featured_job
    from public.jobs j left join private.featureable_posting_jobs f on f.id = j.id
    where j.id = current_order.featured_job_id and j.company_id = p_company;
  end if;
  return jsonb_build_object(
    'packages', coalesce((select jsonb_agg(to_jsonb(c) order by c.price_vnd, c.code) from private.posting_catalog() c where c.price_vnd > 0), '[]'::jsonb),
    'verified', exists (select 1 from public.companies where id = p_company and verification_status = 'verified'),
    'active_jobs', private.posting_job_count(p_company),
    'max_active_jobs', private.posting_limit(p_company),
    'feature_available', true,
    'active', case when current_order.id is not null then jsonb_build_object('package_name', current_order.package_name,
      'active_until', current_order.active_until, 'featured_job', featured_job) end,
    'pending', case when current_order.id is null and pending_order.id is not null then to_jsonb(pending_order) end,
    'history', coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc) from (
      select o.id, o.package_name, o.payment_code, o.amount_vnd, o.created_at,
        case when o.paid_at is not null then 'paid' when o.cancelled_at is not null then 'cancelled'
          when o.expires_at <= statement_timestamp() then 'expired' else 'pending' end as status
      from private.posting_orders o where o.company_id = p_company order by o.created_at desc limit 10
    ) h), '[]'::jsonb));
end;
$$;

-- Append the featured flag to the existing search contract. Keep its filters and RLS intact.
drop function public.search_jobs(text, text, integer, public.work_type, integer, text, integer, integer,
  public.work_type[], public.work_schedule[], boolean, boolean, text[], uuid, uuid);

create function public.search_jobs(
  p_query           text default null,
  p_city            text default null,
  p_industry_id     integer default null,
  p_work_type       public.work_type default null,
  p_min_stipend     integer default null,
  p_sort            text default 'relevance',
  p_limit           integer default 20,
  p_offset          integer default 0,
  p_work_types      public.work_type[] default null,
  p_schedules       public.work_schedule[] default null,
  p_urgent          boolean default false,
  p_final_year      boolean default false,
  p_university_codes text[] default null,
  p_company_id      uuid default null,
  p_exclude_job     uuid default null)
returns table (
  id uuid, company_id uuid, company_name text, company_logo_path text, company_verified boolean,
  title text, city text, work_type public.work_type, schedule public.work_schedule,
  stipend_min integer, stipend_max integer, stipend_negotiable boolean,
  deadline timestamptz, published_at timestamptz, application_count integer,
  is_exclusive boolean, match_score smallint, rank real, total_count bigint,
  excerpt text, skills text[], perks text[], view_count integer, industry_id smallint,
  is_featured boolean)
language sql stable security invoker set search_path = '' as $$
  with q as (
    select case when nullif(trim(p_query), '') is null then null
                else websearch_to_tsquery('simple'::regconfig, private.unaccent_immutable(trim(p_query))) end as tsq
  ),
  unis as (
    select u.id from public.universities u
    where p_university_codes is not null and u.short_name = any (p_university_codes)
  ),
  hits as (
    select j.*, c.name as c_name, c.logo_path as c_logo, (c.verification_status = 'verified') as c_verified,
           public.job_match_score(j.id) as m_score, f.job_id is not null as featured,
           case when q.tsq is null then 0 else ts_rank(j.search, q.tsq) end as r
    from public.jobs j
    join public.companies c on c.id = j.company_id
    left join private.featured_posting_jobs() f on f.job_id = j.id
    cross join q
    where j.status = 'active'
      and (j.deadline is null or j.deadline > now())
      and (q.tsq is null or j.search @@ q.tsq or j.title ilike '%' || trim(p_query) || '%'
           or private.unaccent_immutable(c.name) ilike '%' || private.unaccent_immutable(trim(p_query)) || '%')
      and (p_city is null or private.unaccent_immutable(coalesce(j.city, '') || ' ' || coalesce(j.address, ''))
                              ilike '%' || private.unaccent_immutable(p_city) || '%')
      and (p_industry_id is null or j.industry_id = p_industry_id)
      and (p_work_type is null or j.work_type = p_work_type)
      and (p_work_types is null or cardinality(p_work_types) = 0 or j.work_type = any (p_work_types))
      and (p_schedules is null or cardinality(p_schedules) = 0 or j.schedule = any (p_schedules))
      and (p_min_stipend is null or coalesce(j.stipend_max, j.stipend_min, 0) >= p_min_stipend)
      and (not coalesce(p_urgent, false) or (j.deadline is not null and j.deadline < now() + interval '7 days'))
      and (not coalesce(p_final_year, false) or exists (select 1 from unnest(j.target_study_years) y where y >= 4))
      and (p_university_codes is null
           or j.university_id in (select id from unis)
           or exists (select 1 from public.university_partnerships up
                      where up.company_id = j.company_id and up.status = 'active' and up.university_id in (select id from unis)))
      and (p_company_id is null or j.company_id = p_company_id)
      and (p_exclude_job is null or j.id <> p_exclude_job)
  )
  select h.id, h.company_id, h.c_name, h.c_logo, h.c_verified, h.title, h.city, h.work_type, h.schedule,
         h.stipend_min, h.stipend_max, h.stipend_negotiable, h.deadline, h.published_at, h.application_count,
         h.university_id is not null, h.m_score, h.r, count(*) over (),
         left(regexp_replace(h.description, '\s+', ' ', 'g'), 240),
         coalesce((select array_agg(s.name order by js.is_required desc, s.name)
                   from public.job_skills js join public.skills s on s.id = js.skill_id where js.job_id = h.id), '{}'),
         h.perks, h.view_count, h.industry_id, h.featured
  from hits h
  order by
    case when p_sort in ('relevance', 'match') and p_company_id is null and p_exclude_job is null then h.featured end desc nulls last,
    case when p_sort = 'stipend' then coalesce(h.stipend_max, h.stipend_min, 0) end desc nulls last,
    case when p_sort = 'match' then h.m_score end desc nulls last,
    case when p_sort = 'views' then h.view_count end desc nulls last,
    case when p_sort = 'relevance' then h.r end desc nulls last,
    h.published_at desc nulls last, h.id
  limit least(greatest(coalesce(p_limit, 20), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

revoke execute on function public.search_jobs(text, text, integer, public.work_type, integer, text, integer, integer,
  public.work_type[], public.work_schedule[], boolean, boolean, text[], uuid, uuid) from public;
grant execute on function public.search_jobs(text, text, integer, public.work_type, integer, text, integer, integer,
  public.work_type[], public.work_schedule[], boolean, boolean, text[], uuid, uuid) to anon, authenticated, service_role;
