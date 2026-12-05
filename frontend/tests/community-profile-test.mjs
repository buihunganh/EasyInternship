import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { demoSession, setSession, ready } from './session.mjs';

const base = process.env.APP_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(e.message));

try {
  console.log('--- 1. Testing Student Session on Community Page ---');
  const student = await demoSession('student');
  await page.goto(base + '/pages/community/');
  await setSession(page, student);
  await page.goto(base + '/pages/community/');
  await ready(page);

  // Wait for the shared profile card (core/layout/profileCard.ts) to fill its stats
  await page.waitForFunction(() => {
    return document.querySelectorAll('.community-profile-card .ui-profile-card__stat').length > 0;
  }, { timeout: 10000 });

  const card = page.locator('.community-profile-card');
  assert.equal(await card.isVisible(), true, 'Community profile card should be visible for student');

  const name = await page.locator('.community-profile-card .ui-profile-card__name').textContent();
  console.log('Student Name:', name);
  assert.match(name, /Nguyễn Minh Thư/i);

  const headline = await page.locator('.community-profile-card .ui-profile-card__line >> nth=0').textContent();
  console.log('Student Headline:', headline);
  assert.ok(headline.length > 5);

  const role = await page.locator('.community-profile-card .ui-profile-card__role').textContent();
  console.log('Profile Card Role:', role);
  assert.equal(role, 'Sinh viên');

  const lines = await page.locator('.community-profile-card .ui-profile-card__line').allTextContents();
  console.log('Student Lines:', lines);
  assert.ok(lines.some(c => /HCMUT|Bách Khoa/i.test(c)), 'Should name the university');
  assert.ok(lines.some(c => /GPA/i.test(c)), 'Should show the GPA');

  const stats = await page.locator('.community-profile-card .ui-profile-card__stat').allTextContents();
  console.log('Student Stats:', stats);
  assert.ok(stats.some(s => /Đơn ứng tuyển/i.test(s)));
  assert.ok(stats.some(s => /Việc làm đã lưu/i.test(s)));

  const composerAvatarSrc = await page.locator('.community-composer__avatar').getAttribute('src');
  console.log('Composer Avatar Src:', composerAvatarSrc?.slice(0, 40));
  assert.ok(composerAvatarSrc, 'Composer avatar src should be populated');

  await page.screenshot({ path: 'test-results/community-student-desktop.png', fullPage: true });

  // Test mobile view
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: 'test-results/community-student-mobile.png' });
  await page.setViewportSize({ width: 1366, height: 900 });

  console.log('--- 2. Testing Employer Session on Community Page ---');
  const employer = await demoSession('employer');
  await setSession(page, employer);
  await page.goto(base + '/pages/community/');
  await ready(page);

  await page.waitForFunction(() => {
    const link = document.querySelector('.community-profile-card .ui-profile-card__link')?.getAttribute('href');
    return link && link.includes('/pages/employer/');
  }, { timeout: 10000 });

  const empName = await page.locator('.community-profile-card .ui-profile-card__name').textContent();
  console.log('Employer Name:', empName);
  assert.match(empName, /Mai Phương/i);

  const empHeadline = await page.locator('.community-profile-card .ui-profile-card__line >> nth=0').textContent();
  console.log('Employer Headline:', empHeadline);
  assert.match(empHeadline, /TechNova|Nhà tuyển dụng/i);

  const empLink = await page.locator('.community-profile-card .ui-profile-card__link').getAttribute('href');
  console.log('Employer Link:', empLink);
  assert.match(empLink, /\/pages\/employer\//);

  console.log('--- 3. Testing Guest Session on Community Page ---');
  await setSession(page, null);
  await page.goto(base + '/pages/community/');
  await ready(page);

  const guestCardVisible = await page.locator('.community-profile-card').isVisible();
  console.log('Guest Card Visible:', guestCardVisible);
  assert.equal(guestCardVisible, false, 'Profile card should be hidden for guest');

  assert.deepEqual(errors, []);
  console.log('ALL COMMUNITY SIDEBAR CHECKS PASSED SUCCESSFULLY!');
} finally {
  await browser.close();
}
