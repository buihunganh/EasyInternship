-- =============================================================================
-- ATS: moving cards keeps column and status consistent.
--   * a finished application (hired, rejected, withdrawn, offer_declined) cannot change column;
--   * the "hired" column is reached only by accepting an offer (respond_offer), never by a drag.
-- Everything else is as in 20261206070000_ats_stage_sync (applied / cv_viewed moved on → shortlisted, note in history).
-- =============================================================================

create or replace function public.move_application_stage(p_application uuid, p_stage uuid, p_note text default null)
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
  perform private.assert(v_app.status not in ('hired', 'rejected', 'withdrawn', 'offer_declined'),
    'Hồ sơ đã kết thúc, không chuyển vòng được');
  perform private.assert(v_stage.kind is distinct from 'hired',
    'Chỉ ứng viên đã nhận offer mới vào cột Đã tuyển. Hãy gửi offer cho ứng viên.');

  update public.applications set stage_id = p_stage where id = p_application;

  if v_app.status in ('applied', 'cv_viewed') and v_stage.kind in ('screening', 'interview', 'offer') then
    -- Moving a card on means it passed CV screening (the history row is written by applications_after_write)
    perform set_config('app.status_note', coalesce(format('Chuyển sang vòng "%s"', v_stage.name) || coalesce(': ' || v_note, ''), ''), true);
    update public.applications set status = 'shortlisted' where id = p_application;
  elsif v_note is not null then
    insert into public.application_status_history (application_id, from_status, to_status, changed_by, note)
    values (p_application, v_app.status, v_app.status, (select auth.uid()), format('Chuyển sang vòng "%s": %s', v_stage.name, v_note));
  end if;
end;
$$;
