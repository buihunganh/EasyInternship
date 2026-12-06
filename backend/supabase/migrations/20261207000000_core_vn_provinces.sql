-- =============================================================================
-- Locations on the 2025 two-level map (34 provinces / centrally-run cities, then wards) and talent search fixes.
--   * private.vn_province(text): the current province label for any city text or address, including the provinces
--     merged on 1 July 2025 ("Bình Dương" → "TP. Hồ Chí Minh") and common aliases ("TP.HCM", "Sài Gòn").
--     Labels match frontend/public/data/vn-locations.json (`name`), which the location selects use.
--   * Existing city values are normalised to those labels.
--   * search_jobs: the city filter compares provinces (so "TP.HCM" and "TP. Hồ Chí Minh" are the same place) and a
--     new p_ward filter matches the ward inside the job address ("street, ward, province").
--   * search_candidates: every keyword (split on spaces and commas) must appear in the student's name, major,
--     headline, bio, university, city or skills, so "React, Bách Khoa" finds a Bách Khoa student with React.
-- =============================================================================

-- One comma-separated part → province label, or null
create function private.vn_province_part(p_text text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select case
    when s ~ ' (hcm|hcmc|tphcm|ho chi minh|sai gon|saigon|binh duong|ba ria|vung tau|brvt) ' then 'TP. Hồ Chí Minh'
    when s ~ ' (ha noi|hanoi|hn) '                      then 'Hà Nội'
    when s ~ ' (hai phong|hai duong) '                  then 'Hải Phòng'
    when s ~ ' (da nang|quang nam) '                    then 'Đà Nẵng'
    when s ~ ' (can tho|soc trang|hau giang) '          then 'Cần Thơ'
    when s ~ ' (hue|thua thien) '                       then 'Huế'
    when s ~ ' (tuyen quang|ha giang) '                 then 'Tuyên Quang'
    when s ~ ' (lao cai|yen bai) '                      then 'Lào Cai'
    when s ~ ' (thai nguyen|bac kan|bac can) '          then 'Thái Nguyên'
    when s ~ ' (phu tho|vinh phuc|hoa binh) '           then 'Phú Thọ'
    when s ~ ' (bac ninh|bac giang) '                   then 'Bắc Ninh'
    when s ~ ' (hung yen|thai binh) '                   then 'Hưng Yên'
    when s ~ ' (ninh binh|ha nam|nam dinh) '            then 'Ninh Bình'
    when s ~ ' (quang tri|quang binh) '                 then 'Quảng Trị'
    when s ~ ' (quang ngai|kon tum) '                   then 'Quảng Ngãi'
    when s ~ ' (gia lai|binh dinh) '                    then 'Gia Lai'
    when s ~ ' (khanh hoa|ninh thuan) '                 then 'Khánh Hòa'
    when s ~ ' (lam dong|dak nong|dac nong|binh thuan) ' then 'Lâm Đồng'
    when s ~ ' (dak lak|dac lac|daklak|phu yen) '       then 'Đắk Lắk'
    when s ~ ' (dong nai|binh phuoc) '                  then 'Đồng Nai'
    when s ~ ' (tay ninh|long an) '                     then 'Tây Ninh'
    when s ~ ' (vinh long|ben tre|tra vinh) '           then 'Vĩnh Long'
    when s ~ ' (dong thap|tien giang) '                 then 'Đồng Tháp'
    when s ~ ' (ca mau|bac lieu) '                      then 'Cà Mau'
    when s ~ ' (an giang|kien giang) '                  then 'An Giang'
    when s ~ ' cao bang '                               then 'Cao Bằng'
    when s ~ ' dien bien '                              then 'Điện Biên'
    when s ~ ' lai chau '                               then 'Lai Châu'
    when s ~ ' lang son '                               then 'Lạng Sơn'
    when s ~ ' son la '                                 then 'Sơn La'
    when s ~ ' quang ninh '                             then 'Quảng Ninh'
    when s ~ ' thanh hoa '                              then 'Thanh Hóa'
    when s ~ ' nghe an '                                then 'Nghệ An'
    when s ~ ' ha tinh '                                then 'Hà Tĩnh'
  end
  from (select ' ' || trim(regexp_replace(lower(private.unaccent_immutable(coalesce(p_text, ''))), '[^a-z0-9]+', ' ', 'g')) || ' ' as s) t
$$;

-- Whole text → province label of the last part that names one ("Quận 7, TP.HCM" → "TP. Hồ Chí Minh"), or null.
-- The last part wins so a ward such as "Phường Hòa Bình" earlier in an address does not hide the province.
create function private.vn_province(p_text text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select private.vn_province_part(x.part)
  from unnest(string_to_array(p_text, ',')) with ordinality as x(part, n)
  where private.vn_province_part(x.part) is not null
  order by x.n desc
  limit 1
$$;

-- "Phường Bến Thành" / "P. Bến Thành" → " ben thanh " (padded, for whole-word matching inside an address)
create function private.vn_ward_key(p_text text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select ' ' || trim(regexp_replace(
           regexp_replace(lower(private.unaccent_immutable(trim(coalesce(p_text, '')))), '^(phuong|xa|dac khu|thi tran|p\.|x\.)\s*', ''),
           '[^a-z0-9]+', ' ', 'g')) || ' '
$$;

grant execute on function private.vn_province_part(text), private.vn_province(text), private.vn_ward_key(text)
  to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Normalise stored cities (jobs without a city take the province of their address)
-- -----------------------------------------------------------------------------
-- A city fix is not a content change: keep AI CV reviews of these jobs fresh.
alter table public.jobs disable trigger jobs_touch_content;
update public.jobs
   set city = coalesce(private.vn_province(city), private.vn_province(address))
 where coalesce(private.vn_province(city), private.vn_province(address)) is not null
   and coalesce(private.vn_province(city), private.vn_province(address)) is distinct from city;
alter table public.jobs enable trigger jobs_touch_content;

update public.companies
   set city = coalesce(private.vn_province(city), private.vn_province(address))
 where coalesce(private.vn_province(city), private.vn_province(address)) is not null
   and coalesce(private.vn_province(city), private.vn_province(address)) is distinct from city;

update public.universities
   set city = coalesce(private.vn_province(city), private.vn_province(address))
 where coalesce(private.vn_province(city), private.vn_province(address)) is not null
   and coalesce(private.vn_province(city), private.vn_province(address)) is distinct from city;

update public.student_profiles set city = private.vn_province(city)
 where private.vn_province(city) is not null and private.vn_province(city) is distinct from city;

update public.job_alerts set city = private.vn_province(city)
 where private.vn_province(city) is not null and private.vn_province(city) is distinct from city;

-- -----------------------------------------------------------------------------
-- search_jobs: province-aware city filter + ward filter (new trailing p_ward argument)
-- -----------------------------------------------------------------------------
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
  p_exclude_job     uuid default null,
  p_ward            text default null)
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
                else websearch_to_tsquery('simple'::regconfig, private.unaccent_immutable(trim(p_query))) end as tsq,
           private.vn_province(nullif(trim(p_city), '')) as province,
           nullif(private.vn_ward_key(p_ward), '  ') as ward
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
      and (nullif(trim(p_city), '') is null
           or (q.province is not null and coalesce(private.vn_province(j.city), private.vn_province(j.address)) = q.province)
           or (q.province is null and private.unaccent_immutable(coalesce(j.city, '') || ' ' || coalesce(j.address, ''))
                                       ilike '%' || private.unaccent_immutable(trim(p_city)) || '%'))
      and (q.ward is null
           or ' ' || trim(regexp_replace(lower(private.unaccent_immutable(coalesce(j.address, ''))), '[^a-z0-9]+', ' ', 'g')) || ' '
              like '%' || q.ward || '%')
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
  public.work_type[], public.work_schedule[], boolean, boolean, text[], uuid, uuid, text) from public;
grant execute on function public.search_jobs(text, text, integer, public.work_type, integer, text, integer, integer,
  public.work_type[], public.work_schedule[], boolean, boolean, text[], uuid, uuid, text) to anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- search_candidates: keyword tokens over every visible field, province-aware city filter
-- -----------------------------------------------------------------------------
create or replace function public.search_candidates(
  p_query           text default null,
  p_skill_ids       integer[] default null,
  p_university_id   uuid default null,
  p_city            text default null,
  p_graduation_year integer default null,
  p_limit           integer default 20,
  p_offset          integer default 0)
returns table (
  user_id uuid, full_name text, avatar_path text, university_id uuid, university_name text,
  major text, graduation_year smallint, headline text, city text, is_verified boolean,
  skills text[], skill_matches integer, total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user     uuid := private.require_user();
  v_terms    text[];
  v_province text := private.vn_province(nullif(trim(p_city), ''));
begin
  perform private.assert(exists (
      select 1 from public.company_members m
      join public.companies c on c.id = m.company_id
      where m.user_id = v_user and c.verification_status = 'verified'),
    'Chỉ doanh nghiệp đã xác thực mới tìm kiếm được ứng viên', '42501');
  select coalesce(array_agg(distinct t), '{}') into v_terms
  from regexp_split_to_table(lower(private.unaccent_immutable(coalesce(p_query, ''))), '[\s,;/|]+') t
  where t <> '';

  return query
    with base as (
      select s.user_id as uid, p.full_name as fname, p.avatar_path as avatar, s.university_id as uni_id,
             u.name as uni_name, s.major as maj, s.graduation_year as grad, s.headline as head, s.city as cty,
             (s.verification_status = 'verified') as verified,
             coalesce((select array_agg(sk.name order by sk.name) from public.student_skills x
                       join public.skills sk on sk.id = x.skill_id where x.student_id = s.user_id), '{}') as sk_names,
             (select count(*)::int from public.student_skills x
              where x.student_id = s.user_id and x.skill_id = any (coalesce(p_skill_ids, '{}'))) as matches,
             u.short_name as uni_short, s.bio as bio
      from public.student_profiles s
      join public.profiles p on p.id = s.user_id and p.status = 'active' and p.role = 'student'
      left join public.universities u on u.id = s.university_id
      where s.is_discoverable
        and (p_university_id is null or s.university_id = p_university_id)
        and (p_graduation_year is null or s.graduation_year = p_graduation_year)
        and (nullif(trim(p_city), '') is null
             or (v_province is not null and private.vn_province(s.city) = v_province)
             or (v_province is null and private.unaccent_immutable(coalesce(s.city, '')) ilike '%' || private.unaccent_immutable(trim(p_city)) || '%'))
    ),
    hits as (
      select b.*,
             lower(private.unaccent_immutable(concat_ws(' ', b.fname, b.maj, b.head, b.bio, b.uni_name, b.uni_short, b.cty,
                                                        array_to_string(b.sk_names, ' ')))) as hay,
             lower(private.unaccent_immutable(array_to_string(b.sk_names, ' '))) as sk_hay
      from base b
    )
    select h.uid, h.fname, h.avatar, h.uni_id, h.uni_name, h.maj, h.grad, h.head, h.cty, h.verified,
           h.sk_names, h.matches + (select count(*)::int from unnest(v_terms) t where position(t in h.sk_hay) > 0),
           count(*) over ()
    from hits h
    where (p_skill_ids is null or cardinality(p_skill_ids) = 0 or h.matches > 0)
      and not exists (select 1 from unnest(v_terms) t where position(t in h.hay) = 0)
    order by 12 desc, h.verified desc, h.fname
    limit least(greatest(coalesce(p_limit, 20), 1), 100)
    offset greatest(coalesce(p_offset, 0), 0);
end;
$$;
