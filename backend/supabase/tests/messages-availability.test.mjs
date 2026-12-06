import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rejects } from './harness.mjs';

const future = hours => new Date(Date.now() + hours * 36e5).toISOString();

test('the student sends free time slots as a card; only while the application can still get an interview', async () => {
  const db = await createDb();
  try {
    const admin = await db.makeAdmin('admin-avail@example.com');
    const { owner, company } = await db.verifiedCompany(admin);
    const job = await db.activeJob(admin, owner, company);
    const student = await db.studentWithCv();
    const [{ apply_to_job: app }] = await db.rpc(student, 'apply_to_job', { p_job: job });
    const [{ start_conversation: conv }] = await db.rpc(owner, 'start_conversation', { p_with_user: student, p_company: company });
    const send = (user, slots, note) => db.rpc(user, 'propose_interview_times', { p_conversation: conv, p_slots: slots, p_note: note ?? null });

    // Slot rules: 1–3 distinct future slots within 60 days
    await rejects(send(student, []), /từ 1 đến 3/);
    await rejects(send(student, [future(24), future(48), future(72), future(96)]), /từ 1 đến 3/);
    await rejects(send(student, [future(-1)]), /tương lai/);
    await rejects(send(student, [future(24 * 61)]), /60 ngày/);
    // The recruiter is not the one with an application here
    await rejects(send(owner, [future(24)]), /chưa ứng tuyển/);
    const stranger = await db.studentWithCv();
    await rejects(send(stranger, [future(24)]), /Không tìm thấy cuộc trò chuyện/);

    const a = future(26), b = future(50);
    const [{ propose_interview_times: msg }] = await send(student, [b, a, a], '  Em rảnh buổi sáng  ');
    const row = await db.one('select kind, sender_id, body, metadata from public.messages where id = $1', [msg]);
    assert.equal(row.kind, 'availability');
    assert.equal(row.sender_id, student);
    assert.match(row.body, /^Lịch rảnh để phỏng vấn: /);
    assert.equal(row.metadata.slots.length, 2, 'duplicates are dropped');
    assert.ok(new Date(row.metadata.slots[0]) < new Date(row.metadata.slots[1]), 'slots are sorted');
    assert.equal(row.metadata.note, 'Em rảnh buổi sáng');
    assert.equal(row.metadata.application_id, app);
    assert.equal(row.metadata.job_id, job);
    const notes = await db.sql(`select link from public.notifications where user_id = $1 and type = 'interview_rsvp'`, [owner]);
    assert.ok(notes.some(n => n.link.includes(conv)), 'the company is notified with a link to the chat');
    assert.match((await db.one('select last_message_preview from public.conversations where id = $1', [conv])).last_message_preview, /Lịch rảnh/);

    // The student cannot forge the card through a plain insert, nor edit it afterwards
    await rejects(db.q(student, `insert into public.messages (conversation_id, kind, body) values ($1, 'availability', 'x')`, [conv]));
    await db.q(student, `update public.messages set body = 'đã sửa' where id = $1`, [msg]).catch(() => {});
    assert.match((await db.one('select body from public.messages where id = $1', [msg])).body, /^Lịch rảnh/);

    // With an interview scheduled, the invite card's "Đổi lịch khác" is the way to ask for another time
    const slot = row.metadata.slots[0];
    await db.rpc(owner, 'schedule_interview', { p_application: app, p_scheduled_at: slot, p_meeting_url: 'https://meet.example.com/a' });
    await rejects(send(student, [future(80)]), /Đổi lịch khác/);

    // After an offer the card is no longer needed
    await db.rpc(owner, 'send_offer', { p_application: app, p_start_date: future(24 * 10).slice(0, 10), p_expires_at: future(24 * 5) });
    await rejects(send(student, [future(80)]), /qua bước phỏng vấn/);
  } finally { await db.raw.close(); }
});
