// Account menu on every signed-in page, notification preferences and saved jobs (real data, throwaway
// student), mobile menu, logout keeps local drafts, contextual menus on pages still on demo data.
import { chromium, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { STORAGE_KEY, cleanup, demoSession, ready, roleFor, sessionFor, setSession, throwawayStudent } from './session.mjs';
import { createUser, DEMO_PASSWORD, service } from './e2e/helpers.mjs';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
const base = process.env.APP_URL || 'http://127.0.0.1:5173';
const manifest = JSON.parse(await fs.readFile(new URL('../src/design-manifest.json', import.meta.url), 'utf8'));
const menu = () => page.getByRole('button', { name: 'Mở menu tài khoản', exact: true });
try {
  const sessions = { student: await throwawayStudent(), employer: await demoSession('employer'), officer: await demoSession('officer') };
  await page.goto(base + '/');
  for (const entry of manifest.filter(entry => roleFor(entry.slug))) {
    await setSession(page, sessions[roleFor(entry.slug)]);
    await page.goto(base + entry.url, { waitUntil: 'networkidle' }); await ready(page);
    const trigger = menu();
    assert.equal(await trigger.count(), 1, entry.slug + ' account trigger');
    await trigger.click(); await page.getByRole('menu').waitFor();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape'); assert.equal(await page.getByRole('menu').count(), 0);
    await trigger.focus(); await page.keyboard.press('Enter'); await page.getByRole('menu').waitFor();
    await page.getByRole('menuitem', { name: 'Đăng xuất', exact: true }).click();
    await page.getByRole('dialog', { name: 'Đăng xuất tài khoản' }).waitFor();
    await page.getByRole('button', { name: 'Hủy', exact: true }).click(); assert.equal(page.url(), base + entry.url);
    console.log(entry.slug, 'account menu + cancel passed');
  }

  await setSession(page, sessions.student);
  await page.goto(base + '/'); await ready(page);
  await menu().click();
  await page.screenshot({ path: 'test-results/account-menu-desktop.png', animations: 'disabled' });
  await page.mouse.click(300, 400); assert.equal(await page.getByRole('menu').count(), 0);
  await menu().click(); await page.getByRole('menuitem', { name: 'Xem hồ sơ cá nhân' }).click(); await page.waitForURL(base + '/pages/profile/'); await ready(page);
  await menu().click(); await page.getByRole('menuitem', { name: 'Chỉnh sửa hồ sơ / CV' }).click(); await page.waitForURL(base + '/pages/cv-builder/'); await ready(page);

  // A signed-in password change checks the existing password on the server.
  await menu().click(); await page.getByRole('menuitem', { name: 'Đổi mật khẩu', exact: true }).click();
  const changePassword = page.getByRole('dialog', { name: 'Đổi mật khẩu' });
  const newPassword = 'NewPassword@2026';
  await changePassword.getByLabel('Mật khẩu hiện tại', { exact: true }).fill('WrongPassword@2026');
  await changePassword.getByLabel('Mật khẩu mới', { exact: true }).fill(newPassword);
  await changePassword.getByLabel('Nhập lại mật khẩu mới', { exact: true }).fill(newPassword);
  await changePassword.getByRole('button', { name: 'Lưu mật khẩu mới' }).click();
  await expect(changePassword.getByRole('alert')).toHaveText('Mật khẩu hiện tại không đúng.');
  await changePassword.getByLabel('Mật khẩu hiện tại', { exact: true }).fill(DEMO_PASSWORD);
  await changePassword.getByRole('button', { name: 'Lưu mật khẩu mới' }).click();
  await expect(changePassword).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Đã đổi mật khẩu.' })).toBeVisible();
  const studentEmail = JSON.parse(sessions.student).user.email;
  await assert.rejects(sessionFor(studentEmail, DEMO_PASSWORD), /Invalid login credentials/i);
  sessions.student = await sessionFor(studentEmail, newPassword);
  console.log('Password change rejects the wrong current password and accepts the new password for sign-in.');

  // Notification preferences are stored in notification_preferences
  await menu().click(); await page.getByRole('menuitem', { name: 'Cài đặt thông báo' }).click();
  await page.locator('dialog input[name=email_job_alerts]').uncheck(); await page.getByRole('button', { name: 'Lưu cài đặt' }).click();
  await page.waitForFunction(() => /Đã lưu cài đặt/.test(document.getElementById('app-feedback')?.textContent || ''));
  await page.reload(); await ready(page);
  await menu().click(); await page.getByRole('menuitem', { name: 'Cài đặt thông báo' }).click();
  await page.locator('dialog input[name=email_job_alerts]').waitFor();
  assert.equal(await page.locator('dialog input[name=email_job_alerts]').isChecked(), false); await page.keyboard.press('Escape');

  // Saved jobs (saved_jobs table) through the account menu
  await page.goto(base + '/'); await ready(page);
  await page.locator('#job-results [title="Lưu công việc"]').first().click();
  await page.waitForFunction(() => document.querySelector('#job-results [title="Lưu công việc"]')?.getAttribute('aria-pressed') === 'true');
  await menu().click(); await page.getByRole('menuitem', { name: 'Việc làm đã lưu' }).click();
  await page.locator('.app-remove-saved').first().click();
  await page.locator('.app-saved-list .app-muted').waitFor();
  await page.keyboard.press('Escape');

  // Mobile menu fits the screen; logout keeps local drafts
  await page.setViewportSize({ width: 390, height: 844 }); await menu().click();
  const rect = await page.getByRole('menu').boundingBox(); assert(rect.x >= 0 && rect.x + rect.width <= 390); await page.screenshot({ path: 'test-results/account-menu-mobile.png', animations: 'disabled' });
  await page.keyboard.press('End'); assert.equal(await page.locator(':focus').textContent(), 'logoutĐăng xuất');
  await page.getByRole('menuitem', { name: 'Đăng xuất', exact: true }).click(); await page.screenshot({ path: 'test-results/logout-modal-mobile.png', animations: 'disabled' });
  await page.evaluate(() => localStorage.setItem('internships:form:cv-builder', JSON.stringify({ name: 'Keep me' })));
  await page.getByRole('dialog').getByRole('button', { name: 'Đăng xuất', exact: true }).click(); await page.waitForURL(base + '/pages/login/');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), STORAGE_KEY), null);
  assert.notEqual(await page.evaluate(() => localStorage.getItem('internships:form:cv-builder')), null);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Contextual menus on pages still using demo data (the conversation menu is covered by e2e/hiring.e2e.mjs)
  // The feed may be empty on the dev project: post as another throwaway student (removed with it by cleanup()).
  const author = await createUser({ role: 'student', full_name: 'Tác Giả Kiểm Thử' });
  const { error: postError } = await service.from('posts').insert({ author_id: author.id, type: 'question', title: 'Bài kiểm thử tự động', body: 'Nội dung kiểm thử.' });
  if (postError) throw postError;
  await setSession(page, sessions.student);
  await page.goto(base + '/pages/community/'); await ready(page);
  await page.getByRole('button', { name: 'Tùy chọn bài viết' }).first().click(); await page.getByRole('menuitem', { name: 'Báo cáo bài viết' }).click(); await page.getByRole('dialog', { name: 'Báo cáo nội dung' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Profile navigation, preferences, saved jobs, mobile menus, logout, contextual menus passed.');
} finally { await browser.close(); await cleanup(); }
