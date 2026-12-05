import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rejects } from './harness.mjs';

test('only the server can reserve Gemini writing requests for each active role', async () => {
  const db = await createDb();
  try {
    const employer = await db.createUser({ role: 'employer' });
    const other = await db.createUser({ role: 'employer' });
    const student = await db.createUser({ role: 'student' });
    const sql = 'select public.reserve_ai_writing_request($1, $2) as reservation';
    const reserve = (id, feature = 'job-description') => db.raw.transaction(async tx => {
      await tx.exec('set local role service_role');
      return (await tx.query(sql, [id, feature])).rows[0].reservation;
    });

    await rejects(db.q(null, sql, [employer, 'job-description']), /permission denied/);
    await rejects(db.q(employer, sql, [employer, 'job-description']), /permission denied/);
    assert.equal(await reserve(student), 'forbidden');
    assert.equal(await reserve(employer, 'cv-summary'), 'forbidden');
    assert.equal(await reserve(employer, 'unknown'), 'forbidden');
    assert.deepEqual((await Promise.all([reserve(employer), reserve(employer)])).sort(), ['allowed', 'rate_limited']);
    assert.equal(await reserve(other), 'allowed');
    assert.equal(await reserve(student, 'cv-summary'), 'allowed');
    await db.sql(`update public.profiles set status = 'suspended' where id = $1`, [employer]);
    assert.equal(await reserve(employer), 'forbidden');
  } finally {
    await db.raw.close();
  }
});
