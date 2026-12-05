-- Record staff decisions separately from the bank event and the order lifecycle.
create table private.sepay_transfer_reviews (
  source text not null,
  provider_id text not null,
  outcome text not null check (outcome in ('explained', 'resolved', 'unrelated')),
  note text not null check (char_length(btrim(note)) between 1 and 1000),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz not null default clock_timestamp(),
  primary key (source, provider_id),
  foreign key (source, provider_id) references private.sepay_transfers(source, provider_id) on delete restrict
);
alter table private.sepay_transfer_reviews enable row level security;
revoke all on private.sepay_transfer_reviews from public, anon, authenticated;

create function public.admin_posting_transfers(
  p_status text default 'open', p_term text default '', p_reason text default '',
  p_from date default null, p_to date default null, p_page integer default 1,
  p_size integer default 15, p_export boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  term text := lower(private.unaccent_immutable(left(btrim(coalesce(p_term, '')), 200)));
  page_size integer := case when p_export then 10000 else least(greatest(coalesce(p_size, 15), 1), 50) end;
  from_time timestamptz := p_from::timestamp at time zone 'Asia/Ho_Chi_Minh';
  until_time timestamptz := (p_to + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh';
  result jsonb;
begin
  perform private.assert(private.is_admin(), 'Chỉ quản trị viên mới được đối soát thanh toán', '42501');
  perform private.assert(p_from is null or p_to is null or p_from <= p_to, 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc');

  with transfers as (
    select t.source, t.provider_id, t.payment_code, left(t.reference_code, 200) as reference_code,
      t.transfer_amount, t.booked_at, t.received_at, t.reason,
      coalesce(t.booked_at, t.received_at) as transfer_at,
      case when t.verdict then 'matched' when r.reviewed_at is not null then 'reviewed' else 'open' end as status,
      c.name as company_name, o.package_name, o.amount_vnd as order_amount_vnd,
      o.created_at as order_created_at, o.expires_at as order_expires_at, o.paid_at as order_paid_at,
      o.cancelled_at as order_cancelled_at,
      r.outcome as review_outcome, r.note as review_note, r.reviewed_at, reviewer.full_name as reviewer_name
    from private.sepay_transfers t
    left join private.posting_orders o on o.id = t.order_id
    left join public.companies c on c.id = o.company_id
    left join private.sepay_transfer_reviews r using (source, provider_id)
    left join public.profiles reviewer on reviewer.id = r.reviewed_by
    where t.transfer_amount > 0 and t.reason <> 'same_transfer'
      and (p_reason is null or p_reason = '' or t.reason = p_reason)
      and (from_time is null or coalesce(t.booked_at, t.received_at) >= from_time)
      and (until_time is null or coalesce(t.booked_at, t.received_at) < until_time)
      and (term = '' or strpos(lower(t.payment_code), term) > 0
        or strpos(lower(t.reference_code), term) > 0
        or strpos(lower(private.unaccent_immutable(c.name)), term) > 0
        or t.transfer_amount::text = term)
  ), filtered as (
    select * from transfers where coalesce(p_status, '') = '' or status = p_status
  ), totals as (
    select count(*) as total from filtered
  ), pagination as (
    select total, case when p_export then 1
      else least(greatest(coalesce(p_page, 1), 1), greatest((total + page_size - 1) / page_size, 1)) end as current_page
    from totals
  )
  select jsonb_build_object(
    'total', p.total, 'page', p.current_page,
    'rows', coalesce((
      select jsonb_agg(to_jsonb(f) - 'transfer_at' order by f.transfer_at desc, f.source, f.provider_id)
      from (select * from filtered order by transfer_at desc, source, provider_id
        limit (case when p_export and p.total > page_size then 0 else page_size end)
        offset (p.current_page - 1) * page_size) f
    ), '[]'::jsonb)
  ) into result from pagination p;

  perform private.assert(not coalesce(p_export, false) or (result->>'total')::bigint <= page_size,
    'Có hơn 10.000 bản ghi khớp bộ lọc. Hãy thu hẹp bộ lọc trước khi xuất Excel.');
  return result;
end;
$$;

create function public.admin_review_posting_transfer(p_source text, p_provider_id text, p_outcome text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  note text := btrim(coalesce(p_note, ''), E' \t\n\r');
  existing private.sepay_transfer_reviews;
begin
  perform private.assert(private.is_admin(), 'Chỉ quản trị viên mới được đối soát thanh toán', '42501');
  perform private.assert(coalesce(p_outcome in ('explained', 'resolved', 'unrelated'), false), 'Kết quả đối soát không hợp lệ');
  perform private.assert(char_length(note) between 1 and 1000, 'Nhập ghi chú từ 1 đến 1.000 ký tự');

  insert into private.sepay_transfer_reviews (source, provider_id, outcome, note, reviewed_by)
  select t.source, t.provider_id, p_outcome, note, (select auth.uid())
  from private.sepay_transfers t
  where t.source = p_source and t.provider_id = p_provider_id and t.transfer_amount > 0 and not t.verdict
  on conflict (source, provider_id) do nothing;

  if found then
    perform private.log_audit('payment.review', 'sepay_transfers', p_source || ':' || p_provider_id, note,
      jsonb_build_object('outcome', p_outcome));
    return;
  end if;

  select * into existing from private.sepay_transfer_reviews where source = p_source and provider_id = p_provider_id;
  perform private.assert(existing.source is not null, 'Bản ghi giao dịch không còn chờ đối soát');
  perform private.assert(existing.reviewed_by = (select auth.uid()) and existing.outcome = p_outcome and existing.note = note,
    'Bản ghi đã được xử lý. Hãy tải lại danh sách để xem kết quả');
end;
$$;

revoke execute on function public.admin_posting_transfers(text, text, text, date, date, integer, integer, boolean) from public, anon;
revoke execute on function public.admin_review_posting_transfer(text, text, text, text) from public, anon;
grant execute on function public.admin_posting_transfers(text, text, text, date, date, integer, integer, boolean) to authenticated;
grant execute on function public.admin_review_posting_transfer(text, text, text, text) to authenticated;
