import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rejects } from './harness.mjs';

const future = days => new Date(Date.now() + days * 864e5).toISOString();
const today = (days = 1) => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);

async function setup() {
  const db = await createDb();
  const admin = await db.makeAdmin('admin-ats@example.com');
  const { owner, company } = await db.verifiedCompany(admin);
  const job = await db.activeJob(admin, owner, company);
  const student = await db.studentWithCv();
  const [{ apply_to_job: app }] = await db.rpc(student, 'apply_to_job', { p_job: job });
  const stages = Object.fromEntries((await db.sql('select id, kind, name from public.pipeline_stages where job_id = $1', [job])).map(s => [s.kind, s]));
  const stageOf = async () => (await db.one('select s.kind from public.applications a join public.pipeline_stages s on s.id = a.stage_id where a.id = $1', [app])).kind;
  const statusOf = async () => (await db.one('select status from public.applications where id = $1', [app])).status;
  return { db, owner, company, job, student, app, stages, stageOf, statusOf };
}

test('default columns get their role; custom and duplicate columns get none', async () => {
  const { db, owner, job, stages } = await setup();
  try {
    assert.deepEqual(Object.keys(stages).sort(), ['hired', 'interview', 'new', 'offer', 'screening']);
    await db.q(owner, 'insert into public.pipeline_stages (job_id, name, position) values ($1, $2, 5), ($1, $3, 6)', [job, 'Test kỹ thuật', 'Phỏng vấn vòng 2']);
    const extra = await db.sql(`select name, kind from public.pipeline_stages where job_id = $1 and position >= 5 order by position`, [job]);
    assert.deepEqual(extra.map(s => s.kind), [null, null], 'custom column and a second interview column have no role');
    // The names the candidates page uses when a job has no columns are recognised too
    assert.deepEqual((await db.sql(`select private.stage_kind_for(n) as k from unnest(array['Hồ sơ mới nộp','Sàng lọc & Test','Phỏng vấn','Đã gửi thư mời','Đã nhận việc']) n`)).map(r => r.k),
      ['new', 'screening', 'interview', 'offer', 'hired']);
  } finally { await db.raw.close(); }
});

test('the card follows the status through interview, offer and hire', async () => {
  const { db, owner, student, app, stageOf } = await setup();
  try {
    assert.equal(await stageOf(), 'new');
    await db.rpc(owner, 'update_application_status', { p_application: app, p_status: 'shortlisted' });
    assert.equal(await stageOf(), 'screening');
    await db.rpc(owner, 'schedule_interview', { p_application: app, p_scheduled_at: future(3), p_meeting_url: 'https://meet.example.com/x' });
    assert.equal(await stageOf(), 'interview');
    const [{ send_offer: offer }] = await db.rpc(owner, 'send_offer', { p_application: app, p_start_date: today(10), p_expires_at: future(5) });
    assert.equal(await stageOf(), 'offer');
    await db.rpc(student, 'respond_offer', { p_offer: offer, p_accept: true });
    assert.equal(await stageOf(), 'hired', 'an accepted offer lands in "Đã tuyển" without a manual move');
  } finally { await db.raw.close(); }
});

test('status changes never pull a card back; a hire always moves it', async () => {
  const { db, owner, student, app, stages, stageOf } = await setup();
  try {
    await db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: stages.offer.id });
    await db.rpc(owner, 'schedule_interview', { p_application: app, p_scheduled_at: future(2), p_meeting_url: 'https://meet.example.com/y' });
    assert.equal(await stageOf(), 'offer', 'interviewing does not move the card back from "Offer"');
    // The "Đã tuyển" column is reached only by accepting an offer (20261207080000_recruiting_stage_move_rules)
    await rejects(db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: stages.hired.id }), /nhận offer/);
    const [{ send_offer: offer }] = await db.rpc(owner, 'send_offer', { p_application: app, p_start_date: today(7), p_expires_at: future(5) });
    assert.equal(await stageOf(), 'offer', 'offered keeps the card in "Offer"');
    await db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: stages.screening.id });
    await db.rpc(student, 'respond_offer', { p_offer: offer, p_accept: true });
    assert.equal(await stageOf(), 'hired');
  } finally { await db.raw.close(); }
});

test('moving a card keeps its note and marks a new application as passed screening', async () => {
  const { db, owner, student, company, app, stages, statusOf } = await setup();
  try {
    await db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: stages.screening.id, p_note: 'CV tốt, mời làm bài test' });
    assert.equal(await statusOf(), 'shortlisted');
    let notes = (await db.sql('select to_status, note from public.application_status_history where application_id = $1 order by id', [app])).map(h => `${h.to_status}|${h.note ?? ''}`);
    assert.ok(notes.includes('shortlisted|Chuyển sang vòng "Sàng lọc CV": CV tốt, mời làm bài test'), JSON.stringify(notes));

    await db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: stages.interview.id, p_note: 'Hẹn phỏng vấn tuần sau' });
    assert.equal(await statusOf(), 'shortlisted', 'a column move alone does not invent an interview');
    notes = (await db.sql('select from_status, to_status, note from public.application_status_history where application_id = $1 order by id desc limit 1', [app]));
    assert.deepEqual(notes[0], { from_status: 'shortlisted', to_status: 'shortlisted', note: 'Chuyển sang vòng "Phỏng vấn": Hẹn phỏng vấn tuần sau' });

    await db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: stages.new.id });
    assert.equal(await statusOf(), 'shortlisted', 'moving back to the first column changes no status');

    // Permissions unchanged: the student and other companies cannot move cards; foreign columns are refused
    await rejects(db.rpc(student, 'move_application_stage', { p_application: app, p_stage: stages.offer.id }), /không có quyền/);
    const admin2 = await db.makeAdmin('admin-ats2@example.com');
    const { owner: other, company: otherCompany } = await db.verifiedCompany(admin2);
    const otherJob = await db.activeJob(admin2, other, otherCompany);
    const [{ id: foreign }] = await db.sql('select id from public.pipeline_stages where job_id = $1 limit 1', [otherJob]);
    await rejects(db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: foreign }), /không thuộc tin/);
    await rejects(db.rpc(other, 'move_application_stage', { p_application: app, p_stage: stages.offer.id }), /không có quyền/);
    assert.ok(company);
  } finally { await db.raw.close(); }
});

test('an offer or the end of an application closes open interviews', async () => {
  const { db, owner, student, app } = await setup();
  try {
    await db.rpc(owner, 'schedule_interview', { p_application: app, p_scheduled_at: future(3), p_meeting_url: 'https://meet.example.com/z' });
    const [{ id: iv }] = await db.sql('select id from public.interviews where application_id = $1', [app]);
    const [{ send_offer: offer }] = await db.rpc(owner, 'send_offer', { p_application: app, p_start_date: today(10), p_expires_at: future(5) });
    assert.equal((await db.one('select status from public.interviews where id = $1', [iv])).status, 'cancelled', 'a future interview is moot once an offer is sent');
    await rejects(db.rpc(student, 'respond_interview', { p_interview: iv, p_rsvp: 'declined' }), /không còn hiệu lực/);
    await db.rpc(student, 'respond_offer', { p_offer: offer, p_accept: true });
    assert.equal((await db.one('select status from public.applications where id = $1', [app])).status, 'hired');

    // A past interview is "completed" when the offer goes out
    const second = await setup();
    await second.db.rpc(second.owner, 'schedule_interview', { p_application: second.app, p_scheduled_at: future(2), p_meeting_url: 'https://meet.example.com/w' });
    await second.db.sql(`update public.interviews set scheduled_at = now() - interval '1 day' where application_id = $1`, [second.app]);
    await second.db.rpc(second.owner, 'send_offer', { p_application: second.app, p_start_date: today(10), p_expires_at: future(5) });
    assert.equal((await second.db.one('select status from public.interviews where application_id = $1', [second.app])).status, 'completed');
    await second.db.raw.close();
  } finally { await db.raw.close(); }
});

test('only an empty column the company added can be deleted; deleting a draft job still works', async () => {
  const { db, owner, job, app, stages } = await setup();
  try {
    await rejects(db.q(owner, 'delete from public.pipeline_stages where id = $1', [stages.offer.id]), /mặc định/);
    await db.q(owner, 'insert into public.pipeline_stages (job_id, name, position) values ($1, $2, 3)', [job, 'Bài test kỹ thuật']);
    const [{ id: custom }] = await db.sql(`select id from public.pipeline_stages where job_id = $1 and name = 'Bài test kỹ thuật'`, [job]);
    await db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: custom });
    await rejects(db.q(owner, 'delete from public.pipeline_stages where id = $1', [custom]), /đang có ứng viên/);
    await db.rpc(owner, 'move_application_stage', { p_application: app, p_stage: stages.screening.id });
    await db.q(owner, 'delete from public.pipeline_stages where id = $1', [custom]);
    assert.equal((await db.sql('select 1 from public.pipeline_stages where id = $1', [custom])).length, 0);

    // A draft job with its default columns can still be deleted
    const [{ id: draft }] = await db.sql(`insert into public.jobs (company_id, title, description, deadline) select company_id, 'Nháp xoá', 'Mô tả công việc đủ dài cho bản nháp.', current_date + 10 from public.jobs where id = $1 returning id`, [job]);
    await db.sql(`insert into public.pipeline_stages (job_id, name, position) values ($1, 'Ứng tuyển mới', 0), ($1, 'Offer', 1)`, [draft]);
    await db.sql('delete from public.jobs where id = $1', [draft]);
    assert.equal((await db.sql('select 1 from public.pipeline_stages where job_id = $1', [draft])).length, 0);
  } finally { await db.raw.close(); }
});
