-- =============================================================================
-- Company page tabs (LinkedIn pattern: Trang chủ · Giới thiệu · Bài đăng · Việc làm · Mọi người)
--   * company_people(): the company's team on its public page (active members only: name, avatar, title).
--     company_members stays private to the team; this exposes only what a public profile would show.
--   * company_posts(): published community posts about the company (reviews and posts tagged with it) plus
--     the team's own non-anonymous posts, through post_feed so anonymity rules stay in one place.
-- =============================================================================

create function public.company_people(p_company uuid, p_limit integer default 24, p_offset integer default 0)
returns table (user_id uuid, full_name text, avatar_path text, position_title text, department text,
               member_role public.company_member_role, joined_at timestamptz, total_count bigint)
language sql stable security definer set search_path = '' as $$
  select m.user_id, p.full_name, p.avatar_path, m.position_title, m.department, m.member_role, m.created_at,
         count(*) over ()
  from public.company_members m
  join public.profiles p on p.id = m.user_id and p.status = 'active'
  where m.company_id = p_company
  order by case m.member_role when 'owner' then 0 when 'admin' then 1 else 2 end, m.created_at, m.user_id
  limit least(greatest(coalesce(p_limit, 24), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

create function public.company_posts(p_company uuid, p_type public.post_type default null,
                                     p_limit integer default 10, p_offset integer default 0)
returns table (id uuid, type public.post_type, title text, body text, tags text[], attachment_path text,
               like_count integer, comment_count integer, is_anonymous boolean, author_id uuid, author_name text,
               author_avatar_path text, company_id uuid, company_name text, rating smallint,
               created_at timestamptz, from_team boolean, total_count bigint)
language sql stable security definer set search_path = '' as $$
  select f.id, f.type, f.title, f.body, f.tags, f.attachment_path, f.like_count, f.comment_count, f.is_anonymous,
         f.author_id, f.author_name, f.author_avatar_path, f.company_id, f.company_name, f.rating, f.created_at,
         f.author_id is not null and exists (select 1 from public.company_members m
                                             where m.company_id = p_company and m.user_id = f.author_id),
         count(*) over ()
  from public.post_feed f
  where (p_type is null or f.type = p_type)
    and (f.company_id = p_company
         or (f.author_id is not null
             and exists (select 1 from public.company_members m where m.company_id = p_company and m.user_id = f.author_id)))
  order by f.created_at desc, f.id
  limit least(greatest(coalesce(p_limit, 10), 1), 50)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

revoke execute on function public.company_people(uuid, integer, integer),
  public.company_posts(uuid, public.post_type, integer, integer) from public;
grant execute on function public.company_people(uuid, integer, integer),
  public.company_posts(uuid, public.post_type, integer, integer) to anon, authenticated, service_role;
