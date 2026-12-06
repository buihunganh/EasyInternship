-- =============================================================================
-- ATS: keep the kanban column (applications.stage_id) in step with the application status.
-- Before: status changes (shortlist, interview, offer, offer accepted …) never moved the card, so a hired
-- candidate stayed in "Phỏng vấn"; "Chuyển vòng" moved the card without touching the status and lost its note.
--   * pipeline_stages.kind marks the role of a column: new | screening | interview | offer | hired
--     (null for custom columns). Default columns get it from their name (both the database defaults and the
--     names the candidates page creates when a job has no columns).
--   * A status change moves the card forward to the column of that status (never backwards; "hired" always).
--   * move_application_stage(p_application, p_stage, p_note): keeps the note in the status history and, when a card
--     that is still "applied" / "cv_viewed" is moved to a later column, marks it "shortlisted" (passed CV screening).
-- =============================================================================

alter table public.pipeline_stages add column kind text check (kind in ('new', 'screening', 'interview', 'offer', 'hired'));

create function private.stage_kind_for(p_name text)
returns text language sql immutable set search_path = '' as $$
  -- Vietnamese capitals are spelled out: case-insensitive matching of accented letters depends on the locale
  select case
    when p_name ~* '([đĐ]ã tuyển|nhận việc|hired)' then 'hired'
    when p_name ~* '(offer|thư mời)' then 'offer'
    when p_name ~* '([pP]hỏng vấn|interview)' then 'interview'
    when p_name ~* '([sS]àng lọc|screen)' then 'screening'
    when p_name ~* '([ứỨ]ng tuyển mới|mới nộp|^[mM]ới$|new)' then 'new'
  end
$$;

-- Backfill: the first column (by position) matching each role
update public.pipeline_stages s set kind = k.kind
from (
  select distinct on (job_id, private.stage_kind_for(name)) id, private.stage_kind_for(name) as kind
  from public.pipeline_stages
  where private.stage_kind_for(name) is not null
  order by job_id, private.stage_kind_for(name), position, created_at
) k
where s.id = k.id;

create unique index pipeline_stages_job_kind_key on public.pipeline_stages (job_id, kind) where kind is not null;

-- New columns (job creation trigger, the candidates page, custom columns) get a role from their name when free
create function private.pipeline_stages_kind()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.kind is null then
    new.kind := private.stage_kind_for(new.name);
    if new.kind is not null and exists (select 1 from public.pipeline_stages where job_id = new.job_id and kind = new.kind) then
      new.kind := null;
    end if;
  end if;
  return new;
end;
$$;

create trigger pipeline_stages_kind before insert on public.pipeline_stages
  for each row execute function private.pipeline_stages_kind();

-- Status → column
create function private.application_stage_kind(p_status public.application_status)
returns text language sql immutable set search_path = '' as $$
  select case p_status
    when 'shortlisted'  then 'screening'
    when 'interviewing' then 'interview'
    when 'offered'      then 'offer'
    when 'hired'        then 'hired'
  end
$$;

create function private.applications_sync_stage()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_target public.pipeline_stages;
  v_current_position smallint;
begin
  if new.status is not distinct from old.status then return new; end if;
  select * into v_target from public.pipeline_stages
  where job_id = new.job_id and kind = private.application_stage_kind(new.status);
  if v_target.id is null or v_target.id = new.stage_id then return new; end if;
  select position into v_current_position from public.pipeline_stages where id = new.stage_id;
  -- Forward only (a card the recruiter already moved further stays), except that a hire always lands in "hired"
  if new.status = 'hired' or v_current_position is null or v_target.position > v_current_position then
    new.stage_id := v_target.id;
  end if;
  return new;
end;
$$;

create trigger applications_sync_stage before update of status on public.applications
  for each row execute function private.applications_sync_stage();

-- Column → status, with the note kept in the history
drop function public.move_application_stage(uuid, uuid);
create function public.move_application_stage(p_application uuid, p_stage uuid, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_app   public.applications;
  v_stage public.pipeline_stages;
  v_note  text := nullif(trim(p_note), '');
begin
  perform private.require_user();
  perform private.assert(private.is_company_member(private.application_company_id(p_application)),
    'Bạn không có quyền xử lý hồ sơ này', '42501');
  select * into v_app from public.applications where id = p_application for update;
  select * into v_stage from public.pipeline_stages where id = p_stage and job_id = v_app.job_id;
  perform private.assert(v_stage.id is not null, 'Cột pipeline không thuộc tin tuyển dụng này');

  update public.applications set stage_id = p_stage where id = p_application;

  if v_app.status in ('applied', 'cv_viewed') and v_stage.kind in ('screening', 'interview', 'offer', 'hired') then
    -- Moving a card on means it passed CV screening (the history row is written by applications_after_write)
    perform set_config('app.status_note', coalesce(format('Chuyển sang vòng "%s"', v_stage.name) || coalesce(': ' || v_note, ''), ''), true);
    update public.applications set status = 'shortlisted' where id = p_application;
  elsif v_note is not null then
    insert into public.application_status_history (application_id, from_status, to_status, changed_by, note)
    values (p_application, v_app.status, v_app.status, (select auth.uid()), format('Chuyển sang vòng "%s": %s', v_stage.name, v_note));
  end if;
end;
$$;

revoke execute on function public.move_application_stage(uuid, uuid, text) from public, anon;
grant execute on function public.move_application_stage(uuid, uuid, text) to authenticated, service_role;

-- Backfill: put existing cards in the column of their status (same forward-only rule)
update public.applications a set stage_id = t.id
from public.pipeline_stages t, public.pipeline_stages cur
where t.job_id = a.job_id
  and t.kind = private.application_stage_kind(a.status)
  and cur.id = a.stage_id
  and t.id <> a.stage_id
  and (a.status = 'hired' or t.position > cur.position);
update public.applications a set stage_id = t.id
from public.pipeline_stages t
where a.stage_id is null and t.job_id = a.job_id and t.kind = private.application_stage_kind(a.status);
