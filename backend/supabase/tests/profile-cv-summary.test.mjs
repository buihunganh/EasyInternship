import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rejects } from './harness.mjs';

test('only the server can reserve Gemini requests for active students within quota', async () => {
  const db = await createDb();
  try {
    const student = await db.createUser({ role: 'student' });
    const other = await db.createUser({ role: 'student' });
    const employer = await db.createUser({ role: 'employer' });
    const sql = 'select public.reserve_cv_summary_request($1) as reservation';
    const reserve = id => db.raw.transaction(async tx => {
      await tx.exec('set local role service_role');
      return (await tx.query(sql, [id])).rows[0].reservation;
    });

    await rejects(db.q(null, sql, [student]), /permission denied/);
    await rejects(db.q(student, sql, [student]), /permission denied/);
    assert.equal(await reserve(employer), 'forbidden');
    assert.deepEqual((await Promise.all([reserve(student), reserve(student)])).sort(), ['allowed', 'rate_limited']);
    assert.equal(await reserve(other), 'allowed');

    await db.sql(`update private.ai_writing_requests set last_requested_at = now() - interval '31 seconds',
      daily_count = 19 where user_id = $1 and feature = 'cv-summary'`, [student]);
    assert.equal(await reserve(student), 'allowed');
    await db.sql(`update private.ai_writing_requests set last_requested_at = now() - interval '31 seconds'
      where user_id = $1 and feature = 'cv-summary'`, [student]);
    assert.equal(await reserve(student), 'rate_limited');
    await db.sql(`update private.ai_writing_requests set request_day = request_day - 1
      where user_id = $1 and feature = 'cv-summary'`, [student]);
    assert.equal(await reserve(student), 'allowed');
    assert.equal((await db.one("select daily_count from private.ai_writing_requests where user_id = $1 and feature = 'cv-summary'", [student])).daily_count, 1);

    await db.sql(`update public.profiles set status = 'suspended' where id = $1`, [student]);
    assert.equal(await reserve(student), 'forbidden');
  } finally {
    await db.raw.close();
  }
});
