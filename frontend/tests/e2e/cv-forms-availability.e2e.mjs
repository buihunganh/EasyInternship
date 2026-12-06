// Structured "Thêm …" forms in the CV builder and the student's "Lịch rảnh" chat card.
// CV: school / project / skills / activity forms validate their fields, edit reopens them filled, and the saved
// cvs.content has the same shape as the builder's main fields (period, GPA, stack, link) so the AI review reads them.
// Chat: the student sends free slots (propose_interview_times); a slot on the recruiter's card opens the interview
// form in the chat with that time; once invited, the calendar button asks for another time (student) or updates the
// interview with the proposed time pre-filled (recruiter).
// Throwaway accounts, deleted in cleanup.
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { APP, cleanup, clientFor, createUser, login, ready, service } from './helpers.mjs';
import { normalizeCv } from '../../../backend/supabase/functions/cv-review/normalize.ts';

const ok = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };
const inDays = d => new Date(Date.now() + d * 864e5).toISOString();
const step = name => console.log('  ✓', name);
const browser = await chromium.launch();
const errors = [];
async function newPage() {
  const page = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', e => errors.push(e.message));
  return page;
}

try {
  // --- CV builder forms ---------------------------------------------------------------------
  const student = await createUser({ role: 'student', full_name: 'Sinh Viên Form CV' });
  const page = await newPage();
  await login(page, student.email);
  await page.goto(`${APP}/pages/cv-builder/`); await ready(page);
  const dlg = page.locator('dialog[open]');

  await page.locator('main button', { hasText: 'Thêm trường' }).first().click();
  await dlg.locator('input[name=school]').fill('Trường Đại học Giao thông Vận tải');
  await dlg.locator('input[name=major]').fill('Công nghệ thông tin');
  await dlg.locator('input[name=from]').fill('2023');
  await dlg.locator('input[name=to]').fill('2022');
  await dlg.locator('.app-primary').click();
  await expect(dlg).toContainText('Năm kết thúc phải sau năm bắt đầu');
  await dlg.locator('input[name=to]').fill('2027');
  await dlg.locator('input[name=gpa]').fill('4.5');
  await dlg.locator('.app-primary').click();
  await expect(dlg).toContainText('GPA phải là số từ 0 đến 4');
  await dlg.locator('input[name=gpa]').fill('3,5');
  await dlg.locator('input[name=courses]').fill('Cơ sở dữ liệu, Mạng máy tính');
  await dlg.locator('.app-primary').click();
  await expect(dlg).toHaveCount(0);
  step('school form: year order and GPA scale are checked');

  await page.locator('main button', { hasText: /Thêm dự án/ }).first().click();
  await dlg.locator('input[name=title]').fill('Ứng dụng đặt vé xe');
  await dlg.locator('input[name=role]').fill('Frontend, nhóm 3 người');
  await dlg.locator('input[name=stack]').fill('React, TypeScript, react, Supabase');
  await dlg.locator('input[name=link]').fill('https://github.com/demo/ve-xe');
  await dlg.locator('input[name=from]').fill('2025-03');
  await dlg.locator('input[name=to]').fill('2025-06');
  await dlg.locator('textarea[name=description]').fill('Xây dựng luồng đặt vé, giảm thời gian đặt còn 30 giây.');
  await dlg.locator('.app-primary').click();
  await expect(dlg).toHaveCount(0);
  step('project form: role, stack, link, period, contribution');

  await page.locator('main button', { hasText: 'Thêm kỹ năng' }).first().click();
  const skill = dlg.locator('input[name=skill]');
  await skill.fill('Docker'); await skill.press('Enter');
  await skill.fill('Git, Figma'); await skill.press('Enter');
  await skill.fill('docker'); await skill.press('Enter');
  assert.deepEqual((await dlg.locator('.cvb-chip').allInnerTexts()).map(t => t.replace(/\s*close$/, '')), ['Docker', 'Git', 'Figma']);
  await dlg.locator('.app-primary').click();
  await expect(dlg).toHaveCount(0);
  step('skills: several at once as chips, duplicates skipped, no description field');

  await page.locator('main button', { hasText: 'Thêm mục' }).first().click();
  await dlg.locator('select[name=type]').selectOption('award');
  await dlg.locator('input[name=name]').fill('Giải Nhì Olympic Tin học');
  await dlg.locator('input[name=org]').fill('Hội Tin học Việt Nam');
  await dlg.locator('input[name=time]').fill('2025');
  await dlg.locator('.app-primary').click();
  await expect(dlg).toHaveCount(0);

  await page.locator('.cvb-extra--school button', { hasText: 'Sửa' }).click();
  assert.equal(await dlg.locator('input[name=gpa]').inputValue(), '3.5');
  assert.equal(await dlg.locator('input[name=from]').inputValue(), '2023');
  await dlg.locator('.app-dialog-close').click();
  await expect(page.locator('#a4-cv-sheet')).toContainText('GPA: 3.5/4');
  await page.getByRole('button', { name: /Lưu & Cập nhật/ }).click();
  await expect(page.locator('#app-feedback')).toContainText(/Đã tạo CV|Đã lưu CV/);
  step('activity form; edit reopens the form filled; CV saved');

  const cv = ok(await service.from('cvs').select('id, content').eq('student_id', student.id).single(), 'cv');
  const edu = cv.content.education.find(e => /Giao thông/.test(e.school));
  assert.deepEqual([edu.major, edu.period, edu.gpa, edu.courses], ['Công nghệ thông tin', '2023 – 2027', '3.5/4', 'Cơ sở dữ liệu, Mạng máy tính']);
  const project = cv.content.projects.find(p => /đặt vé/.test(p.title));
  assert.deepEqual([project.stack, project.link], ['React, TypeScript, Supabase', 'https://github.com/demo/ve-xe']);
  assert.match(project.description, /^Vai trò: Frontend, nhóm 3 người · Thời gian: 03\/2025 – 06\/2025\n/);
  assert.deepEqual(cv.content.activities.find(a => /Olympic/.test(a.title)), { title: 'Giải Nhì Olympic Tin học — Hội Tin học Việt Nam', detail: 'Giải thưởng · 2025' });
  for (const name of ['Docker', 'Git', 'Figma']) assert.equal(cv.content.skills.filter(s => s.toLowerCase() === name.toLowerCase()).length, 1, name);
  const forAi = normalizeCv(cv.content);
  assert.equal(forAi.education.find(e => /Giao thông/.test(e.school)).gpa, '3.5/4');
  assert.equal(forAi.projects.find(p => /đặt vé/.test(p.title)).hasLink, true);
  await page.reload(); await ready(page);
  await expect(page.locator('#a4-cv-sheet')).toContainText('Hội Tin học Việt Nam');
  step('cvs.content uses the main fields (the AI review reads period, GPA, stack, link); reload keeps the items');

  // --- "Lịch rảnh" card -----------------------------------------------------------------------
  // A throwaway admin moderates the job, so the test does not depend on the seeded admin account
  const moderator = await createUser({ full_name: 'Admin E2E Lịch Rảnh' });
  ok(await service.from('profiles').update({ role: 'admin' }).eq('id', moderator.id), 'make admin');
  const admin = await clientFor(moderator.email);
  const owner = await createUser({ role: 'employer', full_name: 'NTD Lịch Rảnh' });
  const employer = await clientFor(owner.email);
  const companyId = ok(await employer.rpc('create_company', { p_name: `Công ty Lịch Rảnh ${Date.now() % 1e5}`, p_city: 'Hà Nội' }), 'company');
  ok(await service.from('companies').update({ verification_status: 'verified' }).eq('id', companyId), 'verify');
  const job = ok(await employer.from('jobs').insert({ company_id: companyId, title: 'Thực tập Lịch Rảnh', deadline: inDays(20), description: 'Mô tả công việc kiểm thử thẻ lịch rảnh trong khung chat.' }).select('id').single(), 'job');
  ok(await employer.rpc('submit_job', { p_job: job.id }), 'submit');
  ok(await admin.rpc('moderate_job', { p_job: job.id, p_approve: true }), 'moderate');
  const applicationId = ok(await (await clientFor(student.email)).rpc('apply_to_job', { p_job: job.id, p_cv: cv.id }), 'apply');
  const conv = ok(await employer.rpc('start_conversation', { p_with_user: student.id, p_company: companyId }), 'conversation');
  ok(await employer.from('messages').insert({ conversation_id: conv, kind: 'text', body: 'Chào bạn, bạn rảnh khi nào?' }), 'message');

  await page.goto(`${APP}/pages/messages/?conversation=${conv}`); await ready(page);
  const calendar = page.locator('main button:has(.material-symbols-outlined:text-is("event"))').first();
  await calendar.click();
  await expect(dlg).toContainText('Gửi lịch rảnh để phỏng vấn');
  const firstSlot = await dlg.locator('input[name=slot1]').inputValue();
  await dlg.locator('input[name=note]').fill('Em ưu tiên trực tuyến');
  await dlg.locator('.app-primary').click();
  await expect(dlg).toHaveCount(0);
  await expect(page.locator('.msg-ticket--availability')).toContainText('Đã gửi cho nhà tuyển dụng');
  const card = ok(await service.from('messages').select('metadata').eq('conversation_id', conv).eq('kind', 'availability').single(), 'card');
  assert.equal(card.metadata.slots.length, 2);
  assert.equal(card.metadata.application_id, applicationId);
  step('student: the calendar button sends a "Lịch rảnh" card with two slots and a note');

  const recruiter = await newPage();
  await login(recruiter, owner.email);
  await recruiter.goto(`${APP}/pages/messages/?workspace=employer&conversation=${conv}`); await ready(recruiter);
  const slotButtons = recruiter.locator('.msg-ticket--availability button', { hasText: 'Lên lịch lúc' });
  await expect(slotButtons).toHaveCount(2);
  const recruiterCalendar = recruiter.locator('main button:has(.material-symbols-outlined:text-is("event"))').first();
  await expect(recruiterCalendar).toHaveAttribute('title', 'Lên lịch phỏng vấn');
  await slotButtons.first().click();
  const scheduledAt = recruiter.locator('dialog[open] input[name=scheduled_at]');
  await expect(scheduledAt).toHaveValue(firstSlot);
  assert.match(new URL(recruiter.url()).pathname, /\/pages\/messages\//, 'scheduling stays in the chat');
  await recruiter.locator('dialog[open] input[name=meeting_url]').fill('https://meet.google.com/abc-defg-hij');
  await recruiter.locator('dialog[open] .app-primary').click();
  await expect(recruiter.locator('dialog[open]')).toHaveCount(0);
  const interviewTime = async () => {
    const at = (await service.from('interviews').select('scheduled_at').eq('application_id', applicationId)).data?.[0]?.scheduled_at;
    return at ? new Date(at).getTime() : null;
  };
  await expect.poll(interviewTime).toBe(new Date(card.metadata.slots[0]).getTime());
  await expect(recruiter.locator('.msg-ticket--availability')).toContainText('Đã gửi lời mời phỏng vấn');
  await expect(slotButtons).toHaveCount(0);
  await expect(recruiter.locator('.msg-ticket:not(.msg-ticket--availability)')).toHaveCount(1);
  step('recruiter: a slot opens the interview form in the chat with that time; the invite card follows');

  await page.goto(`${APP}/pages/messages/?conversation=${conv}`); await ready(page);
  await expect(page.locator('.msg-ticket--availability')).toContainText('Nhà tuyển dụng đã gửi lời mời');
  await expect(calendar).toHaveAttribute('title', 'Đề xuất đổi lịch phỏng vấn');
  await calendar.click();
  await expect(dlg).toContainText('Đề xuất thời gian phỏng vấn mới');
  const proposed = new Date(Date.now() + 4 * 864e5); proposed.setHours(15, 0, 0, 0);
  const local = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  await dlg.locator('input[name=proposed_at]').fill(local(proposed));
  await dlg.locator('.app-primary').click();
  await expect.poll(async () => (await service.from('interviews').select('rsvp').eq('application_id', applicationId).single()).data.rsvp).toBe('reschedule_requested');
  step('student: with an interview coming, the calendar button asks for another time');

  await recruiter.reload(); await ready(recruiter);
  await expect(recruiterCalendar).toHaveAttribute('title', 'Cập nhật lịch phỏng vấn');
  await recruiterCalendar.click();
  await expect(recruiter.locator('dialog[open] input[name=scheduled_at]')).toHaveValue(local(proposed));
  await recruiter.locator('dialog[open] .app-primary').click();
  await expect.poll(interviewTime).toBe(proposed.getTime());
  step('recruiter: "Cập nhật lịch phỏng vấn" pre-fills the time the student proposed and moves the interview');

  assert.deepEqual(errors, [], 'browser runtime errors');
  console.log('CV forms and availability E2E passed.');
} finally {
  await browser.close();
  await cleanup();
}
