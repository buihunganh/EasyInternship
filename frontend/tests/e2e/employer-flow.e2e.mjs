// Recruiter business rules found in the employer audit: dashboard "Hồ sơ chờ xử lý", the drawer's main button follows
// the stage, the offer starts from the job's stipend, notifications name the candidate and open the right job, live
// jobs have no "Lưu bản nháp", "Tiếp tục" checks the step, the job page opens its own board, "Video Call" only for a
// coming online interview, new rounds go before "Offer" and custom empty rounds can be removed, column counts leave out
// finished cards. Throwaway accounts (including the admin that moderates), deleted in cleanup.
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { APP, cleanup, clientFor, createUser, login, ready, service } from './helpers.mjs';

const ok = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };
const inDays = d => new Date(Date.now() + d * 864e5).toISOString();
const step = name => console.log('  ✓', name);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
page.setDefaultTimeout(20000);
const errors = [];
page.on('pageerror', e => errors.push(e.message));

try {
  const moderator = await createUser({ full_name: 'Admin E2E NTD' });
  ok(await service.from('profiles').update({ role: 'admin' }).eq('id', moderator.id), 'make admin');
  const admin = await clientFor(moderator.email);
  const owner = await createUser({ role: 'employer', full_name: 'NTD Luồng Tuyển Dụng' });
  const employer = await clientFor(owner.email);
  const companyId = ok(await employer.rpc('create_company', { p_name: `Công ty Luồng NTD ${Date.now() % 1e5}`, p_city: 'Hà Nội' }), 'company');
  ok(await service.from('companies').update({ verification_status: 'verified' }).eq('id', companyId), 'verify');
  const newJob = async (title, extra = {}) => ok(await employer.from('jobs').insert({ company_id: companyId, title, city: 'Hà Nội', deadline: inDays(20),
    stipend_min: 4000000, stipend_max: 6000000, description: 'Mô tả công việc đủ dài để được duyệt trong kiểm thử luồng nhà tuyển dụng.', ...extra }).select('id').single(), 'job').id;
  const job = await newJob('Thực tập sinh Luồng NTD');
  const rejectedJob = await newJob('Thực tập sinh Bị Từ Chối');
  for (const id of [job, rejectedJob]) ok(await employer.rpc('submit_job', { p_job: id }), 'submit');
  ok(await admin.rpc('moderate_job', { p_job: job, p_approve: true }), 'approve');
  ok(await admin.rpc('moderate_job', { p_job: rejectedJob, p_approve: false, p_reason: 'Thiếu mô tả quyền lợi.' }), 'reject job');

  const students = [];
  for (const name of ['Nguyễn Văn Một', 'Trần Thị Hai', 'Lê Văn Ba']) {
    const s = await createUser({ role: 'student', full_name: name });
    const client = await clientFor(s.email);
    const cv = ok(await client.from('cvs').insert({ title: 'CV', is_default: true, content: { version: 1, personal: { name }, summary: 'Sinh viên năm 3.', skills: ['React'], education: [], projects: [], activities: [] } }).select('id').single(), 'cv');
    const app = ok(await client.rpc('apply_to_job', { p_job: job, p_cv: cv.id }), 'apply');
    students.push({ ...s, client, app, name });
  }
  const [one, two, three] = students;

  await login(page, owner.email);
  await page.goto(`${APP}/pages/employer/`); await ready(page);
  const tile = page.locator('#employer-stats .rc-stat').nth(1);
  await expect(tile.locator('.rc-stat__label')).toHaveText('Hồ sơ chờ xử lý');
  await expect(tile.locator('.rc-stat__value strong')).toHaveText('3');
  ok(await employer.rpc('update_application_status', { p_application: three.app, p_status: 'rejected', p_note: 'Chưa phù hợp' }), 'reject');
  await page.reload(); await ready(page);
  await expect(tile.locator('.rc-stat__value strong')).toHaveText('2');
  step('dashboard counts applications waiting for a decision ("Hồ sơ chờ xử lý"), not every application');

  // Drawer: main button = next step
  const drawer = page.locator('#candidateDrawer');
  await page.goto(`${APP}/pages/candidates/?job=${job}&application=${one.app}`); await ready(page);
  await expect(drawer.locator('#candidateInterviewBtn')).toHaveClass(/bg-primary/);
  await expect(drawer.locator('#makeOfferBtn')).not.toHaveClass(/bg-primary/);
  const firstButton = await drawer.locator('#candidateRejectBtn').evaluate(b => b.parentElement.parentElement.firstElementChild.id);
  assert.equal(firstButton, 'candidateInterviewBtn', 'the interview button leads the footer');
  // Column count leaves out the rejected card
  const newColumn = page.locator('[data-stage-id]').first();
  await expect(newColumn.locator(':scope > :first-child > :last-child')).toHaveText('2');
  step('a new applicant\'s main button is "Xếp lịch phỏng vấn"; column counts leave out finished cards');

  ok(await employer.rpc('schedule_interview', { p_application: one.app, p_scheduled_at: inDays(3), p_meeting_url: 'https://meet.google.com/abc-defg-hij' }), 'interview');
  await page.reload(); await ready(page);
  await expect(drawer.locator('#makeOfferBtn')).toHaveClass(/bg-primary/);
  await drawer.locator('#makeOfferBtn').click();
  const offerDialog = page.locator('dialog[open]');
  await expect(offerDialog.locator('input[name=stipend]')).toHaveValue('6000000');
  await expect(offerDialog.locator('[data-stipend-hint]')).toContainText('4.000.000');
  await offerDialog.locator('input[name=stipend]').fill('9000000');
  await expect(offerDialog.locator('[data-stipend-hint]')).toContainText('ngoài khoảng đã đăng');
  await offerDialog.locator('.app-dialog-close').click();
  step('once interviewing the offer leads; it starts from the job\'s stipend and warns outside its range');

  // Video Call only for a coming online interview
  const conv = ok(await employer.rpc('start_conversation', { p_with_user: one.id, p_company: companyId }), 'conversation');
  const conv2 = ok(await employer.rpc('start_conversation', { p_with_user: two.id, p_company: companyId }), 'conversation 2');
  const video = page.locator('main button', { hasText: 'Video Call' });
  await page.goto(`${APP}/pages/messages/?workspace=employer&conversation=${conv}`); await ready(page);
  await expect(video).toBeVisible();
  await page.goto(`${APP}/pages/messages/?workspace=employer&conversation=${conv2}`); await ready(page);
  await page.waitForTimeout(1500);
  await expect(video).toBeHidden();
  step('"Video Call" shows only with a coming online interview');

  // Notifications name the candidate and open the job's board
  ok(await two.client.rpc('withdraw_application', { p_application: two.app, p_reason: 'Đã nhận nơi khác' }), 'withdraw');
  await page.goto(`${APP}/pages/notifications/`); await ready(page);
  const note = page.locator('main li', { hasText: 'Trần Thị Hai đã rút hồ sơ' }).first();
  await expect(note).toContainText('Thực tập sinh Luồng NTD · Lý do: Đã nhận nơi khác');
  await note.click();
  await page.waitForURL(url => url.pathname === '/pages/candidates/' && url.searchParams.get('job') === job && url.searchParams.get('application') === two.app);
  step('notifications say who and which job, and open that job\'s board');

  // Pipeline: a new round goes before "Offer"; a custom empty round can be removed
  await page.goto(`${APP}/pages/candidates/?job=${job}`); await ready(page);
  await page.locator('[data-candidate-action="pipeline"]').click();
  await page.locator('dialog[open] input[name=new_stage]').fill('Bài test kỹ thuật');
  await page.locator('dialog[open] .app-primary').click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const order = async () => (await service.from('pipeline_stages').select('name, kind').eq('job_id', job).order('position')).data.map(s => s.kind ?? s.name);
  assert.deepEqual(await order(), ['new', 'screening', 'interview', 'Bài test kỹ thuật', 'offer', 'hired']);
  await page.locator('[data-candidate-action="pipeline"]').click();
  await expect(page.locator('dialog[open]')).toContainText('(mặc định)');
  await page.locator('dialog[open] input[type=checkbox][name^=delete_]').check();
  await page.locator('dialog[open] .app-primary').click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  assert.deepEqual(await order(), ['new', 'screening', 'interview', 'offer', 'hired']);
  step('"Thêm vòng mới" goes before Offer; a custom empty round can be removed, default ones only renamed');

  // Job page → its own board
  await page.goto(`${APP}/pages/job-detail/?id=${job}&workspace=employer`); await ready(page);
  await page.locator('main button', { hasText: 'Quản lý ứng viên' }).first().click();
  await page.waitForURL(url => url.pathname === '/pages/candidates/' && url.searchParams.get('job') === job);
  step('"Quản lý ứng viên" on the job page opens that job\'s board');

  // Posting form
  await page.goto(`${APP}/pages/post-job/?id=${job}`); await ready(page);
  await expect(page.locator('main button', { hasText: 'Lưu bản nháp' })).toBeHidden();
  await page.goto(`${APP}/pages/post-job/?id=${rejectedJob}`); await ready(page);
  await expect(page.locator('#post-job-banner')).toContainText('Tin bị từ chối: Thiếu mô tả quyền lợi. Chỉnh sửa');
  await expect(page.locator('main button', { hasText: 'Lưu bản nháp' })).toBeVisible();
  await page.goto(`${APP}/pages/post-job/`); await ready(page);
  await page.locator('#posting-next').click();
  await expect(page.locator('.rc-steps button[aria-current="step"]')).toHaveAttribute('data-step', '1');
  await page.locator('#job-title').fill('Thực tập sinh Kiểm thử Bước');
  await page.locator('#posting-next').click();
  await expect(page.locator('.rc-steps button[aria-current="step"]')).not.toHaveAttribute('data-step', '1');
  step('live jobs have no "Lưu bản nháp"; the rejection banner reads cleanly; "Tiếp tục" checks the step');

  assert.deepEqual(errors, [], 'browser runtime errors');
  console.log('Employer flow E2E passed.');
} finally {
  await browser.close();
  await cleanup();
}
