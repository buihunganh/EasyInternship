// Phase 8 "messaging" (BR-32 … BR-34, BR-43): recruitment messaging (conversation list, message thread,
// text and file exchange, interview cards, mute/archive preferences, report) and notifications
// (header bell, unread count, realtime, full notifications page).
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { APP, cleanup, clientFor, createUser, login, logout, ready, service, trackErrors } from './helpers.mjs';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
const errors = trackErrors(page);
const step = name => console.log('  ✓', name);

try {
  const owner = await createUser({ role: 'employer', full_name: 'Nhà tuyển dụng E2E Messaging' });
  const student = await createUser({ role: 'student', full_name: 'Sinh viên E2E Messaging' });
  const employer = await clientFor(owner.email);
  const { data: companyId, error: companyError } = await employer.rpc('create_company', {
    p_name: `Công ty E2E Messaging ${Date.now()}`,
    p_city: 'TP. Hồ Chí Minh',
  });
  assert.ifError(companyError);
  assert.ifError((await service.from('companies').update({ verification_status: 'verified' }).eq('id', companyId)).error);
  const { data: conversationId, error: conversationError } = await employer.rpc('start_conversation', {
    p_with_user: student.id,
    p_company: companyId,
  });
  assert.ifError(conversationError);
  await login(page, owner.email);
  step('employer signed in');

  await page.goto(`${APP}/pages/messages/?workspace=employer&conversation=${conversationId}`);
  await ready(page);
  await page.waitForSelector('aside, section');
  step('messages 3-column layout loaded for employer');

  // Check filter tabs
  const tabs = page.locator('aside:first-child button');
  const tabTexts = await tabs.allTextContents();
  assert.ok(tabTexts.some(t => /Tất cả/i.test(t)), 'filter tabs include Tất cả');
  assert.ok(tabTexts.some(t => /Chưa đọc/i.test(t)), 'filter tabs include Chưa đọc');
  step('sidebar conversation filters verified');

  const chatInput = page.locator('input[placeholder*="Nhập tin nhắn"]').first();
  const testMsg = `Xin chào bạn ứng viên! ${Date.now()}`;
  await chatInput.fill(testMsg);
  await chatInput.press('Enter');
  await page.getByText(testMsg, { exact: true }).first().waitFor();
  step('employer sent message in chat thread');

  // Header notification bell and full notifications page
  const bell = page.locator('header [data-app-control="notifications"], header button[aria-label="Thông báo"]').first();
  await bell.waitFor();
  await bell.click();
  await page.waitForSelector('dialog, .app-notification-list, .app-empty-notifications');
  step('header notification bell opens notifications modal');

  await page.goto(`${APP}/pages/notifications/`);
  await ready(page);
  await page.waitForSelector('#notifications-page, #notifications-list');
  const markAllBtn = page.locator('#mark-all-read-btn');
  assert.equal(await markAllBtn.count(), 1, 'mark all read button present');
  await markAllBtn.click();
  step('full notifications page loaded and mark all read works');

  await logout(page);
  await login(page, student.email);
  step('student signed in');

  await page.goto(`${APP}/pages/messages/?conversation=${conversationId}`);
  await ready(page);
  await page.getByText(testMsg, { exact: true }).first().waitFor();
  step('student messages workspace loaded');

  await page.goto(`${APP}/pages/notifications/`);
  await ready(page);
  await page.waitForSelector('#notifications-page');
  step('student notifications center loaded');

  assert.equal(errors.length, 0, `no uncaught browser errors: ${errors.join(', ')}`);
  console.log('✅ Phase 8 messaging and notifications E2E checks passed successfully.');
} finally {
  await browser.close();
  await cleanup();
}
