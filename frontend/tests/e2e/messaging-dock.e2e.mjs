// Messaging dock chat window (LinkedIn-style): a dock row opens a small chat window on the current page instead of
// navigating; unread badge clears, replies are sent with Enter, new messages arrive in realtime, the window is
// remembered across pages (minimized or not) and closing forgets it. The header links to the other side: company page
// for a student, the applicant in the candidates board for a recruiter. Throwaway accounts, deleted in cleanup.
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { APP, cleanup, clientFor, createUser, demo, login, ready, service, trackErrors } from './helpers.mjs';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
const errors = trackErrors(page);
const step = name => console.log('  ✓', name);

try {
  const owner = await createUser({ role: 'employer', full_name: 'NTD Dock Chat' });
  const student = await createUser({ role: 'student', full_name: 'Sinh Viên Dock Chat' });
  const employer = await clientFor(owner.email);
  const { data: companyId, error: ce } = await employer.rpc('create_company', { p_name: `Công ty Dock ${Date.now() % 1e6}`, p_city: 'TP. Hồ Chí Minh' });
  assert.ifError(ce);
  assert.ifError((await service.from('companies').update({ verification_status: 'verified' }).eq('id', companyId)).error);

  // A live job the student applied to, so the recruiter's chat can link to the applicant
  const { data: job, error: je } = await employer.from('jobs').insert({ company_id: companyId, title: `Thực tập Dock ${Date.now() % 1e5}`,
    description: 'Mô tả công việc kiểm thử cửa sổ chat trong dock tin nhắn của Internships.io.', deadline: new Date(Date.now() + 20 * 864e5).toISOString() }).select('id').single();
  assert.ifError(je);
  assert.ifError((await employer.rpc('submit_job', { p_job: job.id })).error);
  assert.ifError((await (await clientFor(demo('admin'))).rpc('moderate_job', { p_job: job.id, p_approve: true })).error);
  const sc = await clientFor(student.email);
  assert.ifError((await sc.from('cvs').insert({ title: 'CV', is_default: true, content: { version: 1, personal: { name: 'Sinh Viên Dock Chat' } } })).error);
  const { data: applicationId, error: ae } = await sc.rpc('apply_to_job', { p_job: job.id });
  assert.ifError(ae);

  const { data: conversationId, error: cv } = await employer.rpc('start_conversation', { p_with_user: student.id, p_company: companyId });
  assert.ifError(cv);
  assert.ifError((await employer.from('messages').insert({ conversation_id: conversationId, kind: 'text', body: 'Chào em, mời em trao đổi về vị trí thực tập.' })).error);

  await login(page, student.email);
  await page.goto(`${APP}/`); await ready(page);
  const dock = page.locator('#msg-dock');
  await expect(dock.locator('.msg-dock__badge')).toHaveText('1');
  if (!(await dock.locator('.msg-dock__body').isVisible())) await dock.locator('.msg-dock__title').click();
  const row = dock.locator('.msg-dock__row', { hasText: 'NTD Dock Chat' });
  await row.click();
  const chat = page.locator('.msg-chat');
  await expect(chat).toBeVisible();
  assert.equal(new URL(page.url()).pathname, '/', 'the page does not navigate');
  await expect(chat.locator('.msg-chat__name')).toHaveText('NTD Dock Chat');
  await expect(chat.locator('.msg-chat__bubble').first()).toHaveText('Chào em, mời em trao đổi về vị trí thực tập.');
  await expect(dock.locator('.msg-dock__badge')).toBeHidden();
  step('a dock row opens the chat window on the same page and clears the unread badge');

  const companyPage = '/pages/company/?id=' + companyId;
  await expect(chat.locator('.msg-chat__name')).toHaveAttribute('href', companyPage);
  await expect(chat.locator('.msg-chat__person')).toHaveAttribute('href', companyPage);
  await expect(chat.locator('.msg-chat__company')).toHaveAttribute('href', companyPage);
  step('student: avatar, name and company link to the company page');

  await chat.locator('.msg-chat__input').fill('Dạ em chào anh/chị, em rất sẵn lòng ạ.');
  await chat.locator('.msg-chat__input').press('Enter');
  await expect(chat.locator('.msg-chat__bubble.is-out')).toHaveText('Dạ em chào anh/chị, em rất sẵn lòng ạ.');
  await expect.poll(async () => (await service.from('messages').select('id').eq('conversation_id', conversationId).eq('sender_id', student.id)).data?.length).toBe(1);
  await expect(row.locator('.msg-dock__preview')).toHaveText('Dạ em chào anh/chị, em rất sẵn lòng ạ.');
  step('Enter sends the reply (saved, shown as an outgoing bubble, dock preview updated)');

  await page.waitForTimeout(1500);   // realtime channel joined
  assert.ifError((await employer.from('messages').insert({ conversation_id: conversationId, kind: 'text', body: 'Thứ Năm 10 giờ em rảnh không?' })).error);
  await expect(chat.locator('.msg-chat__bubble:not(.is-out)').last()).toHaveText('Thứ Năm 10 giờ em rảnh không?', { timeout: 15000 });
  await chat.screenshot({ path: 'test-results/messaging-dock-chat.png' });
  await page.screenshot({ path: 'test-results/messaging-dock-page.png' });
  step('a new message from the recruiter arrives in realtime');

  await chat.getByRole('button', { name: 'Thu nhỏ' }).click();
  await expect(chat.locator('.msg-chat__body')).toBeHidden();
  await page.goto(`${APP}/pages/applications/`); await ready(page);
  await expect(chat).toBeVisible();
  await expect(chat.locator('.msg-chat__body')).toBeHidden();
  const bar = await chat.locator('.msg-chat__title').boundingBox();
  await page.mouse.click(bar.x + bar.width - 8, bar.y + bar.height / 2);   // empty part of the bar, right of the name
  await expect(chat.locator('.msg-chat__bubble.is-out')).toHaveText('Dạ em chào anh/chị, em rất sẵn lòng ạ.');
  await expect(chat.locator('.msg-chat__input')).toBeFocused();
  step('the chat window is remembered across pages (minimized) and restores from the empty part of its bar');

  await expect(chat.getByRole('link', { name: 'Mở trong trang Tin nhắn' })).toHaveAttribute('href', new RegExp(`conversation=${conversationId}`));
  await chat.locator('.msg-chat__company').click();
  await page.waitForURL(url => url.pathname === '/pages/company/' && url.searchParams.get('id') === companyId); await ready(page);
  step('student: clicking the company name opens the company page');

  await chat.getByRole('button', { name: 'Đóng cuộc trò chuyện' }).click();
  await expect(chat).toHaveCount(0);
  await page.reload(); await ready(page);
  await expect(page.locator('#msg-dock')).toBeVisible();
  await expect(chat).toHaveCount(0);
  step('closing the window forgets it');

  // Recruiter: the applicant's name opens the candidates board with the drawer on that application
  const recruiter = await (await browser.newContext()).newPage({ viewport: { width: 1366, height: 900 } });
  recruiter.on('pageerror', error => errors.push(error.message));
  await login(recruiter, owner.email);
  await recruiter.goto(`${APP}/pages/employer/`); await ready(recruiter);
  const rdock = recruiter.locator('#msg-dock');
  if (!(await rdock.locator('.msg-dock__body').isVisible())) await rdock.locator('.msg-dock__title').click();
  await rdock.locator('.msg-dock__row', { hasText: 'Sinh Viên Dock Chat' }).click();
  const rchat = recruiter.locator('.msg-chat');
  await expect(rchat.locator('.msg-chat__name')).toHaveAttribute('href', `/pages/candidates/?job=${job.id}&application=${applicationId}`);
  await rchat.locator('.msg-chat__name').click();
  await recruiter.waitForURL(url => url.pathname === '/pages/candidates/'); await ready(recruiter);
  await expect(recruiter.locator('#candidateDrawer').getByRole('heading', { name: 'Sinh Viên Dock Chat' })).toBeVisible();
  step('recruiter: the applicant name opens the candidates board on that application');

  assert.deepEqual(errors, [], 'browser runtime errors');
  console.log('Messaging dock E2E passed.');
} finally {
  await browser.close();
  await cleanup();
}
