-- Save meeting details independently of rescheduling and keep the chat invitation in sync.
create or replace function public.update_interview(
  p_interview uuid,
  p_status public.interview_status default null,
  p_scheduled_at timestamptz default null,
  p_meeting_url text default null,
  p_location text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_row record;
  v_updated public.interviews%rowtype;
  v_link text;
  v_location text;
begin
  perform private.require_user();
  select i.*, a.student_id, j.company_id, j.title into v_row
  from public.interviews i
  join public.applications a on a.id = i.application_id
  join public.jobs j on j.id = a.job_id
  where i.id = p_interview
  for update of i;
  perform private.assert(v_row.id is not null, 'Không tìm thấy lịch phỏng vấn', 'P0002');
  perform private.assert(private.is_company_member(v_row.company_id), 'Bạn không có quyền xử lý lịch này', '42501');

  v_link := case when p_meeting_url is null then v_row.meeting_url else nullif(btrim(p_meeting_url), '') end;
  v_location := coalesce(p_location, v_row.location);
  if p_meeting_url is not null and (p_scheduled_at is not null or p_status is null) then
    perform private.assert(v_row.mode <> 'online' or v_link is not null, 'Phỏng vấn trực tuyến cần link phòng họp');
  end if;

  if p_scheduled_at is not null then
    perform private.assert(p_scheduled_at > now(), 'Thời gian phỏng vấn phải ở tương lai');
    update public.interviews
    set scheduled_at = p_scheduled_at, status = 'scheduled', rsvp = 'pending', proposed_at = null,
        meeting_url = v_link, location = v_location
    where id = p_interview returning * into v_updated;
    perform private.notify(v_row.student_id, 'interview_invite', format('Lịch phỏng vấn đã thay đổi: %s', v_row.title),
      to_char(p_scheduled_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM/YYYY'), '/pages/messages/',
      jsonb_build_object('interview_id', p_interview));
  elsif p_status is not null then
    update public.interviews set status = p_status where id = p_interview;
    if p_status = 'cancelled' then
      perform private.notify(v_row.student_id, 'interview_invite', format('Lịch phỏng vấn đã bị hủy: %s', v_row.title),
        null, '/pages/messages/', jsonb_build_object('interview_id', p_interview));
    end if;
  elsif v_link is distinct from v_row.meeting_url or v_location is distinct from v_row.location then
    update public.interviews set meeting_url = v_link, location = v_location
    where id = p_interview returning * into v_updated;
    perform private.notify(v_row.student_id, 'interview_invite',
      case when v_link is distinct from v_row.meeting_url
        then format('Đường dẫn phỏng vấn đã thay đổi: %s', v_row.title)
        else format('Địa điểm phỏng vấn đã thay đổi: %s', v_row.title) end,
      null, '/pages/messages/', jsonb_build_object('interview_id', p_interview));
  end if;

  if v_updated.id is not null then
    update public.messages m
    set metadata = m.metadata || jsonb_build_object(
      'scheduled_at', v_updated.scheduled_at, 'meeting_url', v_updated.meeting_url, 'location', v_updated.location
    )
    from public.conversations c
    where c.id = m.conversation_id and c.company_id = v_row.company_id
      and m.kind = 'interview_invite' and m.metadata ->> 'interview_id' = p_interview::text;
  end if;
end;
$$;
