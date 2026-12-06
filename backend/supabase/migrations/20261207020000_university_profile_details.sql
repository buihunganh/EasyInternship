-- =============================================================================
-- University profile details for every university (no more HCMUT-only showcase blocks):
--   * faculties (faculty / programme names), campuses ([{name, address}]) and the career office's contact
--     e-mail and phone, shown on /pages/university/?id=.
--   * update_university_profile(): officers edit their own university's public profile from the portal
--     ("Hồ sơ trường"); admins may edit any university. Identity fields (name, short name, e-mail domain)
--     stay admin-only.
-- =============================================================================

alter table public.universities
  add column faculties     text[] not null default '{}',
  add column campuses      jsonb  not null default '[]'::jsonb,
  add column contact_email text check (contact_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  add column contact_phone text check (char_length(contact_phone) <= 30),
  add constraint universities_faculties_check check (cardinality(faculties) <= 40),
  add constraint universities_campuses_check check (jsonb_typeof(campuses) = 'array' and jsonb_array_length(campuses) <= 10);

-- The design's HCMUT sample becomes HCMUT's own data
update public.universities
   set faculties = array['Khoa Khoa học & Kỹ thuật Máy tính', 'Khoa Điện - Điện tử', 'Khoa Cơ khí', 'Khoa Quản lý Công nghiệp'],
       campuses = '[{"name": "Cơ sở 1", "address": "268 Lý Thường Kiệt, TP. Hồ Chí Minh"},
                    {"name": "Cơ sở 2", "address": "Khu đô thị ĐHQG-HCM, TP. Hồ Chí Minh"}]'::jsonb
 where email_domain = 'hcmut.edu.vn' and cardinality(faculties) = 0;

create function public.update_university_profile(
  p_university    uuid,
  p_description   text,
  p_address       text,
  p_city          text,
  p_website       text,
  p_founded_year  integer,
  p_faculties     text[],
  p_campuses      jsonb,
  p_contact_email text,
  p_contact_phone text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_faculties text[];
  v_campuses  jsonb;
begin
  perform private.require_user();
  perform private.assert(private.officer_university_id() = p_university or private.is_admin(),
    'Chỉ cán bộ của trường mới sửa được hồ sơ trường', '42501');
  perform private.assert(p_website is null or trim(p_website) = '' or trim(p_website) ~* '^https?://',
    'Website phải bắt đầu bằng http:// hoặc https://', '22023');

  select coalesce(array_agg(f order by n), '{}') into v_faculties
  from (select trim(x) as f, n from unnest(coalesce(p_faculties, '{}')) with ordinality as u(x, n)) t
  where f <> '';
  perform private.assert(not exists (select 1 from unnest(v_faculties) f where char_length(f) > 150),
    'Tên khoa/ngành tối đa 150 ký tự', '22023');

  select coalesce(jsonb_agg(jsonb_build_object('name', c.name, 'address', c.address) order by c.n), '[]'::jsonb) into v_campuses
  from (select nullif(trim(e->>'name'), '') as name, nullif(trim(e->>'address'), '') as address, n
        from jsonb_array_elements(case when jsonb_typeof(p_campuses) = 'array' then p_campuses else '[]'::jsonb end)
             with ordinality as a(e, n)) c
  where c.address is not null;
  perform private.assert(not exists (select 1 from jsonb_array_elements(v_campuses) e
                                     where char_length(e->>'address') > 300 or char_length(coalesce(e->>'name', '')) > 80),
    'Tên cơ sở tối đa 80 ký tự, địa chỉ tối đa 300 ký tự', '22023');

  update public.universities
     set description   = nullif(trim(p_description), ''),
         address       = nullif(trim(p_address), ''),
         city          = coalesce(private.vn_province(p_city), nullif(trim(p_city), '')),
         website       = nullif(trim(p_website), ''),
         founded_year  = p_founded_year,
         faculties     = v_faculties,
         campuses      = v_campuses,
         contact_email = nullif(trim(p_contact_email), ''),
         contact_phone = nullif(trim(p_contact_phone), '')
   where id = p_university;
  perform private.assert(found, 'Không tìm thấy trường', 'P0002');
end;
$$;

revoke execute on function public.update_university_profile(uuid, text, text, text, text, integer, text[], jsonb, text, text)
  from public, anon;
grant execute on function public.update_university_profile(uuid, text, text, text, text, integer, text[], jsonb, text, text)
  to authenticated, service_role;
