import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const future = days => new Date(Date.now() + days * 864e5).toISOString();

test('company notifications name the candidate, the job and the reason, and open that job', async () => {
  const db = await createDb();
  try {
    const admin = await db.makeAdmin('admin-notif@example.com');
    const { owner, company } = await db.verifiedCompany(admin);
    const job = await db.activeJob(admin, owner, company);
    const [{ title }] = await db.sql('select title from public.jobs where id = $1', [job]);
    const latest = async () => (await db.sql(`select title, body, link from public.notifications where user_id = $1 order by created_at desc, id desc limit 1`, [owner]))[0];

    const a = await db.studentWithCv({ full_name: 'Nguyễn Văn An' });
    const [{ apply_to_job: appA }] = await db.rpc(a, 'apply_to_job', { p_job: job });
    let n = await latest();
    assert.equal(n.title, 'Ứng viên mới: Nguyễn Văn An');
    assert.equal(n.body, title);
    assert.equal(n.link, `/pages/candidates/?job=${job}&application=${appA}`);

    const [{ schedule_interview: iv }] = await db.rpc(owner, 'schedule_interview', { p_application: appA, p_scheduled_at: future(3), p_meeting_url: 'https://meet.example.com/n' });
    await db.rpc(a, 'respond_interview', { p_interview: iv, p_rsvp: 'reschedule_requested', p_note: 'Em bận thi', p_proposed_at: future(4) });
    n = await latest();
    assert.equal(n.title, 'Nguyễn Văn An đề xuất dời lịch phỏng vấn');
    assert.ok(n.body.startsWith(`${title} · Giờ mới: `) && /\d\d:\d\d \d\d\/\d\d\/\d{4} · Em bận thi$/.test(n.body), n.body);
    assert.equal(n.link, `/pages/candidates/?job=${job}&application=${appA}`);
    await db.rpc(a, 'respond_interview', { p_interview: iv, p_rsvp: 'accepted' });
    assert.equal((await latest()).title, 'Nguyễn Văn An đã xác nhận lịch phỏng vấn');

    const [{ send_offer: offer }] = await db.rpc(owner, 'send_offer', { p_application: appA, p_start_date: future(10).slice(0, 10), p_expires_at: future(5) });
    await db.rpc(a, 'respond_offer', { p_offer: offer, p_accept: true });
    n = await latest();
    assert.deepEqual([n.title, n.body], ['Nguyễn Văn An đã chấp nhận offer', title]);

    const b = await db.studentWithCv({ full_name: 'Trần Thị Bình' });
    const [{ apply_to_job: appB }] = await db.rpc(b, 'apply_to_job', { p_job: job });
    await db.rpc(b, 'withdraw_application', { p_application: appB, p_reason: 'Đã nhận nơi khác' });
    n = await latest();
    assert.deepEqual([n.title, n.body], ['Trần Thị Bình đã rút hồ sơ', `${title} · Lý do: Đã nhận nơi khác`]);
    assert.equal(n.link, `/pages/candidates/?job=${job}&application=${appB}`);
  } finally { await db.raw.close(); }
});
