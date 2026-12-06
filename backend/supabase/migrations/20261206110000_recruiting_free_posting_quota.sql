-- Update only the free tier. Purchased terms live on each order.
with free_package as (
  select array[(entry.ordinality - 1)::text, 'max_active_jobs'] as quota_path
  from public.platform_settings s
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end
  ) with ordinality as entry(package, ordinality)
  where s.key = 'posting_packages' and entry.package->>'code' = 'free'
)
update public.platform_settings s
set value = jsonb_set(s.value, f.quota_path, '5'::jsonb)
from free_package f
where s.key = 'posting_packages' and s.value #> f.quota_path is distinct from '5'::jsonb;

create or replace function private.posting_limit(p_company uuid)
returns integer language sql stable set search_path = '' as $$
  select coalesce(
    (private.active_posting_order(p_company)).max_active_jobs,
    (select max_active_jobs from private.posting_catalog() where code = 'free'),
    5
  );
$$;

create or replace function private.enforce_posting_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status not in ('active', 'pending_approval') then return new; end if;
  -- Ordinary edits do not consume a new slot. Approval still rechecks the current limit.
  if tg_op = 'UPDATE' and old.company_id = new.company_id and
      (old.status = 'active' and (old.deadline is null or old.deadline > statement_timestamp())
        or old.status = 'pending_approval' and new.status = 'pending_approval') then
    return new;
  end if;

  perform private.posting_lock(new.company_id);
  perform private.assert(private.posting_job_count(new.company_id) < private.posting_limit(new.company_id),
    'Doanh nghiệp đã hết hạn mức tin đang hoạt động. Để đăng thêm tin cùng lúc, hãy mua gói có hạn mức cao hơn.',
    'PZ001');
  return new;
end;
$$;
