-- =============================================================================
-- ATS: a rejection made by mistake can be undone ("Khôi phục hồ sơ"). rejected → shortlisted is now a valid
-- transition (only employers reach it, through update_application_status); the rejection reason is cleared and the
-- history keeps both steps. Withdrawn and offer_declined stay final: those are the student's decisions.
-- =============================================================================

create or replace function private.application_transition_ok(p_from public.application_status, p_to public.application_status)
returns boolean language sql immutable set search_path = '' as $$
  select case p_from
    when 'applied'      then p_to in ('cv_viewed', 'shortlisted', 'interviewing', 'rejected', 'withdrawn')
    when 'cv_viewed'    then p_to in ('shortlisted', 'interviewing', 'rejected', 'withdrawn')
    when 'shortlisted'  then p_to in ('interviewing', 'offered', 'rejected', 'withdrawn')
    when 'interviewing' then p_to in ('offered', 'rejected', 'withdrawn')
    when 'offered'      then p_to in ('hired', 'offer_declined', 'rejected')
    when 'rejected'     then p_to = 'shortlisted'   -- restored by the employer
    else false            -- hired, withdrawn, offer_declined are terminal
  end
$$;

create or replace function public.update_application_status(
  p_application uuid, p_status public.application_status, p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.assert(private.is_company_member(private.application_company_id(p_application)),
    'Bạn không có quyền xử lý hồ sơ này', '42501');
  perform private.assert(p_status in ('cv_viewed', 'shortlisted', 'rejected'),
    'Dùng schedule_interview / send_offer cho các vòng phỏng vấn và offer');
  perform private.assert(p_status <> 'rejected' or nullif(trim(p_note), '') is not null, 'Vui lòng nhập lý do từ chối');

  perform set_config('app.status_note', coalesce(p_note, ''), true);
  update public.applications
  set status = p_status,
      rejection_reason = case when p_status = 'rejected' then p_note end   -- a restored application loses the old reason
  where id = p_application;

  if p_status = 'rejected' then
    update public.interviews set status = 'cancelled' where application_id = p_application and status = 'scheduled';
    update public.offers set status = 'withdrawn' where application_id = p_application and status = 'sent';
  end if;
end;
$$;
