-- =============================================================================
-- ATS: interviews still "scheduled" when the application moves on.
-- Before: after an offer or a hire, a future interview stayed open, so the student still saw "Đề xuất giờ khác" /
-- "Từ chối" on My Applications and in the chat card, and could still answer it.
-- Now, when the application reaches an offer or ends:
--   * interviews whose time has passed are marked "completed" (offered / hired: they took place before the decision);
--   * future interviews are marked "cancelled" (the decision makes them moot).
-- Rejection and withdrawal already cancelled every scheduled interview in their RPCs; this keeps the rule in one
-- place for every path (offer sent, offer accepted / declined / expired, rejection, withdrawal).
-- =============================================================================

create function private.applications_close_interviews()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status is not distinct from old.status then return new; end if;
  if new.status in ('offered', 'hired') then
    update public.interviews set status = 'completed'
    where application_id = new.id and status = 'scheduled' and scheduled_at <= now();
  end if;
  if new.status in ('offered', 'hired', 'offer_declined', 'rejected', 'withdrawn') then
    update public.interviews set status = 'cancelled'
    where application_id = new.id and status = 'scheduled' and scheduled_at > now();
  end if;
  return new;
end;
$$;

create trigger applications_close_interviews after update of status on public.applications
  for each row execute function private.applications_close_interviews();

-- Existing data: same rule for applications that already moved on
update public.interviews i set status = 'completed'
from public.applications a
where a.id = i.application_id and i.status = 'scheduled' and i.scheduled_at <= now() and a.status in ('offered', 'hired');
update public.interviews i set status = 'cancelled'
from public.applications a
where a.id = i.application_id and i.status = 'scheduled' and i.scheduled_at > now()
  and a.status in ('offered', 'hired', 'offer_declined', 'rejected', 'withdrawn');
