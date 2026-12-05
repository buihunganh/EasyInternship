-- Orders snapshot the price and entitlement at checkout. Only the server can record a payment.
create table private.posting_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  package_code text not null,
  package_name text not null,
  amount_vnd integer not null check (amount_vnd > 0),
  max_active_jobs integer not null check (max_active_jobs > 0),
  duration_days integer not null check (duration_days > 0),
  payment_code text not null unique,
  bank_code text not null,
  receiving_account text not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '30 minutes'),
  cancelled_at timestamptz,
  paid_at timestamptz,
  active_until timestamptz
);
create index posting_orders_company_history on private.posting_orders (company_id, created_at desc);

create table private.sepay_transfers (
  source text not null check (source in ('webhook', 'reconciliation')),
  provider_id text not null,
  order_id uuid references private.posting_orders(id) on delete restrict,
  payment_code text,
  reference_code text,
  transfer_amount bigint,
  booked_at timestamptz,
  account_number text,
  verdict boolean not null default false,
  reason text not null default 'unmatched',
  payload jsonb,
  received_at timestamptz not null default clock_timestamp(),
  primary key (source, provider_id)
);
create index sepay_transfers_order on private.sepay_transfers (order_id) where verdict;

create table private.sepay_cursors (
  bank_account_id uuid primary key,
  last_id uuid not null
);

alter table private.posting_orders enable row level security;
alter table private.sepay_transfers enable row level security;
alter table private.sepay_cursors enable row level security;

-- Invalid or ambiguous admin entries aren't purchasable. Existing orders use their snapshots.
create function private.posting_catalog()
returns table (code text, name text, price_vnd integer, max_active_jobs integer, duration_days integer)
language sql stable set search_path = '' as $$
  with config as (select private.setting('posting_packages', '[]'::jsonb) as value),
  parsed as (
    select x->>'code' as code, coalesce(nullif(trim(x->>'name'), ''), x->>'code') as name,
      case when jsonb_typeof(x->'price_vnd') = 'number' and x->>'price_vnd' ~ '^\d{1,9}$'
        then (x->>'price_vnd')::int end as price_vnd,
      case when x->>'max_active_jobs' ~ '^[1-9]\d{0,3}$' then (x->>'max_active_jobs')::int end as max_active_jobs,
      case when x->>'duration_days' ~ '^[1-9]\d{0,2}$' then (x->>'duration_days')::int end as duration_days,
      count(*) over (partition by x->>'code') as copies
    from config cross join lateral jsonb_array_elements(case when jsonb_typeof(value) = 'array' then value else '[]'::jsonb end) x
  )
  select p.code, p.name, p.price_vnd, p.max_active_jobs, p.duration_days from parsed p
  where p.copies = 1 and p.code ~ '^[a-z][a-z0-9_-]{0,31}$' and char_length(p.name) <= 80
    and p.max_active_jobs is not null
    and ((p.code = 'free' and p.price_vnd = 0) or (p.code <> 'free' and p.price_vnd > 0 and p.duration_days is not null));
$$;

create function private.require_posting_manager(p_company uuid, p_user uuid)
returns void language sql stable set search_path = '' as $$
  select private.assert(exists (
    select 1 from public.company_members m join public.profiles p on p.id = m.user_id
    where m.company_id = p_company and m.user_id = p_user and m.member_role in ('owner','admin')
      and p.role = 'employer' and p.status = 'active'
  ), 'Chỉ người quản lý doanh nghiệp mới được mua gói đăng tin', '42501');
$$;

create function private.posting_lock(p_company uuid)
returns void language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(p_company::text, 1825001));
$$;

create function private.active_posting_order(p_company uuid)
returns private.posting_orders language sql stable set search_path = '' as $$
  select o from private.posting_orders o where o.company_id = p_company and o.active_until > statement_timestamp()
  order by o.active_until desc limit 1;
$$;

create function private.posting_job_count(p_company uuid)
returns integer language sql stable set search_path = '' as $$
  select count(*)::int from public.jobs j where j.company_id = p_company and j.status = 'active'
    and (j.deadline is null or j.deadline > statement_timestamp());
$$;

create function private.posting_limit(p_company uuid)
returns integer language sql stable set search_path = '' as $$
  select coalesce((private.active_posting_order(p_company)).max_active_jobs,
    case when exists (select 1 from private.posting_catalog() where price_vnd > 0)
      then coalesce((select max_active_jobs from private.posting_catalog() where code = 'free'), 3) end);
$$;

create function private.enforce_posting_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cap integer;
begin
  if new.status not in ('active', 'pending_approval') then return new; end if;
  -- A live job's ordinary edits neither consume a new slot nor require another purchase.
  if tg_op = 'UPDATE' and old.company_id = new.company_id and
      (old.status = 'active' and (old.deadline is null or old.deadline > statement_timestamp())
        or old.status = 'pending_approval' and new.status = 'pending_approval') then
    return new;
  end if;
  perform private.posting_lock(new.company_id);
  cap := private.posting_limit(new.company_id);
  perform private.assert(cap is null or private.posting_job_count(new.company_id) < cap,
    'Doanh nghiệp đã hết hạn mức tin đang hoạt động. Hãy tạm dừng tin hoặc mua gói đăng tin.');
  return new;
end;
$$;
create trigger jobs_enforce_posting_limit before insert or update on public.jobs
  for each row execute function private.enforce_posting_limit();

create function public.get_posting_billing(p_company uuid, p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  current_order private.posting_orders;
  pending_order private.posting_orders;
begin
  perform private.require_posting_manager(p_company, p_user);
  current_order := private.active_posting_order(p_company);
  select * into pending_order from private.posting_orders o where o.company_id = p_company
    and o.paid_at is null and o.cancelled_at is null and o.expires_at > statement_timestamp()
    order by o.created_at desc limit 1;
  return jsonb_build_object(
    'packages', coalesce((select jsonb_agg(to_jsonb(c) order by c.price_vnd, c.code) from private.posting_catalog() c where c.price_vnd > 0), '[]'::jsonb),
    'verified', exists (select 1 from public.companies where id = p_company and verification_status = 'verified'),
    'active_jobs', private.posting_job_count(p_company),
    'max_active_jobs', private.posting_limit(p_company),
    'active', case when current_order.id is not null then jsonb_build_object('package_name', current_order.package_name, 'active_until', current_order.active_until) end,
    'pending', case when current_order.id is null and pending_order.id is not null then to_jsonb(pending_order) end,
    'history', coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc) from (
      select o.id, o.package_name, o.payment_code, o.amount_vnd, o.created_at,
        case when o.paid_at is not null then 'paid' when o.cancelled_at is not null then 'cancelled'
          when o.expires_at <= statement_timestamp() then 'expired' else 'pending' end as status
      from private.posting_orders o where o.company_id = p_company order by o.created_at desc limit 10
    ) h), '[]'::jsonb));
end;
$$;

create function public.start_posting_checkout(p_company uuid, p_user uuid, p_package text, p_bank text, p_account text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  package record;
  pending_order private.posting_orders;
begin
  perform private.require_posting_manager(p_company, p_user);
  perform private.posting_lock(p_company);
  perform private.assert(exists (select 1 from public.companies where id = p_company and verification_status = 'verified'),
    'Doanh nghiệp cần được xác thực trước khi mua gói đăng tin');
  perform private.assert((private.active_posting_order(p_company)).id is null, 'Doanh nghiệp đang có gói đăng tin còn hiệu lực');
  select * into pending_order from private.posting_orders o where o.company_id = p_company
    and o.paid_at is null and o.cancelled_at is null and o.expires_at > clock_timestamp() limit 1;
  if pending_order.id is not null then
    perform private.assert(pending_order.package_code = p_package, 'Hãy hủy đơn đang chờ trước khi chọn gói khác');
    return;
  end if;

  select * into package from private.posting_catalog() where code = p_package and price_vnd > 0;
  perform private.assert(found, 'Gói đăng tin này hiện chưa mở bán');
  perform private.assert(p_bank ~ '^[A-Za-z0-9_-]{2,32}$' and p_account ~ '^[0-9A-Za-z]{4,32}$', 'Thanh toán chưa được cấu hình');
  loop
    insert into private.posting_orders (company_id, package_code, package_name, amount_vnd, max_active_jobs, duration_days, payment_code, bank_code, receiving_account)
    values (p_company, package.code, package.name, package.price_vnd, package.max_active_jobs, package.duration_days,
      'EI' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)), p_bank, p_account)
    on conflict (payment_code) do nothing;
    exit when found;
  end loop;
end;
$$;

create function public.cancel_posting_checkout(p_company uuid, p_user uuid, p_order uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_posting_manager(p_company, p_user);
  perform private.posting_lock(p_company);
  update private.posting_orders set cancelled_at = clock_timestamp()
    where id = p_order and company_id = p_company and paid_at is null and cancelled_at is null and expires_at > clock_timestamp();
  perform private.assert(found, 'Đơn đã được xử lý hoặc đã hết hạn. Hãy tải lại trạng thái.');
end;
$$;

create function public.record_sepay_transfer(p_source text, p_provider_id text, p_code text, p_amount bigint,
  p_account text, p_booked_at timestamptz, p_reference text, p_payload jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  payment private.posting_orders;
  order_company uuid;
  matched boolean := false;
  outcome text;
begin
  insert into private.sepay_transfers (source, provider_id, payment_code, transfer_amount, account_number, booked_at, reference_code, payload)
  values (p_source, p_provider_id, p_code, p_amount, p_account, p_booked_at, p_reference, p_payload)
  on conflict (source, provider_id) do nothing;
  if not found then
    return (select verdict from private.sepay_transfers where source = p_source and provider_id = p_provider_id);
  end if;

  select company_id into order_company from private.posting_orders where payment_code = p_code;
  if order_company is not null then
    perform private.posting_lock(order_company);
    select * into payment from private.posting_orders where payment_code = p_code;
  end if;

  if payment.id is null then outcome := 'unknown_code';
  elsif p_account is distinct from payment.receiving_account then outcome := 'wrong_account';
  elsif p_amount is distinct from payment.amount_vnd::bigint then outcome := 'wrong_amount';
  elsif payment.paid_at is not null then
    matched := p_reference is not null and exists (
      select 1 from private.sepay_transfers t where t.order_id = payment.id and t.verdict and t.source <> p_source
        and t.reason = 'paid' and t.reference_code = p_reference and t.booked_at = p_booked_at
        and t.account_number = p_account and t.transfer_amount = p_amount)
      and not exists (select 1 from private.sepay_transfers t
        where t.order_id = payment.id and t.source = p_source and t.reason = 'same_transfer');
    outcome := case when matched then 'same_transfer' else 'already_paid' end;
  elsif payment.cancelled_at is not null then outcome := 'cancelled';
  elsif p_booked_at is null or p_booked_at < date_trunc('second', payment.created_at)
      or p_booked_at >= payment.expires_at or p_booked_at > clock_timestamp() + interval '5 minutes'
    then outcome := 'outside_payment_window';
  elsif (private.active_posting_order(order_company)).id is not null then outcome := 'other_package_active';
  else
    update private.posting_orders set paid_at = p_booked_at, active_until = clock_timestamp() + make_interval(days => duration_days)
      where id = payment.id and paid_at is null and cancelled_at is null;
    matched := found;
    outcome := case when matched then 'paid' else 'already_paid' end;
  end if;

  update private.sepay_transfers set order_id = payment.id, verdict = matched, reason = outcome
    where source = p_source and provider_id = p_provider_id;
  return matched;
end;
$$;

create function public.sepay_reconciliation_state(p_bank_account uuid, p_account text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'since_id', (select last_id from private.sepay_cursors where bank_account_id = p_bank_account),
    'date_from', (select to_char(min(created_at) at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI:SS')
      from private.posting_orders where receiving_account = p_account));
$$;

create function public.advance_sepay_cursor(p_bank_account uuid, p_previous uuid, p_next uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_previous is null then
    insert into private.sepay_cursors (bank_account_id, last_id) values (p_bank_account, p_next)
      on conflict (bank_account_id) do nothing;
  else
    update private.sepay_cursors set last_id = p_next where bank_account_id = p_bank_account and last_id = p_previous;
  end if;
end;
$$;

revoke execute on function public.get_posting_billing(uuid, uuid), public.start_posting_checkout(uuid, uuid, text, text, text),
  public.cancel_posting_checkout(uuid, uuid, uuid), public.record_sepay_transfer(text, text, text, bigint, text, timestamptz, text, jsonb),
  public.sepay_reconciliation_state(uuid, text), public.advance_sepay_cursor(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.get_posting_billing(uuid, uuid), public.start_posting_checkout(uuid, uuid, text, text, text),
  public.cancel_posting_checkout(uuid, uuid, uuid), public.record_sepay_transfer(text, text, text, bigint, text, timestamptz, text, jsonb),
  public.sepay_reconciliation_state(uuid, text), public.advance_sepay_cursor(uuid, uuid, uuid)
  to service_role;
revoke execute on function private.posting_catalog(), private.require_posting_manager(uuid, uuid), private.posting_lock(uuid),
  private.active_posting_order(uuid), private.posting_job_count(uuid), private.posting_limit(uuid), private.enforce_posting_limit()
  from public, anon, authenticated;

-- Drop personal data from the payload after 90 days while retaining the payment and replay verdict.
do $$
begin
  if to_regnamespace('cron') is not null then
    perform cron.schedule('ei-sepay-reconcile', '*/15 * * * *', $job$select private.call_edge_function('sepay-reconcile')$job$);
    perform cron.schedule('ei-sepay-payload-retention', '20 2 * * *', $job$
      update private.sepay_transfers set payload = null, account_number = null
        where received_at < now() - interval '90 days' and payload is not null;
    $job$);
  end if;
end;
$$;
