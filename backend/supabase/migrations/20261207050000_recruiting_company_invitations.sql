-- =============================================================================
-- Invite HR by e-mail before they have an account.
--   * company_invitations: (company, e-mail, role) waiting for that e-mail to sign up. Managers see and cancel
--     their company's invitations; rows are only written by add_company_member.
--   * add_company_member(): existing employer account → added at once (as before, the unused sign-up company is
--     removed); no account yet → invitation (returns null); an account with another role → error.
--   * handle_new_user(): an e-mail with invitations signs up as an employer, joins the inviting companies and is
--     named after the first one; no company is created for it, whatever company name the form sent.
-- =============================================================================

create table public.company_invitations (
  company_id  uuid not null references public.companies (id) on delete cascade,
  email       text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  member_role public.company_member_role not null default 'recruiter' check (member_role <> 'owner'),
  invited_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (company_id, email)
);
create index company_invitations_email_idx on public.company_invitations (email);

alter table public.company_invitations enable row level security;
grant select, delete on public.company_invitations to authenticated;
create policy "Managers see invitations" on public.company_invitations for select to authenticated
  using (private.is_company_manager(company_id));
create policy "Managers cancel invitations" on public.company_invitations for delete to authenticated
  using (private.is_company_manager(company_id));

create or replace function public.add_company_member(
  p_company uuid, p_email text, p_role public.company_member_role default 'recruiter')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user   uuid := private.require_user();
  v_email  text := lower(trim(p_email));
  v_member uuid;
  v_role   public.user_role;
begin
  perform private.assert(private.is_company_manager(p_company), 'Chỉ quản lý công ty mới thêm được thành viên', '42501');
  perform private.assert(v_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$', 'Email không hợp lệ', '22023');
  select id, role into v_member, v_role from public.profiles where lower(email) = v_email;

  if v_member is null then
    -- No account yet: the invitation is applied when this e-mail signs up
    perform private.assert(p_role <> 'owner', 'Chỉ mời được vai trò quản lý hoặc nhà tuyển dụng', '22023');
    insert into public.company_invitations (company_id, email, member_role, invited_by)
    values (p_company, v_email, p_role, v_user)
    on conflict (company_id, email) do update set member_role = excluded.member_role, invited_by = excluded.invited_by, created_at = now();
    perform private.log_audit('company.invite_member', 'company_invitations', p_company::text, null,
      jsonb_build_object('email', v_email, 'role', p_role));
    return null;
  end if;

  perform private.assert(v_role = 'employer' and exists (select 1 from public.profiles where id = v_member and status = 'active'),
    'Email này thuộc một tài khoản không phải nhà tuyển dụng', 'P0002');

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

create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_meta    jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_role    public.user_role;
  v_phone   text := nullif(trim(v_meta ->> 'phone'), '');
  v_email   text := lower(coalesce(new.email, ''));
  v_domain  text := split_part(v_email, '@', 2);
  v_uni     uuid := private.try_uuid(v_meta ->> 'university_id');
  v_company text := left(nullif(trim(v_meta ->> 'company_name'), ''), 200);
  v_invited text;   -- name of the first company that invited this e-mail
  v_name    text;
  v_id      uuid;
begin
  select c.name into v_invited
  from public.company_invitations i join public.companies c on c.id = i.company_id
  where i.email = v_email order by i.created_at limit 1;

  v_role := case
              when v_invited is not null then 'employer'::public.user_role   -- invited by a company: an HR account
              when v_meta ->> 'role' = 'employer' then 'employer'::public.user_role
              when v_meta ->> 'role' = 'university_officer' then 'university_officer'::public.user_role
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
    when v_invited is not null then v_invited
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

  if v_invited is not null then
    -- Join every company that invited this e-mail, then the invitations are used up
    insert into public.company_members (company_id, user_id, member_role)
    select i.company_id, new.id, i.member_role from public.company_invitations i where i.email = v_email
    on conflict do nothing;
    delete from public.company_invitations where email = v_email;
  elsif v_role = 'student' then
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
