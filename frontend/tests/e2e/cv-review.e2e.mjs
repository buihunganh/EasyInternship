// AI CV review (AI_CV_REVIEW_PLAN.md): the student's "Mức độ phù hợp của CV" card on job-detail, the apply dialog's
// score line + transparency note, and the recruiter's "% phù hợp" + "Đánh giá AI" drawer section.
// The cv-review Edge Function is MOCKED with page.route (no Gemini call, no quota); the recruiter side reads a
// review stored through the real store_cv_review RPC. Everything uses throwaway accounts (deleted in cleanup).
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { APP, DEMO_PASSWORD, cleanup, clientFor, createUser, demo, login, ready, service, trackErrors } from './helpers.mjs';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
const errors = trackErrors(page);
const step = name => console.log('  ✓', name);
const inDays = d => new Date(Date.now() + d * 86400000).toISOString();
const card = page.locator('.job-review');

function reviewFixture(jobId, cvId, score = 72) {
  return {
    id: crypto.randomUUID(), job_id: jobId, cv_id: cvId, application_id: null, cv_kind: 'builder',
    score, skill_score: 75, fit_score: 70, created_at: new Date().toISOString(),
    result: {
      level: 'Khá phù hợp', cv_kind: 'builder', overall_comment: 'CV khá phù hợp với vị trí Frontend.',
      skills: [
        { name: 'React', required: true, status: 'strong', evidence: 'giỏ hàng bằng React', feedback: 'Đã có kỹ năng React, tuy nhiên nên nêu kết quả đo được.' },
        { name: 'Git', required: false, status: 'missing', evidence: '', feedback: 'Chưa thấy kỹ năng Git trong CV.' },
      ],
      requirements: [{ requirement: 'Biết React', status: 'met', feedback: 'Có dự án React.' }],
      sections: { projects: { score: 80, feedback: 'Dự án liên quan.' }, education: { score: 70, feedback: 'Đúng ngành.' },
        activities: { score: 50, feedback: 'Ít hoạt động.' }, presentation: { score: 75, feedback: 'Rõ ràng.' } },
      strengths: ['Có dự án React thực tế'],
      improvements: [{ section: 'skills', action: 'Thêm dự án dùng Git để chứng minh kỹ năng.' }],
      recruiter_summary: 'Ứng viên có nền tảng React tốt, còn thiếu Git.',
    },
  };
}

/** Route cv-review to `handler(body)` → [status, json]; records request bodies. */
async function mockReview(handler) {
  const calls = [];
  await page.unroute('**/functions/v1/cv-review');
  await page.route('**/functions/v1/cv-review', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    const body = route.request().postDataJSON();
    calls.push(body);
    const [status, json] = handler(body);
    await route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(json) });
  });
  return calls;
}

try {
  // A verified throwaway company with one live job (React required, Git preferred) and a student with a builder CV
  const owner = await createUser({ role: 'employer', full_name: 'NTD CV Review' });
  const employer = await clientFor(owner.email);
  const { data: companyId, error: ce } = await employer.rpc('create_company', { p_name: `Công ty CV Review ${Date.now() % 1e6}`, p_city: 'TP. Hồ Chí Minh' });
  assert.ifError(ce);
  await service.from('companies').update({ verification_status: 'verified' }).eq('id', companyId);
  const { data: job, error: je } = await employer.from('jobs').insert({ company_id: companyId, title: `Thực tập sinh Frontend CVR ${Date.now() % 1e5}`,
    description: 'Phát triển giao diện web bằng React cho sản phẩm thật trên Internships.io.', requirements: '- Biết React\n- Biết Git', deadline: inDays(20) }).select('id').single();
  assert.ifError(je);
  for (const [name, required] of [['React', true], ['Git', false]]) {
    const { data: skillId } = await employer.rpc('ensure_skill', { p_name: name });
    assert.ifError((await employer.from('job_skills').insert({ job_id: job.id, skill_id: skillId, is_required: required })).error);
  }
  assert.ifError((await employer.rpc('submit_job', { p_job: job.id })).error);
  assert.ifError((await (await clientFor(demo('admin'))).rpc('moderate_job', { p_job: job.id, p_approve: true })).error);

  const student = await createUser({ role: 'student', full_name: 'Sinh Viên CV Review' });
  const sc = await clientFor(student.email);
  const { data: cv, error: cvErr } = await sc.from('cvs').insert({ title: 'CV Frontend', is_default: true, content: {
    version: 1, personal: { name: 'Sinh Viên CV Review', title: 'Thực tập sinh Frontend' }, summary: 'Sinh viên yêu thích giao diện.',
    education: [], projects: [{ title: 'Website bán hàng', stack: 'React', link: '', description: 'Làm giỏ hàng bằng React.' }],
    skills: ['React'], activities: [], theme: 'modern', color: '#3f5baa' } }).select('id').single();
  assert.ifError(cvErr);
  const fixture = reviewFixture(job.id, cv.id);
  const stored = { cv_kind: 'builder', cv_fingerprint: 'a'.repeat(64), job_fingerprint: 'b'.repeat(64), prompt_version: 1,
    model: 'e2e-fixture', score: 72, skill_score: 75, fit_score: 70, result: fixture.result };
  /** Store a preview through the real RPC; current = made from the CV and job as they are now. */
  async function storePreview(current) {
    const { data: c } = await service.from('cvs').select('updated_at').eq('id', cv.id).single();
    const { data: j } = await service.from('jobs').select('content_updated_at').eq('id', job.id).single();
    const old = '2020-01-01T00:00:00Z';
    assert.ifError((await service.rpc('store_cv_review', { p_review: { ...stored, job_id: job.id, student_id: student.id, cv_id: cv.id,
      cv_updated_at: current ? c.updated_at : old, job_content_at: current ? j.content_updated_at : old } })).error);
  }
  const dropPreview = async () => service.from('cv_job_reviews').delete().eq('cv_id', cv.id).is('application_id', null);

  // --- Student: no stored review → intro, disclosure, button, and NO function call -----------------
  await login(page, student.email, DEMO_PASSWORD);
  let calls = await mockReview(body => body.cachedOnly ? [200, { review: null, stale: null }] : [200, { review: fixture, cached: false }]);
  await page.goto(APP + '/pages/job-detail/?id=' + job.id); await ready(page);
  await expect(card.getByRole('heading', { name: 'Mức độ phù hợp của CV' })).toBeVisible();
  await expect(card).toContainText('Google Gemini');
  await expect(card.getByRole('button', { name: 'Đánh giá CV với tin này' })).toBeVisible();
  await expect(card.locator('select[name=review-cv]')).toHaveValue(cv.id);
  await expect(page.locator('.jobs-match-chip')).toBeHidden();
  assert.equal(calls.length, 0, 'opening the job page must not call cv-review when nothing is stored');
  step('without a stored review the page shows the intro and the disclosure without calling the function');

  // --- Ask for a review → score, per-skill feedback, improvements, header chip --------------------
  await card.getByRole('button', { name: 'Đánh giá CV với tin này' }).click();
  await expect(card.locator('.cvr-level')).toHaveText('Khá phù hợp · 72% phù hợp');
  assert.deepEqual(calls.at(-1), { mode: 'preview', jobId: job.id, cvId: cv.id, cachedOnly: false });
  await expect(page.locator('.jobs-match-chip')).toHaveText('72% phù hợp với CV của bạn');
  await expect(card.getByRole('button', { name: 'Đánh giá CV với tin này' })).toBeHidden();
  await card.getByRole('button', { name: 'Xem nhận xét chi tiết' }).click();
  const modal = page.locator('dialog[open].cvr-dialog');
  await expect(modal.getByRole('heading', { name: /^Nhận xét CV — / })).toBeVisible();
  await expect(modal.locator('.cvr-skill--strong')).toContainText('Đã có kỹ năng React, tuy nhiên');
  await expect(modal.locator('.cvr-skill--missing')).toContainText('Chưa có');
  await expect(modal).toContainText('Nên cải thiện');
  await expect(modal).toContainText('Thêm dự án dùng Git');
  const [colA, colB] = await modal.locator('.cvr-col').evaluateAll(cols => cols.map(c => c.getBoundingClientRect().x));
  assert.ok(colB > colA + 200, 'two columns side by side on desktop');
  await modal.screenshot({ path: 'test-results/cv-review-modal-student.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  const [mA, mB] = await modal.locator('.cvr-col').evaluateAll(cols => cols.map(c => c.getBoundingClientRect().x));
  assert.equal(Math.round(mA), Math.round(mB), 'one column on phones');
  assert.ok(await modal.evaluate(m => m.getBoundingClientRect().right <= innerWidth), 'modal fits the phone screen');
  await modal.screenshot({ path: 'test-results/cv-review-modal-mobile.png' });
  await page.setViewportSize({ width: 1366, height: 900 });
  await modal.getByRole('button', { name: 'Đóng' }).last().click();
  await expect(modal).toHaveCount(0);
  await expect(card.locator('.cvr-skill')).toHaveCount(0);   // the card itself stays short
  await expect(card.getByRole('link', { name: 'Sửa CV' })).toHaveAttribute('href', new RegExp('cv-builder/\\?id=' + cv.id));
  await card.screenshot({ path: 'test-results/cv-review-student.png' });
  step('review shows % phù hợp, "Đã có kỹ năng … tuy nhiên …" feedback, improvements and the header chip');

  // --- A current stored review is shown straight from the table ------------------------------------
  await storePreview(true);
  calls = await mockReview(() => [500, { error: 'unavailable' }]);
  await page.reload(); await ready(page);
  await expect(card.locator('.cvr-level')).toHaveText('Khá phù hợp · 72% phù hợp');
  await expect(page.locator('.jobs-match-chip')).toHaveText('72% phù hợp với CV của bạn');
  assert.equal(calls.length, 0, 'a current preview needs no function call');
  step('a current stored review is read from the table (no function call)');

  // --- Stored review older than the CV → cachedOnly call → stale banner + "Đánh giá lại" ------------
  await storePreview(false);
  calls = await mockReview(() => [200, { review: null, stale: fixture }]);
  await page.reload(); await ready(page);
  await expect(card).toContainText('CV hoặc tin tuyển dụng đã thay đổi sau lần đánh giá trước.');
  await expect(card.getByRole('button', { name: 'Đánh giá lại' })).toBeVisible();
  await expect(page.locator('.jobs-match-chip')).toBeHidden();
  assert.deepEqual(calls, [{ mode: 'preview', jobId: job.id, cvId: cv.id, cachedOnly: true }]);
  step('an outdated stored review asks the function once (cachedOnly) and shows "Đánh giá lại"');

  // --- Errors: quota, model overload, unsupported file ---------------------------------------
  await dropPreview();
  await mockReview(() => [429, { error: 'rate_limited' }]);
  await page.reload(); await ready(page);
  await card.getByRole('button', { name: 'Đánh giá CV với tin này' }).click();
  await expect(card.locator('.job-review__error')).toHaveText('Bạn vừa đánh giá, vui lòng thử lại sau ít phút.');
  await expect(card.getByRole('button', { name: 'Thử lại' })).toBeVisible();
  await mockReview(() => [503, { error: 'busy' }]);
  await card.getByRole('button', { name: 'Thử lại' }).click();
  await expect(card.locator('.job-review__error')).toHaveText('Hệ thống AI đang quá tải, vui lòng thử lại sau ít phút.');
  await storePreview(false);
  await mockReview(() => [415, { error: 'unsupported_file' }]);
  await page.reload(); await ready(page);
  await expect(card.locator('.job-review__error')).toContainText('Chỉ hỗ trợ CV PDF');
  step('quota, model-overload and unsupported-file errors are explained');

  // --- Apply dialog: score line (table read) + transparency; applying asks for the application review
  await storePreview(true);
  calls = await mockReview(body => body.mode === 'application' ? [200, { review: { ...fixture, application_id: body.applicationId }, cached: true }] : [500, { error: 'unavailable' }]);
  await page.reload(); await ready(page);
  await page.click('main button:has-text("Ứng Tuyển Ngay")');
  const dialog = page.locator('dialog[open]');
  await expect(dialog).toContainText('nhà tuyển dụng sẽ thấy điểm phù hợp và nhận xét do AI tạo');
  await expect(dialog.locator('[data-cv-review]')).toHaveText('Điểm phù hợp: 72% (Khá phù hợp)');
  assert.ok(!calls.some(c => c.mode === 'preview'), 'the dialog reads the table, not the function');
  await dialog.locator('.app-primary').click();
  await page.waitForFunction(() => /Đã nộp đơn/.test(document.getElementById('app-feedback')?.textContent || ''), null, { timeout: 20000 });
  await expect.poll(() => calls.some(c => c.mode === 'application' && c.applicationId)).toBe(true);
  const { data: application } = await service.from('applications').select('id').eq('job_id', job.id).eq('student_id', student.id).single();
  assert.equal(calls.find(c => c.mode === 'application').applicationId, application.id);
  step('apply dialog shows the score and the recruiter-visibility note; applying requests the application review');

  // --- Recruiter: an application without a review is backfilled from the board ---------------------
  // With Vault + EI_WEBHOOK_SECRET set on the project, the applications trigger already asked the real function:
  // wait for that review (if any), then remove it so the board has something to backfill.
  for (let i = 0; i < 15; i++) {
    const { data: triggered } = await service.from('cv_job_reviews').select('id').eq('application_id', application.id).maybeSingle();
    if (triggered) { step('the applications trigger reviewed the new application (Vault configured)'); break; }
    await new Promise(r => setTimeout(r, 3000));
  }
  await service.from('cv_job_reviews').delete().eq('application_id', application.id);
  const recruiter = await (await browser.newContext()).newPage({ viewport: { width: 1366, height: 900 } });
  recruiter.on('pageerror', error => errors.push(error.message));
  const recruiterCalls = [];
  await recruiter.route('**/functions/v1/cv-review', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    const body = route.request().postDataJSON();
    recruiterCalls.push(body);
    const { improvements: _student, ...result } = fixture.result;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ review: { ...fixture, score: 64, application_id: body.applicationId, result: { ...result, level: 'Khá phù hợp' } }, cached: false }) });
  });
  await login(recruiter, owner.email, DEMO_PASSWORD);
  await recruiter.goto(APP + '/pages/candidates/?job=' + job.id); await ready(recruiter);
  const board = recruiter.locator('.candidate-board');
  await board.getByText('Sinh Viên CV Review').first().waitFor();
  await expect(board).toContainText('64% phù hợp');
  assert.deepEqual(recruiterCalls, [{ mode: 'application', applicationId: application.id }]);
  step('the board asks for missing application reviews in the background and shows them');

  // --- Recruiter: a stored review → "% phù hợp" with AI badge and the drawer section -------------
  assert.ifError((await service.rpc('store_cv_review', { p_review: { ...stored, job_id: job.id, student_id: student.id,
    cv_id: cv.id, application_id: application.id } })).error);
  await recruiter.unroute('**/functions/v1/cv-review');
  await recruiter.reload(); await ready(recruiter);
  await board.getByText('Sinh Viên CV Review').first().waitFor();
  await expect(board).toContainText('72% phù hợp');
  await expect(board.locator('.cvr-ai').first()).toHaveText('AI');
  await board.getByRole('button', { name: 'Xem chi tiết', exact: true }).first().click();
  const section = recruiter.locator('#candidateDrawer .drawer-ai-review');
  await expect(section.getByRole('heading', { name: 'Đánh giá AI' })).toBeVisible();
  await expect(recruiter.locator('#a4-cv-sheet')).toHaveCount(0);
  await recruiter.locator('#candidateDrawer').getByRole('button', { name: 'Xem CV', exact: true }).click();
  await expect(recruiter.locator('dialog[open] #a4-cv-sheet')).toBeVisible();
  await recruiter.keyboard.press('Escape');
  await expect(section).toBeVisible();
  await expect(section).toContainText('Ứng viên có nền tảng React tốt, còn thiếu Git.');
  await section.getByRole('button', { name: 'Xem chi tiết' }).click();
  const recruiterModal = recruiter.locator('dialog[open].cvr-dialog');
  await expect(recruiterModal).toContainText('Đã có kỹ năng React');
  await expect(recruiterModal).toContainText('chỉ để tham khảo');
  await expect(recruiterModal).not.toContainText('Thêm dự án dùng Git');
  await recruiterModal.screenshot({ path: 'test-results/cv-review-modal-recruiter.png' });
  await recruiter.keyboard.press('Escape');
  await expect(recruiterModal).toHaveCount(0);
  await expect(section).toBeVisible();   // Esc closes the modal, not the drawer
  await expect(section).not.toContainText('Thêm dự án dùng Git');
  await expect(section.getByRole('button', { name: 'Đánh giá lại' })).toBeVisible();
  await section.scrollIntoViewIfNeeded(); await recruiter.screenshot({ path: 'test-results/cv-review-recruiter.png' });
  step('recruiter sees % phù hợp (AI) and the review without the student-only advice');

  assert.deepEqual(errors, [], 'browser runtime errors');
  console.log('CV review E2E passed.');
} finally {
  await browser.close();
  await cleanup();
}
