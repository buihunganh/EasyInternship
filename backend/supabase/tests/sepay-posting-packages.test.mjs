import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createDb } from './harness.mjs';

const ACCOUNT = '0123456789';
const CATALOG = JSON.stringify([
  { code: 'free', price_vnd: 0, max_active_jobs: 1 },
  { code: 'test', name: 'Gói kiểm thử', price_vnd: 20000, max_active_jobs: 2, duration_days: 30 },
]);

describe('SePay posting packages', () => {
  let db;
  let admin;
  let freeCatalog;
  let id = 0;

  before(async () => {
    db = await createDb();
    admin = await db.makeAdmin();
    freeCatalog = JSON.stringify((await db.one("select value from public.platform_settings where key = 'posting_packages'")).value);
    await db.sql("update public.platform_settings set value = $1::jsonb where key = 'posting_packages'", [CATALOG]);
  });
  after(async () => { await db?.raw.close(); });

  async function checkout(company, owner, code = 'test') {
    await db.sql('select public.start_posting_checkout($1, $2, $3, $4, $5)', [company, owner, code, 'VCB', ACCOUNT]);
    return (await db.one('select public.get_posting_billing($1, $2) as result', [company, owner])).result.pending;
  }

  async function bankTransfer(order, options = {}) {
    const source = options.source ?? 'webhook';
    const providerId = options.id ?? String(++id);
    const { verdict } = await db.one(`select public.record_sepay_transfer($1,$2,$3,$4,$5,$6,$7,$8::jsonb) as verdict`, [
      source, providerId, options.code ?? order.payment_code, options.amount ?? order.amount_vnd,
      options.account ?? ACCOUNT, options.bookedAt ?? order.created_at, options.reference ?? null, '{"test":true}',
    ]);
    return { verdict, providerId };
  }

  const feature = (company, owner, job) => db.sql('select public.set_posting_feature($1, $2, $3)', [company, owner, job]);
  const billingState = async (company, owner) => (await db.one('select public.get_posting_billing($1, $2) as result', [company, owner])).result;

  it('creates one quoted order per company, checks manager permissions, and snapshots the catalog', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const stranger = await db.createUser({ role: 'employer' });
    await assert.rejects(checkout(company, stranger), /Chỉ người quản lý/);
    await assert.rejects(db.rpc(owner, 'get_posting_billing', { p_company: company, p_user: owner }), /permission denied/);
    await assert.rejects(db.rpc(owner, 'record_sepay_transfer', {
      p_source: 'webhook', p_provider_id: 'blocked', p_code: null, p_amount: 1,
      p_account: ACCOUNT, p_booked_at: null, p_reference: null, p_payload: '{}',
    }), /permission denied/);

    const orders = await Promise.all([checkout(company, owner), checkout(company, owner)]);
    assert.equal(orders[0].id, orders[1].id);
    assert.match(orders[0].payment_code, /^EI[A-F0-9]{16}$/);
    await db.sql("update public.platform_settings set value = $1::jsonb where key = 'posting_packages'", [CATALOG.replace('20000', '40000')]);
    try { assert.equal((await checkout(company, owner)).amount_vnd, 20000); }
    finally { await db.sql("update public.platform_settings set value = $1::jsonb where key = 'posting_packages'", [CATALOG]); }
  });

  it('records unknown codes and transfers for a wrong amount or receiving account for review', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const order = await checkout(company, owner);
    for (const [different, reason] of [
      [{ code: 'EI0000000000000000' }, 'unknown_code'],
      [{ amount: 19999 }, 'wrong_amount'],
      [{ amount: 20001 }, 'wrong_amount'],
      [{ account: '4567890000' }, 'wrong_account'],
    ]) {
      const { verdict, providerId } = await bankTransfer(order, different);
      assert.equal(verdict, false);
      const stored = await db.one('select reason, verdict from private.sepay_transfers where provider_id = $1', [providerId]);
      assert.deepEqual(stored, { reason, verdict: false });
    }
    const state = (await db.one('select public.get_posting_billing($1, $2) as result', [company, owner])).result;
    assert.equal(state.active, null);
    assert.equal(state.pending.id, order.id);
  });

  it('activates one package for parallel transfers and keeps the previous verdict on retry', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const order = await checkout(company, owner);
    const payments = await Promise.all([bankTransfer(order, { reference: 'FT1' }), bankTransfer(order, { reference: 'FT2' })]);
    assert.equal(payments.filter(payment => payment.verdict).length, 1);
    for (const payment of payments) {
      assert.equal((await bankTransfer(order, { id: payment.providerId })).verdict, payment.verdict);
    }
    assert.equal((await db.one('select count(*)::int as n from private.sepay_transfers where order_id = $1', [order.id])).n, 2);
    const snapshot = (await db.one('select public.get_posting_billing($1, $2) as result', [company, owner])).result;
    assert.equal(snapshot.max_active_jobs, 2);
    assert.equal(snapshot.active.package_name, 'Gói kiểm thử');
    assert.equal(snapshot.pending, null);
  });

  it('can match a missed webhook during reconciliation and recognize the same bank movement later', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const order = await checkout(company, owner);
    const reference = 'FT-CHECKOUT';
    assert.equal((await bankTransfer(order, { source: 'reconciliation', reference })).verdict, true);
    assert.equal((await bankTransfer(order, { reference })).verdict, true);
    assert.equal((await bankTransfer(order, { reference })).verdict, false);
    const reasons = await db.sql('select reason from private.sepay_transfers where order_id = $1 order by reason', [order.id]);
    assert.deepEqual(reasons.map(row => row.reason), ['already_paid', 'paid', 'same_transfer']);
  });

  it('keeps cancelled and late payments for manual reconciliation without activating a package', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const cancelled = await checkout(company, owner);
    await db.sql('select public.cancel_posting_checkout($1, $2, $3)', [company, owner, cancelled.id]);
    assert.equal((await bankTransfer(cancelled)).verdict, false);
    const expiring = await checkout(company, owner);
    assert.equal((await bankTransfer(expiring, { bookedAt: expiring.expires_at })).verdict, false);
    const reasons = await db.sql('select reason from private.sepay_transfers where order_id in ($1, $2) order by reason', [cancelled.id, expiring.id]);
    assert.deepEqual(reasons.map(row => row.reason), ['cancelled', 'outside_payment_window']);
  });

  it('enforces the active job limit in the database and preserves existing live jobs when a package ends', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const first = await db.activeJob(admin, owner, company);
    await assert.rejects(db.activeJob(admin, owner, company), /hết hạn mức/);
    const order = await checkout(company, owner);
    assert.equal((await bankTransfer(order)).verdict, true);
    const second = await db.activeJob(admin, owner, company);
    await assert.rejects(db.activeJob(admin, owner, company), /hết hạn mức/);
    await db.sql("update private.posting_orders set active_until = now() - interval '1 second' where id = $1", [order.id]);
    await db.rpc(owner, 'change_job_status', { p_job: second, p_status: 'paused' });
    await assert.rejects(db.rpc(owner, 'change_job_status', { p_job: second, p_status: 'active' }), /hết hạn mức/);
    assert.equal((await db.one('select status from public.jobs where id = $1', [first])).status, 'active');
  });

  it('allows five free active listings and requires more capacity for a sixth even without a paid catalog', async () => {
    const setCatalog = value => db.sql("update public.platform_settings set value = $1::jsonb where key = 'posting_packages'", [value]);
    await setCatalog(freeCatalog);
    try {
      const { company, owner } = await db.verifiedCompany(admin);
      assert.equal((await db.one('select private.posting_limit($1) as quota', [company])).quota, 5);
      const live = [];
      for (let slot = 0; slot < 5; slot++) live.push(await db.activeJob(admin, owner, company));
      const [{ id: draft }] = await db.q(owner, 'insert into public.jobs (company_id, title, description) values ($1, $2, $3) returning id',
        [company, 'Tin thứ sáu', 'Mô tả công việc thực tập dành cho sinh viên. '.repeat(3)]);
      const quotaError = { code: 'PZ001', message: /hết hạn mức/ };
      await assert.rejects(db.rpc(owner, 'submit_job', { p_job: draft }), quotaError);
      assert.equal((await db.one('select status from public.jobs where id = $1', [draft])).status, 'draft');
      await db.rpc(owner, 'change_job_status', { p_job: live[0], p_status: 'paused' });
      await db.rpc(owner, 'submit_job', { p_job: draft });
      await db.rpc(admin, 'moderate_job', { p_job: draft, p_approve: true });
      await assert.rejects(db.rpc(owner, 'change_job_status', { p_job: live[0], p_status: 'active' }), quotaError);
      assert.equal((await db.one('select private.posting_job_count($1) as count', [company])).count, 5);
    } finally {
      await setCatalog(CATALOG);
    }
  });

  it('lets only a paid manager feature one public job and prioritizes it in the default search', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const first = await db.activeJob(admin, owner, company, { title: 'Frontend SePay Visibility', city: 'Hà Nội' });
    await assert.rejects(feature(company, owner, first), /Cần gói đăng tin còn hiệu lực/);
    await assert.rejects(db.rpc(owner, 'set_posting_feature', { p_company: company, p_user: owner, p_job: first }), /permission denied/);
    const order = await checkout(company, owner);
    assert.equal((await bankTransfer(order)).verdict, true);

    const second = await db.activeJob(admin, owner, company, { title: 'Backend SePay Visibility', city: 'Đà Nẵng' });
    const other = await db.verifiedCompany(admin);
    const otherJob = await db.activeJob(admin, other.owner, other.company);
    await assert.rejects(feature(company, other.owner, first), /Chỉ người quản lý/);
    await assert.rejects(feature(company, owner, otherJob), /Không tìm thấy tin tuyển dụng/);
    await db.sql("update public.jobs set published_at = now() - interval '2 days' where id = $1", [first]);

    await feature(company, owner, first);
    const result = await db.rpc(null, 'search_jobs', { p_query: 'SePay Visibility', p_limit: 1 });
    assert.equal(result[0].id, first);
    assert.equal(result[0].is_featured, true);
    assert.equal(Number(result[0].total_count), 2);
    assert.equal((await db.rpc(null, 'search_jobs', { p_query: 'SePay Visibility', p_sort: 'newest' }))[0].id, second);
    assert.equal((await db.rpc(null, 'search_jobs', { p_query: 'SePay Visibility', p_city: 'Đà Nẵng' }))[0].id, second);
    assert.equal((await db.rpc(null, 'search_jobs', { p_query: 'SePay Visibility', p_limit: 1, p_offset: 1 }))[0].id, second);

    await feature(company, owner, second);
    const rows = await db.rpc(null, 'search_jobs', { p_query: 'SePay Visibility' });
    assert.deepEqual(rows.filter(row => row.is_featured).map(row => row.id), [second]);
    assert.equal((await billingState(company, owner)).active.featured_job.id, second);
    await feature(company, owner, null);
    assert.equal((await billingState(company, owner)).active.featured_job, null);
  });

  it('hides paused and expired promotions and requires a fresh selection on a new package', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const job = await db.activeJob(admin, owner, company, { title: 'QA SePay Lifecycle' });
    const order = await checkout(company, owner);
    assert.equal((await bankTransfer(order)).verdict, true);
    await feature(company, owner, job);
    await db.rpc(owner, 'change_job_status', { p_job: job, p_status: 'paused' });
    assert.equal((await billingState(company, owner)).active.featured_job.visible, false);
    assert.deepEqual(await db.rpc(null, 'search_jobs', { p_query: 'QA SePay Lifecycle' }), []);
    await assert.rejects(feature(company, owner, job), /Chỉ tin công khai đang nhận đơn/);
    await db.rpc(owner, 'change_job_status', { p_job: job, p_status: 'active' });
    assert.equal((await db.rpc(null, 'search_jobs', { p_query: 'QA SePay Lifecycle' }))[0].is_featured, true);

    const school = await db.one("select id from public.universities where short_name = 'HCMUT'");
    await db.sql('update public.jobs set university_id = $1 where id = $2', [school.id, job]);
    await assert.rejects(feature(company, owner, job), /Chỉ tin công khai đang nhận đơn/);
    assert.equal((await billingState(company, owner)).active.featured_job.visible, false);
    assert.deepEqual(await db.rpc(null, 'search_jobs', { p_query: 'QA SePay Lifecycle' }), []);
    await db.sql('update public.jobs set university_id = null where id = $1', [job]);

    await db.sql("update private.posting_orders set active_until = now() - interval '1 second' where id = $1", [order.id]);
    assert.equal((await db.rpc(null, 'search_jobs', { p_query: 'QA SePay Lifecycle' }))[0].is_featured, false);
    assert.equal((await billingState(company, owner)).active, null);
    const renewal = await checkout(company, owner);
    assert.equal((await bankTransfer(renewal)).verdict, true);
    assert.equal((await billingState(company, owner)).active.featured_job, null);
  });

  it('lists posting orders only for active platform administrators', async () => {
    const employer = await db.createUser({ role: 'employer' });
    const suspendedAdmin = await db.makeAdmin();
    await db.sql("update public.profiles set status = 'suspended' where id = $1", [suspendedAdmin]);
    for (const user of [null, employer, suspendedAdmin]) {
      await assert.rejects(db.rpc(user, 'admin_posting_orders', { p_export: true }), /permission denied|Chỉ quản trị viên/);
    }
    const [response] = await db.rpc(admin, 'admin_posting_orders', { p_term: 'khong-co-don-nay' });
    assert.deepEqual(response.admin_posting_orders, { rows: [], total: 0, page: 1, paid_count: 0, paid_total_vnd: 0 });
  });

  it('filters the bank exception queue and persists one audited, non-mutating review per transfer', async () => {
    const { company, owner } = await db.verifiedCompany(admin, 'Đối soát Sài Gòn');
    const order = await checkout(company, owner);
    const { providerId } = await bankTransfer(order, { amount: order.amount_vnd - 1 });
    const key = { p_source: 'webhook', p_provider_id: providerId };
    const review = { ...key, p_outcome: 'explained', p_note: '  Đã kiểm tra với doanh nghiệp  ' };
    const query = async args => (await db.rpc(admin, 'admin_posting_transfers', args))[0].admin_posting_transfers;
    for (const user of [null, owner]) {
      await assert.rejects(db.rpc(user, 'admin_posting_transfers', {}), /permission denied|Chỉ quản trị viên/);
      await assert.rejects(db.rpc(user, 'admin_review_posting_transfer', review), /permission denied|Chỉ quản trị viên/);
    }
    const pending = await query({ p_term: 'doi soat sai gon', p_reason: 'wrong_amount' });
    assert.equal(pending.total, 1);
    assert.equal(pending.rows[0].provider_id, providerId);
    assert.equal(pending.rows[0].transfer_amount, order.amount_vnd - 1);
    assert.equal(pending.rows[0].order_amount_vnd, order.amount_vnd);
    assert.equal('payload' in pending.rows[0], false);
    assert.equal('account_number' in pending.rows[0], false);
    const { local_date } = await db.one(
      "select (booked_at at time zone 'Asia/Ho_Chi_Minh')::date::text as local_date from private.sepay_transfers where source = 'webhook' and provider_id = $1",
      [providerId],
    );
    assert.equal((await query({ p_term: order.payment_code, p_from: local_date, p_to: local_date })).total, 1);
    assert.equal((await query({ p_term: order.payment_code, p_to: '2000-01-01' })).total, 0);
    await assert.rejects(query({ p_from: '2030-01-01', p_to: '2000-01-01' }), /Ngày bắt đầu/);
    await assert.rejects(db.rpc(admin, 'admin_review_posting_transfer', { ...review, p_note: '\n \t' }), /Nhập ghi chú/);

    await db.rpc(admin, 'admin_review_posting_transfer', review);
    await db.rpc(admin, 'admin_review_posting_transfer', review);
    await assert.rejects(db.rpc(admin, 'admin_review_posting_transfer', { ...review, p_outcome: 'resolved' }), /đã được xử lý/);
    assert.equal((await query({ p_term: order.payment_code })).total, 0);
    const reviewed = await query({ p_status: 'reviewed', p_term: order.payment_code, p_export: true });
    assert.equal(reviewed.total, 1);
    assert.equal(reviewed.rows[0].review_outcome, 'explained');
    assert.equal(reviewed.rows[0].review_note, 'Đã kiểm tra với doanh nghiệp');
    assert.ok(reviewed.rows[0].reviewer_name);
    const audit = await db.sql("select actor_id from public.audit_logs where action = 'payment.review' and target_id = $1",
      [`webhook:${providerId}`]);
    assert.deepEqual(audit, [{ actor_id: admin }]);
    assert.equal((await db.one('select paid_at from private.posting_orders where id = $1', [order.id])).paid_at, null);
    assert.equal((await bankTransfer(order)).verdict, true);
    const matched = await query({ p_status: 'matched', p_term: order.payment_code });
    assert.equal(matched.total, 1);
    await assert.rejects(db.rpc(admin, 'admin_review_posting_transfer', { ...review, p_provider_id: matched.rows[0].provider_id }),
      /không còn chờ đối soát/);
  });

  it('shows which company bought which package, with searchable and paged order states', async () => {
    const active = await db.verifiedCompany(admin, 'Quản trị gói Hà Nội');
    const pending = await db.verifiedCompany(admin, 'Quản trị gói Đà Nẵng');
    const expired = await db.verifiedCompany(admin, 'Quản trị gói Bình Dương');
    const first = await checkout(active.company, active.owner);
    const second = await checkout(pending.company, pending.owner);
    const third = await checkout(expired.company, expired.owner);
    assert.equal((await bankTransfer(first)).verdict, true);
    await db.sql("update private.posting_orders set expires_at = now() - interval '1 second' where id = $1", [third.id]);

    const list = async args => (await db.rpc(admin, 'admin_posting_orders', args))[0].admin_posting_orders;
    const current = await list({ p_term: 'quan tri goi ha noi', p_status: 'active' });
    assert.equal(current.total, 1);
    assert.equal(current.paid_count, 1);
    assert.equal(current.paid_total_vnd, first.amount_vnd);
    const [entry] = current.rows;
    assert.equal(entry.company_id, active.company);
    assert.equal(entry.package_name, 'Gói kiểm thử');
    assert.equal(entry.amount_vnd, first.amount_vnd);
    assert.equal(entry.status, 'active');
    assert.ok(entry.paid_at && entry.active_until);
    assert.equal(Object.hasOwn(entry, 'receiving_account'), false);

    const unpaid = await list({ p_term: second.payment_code.toLowerCase(), p_status: 'pending' });
    assert.equal(unpaid.rows[0].id, second.id);
    assert.equal(unpaid.rows[0].paid_at, null);
    assert.equal(unpaid.paid_count, 0);
    assert.equal(unpaid.paid_total_vnd, 0);
    const firstPage = await list({ p_term: 'quan tri goi', p_size: 2 });
    const lastPage = await list({ p_term: 'quan tri goi', p_size: 2, p_page: 99 });
    assert.equal(firstPage.total, 3);
    assert.equal(lastPage.page, 2);
    assert.equal([firstPage, lastPage].filter(page => page.rows.some(order => order.id === first.id)).length, 1);
    for (const response of [firstPage, lastPage]) {
      assert.equal(response.paid_count, 1);
      assert.equal(response.paid_total_vnd, first.amount_vnd);
    }
    const statuses = [...firstPage.rows, ...lastPage.rows].map(row => row.status).sort();
    assert.deepEqual(statuses, ['active', 'expired', 'pending']);

    const exported = await list({ p_term: 'quan tri goi', p_size: 1, p_page: 99, p_export: true });
    assert.equal(exported.page, 1);
    assert.equal(exported.total, 3);
    assert.equal(exported.paid_total_vnd, first.amount_vnd);
    assert.deepEqual(exported.rows, [...firstPage.rows, ...lastPage.rows]);
    const exportedPending = await list({ p_term: 'quan tri goi', p_status: 'pending', p_export: true });
    assert.deepEqual(exportedPending.rows.map(order => order.id), [second.id]);

    await db.sql("update private.posting_orders set active_until = now() - interval '1 second' where id = $1", [first.id]);
    const ended = await list({ p_term: first.payment_code, p_status: 'ended' });
    assert.equal(ended.rows[0].id, first.id);
    assert.ok(ended.rows[0].paid_at);
    assert.equal(ended.paid_count, 1);
    assert.equal(ended.paid_total_vnd, first.amount_vnd);
  });

  it('lets only admins publish and stop selling saved drafts while preserving existing orders', async () => {
    const { company, owner } = await db.verifiedCompany(admin);
    const other = await db.verifiedCompany(admin);
    const revision = async () => (await db.one("select updated_at::text from public.platform_settings where key = 'posting_packages'")).updated_at;
    const args = {
      p_code: 'managed-30', p_name: 'Gói 30 ngày', p_price_vnd: 2000, p_max_active_jobs: 5,
      p_duration_days: 30, p_status: 'draft', p_create: true, p_expected_updated_at: await revision(),
    };
    const save = (user, fields) => db.rpc(user, 'admin_save_posting_package', { ...args, ...fields });
    const visible = async () => (await billingState(company, owner)).packages.some(pkg => pkg.code === args.p_code);
    const newCheckout = () => db.sql('select public.start_posting_checkout($1, $2, $3, $4, $5)',
      [other.company, other.owner, args.p_code, 'VCB', ACCOUNT]);

    await assert.rejects(save(owner), /Chỉ quản trị viên/);
    await assert.rejects(save(admin, { p_price_vnd: 0 }), /Giá gói/);
    await assert.rejects(save(admin, { p_status: 'active' }), /lưu nháp/);
    const directWrite = await db.q(admin, "update public.platform_settings set value = '[]' where key = 'posting_packages' returning key");
    assert.deepEqual(directWrite, []);
    await save(admin);
    assert.equal(await visible(), false);
    await assert.rejects(newCheckout(), /chưa mở bán/);
    await assert.rejects(save(admin), /Danh sách gói đã thay đổi/);
    await assert.rejects(save(admin, { p_expected_updated_at: await revision() }), /Mã gói đã được sử dụng/);

    const change = async fields => save(admin, { p_create: false, p_expected_updated_at: await revision(), ...fields });
    await change({ p_status: 'active' });
    assert.equal(await visible(), true);
    const order = await checkout(company, owner, args.p_code);
    assert.equal(order.amount_vnd, 2000);
    await change({ p_status: 'active', p_price_vnd: 5000, p_max_active_jobs: 8, p_duration_days: 60 });
    const quote = (await billingState(company, owner)).pending;
    assert.deepEqual([quote.amount_vnd, quote.max_active_jobs, quote.duration_days], [2000, 5, 30]);

    await change({ p_status: 'stopped', p_price_vnd: 5000, p_max_active_jobs: 8, p_duration_days: 60 });
    assert.equal(await visible(), false);
    await assert.rejects(newCheckout(), /chưa mở bán/);
    assert.equal((await billingState(company, owner)).pending.id, order.id);
    await change({ p_status: 'active', p_price_vnd: 5000, p_max_active_jobs: 8, p_duration_days: 60 });
    await newCheckout();
    assert.equal((await billingState(other.company, other.owner)).pending.amount_vnd, 5000);
    const audit = await db.sql("select action from public.audit_logs where target_id = $1 order by created_at", [args.p_code]);
    assert.deepEqual(audit.map(row => row.action), [
      'posting_package.create', 'posting_package.active', 'posting_package.update', 'posting_package.stopped', 'posting_package.active',
    ]);

    const free = { p_code: 'free', p_name: 'Miễn phí', p_price_vnd: 0, p_max_active_jobs: 8, p_duration_days: null, p_status: 'active' };
    await assert.rejects(change({ ...free, p_status: 'stopped' }), /chỉ cho phép sửa hạn mức/);
    await change(free);
    assert.equal((await db.one('select private.posting_limit($1) as result', [other.company])).result, 8);
  });
});
