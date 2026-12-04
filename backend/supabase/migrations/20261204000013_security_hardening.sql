-- =============================================================================
-- Security hardening (audit 2026-12-04). Tests: backend/supabase/tests/security.test.mjs
--   1. CV storage reads: a public CV or an application only exposes a file in its own
--      student's folder (a row pointing at someone else's path grants nothing).
--   2. CV files referenced by an application cannot be overwritten (BR-22, BR-45).
--   3. Verified company documents (GPKD) cannot be deleted by the company.
--   4. Anonymous posts cannot carry an attachment: the storage path starts with the
--      author's id (BR-35). post_feed also masks any older row.
--   5. profiles.last_seen_at (presence heartbeat): clients can only set it to now(),
--      a heartbeat does not bump updated_at, and suspended accounts cannot update
--      their own profile.
-- Additive: no data is changed; the posts constraint is NOT VALID for older rows.
-- =============================================================================

-- 1. CV reads ------------------------------------------------------------------
create or replace function private.can_read_cv_object(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.object_owner_folder(p_name) = (select auth.uid())::text
      or private.is_admin()
      or exists (select 1 from public.cvs c
                 where c.file_path = p_name and c.is_public
                   and c.student_id::text = private.object_owner_folder(p_name))
      or exists (select 1 from public.applications a
                 join public.jobs j on j.id = a.job_id
                 where a.cv_file_path = p_name
                   and a.student_id::text = private.object_owner_folder(p_name)
                   and private.is_company_member(j.company_id))
$$;

-- 2. Frozen CV files -------------------------------------------------------------
drop policy "ei: students update cv files" on storage.objects;
create policy "ei: students update unused cv files" on storage.objects for update to authenticated
  using (bucket_id = 'cvs' and private.object_owner_folder(name) = (select auth.uid())::text
         and not exists (select 1 from public.applications a where a.cv_file_path = name))
  with check (bucket_id = 'cvs' and private.object_owner_folder(name) = (select auth.uid())::text);

-- 3. Verified company documents ---------------------------------------------------
drop policy "ei: managers delete company documents" on storage.objects;
create policy "ei: managers delete unverified company documents" on storage.objects for delete to authenticated
  using (bucket_id = 'company-documents'
         and private.is_company_manager(private.try_uuid(private.object_owner_folder(name)))
         and not exists (select 1 from public.company_documents d where d.file_path = name and d.status = 'verified'));

-- 4. Anonymous posts ---------------------------------------------------------------
alter table public.posts add constraint posts_anonymous_no_attachment
  check (not (is_anonymous and attachment_path is not null)) not valid;

create or replace view public.post_feed with (security_invoker = false) as
  select p.id, p.type, p.title, p.body, p.tags,
         case when p.is_anonymous then null else p.attachment_path end    as attachment_path,
         p.like_count, p.comment_count,
         p.is_anonymous,
         case when p.is_anonymous then null else p.author_id end         as author_id,
         case when p.is_anonymous then 'Ẩn danh' else a.full_name end    as author_name,
         case when p.is_anonymous then null else a.avatar_path end       as author_avatar_path,
         p.company_id, c.name as company_name, p.rating, p.created_at, p.updated_at
  from public.posts p
  join public.profiles a on a.id = p.author_id
  left join public.companies c on c.id = p.company_id
  where p.status = 'published';

-- 5. Presence heartbeat ------------------------------------------------------------
-- Runs after set_updated_at (triggers fire in name order).
create or replace function private.profile_presence_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and new.last_seen_at is distinct from old.last_seen_at then
    new.last_seen_at := now();   -- a client can only say "I am here now"
  end if;
  if (to_jsonb(new) - 'last_seen_at' - 'updated_at') = (to_jsonb(old) - 'last_seen_at' - 'updated_at') then
    new.updated_at := old.updated_at;   -- a heartbeat is not a profile edit
  end if;
  return new;
end;
$$;

create trigger zz_profile_presence_guard before update on public.profiles
  for each row execute function private.profile_presence_guard();

drop policy "Users update own profile" on public.profiles;
create policy "Users update own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid()) and status <> 'suspended')
  with check (id = (select auth.uid()) and status <> 'suspended');
