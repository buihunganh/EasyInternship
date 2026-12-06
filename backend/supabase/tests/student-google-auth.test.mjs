import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDb } from './harness.mjs';

let db;
let users;
const hook = 'private.student_google_access_token(jsonb)';
const callHook = (userId, method, claims) => db.raw.transaction(async tx => {
  await tx.exec('set local role supabase_auth_admin');
  const { rows: [{ result }] } = await tx.query('select private.student_google_access_token($1::jsonb) as result',
    [JSON.stringify({ user_id: userId, authentication_method: method, claims })]);
  return result;
});

before(async () => {
  db = await createDb({ seed: false });
  users = {
    student: await db.createUser(),
    employer: await db.createUser({ role: 'employer' }),
    officer: await db.createUser({ role: 'university_officer' }),
    admin: await db.makeAdmin(),
    suspended: await db.createUser(),
  };
  await db.sql("update public.profiles set status = 'suspended' where id = $1", [users.suspended]);
});
after(async () => { await db?.raw.close(); });

describe('student-only Google sign-in', () => {
  const oauthClaims = { role: 'authenticated', amr: [{ method: 'oauth', timestamp: 1 }] };
  const denied = { error: { http_code: 403, message: 'google_student_only' } };

  it('preserves the claims for an active student signing in with Google', async () => {
    assert.deepEqual(await callHook(users.student, 'oauth', oauthClaims), { claims: oauthClaims });
  });

  it('rejects OAuth for employers, officers, admins, suspended students and missing profiles', async () => {
    for (const id of [users.employer, users.officer, users.admin, users.suspended, randomUUID()]) {
      assert.deepEqual(await callHook(id, 'oauth', { role: 'authenticated' }), denied);
    }
  });

  it('checks the original authentication method when an OAuth session is refreshed', async () => {
    assert.deepEqual(await callHook(users.employer, 'token_refresh', oauthClaims), denied);
    assert.deepEqual(await callHook(users.student, 'token_refresh', oauthClaims), { claims: oauthClaims });
  });

  it('preserves password and recovery claims even when an account has a linked Google identity', async () => {
    const claims = { app_metadata: { providers: ['email', 'google'] }, amr: [{ method: 'password' }] };
    for (const method of ['password', 'recovery', 'token_refresh']) {
      assert.deepEqual(await callHook(users.employer, method, claims), { claims });
    }
  });

  it('runs only as the Supabase Auth role, without public execution grants', async () => {
    for (const role of ['anon', 'authenticated', 'supabase_auth_admin']) {
      const { permitted } = await db.one('select has_function_privilege($1, $2, $3) as permitted', [role, hook, 'EXECUTE']);
      assert.equal(permitted, role === 'supabase_auth_admin');
    }
  });
});
