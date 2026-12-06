// Migrations 20261207…: 34-province normalisation + ward filter, talent search keywords, company page tabs
// (people, posts), university profile details edited by officers.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDb, rejects } from './harness.mjs';

let db, admin, owner, company;
before(async () => {
  db = await createDb();
  admin = await db.makeAdmin('admin@example.com');
  ({ owner, company } = await db.verifiedCompany(admin));
});

const province = async text => (await db.one('select private.vn_province($1) as p', [text])).p;
const skillId = async name => (await db.one('select id from public.skills where name = $1', [name])).id;

describe('private.vn_province', () => {
  it('maps aliases and merged provinces to the 34 current labels', async () => {
    assert.equal(await province('TP.HCM'), 'TP. Hồ Chí Minh');
    assert.equal(await province('Sài Gòn'), 'TP. Hồ Chí Minh');
    assert.equal(await province('Bình Dương'), 'TP. Hồ Chí Minh');
    assert.equal(await province('Tỉnh Bà Rịa - Vũng Tàu'), 'TP. Hồ Chí Minh');
    assert.equal(await province('Thừa Thiên Huế'), 'Huế');
    assert.equal(await province('Quảng Nam'), 'Đà Nẵng');
    assert.equal(await province('Kiên Giang'), 'An Giang');
    assert.equal(await province('Thanh Hoá'), 'Thanh Hóa');
    assert.equal(await province('Remote'), null);
  });

  it('reads the province from the end of an address, not from a ward with a province-like name', async () => {
    assert.equal(await province('Tòa nhà Lim Tower, Quận 7, TP.HCM'), 'TP. Hồ Chí Minh');
    assert.equal(await province('12 Nguyễn Văn Cừ, Phường Hòa Bình, Đồng Nai'), 'Đồng Nai');
    assert.equal(await province('Cục Thuế, Hà Nội'), 'Hà Nội');
  });

  it('returns only labels that exist in the frontend location list', async () => {
    const labels = JSON.parse(readFileSync(new URL('../../../frontend/public/data/vn-locations.json', import.meta.url), 'utf8')).map(p => p.name);
    assert.equal(labels.length, 34);
    const src = readFileSync(new URL('../migrations/20261207000000_core_vn_provinces.sql', import.meta.url), 'utf8');
    const used = [...src.matchAll(/then '([^']+)'/g)].map(m => m[1]);
    assert.equal(new Set(used).size, 34);
    for (const label of used) assert.ok(labels.includes(label.normalize('NFC')), `${label} is not a province label`);
  });
});

describe('search_jobs city and ward filters', () => {
  let benThanh, quan7, binhDuong;
  before(async () => {
    benThanh = await db.activeJob(admin, owner, company, { title: 'Intern Bến Thành', city: 'TP. Hồ Chí Minh', address: '10 Lê Lợi, Phường Bến Thành, TP. Hồ Chí Minh' });
    quan7 = await db.activeJob(admin, owner, company, { title: 'Intern Quận 7', city: 'TP.HCM', address: 'Lim Tower, Quận 7, TP.HCM' });
    binhDuong = await db.activeJob(admin, owner, company, { title: 'Intern Thủ Dầu Một', city: 'Bình Dương', address: 'Phường Phú Lợi, Bình Dương' });
  });

  it('treats old names of the same province as one place', async () => {
    const ids = (await db.rpc(null, 'search_jobs', { p_city: 'TP. Hồ Chí Minh', p_company_id: company })).map(r => r.id);
    for (const id of [benThanh, quan7, binhDuong]) assert.ok(ids.includes(id));
    const hanoi = await db.rpc(null, 'search_jobs', { p_city: 'Hà Nội', p_company_id: company });
    assert.equal(hanoi.length, 0);
  });

  it('narrows to a ward of the province', async () => {
    const ids = (await db.rpc(null, 'search_jobs', { p_city: 'TP. Hồ Chí Minh', p_ward: 'Phường Bến Thành', p_company_id: company })).map(r => r.id);
    assert.deepEqual(ids, [benThanh]);
    assert.equal((await db.rpc(null, 'search_jobs', { p_city: 'TP. Hồ Chí Minh', p_ward: 'Phường Sài Gòn', p_company_id: company })).length, 0);
  });

  it('keeps free-text matching for values that are not provinces', async () => {
    const remote = await db.activeJob(admin, owner, company, { title: 'Remote intern', city: 'Remote' });
    const ids = (await db.rpc(null, 'search_jobs', { p_city: 'remote', p_company_id: company })).map(r => r.id);
    assert.deepEqual(ids, [remote]);
  });
});

describe('search_candidates keywords', () => {
  let bk, other;
  before(async () => {
    const uni = (await db.one(`select id from public.universities where short_name = 'HCMUT'`)).id;
    bk = await db.createUser({ full_name: 'Lê Bách', email: 'le.bach@hcmut.edu.vn' });
    await db.q(bk, `update public.student_profiles set is_discoverable = true, major = 'Kỹ thuật phần mềm', city = 'TP.HCM', university_id = $2 where user_id = $1`, [bk, uni]);
    await db.q(bk, 'insert into public.student_skills (skill_id) values ($1), ($2)', [await skillId('React'), await skillId('TypeScript')]);
    other = await db.createUser({ full_name: 'Phạm Khác' });
    await db.q(other, `update public.student_profiles set is_discoverable = true, major = 'Marketing', city = 'Hà Nội' where user_id = $1`, [other]);
    await db.q(other, 'insert into public.student_skills (skill_id) values ($1)', [await skillId('React')]);
  });

  it('matches skills, university and several comma-separated keywords', async () => {
    const ids = async query => (await db.rpc(owner, 'search_candidates', { p_query: query })).map(r => r.user_id);
    assert.deepEqual(await ids('React, Bách Khoa'), [bk]);
    assert.deepEqual((await ids('react')).sort(), [bk, other].sort());
    assert.deepEqual(await ids('typescript react'), [bk]);
    assert.deepEqual(await ids('HCMUT'), [bk]);
    assert.deepEqual(await ids('Golang'), []);
  });

  it('filters by province, whatever spelling the profile used', async () => {
    const rows = await db.rpc(owner, 'search_candidates', { p_city: 'TP. Hồ Chí Minh' });
    assert.deepEqual(rows.map(r => r.user_id), [bk]);
    assert.equal((await db.rpc(owner, 'search_candidates', { p_city: 'Hà Nội' }))[0].user_id, other);
  });

  it('ranks students with more matching skills first', async () => {
    const rows = await db.rpc(owner, 'search_candidates', { p_query: 'react' });
    assert.equal(rows[0].user_id, bk, 'React in the skills plus another match');
  });
});

describe('company page tabs', () => {
  it('company_people lists active team members for guests', async () => {
    await db.q(owner, `update public.company_members set position_title = 'Trưởng nhóm tuyển dụng' where user_id = $1`, [owner]);
    const people = await db.rpc(null, 'company_people', { p_company: company });
    assert.equal(people.length, 1);
    assert.equal(people[0].user_id, owner);
    assert.equal(people[0].position_title, 'Trưởng nhóm tuyển dụng');
    assert.equal(people[0].member_role, 'owner');
    assert.ok(!('email' in people[0]));
  });

  it('company_posts shows the team\'s posts and posts about the company, never revealing anonymous authors', async () => {
    const student = await db.createUser({ full_name: 'Sinh viên Ẩn' });
    await db.q(owner, `insert into public.posts (type, title, body) values ('experience', 'Tuyển thực tập', 'Chào các bạn')`);
    await db.q(student, `insert into public.posts (type, body, company_id, is_anonymous) values ('question', 'Công ty có remote không?', $1, true)`, [company]);
    await db.q(student, `insert into public.posts (type, body) values ('experience', 'Không liên quan')`);
    const posts = await db.rpc(null, 'company_posts', { p_company: company });
    assert.equal(posts.length, 2);
    const team = posts.find(p => p.from_team);
    assert.equal(team.title, 'Tuyển thực tập');
    const anon = posts.find(p => !p.from_team);
    assert.equal(anon.author_id, null);
    assert.equal(anon.author_name, 'Ẩn danh');
    assert.equal((await db.rpc(null, 'company_posts', { p_company: company, p_type: 'question' })).length, 1);
  });
});

describe('update_university_profile', () => {
  let uni, officer, otherUni;
  before(async () => {
    uni = (await db.one(`select id from public.universities where short_name = 'HCMUT'`)).id;
    otherUni = (await db.one(`select id from public.universities where id <> $1 limit 1`, [uni])).id;
    officer = await db.createUser({ role: 'university_officer', university_id: uni });
    await db.rpc(admin, 'set_user_status', { p_user: officer, p_status: 'active' });
  });

  const args = (university, extra = {}) => ({
    p_university: university, p_description: 'Giới thiệu', p_address: '268 Lý Thường Kiệt', p_city: 'TP.HCM',
    p_website: 'https://hcmut.edu.vn', p_founded_year: 1957, p_faculties: ['Khoa Máy tính', '  ', 'Khoa Cơ khí'],
    p_campuses: [{ name: 'Cơ sở 1', address: '268 Lý Thường Kiệt' }, { name: 'Trống', address: '' }],
    p_contact_email: 'dn@hcmut.edu.vn', p_contact_phone: '028 3864 7256', ...extra,
  });

  it('officers edit their own university; blanks are dropped and the city normalised', async () => {
    await db.rpc(officer, 'update_university_profile', args(uni));
    const row = await db.one('select city, faculties, campuses, contact_email, founded_year from public.universities where id = $1', [uni]);
    assert.equal(row.city, 'TP. Hồ Chí Minh');
    assert.deepEqual(row.faculties, ['Khoa Máy tính', 'Khoa Cơ khí']);
    assert.deepEqual(row.campuses, [{ name: 'Cơ sở 1', address: '268 Lý Thường Kiệt' }]);
    assert.equal(row.contact_email, 'dn@hcmut.edu.vn');
  });

  it('rejects other universities, students and bad websites', async () => {
    await rejects(db.rpc(officer, 'update_university_profile', args(otherUni)), /cán bộ của trường/);
    await rejects(db.rpc(await db.createUser({}), 'update_university_profile', args(uni)), /cán bộ của trường/);
    await rejects(db.rpc(officer, 'update_university_profile', args(uni, { p_website: 'javascript:alert(1)' })), /http/);
    await db.rpc(admin, 'update_university_profile', args(otherUni, { p_faculties: [] }));
  });

  it('officers cannot write the table directly', async () => {
    await db.q(officer, `update public.universities set name = 'Hack' where id = $1`, [uni]);
    assert.notEqual((await db.one('select name from public.universities where id = $1', [uni])).name, 'Hack');
  });
});
