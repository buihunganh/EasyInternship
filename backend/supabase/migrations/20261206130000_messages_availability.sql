-- =============================================================================
-- Messages: the student's "Lịch rảnh" card.
-- Before: the chat's calendar button sent a plain text ("Dạ em có thể trao đổi vào …"); the recruiter had to read it
-- and schedule the interview by hand, and the button stayed after an offer or the end of the application.
-- Now the student sends 1–3 time slots as an "availability" message; the recruiter's card has one button per slot that
-- opens the interview form with that time filled in (the interview itself still goes through schedule_interview).
-- Students cannot write messages.metadata, so the card goes through this RPC, which also checks the application:
-- only while it can still get an interview (applied → interviewing) and has no interview scheduled (an existing
-- interview is changed with "Đổi lịch khác" on its invite card, i.e. respond_interview).
-- =============================================================================

alter type public.message_kind add value if not exists 'availability';

create function public.propose_interview_times(p_conversation uuid, p_slots timestamptz[], p_note text default null)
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

  perform private.notify_company(v_app.company_id, 'interview_rsvp', 'Ứng viên gửi lịch rảnh để phỏng vấn',
    v_app.title, '/pages/messages/?workspace=employer&conversation=' || p_conversation,
    jsonb_build_object('conversation_id', p_conversation, 'application_id', v_app.id));
  return v_id;
end;
$$;

revoke execute on function public.propose_interview_times(uuid, timestamptz[], text) from public, anon;
grant execute on function public.propose_interview_times(uuid, timestamptz[], text) to authenticated;
