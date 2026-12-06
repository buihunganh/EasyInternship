-- =============================================================================
-- Organisation accounts sign up with the organisation's name, not a person's:
--   * employer: the register form sends company_name; the profile is named after the company and the company
--     (with this account as owner) is created right away, so the recruiter only completes it in company settings.
--   * university officer: the profile takes the chosen university's name.
-- Everything else in handle_new_user is unchanged (students, phone check, e-mail domain auto-link, MSSV clash).
-- =============================================================================

create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_meta    jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_role    public.user_role;
  v_phone   text := nullif(trim(v_meta ->> 'phone'), '');
  v_domain  text := lower(split_part(coalesce(new.email, ''), '@', 2));
  v_uni     uuid := private.try_uuid(v_meta ->> 'university_id');
  v_company text := left(nullif(trim(v_meta ->> 'company_name'), ''), 200);
  v_name    text;
  v_id      uuid;
begin
  v_role := case v_meta ->> 'role'
              when 'employer' then 'employer'::public.user_role
              when 'university_officer' then 'university_officer'::public.user_role
              else 'student'::public.user_role
            end;
  if v_phone is not null and v_phone !~ '^\+?[0-9 ]{8,15}$' then
    v_phone := null;  -- never block sign-up on a malformed optional field
  end if;
  if v_uni is not null and not exists (select 1 from public.universities where id = v_uni) then
    v_uni := null;
  end if;
  if char_length(v_company) < 2 then v_company := null; end if;   -- companies.name needs 2+ characters

  v_name := case
    when v_role = 'employer' and v_company is not null then v_company
    when v_role = 'university_officer' and v_uni is not null then (select u.name from public.universities u where u.id = v_uni)
    else nullif(trim(v_meta ->> 'full_name'), '')
  end;

  insert into public.profiles (id, role, status, full_name, email, phone)
  values (
    new.id, v_role,
    case when v_role = 'university_officer' then 'pending_verification'::public.account_status
         else 'active'::public.account_status end,
    left(coalesce(v_name, split_part(coalesce(new.email, ''), '@', 1)), 120),
    new.email, v_phone
  );

  insert into public.notification_preferences (user_id) values (new.id);

  if v_role = 'student' then
    if v_uni is null and v_domain <> '' then  -- auto-link by university e-mail domain
      select id into v_uni from public.universities
      where email_domain is not null and (v_domain = email_domain or v_domain like '%.' || email_domain)
      limit 1;
    end if;
    insert into public.student_profiles (user_id, university_id, student_code, major)
    values (new.id, v_uni, nullif(trim(v_meta ->> 'student_code'), ''), nullif(trim(v_meta ->> 'major'), ''))
    on conflict (university_id, student_code) do nothing;
    if not found then  -- MSSV already claimed: keep the account, leave the code empty
      insert into public.student_profiles (user_id, university_id, major)
      values (new.id, v_uni, nullif(trim(v_meta ->> 'major'), ''));
    end if;
  elsif v_role = 'employer' and v_company is not null then
    -- Same rows as create_company: the company (unverified) and this account as its owner
    v_id := gen_random_uuid();
    insert into public.companies (id, name, slug, created_by)
    values (v_id, v_company, concat_ws('-', nullif(private.slugify(v_company), ''), substr(v_id::text, 1, 6)), new.id);
    insert into public.company_members (company_id, user_id, member_role) values (v_id, new.id, 'owner');
  elsif v_role = 'university_officer' and v_uni is not null then
    insert into public.university_officers (user_id, university_id, officer_code, department, title)
    values (new.id, v_uni, nullif(trim(v_meta ->> 'officer_code'), ''),
            nullif(trim(v_meta ->> 'department'), ''), nullif(trim(v_meta ->> 'title'), ''));
  end if;
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- Team members also sign up as employers, so they arrive with a company of their own. When a manager adds
-- them to a team, that placeholder (theirs alone, unverified, never used: no jobs, documents or orders) is
-- removed, otherwise the member would keep landing on it (the app opens the oldest membership).
-- -----------------------------------------------------------------------------
create or replace function public.add_company_member(
  p_company uuid, p_email text, p_role public.company_member_role default 'recruiter')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_member uuid;
begin
  perform private.require_user();
  perform private.assert(private.is_company_manager(p_company), 'Chỉ quản lý công ty mới thêm được thành viên', '42501');
  select id into v_member from public.profiles
  where lower(email) = lower(trim(p_email)) and role = 'employer' and status = 'active';
  perform private.assert(v_member is not null, 'Không tìm thấy tài khoản nhà tuyển dụng với email này', 'P0002');

  delete from public.companies c
  where c.id <> p_company and c.created_by = v_member and c.verification_status = 'unverified'
    and not exists (select 1 from public.company_members m where m.company_id = c.id and m.user_id <> v_member)
    and not exists (select 1 from public.jobs j where j.company_id = c.id)
    and not exists (select 1 from public.company_documents d where d.company_id = c.id)
    and not exists (select 1 from private.posting_orders o where o.company_id = c.id);

  insert into public.company_members (company_id, user_id, member_role) values (p_company, v_member, p_role)
  on conflict (company_id, user_id) do update set member_role = excluded.member_role;
  perform private.notify(v_member, 'account', 'Bạn đã được thêm vào nhóm tuyển dụng',
    (select name from public.companies where id = p_company), '/pages/employer/');
  perform private.log_audit('company.add_member', 'company_members', p_company::text, null,
    jsonb_build_object('user_id', v_member, 'role', p_role));
  return v_member;
end;
$$;

-- -----------------------------------------------------------------------------
-- Renaming the company renames the member accounts that carry the company's name (set at sign-up)
-- -----------------------------------------------------------------------------
create function private.companies_rename_accounts()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles p set full_name = left(new.name, 120)
  where p.full_name = left(old.name, 120)
    and exists (select 1 from public.company_members m where m.company_id = new.id and m.user_id = p.id);
  return null;
end;
$$;

create trigger companies_rename_accounts after update of name on public.companies
  for each row when (new.name is distinct from old.name) execute function private.companies_rename_accounts();
