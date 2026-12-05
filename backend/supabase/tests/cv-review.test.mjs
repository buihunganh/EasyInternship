import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rejects } from './harness.mjs';

const hex = c => c.repeat(64);

/** Run one statement as service_role (what the cv-review Edge Function uses). */
function asService(db, sql, params = []) {
  return db.raw.transaction(async tx => {
    await tx.exec('set local role service_role');
    return (await tx.query(sql, params)).rows;
  });
}

function review(fields) {
  return {
    cv_kind: 'builder', cv_fingerprint: hex('a'), job_fingerprint: hex('b'), prompt_version: 1, model: 'gemini-test',
    score: 70, skill_score: 60, fit_score: 78,
    result: { overall_comment: 'Ổn', improvements: [{ section: 'projects', action: 'Thêm dự án React' }], recruiter_summary: 'Tóm tắt' },
    ...fields,
  };
}

const store = (db, value, replace = false) =>
  asService(db, 'select * from public.store_cv_review($1::jsonb, $2)', [JSON.stringify(value), replace]).then(rows => rows[0]);

async function setup() {
  const db = await createDb();
  const admin = await db.makeAdmin('admin-cvr@example.com');
  const { owner, company } = await db.verifiedCompany(admin);
  const { owner: otherOwner } = await db.verifiedCompany(admin);
  const job = await db.activeJob(admin, owner, company);
  const student = await db.studentWithCv();
  const other = await db.studentWithCv();
  const { id: cv } = await db.one('select id from public.cvs where student_id = $1', [student]);
  const { id: otherCv } = await db.one('select id from public.cvs where student_id = $1', [other]);
  return { db, admin, owner, otherOwner, company, job, student, other, cv, otherCv };
}

test('previews are private to the student and cached per CV and job', async () => {
  const { db, admin, owner, job, student, other, cv, otherCv } = await setup();
  try {
    const first = await store(db, review({ job_id: job, student_id: student, cv_id: cv }));
    assert.equal(first.score, 70);
    const second = await store(db, review({ job_id: job, student_id: student, cv_id: cv, score: 82, cv_fingerprint: hex('c') }));
    assert.equal(second.score, 82);
    assert.equal((await db.sql('select count(*)::int as n from public.cv_job_reviews where cv_id = $1', [cv]))[0].n, 1, 'preview replaced, not duplicated');

    assert.equal((await db.q(student, 'select score from public.cv_job_reviews')).length, 1);
    assert.equal((await db.q(other, 'select score from public.cv_job_reviews')).length, 0);
    assert.equal((await db.q(owner, 'select score from public.cv_job_reviews')).length, 0, 'recruiters never read the table');
    assert.equal((await db.q(admin, 'select score from public.cv_job_reviews')).length, 1);
    await rejects(db.q(null, 'select score from public.cv_job_reviews'), /permission denied/);

    // Only the server writes, and a review must belong to the CV owner
    await rejects(db.q(student, `insert into public.cv_job_reviews (job_id, student_id, cv_id, cv_kind, cv_fingerprint, job_fingerprint,
      prompt_version, model, score, fit_score, result) values ($1, $2, $3, 'builder', $4, $4, 1, 'x', 100, 100, '{}')`,
      [job, student, cv, hex('d')]), /permission denied/);
    await rejects(db.q(student, 'update public.cv_job_reviews set score = 100'), /permission denied/);
    await rejects(db.q(student, `select public.store_cv_review('{}'::jsonb)`), /permission denied/);
    await rejects(store(db, review({ job_id: job, student_id: student, cv_id: otherCv })), /CV không khớp/);
  } finally {
    await db.raw.close();
  }
});

test('application reviews reach the hiring company without student-only advice', async () => {
  const { db, owner, otherOwner, job, student, other, cv } = await setup();
  try {
    const [{ apply_to_job: application }] = await db.rpc(student, 'apply_to_job', { p_job: job });
    const [{ apply_to_job: otherApplication }] = await db.rpc(other, 'apply_to_job', { p_job: job });

    await rejects(store(db, review({ job_id: job, student_id: other, cv_id: cv, application_id: application })), /không khớp/);
    const kept = await store(db, review({ job_id: job, student_id: student, cv_id: cv, application_id: application, score: 64 }));
    const again = await store(db, review({ job_id: job, student_id: student, cv_id: cv, application_id: application, score: 99 }));
    assert.equal(again.id, kept.id, 'idempotent without p_replace');
    assert.equal(again.score, 64);
    const rescored = await store(db, review({ job_id: job, student_id: student, cv_id: cv, application_id: application, score: 75 }), true);
    assert.equal(rescored.score, 75);

    const rows = await db.rpc(owner, 'application_reviews', { p_job: job });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].application_id, application);
    assert.equal(rows[0].score, 75);
    assert.equal(rows[0].result.improvements, undefined, 'improvements are for the student only');
    assert.equal(rows[0].result.recruiter_summary, 'Tóm tắt');
    assert.ok(!rows.some(r => r.application_id === otherApplication));

    await rejects(db.rpc(otherOwner, 'application_reviews', { p_job: job }), /không có quyền/);
    await rejects(db.rpc(student, 'application_reviews', { p_job: job }), /không có quyền/);
    await rejects(db.rpc(null, 'application_reviews', { p_job: job }), /permission denied/);

    // The student still sees the review of their own application, with the advice
    const [mine] = await db.q(student, 'select result from public.cv_job_reviews where application_id = $1', [application]);
    assert.equal(mine.result.improvements.length, 1);
  } finally {
    await db.raw.close();
  }
});

test('deleting a CV drops its previews but keeps application reviews', async () => {
  const { db, job, student, cv, admin, owner, company } = await setup();
  try {
    const job2 = await db.activeJob(admin, owner, company, { title: 'Thực tập sinh Backend' });
    const [{ apply_to_job: application }] = await db.rpc(student, 'apply_to_job', { p_job: job });
    await store(db, review({ job_id: job2, student_id: student, cv_id: cv }));
    await store(db, review({ job_id: job, student_id: student, cv_id: cv, application_id: application }));

    await db.q(student, 'delete from public.cvs where id = $1', [cv]);
    const left = await db.sql('select application_id, cv_id from public.cv_job_reviews');
    assert.deepEqual(left, [{ application_id: application, cv_id: null }]);
  } finally {
    await db.raw.close();
  }
});

test('the application trigger does not block applying when Vault is not configured', async () => {
  const { db, job, student } = await setup();
  try {
    const [{ apply_to_job: application }] = await db.rpc(student, 'apply_to_job', { p_job: job });
    assert.ok(application);
  } finally {
    await db.raw.close();
  }
});

test('per-feature quotas and the per-company cap', async () => {
  const { db, owner, company, student } = await setup();
  try {
    const sql = 'select public.reserve_ai_writing_request($1, $2) as r';
    const reserve = async (id, feature) => (await asService(db, sql, [id, feature]))[0].r;
    await rejects(db.q(student, sql, [student, 'cv-review']), /permission denied/);

    assert.equal(await reserve(owner, 'cv-review'), 'forbidden');
    assert.equal(await reserve(student, 'cv-review-employer'), 'forbidden');
    assert.equal(await reserve(student, 'cv-review'), 'allowed');
    assert.equal(await reserve(student, 'cv-review'), 'rate_limited', '10 s cooldown');
    assert.equal(await reserve(owner, 'cv-review-employer'), 'allowed');

    // Cooldown passed: allowed until the daily limit, then rate limited
    const age = `update private.ai_writing_requests set last_requested_at = last_requested_at - interval '11 seconds' where user_id = $1`;
    await db.sql(age, [student]);
    assert.equal(await reserve(student, 'cv-review'), 'allowed');
    await db.sql(`update private.ai_writing_requests set daily_count = 30, last_requested_at = now() - interval '1 minute' where user_id = $1 and feature = 'cv-review'`, [student]);
    assert.equal(await reserve(student, 'cv-review'), 'rate_limited', '30 per day');

    // The earlier features keep 30 s / 20 per day
    assert.equal(await reserve(student, 'cv-summary'), 'allowed');
    await db.sql(`update private.ai_writing_requests set last_requested_at = now() - interval '20 seconds' where user_id = $1 and feature = 'cv-summary'`, [student]);
    assert.equal(await reserve(student, 'cv-summary'), 'rate_limited', 'cv-summary keeps its 30 s cooldown');

    const cap = 'select public.reserve_company_review($1, 2) as r';
    await rejects(db.q(owner, cap, [company]), /permission denied/);
    assert.equal((await asService(db, cap, [company]))[0].r, 'allowed');
    assert.equal((await asService(db, cap, [company]))[0].r, 'allowed');
    assert.equal((await asService(db, cap, [company]))[0].r, 'rate_limited');
  } finally {
    await db.raw.close();
  }
});

test('jobs.content_updated_at moves with the reviewed fields and skills, not with counters', async () => {
  const { db, owner, job } = await setup();
  try {
    const at = async () => (await db.one('select content_updated_at as t from public.jobs where id = $1', [job])).t.getTime();
    const before = await at();
    await db.sql('update public.jobs set view_count = view_count + 5, application_count = application_count + 1 where id = $1', [job]);
    assert.equal(await at(), before, 'counters do not touch it');
    await db.sql(`select pg_sleep(0.01)`);
    await db.sql(`update public.jobs set city = 'Hà Nội' where id = $1`, [job]);
    const afterCity = await at();
    assert.ok(afterCity > before, 'a reviewed field touches it');
    await db.sql(`select pg_sleep(0.01)`);
    const [{ ensure_skill: skill }] = await db.rpc(owner, 'ensure_skill', { p_name: 'React' });
    await db.q(owner, 'insert into public.job_skills (job_id, skill_id) values ($1, $2)', [job, skill]);
    assert.ok(await at() > afterCity, 'a skill change touches it');
    assert.equal((await db.one('select status from public.jobs where id = $1', [job])).status, 'active', 'no re-moderation for a skill or city edit');
  } finally {
    await db.raw.close();
  }
});

test('store_cv_review keeps the freshness timestamps and claims serialize application reviews', async () => {
  const { db, job, student, cv } = await setup();
  try {
    const t = '2026-12-06T01:02:03.000Z';
    const row = await store(db, review({ job_id: job, student_id: student, cv_id: cv, cv_updated_at: t, job_content_at: t }));
    assert.equal(new Date(row.cv_updated_at).toISOString(), t);
    const t2 = '2026-12-07T00:00:00.000Z';
    const replaced = await store(db, review({ job_id: job, student_id: student, cv_id: cv, cv_updated_at: t2, job_content_at: t2 }));
    assert.equal(new Date(replaced.job_content_at).toISOString(), t2);

    const [{ apply_to_job: application }] = await db.rpc(student, 'apply_to_job', { p_job: job });
    const claim = async () => (await asService(db, 'select public.claim_cv_review($1) as ok', [application]))[0].ok;
    await rejects(db.q(student, 'select public.claim_cv_review($1)', [application]), /permission denied/);
    assert.equal(await claim(), true);
    assert.equal(await claim(), false, 'a second caller waits');
    await db.sql(`update private.cv_review_claims set claimed_at = now() - interval '4 minutes'`);
    assert.equal(await claim(), true, 'an abandoned claim can be taken over');
    await asService(db, 'select public.release_cv_review($1)', [application]);
    assert.equal(await claim(), true, 'released');
  } finally {
    await db.raw.close();
  }
});
