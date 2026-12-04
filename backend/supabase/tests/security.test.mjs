// Security hardening (migration …13_security_hardening): storage path ownership, frozen CV files,
// anonymous post attachments, verified GPKD files, profiles.last_seen_at (presence heartbeat).
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rejects } from './harness.mjs';

let db, admin, owner, company, job;
before(async () => {
  db = await createDb();
  admin = await db.makeAdmin('admin@example.com');
  ({ owner, company } = await db.verifiedCompany(admin));
  job = await db.activeJob(admin, owner, company);
});

describe('storage path ownership', () => {
  it('a public CV row cannot expose another student\'s private file', async () => {
    const victim = await db.createUser();
    const attacker = await db.createUser();
    const path = `${victim}/private.pdf`;
    await db.q(victim, `insert into storage.objects (bucket_id, name) values ('cvs', $1)`, [path]);
    await db.q(attacker, `insert into public.cvs (title, source, file_path, is_public) values ('x', 'upload', $1, true)`, [path]);
    assert.equal((await db.q(null, `select * from storage.objects where name = $1`, [path])).length, 0, 'guest');
    assert.equal((await db.q(attacker, `select * from storage.objects where name = $1`, [path])).length, 0, 'attacker');
    assert.equal((await db.q(victim, `select * from storage.objects where name = $1`, [path])).length, 1, 'owner');
  });

  it('a public CV still exposes its own file', async () => {
    const student = await db.createUser();
    const path = `${student}/public.pdf`;
    await db.q(student, `insert into storage.objects (bucket_id, name) values ('cvs', $1)`, [path]);
    await db.q(student, `insert into public.cvs (title, source, file_path, is_public) values ('x', 'upload', $1, true)`, [path]);
    assert.equal((await db.q(null, `select * from storage.objects where name = $1`, [path])).length, 1);
  });

  it('applying with another student\'s file path does not hand that file to the company', async () => {
    const victim = await db.createUser();
    const attacker = await db.studentWithCv();
    const path = `${victim}/private2.pdf`;
    await db.q(victim, `insert into storage.objects (bucket_id, name) values ('cvs', $1)`, [path]);
    await db.q(attacker, `update public.cvs set file_path = $1 where student_id = $2`, [path, attacker]);
    await db.rpc(attacker, 'apply_to_job', { p_job: job });
    assert.equal((await db.q(owner, `select * from storage.objects where name = $1`, [path])).length, 0);
  });
});

describe('frozen files (BR-22, BR-45)', () => {
  it('a CV file referenced by an application cannot be overwritten', async () => {
    const student = await db.createUser();
    const path = `${student}/sent.pdf`;
    await db.q(student, `insert into storage.objects (bucket_id, name, metadata) values ('cvs', $1, '{"v":1}')`, [path]);
    await db.q(student, `insert into public.cvs (title, source, file_path, is_default) values ('PDF', 'upload', $1, true)`, [path]);
    await db.rpc(student, 'apply_to_job', { p_job: job });
    await db.q(student, `update storage.objects set metadata = '{"v":2}' where bucket_id = 'cvs' and name = $1`, [path]);
    assert.deepEqual((await db.one(`select metadata from storage.objects where name = $1`, [path])).metadata, { v: 1 });
  });

  it('an unused CV file can still be replaced', async () => {
    const student = await db.createUser();
    const path = `${student}/draft.pdf`;
    await db.q(student, `insert into storage.objects (bucket_id, name, metadata) values ('cvs', $1, '{"v":1}')`, [path]);
    await db.q(student, `update storage.objects set metadata = '{"v":2}' where bucket_id = 'cvs' and name = $1`, [path]);
    assert.deepEqual((await db.one(`select metadata from storage.objects where name = $1`, [path])).metadata, { v: 2 });
  });

  it('a verified GPKD file cannot be deleted by the company', async () => {
    const path = `${company}/gpkd.pdf`;
    await db.q(owner, `insert into storage.objects (bucket_id, name) values ('company-documents', $1)`, [path]);
    await db.sql(`insert into public.company_documents (company_id, doc_type, file_path, status) values ($1, 'business_license', $2, 'verified')`, [company, path]);
    await db.q(owner, `delete from storage.objects where bucket_id = 'company-documents' and name = $1`, [path]);
    assert.equal((await db.sql(`select * from storage.objects where name = $1`, [path])).length, 1);
  });
});

describe('anonymous posts (BR-35)', () => {
  it('an anonymous post cannot carry an attachment (the path names the author)', async () => {
    const student = await db.studentWithCv();
    await rejects(db.q(student, `insert into public.posts (type, body, is_anonymous, attachment_path) values ('question', 'x', true, $1)`, [`${student}/a.pdf`]), /posts_anonymous_no_attachment/);
  });

  it('post_feed never returns an anonymous post\'s attachment path', async () => {
    const student = await db.studentWithCv();
    const [{ id }] = await db.sql(`insert into public.posts (author_id, type, body, is_anonymous, attachment_path, status)
      values ($1, 'question', 'x', false, $2, 'published') returning id`, [student, `${student}/b.pdf`]);
    await db.sql(`alter table public.posts drop constraint posts_anonymous_no_attachment`);
    await db.sql(`update public.posts set is_anonymous = true where id = $1`, [id]);
    const row = (await db.q(await db.createUser(), `select attachment_path from public.post_feed where id = $1`, [id]))[0];
    await db.sql(`update public.posts set is_anonymous = false where id = $1`, [id]);
    await db.sql(`alter table public.posts add constraint posts_anonymous_no_attachment check (not (is_anonymous and attachment_path is not null)) not valid`);
    assert.equal(row.attachment_path, null);
  });
});

describe('presence heartbeat (profiles.last_seen_at)', () => {
  it('a client can only set last_seen_at to now, never to the future', async () => {
    const user = await db.createUser();
    await db.q(user, `update public.profiles set last_seen_at = now() + interval '10 years' where id = $1`, [user]);
    const { last_seen_at } = await db.one('select last_seen_at from public.profiles where id = $1', [user]);
    assert.ok(new Date(last_seen_at).getTime() <= Date.now() + 60_000);
  });

  it('a heartbeat does not change updated_at', async () => {
    const user = await db.createUser();
    const before = (await db.one('select updated_at from public.profiles where id = $1', [user])).updated_at;
    await new Promise(r => setTimeout(r, 20));
    await db.q(user, 'update public.profiles set last_seen_at = now() where id = $1', [user]);
    const after = (await db.one('select updated_at, last_seen_at from public.profiles where id = $1', [user]));
    assert.ok(after.last_seen_at, 'heartbeat saved');
    assert.equal(new Date(after.updated_at).toISOString(), new Date(before).toISOString());
  });

  it('editing the name still bumps updated_at', async () => {
    const user = await db.createUser();
    const before = (await db.one('select updated_at from public.profiles where id = $1', [user])).updated_at;
    await new Promise(r => setTimeout(r, 20));
    await db.q(user, `update public.profiles set full_name = 'Tên mới' where id = $1`, [user]);
    const { updated_at } = await db.one('select updated_at from public.profiles where id = $1', [user]);
    assert.ok(new Date(updated_at) > new Date(before));
  });

  it('a suspended account cannot update its own profile', async () => {
    const user = await db.createUser();
    await db.sql(`update public.profiles set status = 'suspended', full_name = 'Trước' where id = $1`, [user]);
    await db.q(user, `update public.profiles set full_name = 'Sau', last_seen_at = now() where id = $1`, [user]);
    assert.equal((await db.one('select full_name from public.profiles where id = $1', [user])).full_name, 'Trước');
  });
});
