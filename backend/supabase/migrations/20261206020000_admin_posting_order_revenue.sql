-- Add confirmed receipts across all matching orders before pagination.
-- Bank details and raw webhook payloads stay in the private schema.
create or replace function public.admin_posting_orders(
  p_status text default '', p_term text default '', p_page integer default 1, p_size integer default 15,
  p_export boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  term text := lower(private.unaccent_immutable(left(trim(coalesce(p_term, '')), 200)));
  page_size integer := case when p_export then 10000 else least(greatest(coalesce(p_size, 15), 1), 50) end;
  result jsonb;
begin
  perform private.assert(private.is_admin(), 'Chỉ quản trị viên mới được xem đơn gói đăng tin', '42501');

  with orders as (
      select o.id, o.company_id, c.name as company_name, o.package_name, o.package_code,
        o.payment_code, o.amount_vnd, o.max_active_jobs, o.duration_days, o.created_at, o.expires_at,
        o.paid_at, o.active_until,
        case
          when o.paid_at is not null and o.active_until > statement_timestamp() then 'active'
          when o.paid_at is not null then 'ended'
          when o.cancelled_at is not null then 'cancelled'
          when o.expires_at <= statement_timestamp() then 'expired'
          else 'pending'
        end as status
      from private.posting_orders o join public.companies c on c.id = o.company_id
      where term = '' or strpos(lower(private.unaccent_immutable(c.name)), term) > 0
        or strpos(lower(private.unaccent_immutable(o.package_name)), term) > 0
        or strpos(lower(o.package_code), term) > 0 or strpos(lower(o.payment_code), term) > 0
    ),
    filtered as (
      select * from orders o where coalesce(p_status, '') = '' or o.status = p_status
    ),
    totals as (
      select count(*) as total, count(paid_at) as paid_count,
        coalesce(sum(amount_vnd) filter (where paid_at is not null), 0) as paid_total_vnd
      from filtered
    ),
    pagination as (
      select total, paid_count, paid_total_vnd, case when p_export then 1
        else least(greatest(coalesce(p_page, 1), 1), greatest((total + page_size - 1) / page_size, 1)) end as current_page
      from totals
    )
    select jsonb_build_object(
      'total', p.total, 'page', p.current_page,
      'paid_count', p.paid_count, 'paid_total_vnd', p.paid_total_vnd,
      'rows', coalesce((
        select jsonb_agg(to_jsonb(f) order by f.created_at desc, f.id desc)
        from (select * from filtered order by created_at desc, id desc
          limit (case when p_export and p.total > page_size then 0 else page_size end)
          offset (p.current_page - 1) * page_size) f
      ), '[]'::jsonb))
    into result
    from pagination p;

  perform private.assert(not coalesce(p_export, false) or (result->>'total')::bigint <= page_size,
    'Có hơn 10.000 đơn khớp bộ lọc. Hãy thu hẹp bộ lọc trước khi xuất Excel.');
  return result;
end;
$$;

revoke execute on function public.admin_posting_orders(text, text, integer, integer, boolean) from public, anon;
grant execute on function public.admin_posting_orders(text, text, integer, integer, boolean) to authenticated;
