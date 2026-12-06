-- =============================================================================
-- Recruiting: company notifications name the candidate and open the right job.
-- Before: "Ứng viên đã rút hồ sơ — Đã nhận nơi khác", "Ứng viên đã chấp nhận offer — <job>", "Ứng viên đề xuất dời
-- lịch phỏng vấn — Em bận thi": with several applicants the recruiter could not tell who. Links were
-- /pages/candidates/?application=<id> without the job, so the board could show another job behind the drawer.
-- Now the title says who and what ("Nguyễn Văn A đã rút hồ sơ"), the body says which job (and the reason / proposed
-- time), and links carry ?job=<job>&application=<id>. Same function bodies as before otherwise.
-- =============================================================================

create or replace function private.applications_after_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_job     record;
  v_name    text;
  v_note    text := nullif(current_setting('app.status_note', true), '');
  v_student text := '/pages/applications/?id=' || new.id;
  v_company text := '/pages/candidates/?job=' || new.job_id || '&application=' || new.id;
  v_data    jsonb := jsonb_build_object('application_id', new.id, 'job_id', new.job_id, 'status', new.status);
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return null;
  end if;

  insert into public.application_status_history (application_id, from_status, to_status, changed_by, note)
  values (new.id, case when tg_op = 'UPDATE' then old.status end, new.status, (select auth.uid()), v_note);

  select j.title, j.company_id into v_job from public.jobs j where j.id = new.job_id;
  select coalesce(nullif(trim(full_name), ''), 'Ứng viên') into v_name from public.profiles where id = new.student_id;

  case new.status
    when 'applied' then
      perform private.notify_company(v_job.company_id, 'application_received',
        format('Ứng viên mới: %s', v_name), v_job.title, v_company, v_data);
    when 'cv_viewed' then
      perform private.notify(new.student_id, 'cv_viewed', 'Nhà tuyển dụng đã xem CV của bạn',
        v_job.title, v_student, v_data);
    when 'shortlisted' then
      perform private.notify(new.student_id, 'application_status', 'Hồ sơ của bạn đã qua vòng sàng lọc',
        v_job.title, v_student, v_data);
    when 'rejected' then
      perform private.notify(new.student_id, 'application_status', format('Kết quả ứng tuyển "%s"', v_job.title),
        coalesce(new.rejection_reason, v_note), v_student, v_data);
    when 'offered' then
      perform private.notify(new.student_id, 'offer_received', 'Bạn nhận được thư mời nhận việc',
        v_job.title, v_student, v_data);
    when 'hired' then
      perform private.notify_company(v_job.company_id, 'offer_response', format('%s đã chấp nhận offer', v_name),
        v_job.title, v_company, v_data);
    when 'offer_declined' then
      perform private.notify_company(v_job.company_id, 'offer_response', format('%s đã từ chối offer', v_name),
        v_job.title || coalesce(' · Lý do: ' || v_note, ''), v_company, v_data);
    when 'withdrawn' then
      perform private.notify_company(v_job.company_id, 'application_status', format('%s đã rút hồ sơ', v_name),
        v_job.title || coalesce(' · Lý do: ' || nullif(trim(new.withdrawal_reason), ''), ''), v_company, v_data);
    else
      null;  -- 'interviewing' is notified by schedule_interview() with the meeting details
  end case;
  return null;
end;
$$;

-- Student answers an interview invite
create or replace function public.respond_interview(
  p_interview uuid, p_rsvp public.rsvp_status, p_note text default null, p_proposed_at timestamptz default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_row  record;
  v_name text;
begin
  select i.*, a.student_id, a.job_id, j.company_id, j.title into v_row
  from public.interviews i
  join public.applications a on a.id = i.application_id
  join public.jobs j on j.id = a.job_id
  where i.id = p_interview
  for update of i;
  perform private.assert(v_row.id is not null and v_row.student_id = v_user, 'Không tìm thấy lịch phỏng vấn', 'P0002');
  perform private.assert(v_row.status = 'scheduled' and v_row.scheduled_at > now(), 'Lịch phỏng vấn không còn hiệu lực');
  perform private.assert(p_rsvp in ('accepted', 'reschedule_requested', 'declined'), 'Phản hồi không hợp lệ');
  perform private.assert(p_rsvp <> 'reschedule_requested' or p_proposed_at > now(), 'Vui lòng đề xuất thời gian mới ở tương lai');

  update public.interviews
  set rsvp = p_rsvp, rsvp_note = p_note,
      proposed_at = case when p_rsvp = 'reschedule_requested' then p_proposed_at end
  where id = p_interview;

  select coalesce(nullif(trim(full_name), ''), 'Ứng viên') into v_name from public.profiles where id = v_user;
  perform private.notify_company(v_row.company_id, 'interview_rsvp',
    case p_rsvp when 'accepted' then format('%s đã xác nhận lịch phỏng vấn', v_name)
                when 'declined' then format('%s từ chối lịch phỏng vấn', v_name)
                else format('%s đề xuất dời lịch phỏng vấn', v_name) end,
    v_row.title
      || case when p_rsvp = 'reschedule_requested'
              then ' · Giờ mới: ' || to_char(p_proposed_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY') else '' end
      || coalesce(' · ' || nullif(trim(p_note), ''), ''),
    '/pages/candidates/?job=' || v_row.job_id || '&application=' || v_row.application_id,
    jsonb_build_object('interview_id', p_interview, 'rsvp', p_rsvp, 'proposed_at', p_proposed_at));
end;
$$;

create or replace function public.propose_interview_times(p_conversation uuid, p_slots timestamptz[], p_note text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user  uuid := private.require_user();
  v_conv  public.conversations;
  v_app   record;
  v_slots timestamptz[];
  v_note  text := nullif(trim(p_note), '');
  v_id    uuid;
begin
  select * into v_conv from public.conversations where id = p_conversation;
  perform private.assert(v_conv.id is not null and private.is_conversation_participant(p_conversation) and private.is_active_user(),
    'Không tìm thấy cuộc trò chuyện', 'P0002');
  -- Same application the chat's side panel shows: the conversation's own, else the latest one at this company
  select a.id, a.status, a.job_id, j.company_id, j.title into v_app
  from public.applications a join public.jobs j on j.id = a.job_id
  where a.student_id = v_user and j.company_id = v_conv.company_id
    and (v_conv.application_id is null or a.id = v_conv.application_id)
  order by a.applied_at desc limit 1;
  perform private.assert(v_app.id is not null, 'Bạn chưa ứng tuyển vị trí nào của doanh nghiệp này');
  perform private.assert(v_app.status in ('applied', 'cv_viewed', 'shortlisted', 'interviewing'),
    'Hồ sơ đã qua bước phỏng vấn nên không cần gửi lịch rảnh');
  perform private.assert(not exists (select 1 from public.interviews i where i.application_id = v_app.id
                                       and i.status = 'scheduled' and i.scheduled_at > now()),
    'Bạn đã có lịch phỏng vấn: dùng "Đổi lịch khác" trên thẻ lời mời để đề xuất giờ mới');

  select array_agg(s order by s) into v_slots from (select distinct date_trunc('minute', s) as s from unnest(p_slots) s) x;
  perform private.assert(coalesce(cardinality(v_slots), 0) between 1 and 3, 'Chọn từ 1 đến 3 khung giờ');
  perform private.assert(v_slots[1] > now(), 'Khung giờ phải ở tương lai');
  perform private.assert(v_slots[cardinality(v_slots)] < now() + interval '60 days', 'Khung giờ phải trong vòng 60 ngày tới');
  perform private.assert(v_note is null or char_length(v_note) <= 300, 'Ghi chú tối đa 300 ký tự');

  insert into public.messages (conversation_id, sender_id, kind, body, metadata)
  values (p_conversation, v_user, 'availability',
    'Lịch rảnh để phỏng vấn: ' || (select string_agg(to_char(s at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM'), ', ' order by s) from unnest(v_slots) s),
    jsonb_build_object('slots', to_jsonb(v_slots), 'note', v_note, 'application_id', v_app.id, 'job_id', v_app.job_id))
  returning id into v_id;

  perform private.notify_company(v_app.company_id, 'interview_rsvp',
    format('%s gửi lịch rảnh để phỏng vấn', coalesce((select nullif(trim(full_name), '') from public.profiles where id = v_user), 'Ứng viên')),
    v_app.title, '/pages/messages/?workspace=employer&conversation=' || p_conversation,
    jsonb_build_object('conversation_id', p_conversation, 'application_id', v_app.id));
  return v_id;
end;
$$;
