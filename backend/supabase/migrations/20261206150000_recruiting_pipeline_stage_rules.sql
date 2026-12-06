-- =============================================================================
-- Recruiting: which pipeline columns can be deleted.
-- Before: recruiters could delete any column, including the default ones the status sync relies on
-- (new / screening / interview / offer / hired), and columns holding candidates (their cards lost their column).
-- Now only a column the company added (kind is null) and that holds no application can be deleted. Deleting the
-- whole job (a draft) still removes its columns: the job row is already gone when the cascade reaches them.
-- New columns are added before "Offer" by the candidates board (positions after it shift by one).
-- =============================================================================

create function private.pipeline_stages_before_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.jobs where id = old.job_id) then
    return old;   -- cascade from deleting the job
  end if;
  perform private.assert(old.kind is null, 'Không thể xoá vòng mặc định của quy trình');
  perform private.assert(not exists (select 1 from public.applications where stage_id = old.id),
    'Vòng này đang có ứng viên: chuyển họ sang vòng khác trước khi xoá');
  return old;
end;
$$;

create trigger pipeline_stages_before_delete before delete on public.pipeline_stages
  for each row execute function private.pipeline_stages_before_delete();
