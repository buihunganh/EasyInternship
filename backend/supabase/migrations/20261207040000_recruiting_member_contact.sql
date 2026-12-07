-- =============================================================================
-- Recruiter accounts carry the company's name (20261207030000), so each team member gets an optional
-- "Người phụ trách" (contact_name) next to their title. Students then see who they talk to
-- ("Nguyễn A · HR"), the company page lists real people and the team list tells members apart.
--   * update_member_contact(): a member sets their own name/title; managers set anyone's. No direct
--     column grant, so a recruiter can never touch their own member_role this way.
--   * company_people() now returns contact_name (return type changes: drop + create).
-- =============================================================================

alter table public.company_members
  add column contact_name text check (char_length(contact_name) <= 120);

create function public.update_member_contact(p_company uuid, p_user uuid, p_contact_name text, p_position_title text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
begin
  perform private.assert(p_user = v_user or private.is_company_manager(p_company),
    'Chỉ quản lý công ty hoặc chính thành viên mới sửa được thông tin này', '42501');
  perform private.assert(char_length(coalesce(p_position_title, '')) <= 120, 'Chức danh tối đa 120 ký tự', '22023');
  update public.company_members
     set contact_name = nullif(trim(p_contact_name), ''), position_title = nullif(trim(p_position_title), '')
   where company_id = p_company and user_id = p_user;
  perform private.assert(found, 'Không tìm thấy thành viên', 'P0002');
end;
$$;

revoke execute on function public.update_member_contact(uuid, uuid, text, text) from public, anon;
grant execute on function public.update_member_contact(uuid, uuid, text, text) to authenticated, service_role;

drop function public.company_people(uuid, integer, integer);
create function public.company_people(p_company uuid, p_limit integer default 24, p_offset integer default 0)
returns table (user_id uuid, full_name text, contact_name text, avatar_path text, position_title text, department text,
               member_role public.company_member_role, joined_at timestamptz, total_count bigint)
language sql stable security definer set search_path = '' as $$
  select m.user_id, p.full_name, m.contact_name, p.avatar_path, m.position_title, m.department, m.member_role, m.created_at,
         count(*) over ()
  from public.company_members m
  join public.profiles p on p.id = m.user_id and p.status = 'active'
  where m.company_id = p_company
  order by case m.member_role when 'owner' then 0 when 'admin' then 1 else 2 end, m.created_at, m.user_id
  limit least(greatest(coalesce(p_limit, 24), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

revoke execute on function public.company_people(uuid, integer, integer) from public;
grant execute on function public.company_people(uuid, integer, integer) to anon, authenticated, service_role;
