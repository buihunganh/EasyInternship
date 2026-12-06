-- Keep the existing catalog and order snapshots. Legacy paid entries are on sale.
insert into public.platform_settings (key, value, description)
values ('posting_packages', '[{"code":"free","price_vnd":0,"max_active_jobs":3}]', 'Danh mục gói đăng tin')
on conflict (key) do nothing;

-- The catalog has a dedicated write path. Other platform settings retain their existing policies.
create policy "Write posting packages through the catalog RPC" on public.platform_settings
as restrictive for update to authenticated
using (key <> 'posting_packages') with check (key <> 'posting_packages');

create policy "No direct posting package inserts" on public.platform_settings
as restrictive for insert to authenticated with check (key <> 'posting_packages');

create policy "No direct posting package deletes" on public.platform_settings
as restrictive for delete to authenticated using (key <> 'posting_packages');

create function private.posting_catalog_entries()
returns table (code text, name text, price_vnd integer, max_active_jobs integer, duration_days integer, sale_status text)
language sql stable set search_path = '' as $$
  with config as (select private.setting('posting_packages', '[]'::jsonb) as value),
  parsed as (
    select x->>'code' as code, coalesce(nullif(trim(x->>'name'), ''), x->>'code') as name,
      case when jsonb_typeof(x->'price_vnd') = 'number' and x->>'price_vnd' ~ '^\d{1,9}$'
        then (x->>'price_vnd')::int end as price_vnd,
      case when x->>'max_active_jobs' ~ '^[1-9]\d{0,3}$' then (x->>'max_active_jobs')::int end as max_active_jobs,
      case when x->>'duration_days' ~ '^[1-9]\d{0,2}$' then (x->>'duration_days')::int end as duration_days,
      coalesce(x->>'status', 'active') as sale_status,
      count(*) over (partition by x->>'code') as copies
    from config cross join lateral jsonb_array_elements(case when jsonb_typeof(value) = 'array' then value else '[]'::jsonb end) x
  )
  select p.code, p.name, p.price_vnd, p.max_active_jobs, p.duration_days, p.sale_status from parsed p
  where p.copies = 1 and p.code ~ '^[a-z][a-z0-9_-]{0,31}$' and char_length(p.name) <= 80
    and p.max_active_jobs is not null and p.sale_status in ('draft', 'active', 'stopped')
    and ((p.code = 'free' and p.price_vnd = 0) or (p.code <> 'free' and p.price_vnd > 0 and p.duration_days is not null));
$$;

create or replace function private.posting_catalog()
returns table (code text, name text, price_vnd integer, max_active_jobs integer, duration_days integer)
language sql stable set search_path = '' as $$
  select c.code, c.name, c.price_vnd, c.max_active_jobs, c.duration_days from private.posting_catalog_entries() c
  where c.code = 'free' or c.sale_status = 'active';
$$;

create or replace function private.posting_limit(p_company uuid)
returns integer language sql stable set search_path = '' as $$
  select coalesce((private.active_posting_order(p_company)).max_active_jobs,
    case when exists (select 1 from private.posting_catalog_entries() where price_vnd > 0 and sale_status in ('active', 'stopped'))
      then coalesce((select max_active_jobs from private.posting_catalog() where code = 'free'), 3) end);
$$;

create function public.admin_save_posting_package(
  p_code text, p_name text, p_price_vnd integer, p_max_active_jobs integer, p_duration_days integer,
  p_status text, p_create boolean, p_expected_updated_at timestamptz)
returns void language plpgsql security definer set search_path = '' as $$
declare
  catalog public.platform_settings%rowtype;
  item_index integer;
  old_item jsonb;
  new_item jsonb;
  old_status text;
begin
  perform private.assert(private.is_admin(), 'Chỉ quản trị viên mới được quản lý gói đăng tin', '42501');
  perform private.assert(p_code ~ '^[a-z][a-z0-9_-]{0,31}$', 'Mã gói không hợp lệ');
  perform private.assert(char_length(trim(p_name)) between 1 and 80, 'Tên gói phải có từ 1 đến 80 ký tự');
  perform private.assert(p_max_active_jobs between 1 and 9999, 'Hạn mức phải từ 1 đến 9.999 tin');
  perform private.assert(p_status in ('draft', 'active', 'stopped') and p_create is not null, 'Trạng thái gói không hợp lệ');
  if p_code = 'free' then
    perform private.assert(not p_create and p_price_vnd = 0 and p_duration_days is null and p_status = 'active',
      'Gói miễn phí chỉ cho phép sửa hạn mức');
  else
    perform private.assert(p_price_vnd between 1 and 999999999, 'Giá gói phải từ 1 đến 999.999.999 ₫');
    perform private.assert(p_duration_days between 1 and 999, 'Thời hạn phải từ 1 đến 999 ngày');
  end if;

  select * into catalog from public.platform_settings where key = 'posting_packages' for update;
  perform private.assert(found and jsonb_typeof(catalog.value) = 'array', 'Cấu hình gói đăng tin không hợp lệ');
  perform private.assert(catalog.updated_at = p_expected_updated_at, 'Danh sách gói đã thay đổi. Hãy đóng biểu mẫu và tải lại trang.');

  select (item.ordinal - 1)::integer, item.value into item_index, old_item
  from jsonb_array_elements(catalog.value) with ordinality as item(value, ordinal)
  where item.value->>'code' = p_code;

  if p_create then
    perform private.assert(item_index is null, 'Mã gói đã được sử dụng');
    perform private.assert(p_status = 'draft', 'Gói mới phải được lưu nháp trước khi mở bán');
  else
    perform private.assert(item_index is not null, 'Không tìm thấy gói đăng tin');
    old_status := coalesce(old_item->>'status', 'active');
    perform private.assert(p_status = old_status or p_status = 'active' or (old_status = 'active' and p_status = 'stopped'),
      'Không thể chuyển gói sang trạng thái đã chọn');
  end if;

  if p_code = 'free' then
    new_item := old_item || jsonb_build_object('max_active_jobs', p_max_active_jobs);
  else
    new_item := coalesce(old_item, '{}'::jsonb) || jsonb_build_object(
      'code', p_code, 'name', trim(p_name), 'price_vnd', p_price_vnd,
      'max_active_jobs', p_max_active_jobs, 'duration_days', p_duration_days, 'status', p_status);
  end if;

  update public.platform_settings
  set value = case when p_create then catalog.value || jsonb_build_array(new_item)
    else jsonb_set(catalog.value, array[item_index::text], new_item, false) end
  where key = catalog.key;

  perform private.log_audit(case when p_create then 'posting_package.create'
    when p_status is distinct from old_status then 'posting_package.' || p_status
    else 'posting_package.update' end, 'posting_packages', p_code, null,
    jsonb_build_object('before', old_item, 'after', new_item));
end;
$$;

revoke execute on function private.posting_catalog_entries() from public, anon, authenticated;
revoke execute on function public.admin_save_posting_package(text, text, integer, integer, integer, text, boolean, timestamptz)
  from public, anon, authenticated;
grant execute on function public.admin_save_posting_package(text, text, integer, integer, integer, text, boolean, timestamptz)
  to authenticated;
