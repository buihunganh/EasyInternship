// Design tokens ("Giấy & Mực", styles/tokens.css) on every page as the right role: warm paper body, ink text,
// vermilion (đỏ son) pill primary buttons, no horizontal overflow at 390px.
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { demoSession, ready, roleFor, setSession } from './session.mjs';

const base = 'http://127.0.0.1:5173';
const browser = await chromium.launch(); const page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
const slugs = ['jobs', ...fs.readdirSync(new URL('../pages', import.meta.url))];
const sessions = { student: await demoSession('student'), employer: await demoSession('employer'), admin: await demoSession('admin'), officer: await demoSession('officer') };
await page.goto(base + '/');
for (const slug of slugs) {
  const path = slug === 'jobs' ? '/' : `/pages/${slug}/`;
  const role = roleFor(slug);
  await setSession(page, role ? sessions[role] : null);
  await page.setViewportSize({ width: 1313, height: 927 }); await page.goto(base + path);
  if (slug !== 'admin-login') await ready(page);
  assert.equal(new URL(page.url()).pathname, path, `Expected ${path}, not a redirect`);
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(244, 242, 238)');
  await expect(page.locator('body')).toHaveCSS('color', 'rgb(28, 31, 35)');
  const button = page.locator('.ui-btn--primary:not(:disabled),button.bg-primary:not(.rounded-full):not([aria-pressed="true"]):not(:has-text("Video Call")),.admin-primary').first(); if (await button.count()) {
    await expect(button).toHaveCSS('background-color', 'rgb(185, 59, 29)'); await expect(button).toHaveCSS('border-radius', '999px');
  }
  // Status chips are a dot + coloured text (no tinted pill); tags that aren't statuses are not pill-shaped.
  const tinted = await page.evaluate(() => [...document.querySelectorAll(
    '.ui-chip--success,.ui-chip--warning,.ui-chip--danger,.ui-chip--signal,.ui-chip--muted,[class*="ei-chip-"]')]
    .filter(c => c.offsetParent && getComputedStyle(c).backgroundColor !== 'rgba(0, 0, 0, 0)')
    .map(c => c.textContent.trim()));
  assert.deepEqual(tinted, [], path + ' status chips must have no background');
  const pillTags = await page.evaluate(() => [...document.querySelectorAll('.ui-chip--neutral')]
    .filter(c => c.offsetParent && getComputedStyle(c).borderTopLeftRadius === '999px').length);
  assert.equal(pillTags, 0, path + ' tags must not be pill-shaped');
  assert.equal(await page.locator('.ui-verified[aria-hidden="true"]').count(), 0, path + ' verified badge hidden from screen readers');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, path + ' overflow');
  console.log(path, 'passed');
}
// Review fixes: no double dot on profile, admin tabs use dot style, unverified is not green, job-detail badge inline.
const tintedIn = () => page.evaluate(() => [...document.querySelectorAll('[class*="ei-chip-"],.ui-chip--success,.ui-chip--warning,.ui-chip--danger,.ui-chip--signal')]
  .filter(c => c.offsetParent && getComputedStyle(c).backgroundColor !== 'rgba(0, 0, 0, 0)').map(c => c.textContent.trim()));
await setSession(page, sessions.student); await page.goto(base + '/pages/profile/'); await ready(page);
assert.equal(await page.locator('[class*="ui-chip--"] .prof-dot').count(), 0, 'profile chip has a second dot');
await setSession(page, sessions.admin);
for (const tab of ['jobs', 'companies', 'users', 'reports']) {
  await page.goto(base + '/pages/admin/#' + tab); await ready(page); await page.waitForTimeout(1500);
  assert.deepEqual(await tintedIn(), [], 'admin #' + tab + ' status chips must have no background');
}
await page.goto(base + '/pages/admin/#companies'); await ready(page); await page.waitForTimeout(1500);
for (const c of await page.locator('.ei-chip-unverified').all()) assert.notEqual(await c.evaluate(e => getComputedStyle(e).color), 'rgb(29, 115, 72)', 'unverified must not be green');
await setSession(page, sessions.employer); await page.goto(base + '/pages/employer/'); await ready(page);
const jobId = await page.locator('[data-job-id]').first().getAttribute('data-job-id');
await page.goto(base + '/pages/job-detail/?id=' + jobId); await ready(page);
const link = page.locator('.jobs-company-card__name a'), mark = page.locator('.jobs-company-card__name .ui-verified');
await expect(mark).toHaveCount(1);
const [lb, mb] = [await link.boundingBox(), await mark.boundingBox()];
assert.ok(Math.abs((lb.y + lb.height / 2) - (mb.y + mb.height / 2)) < 8, 'job-detail badge must sit on the name line');
assert.equal(await page.locator('main h1 + *').innerText().then(t => t.includes('✓')), false, 'job-detail meta keeps an old ✓');
console.log('review fixes passed');
// Verified company: filled blue badge after the name, no "Doanh nghiệp: Đã xác thực" chip.
await setSession(page, sessions.employer); await page.setViewportSize({ width: 1313, height: 927 });
await page.goto(base + '/pages/employer/'); await ready(page);
const badge = page.locator('#employer-title .ui-verified');
await expect(badge).toHaveCount(1);
await expect(badge).toHaveCSS('color', 'rgb(24, 119, 242)');
await expect(badge).toHaveAttribute('aria-label', 'Đã xác thực');
assert.match(await badge.evaluate(e => getComputedStyle(e).fontVariationSettings), /"FILL" 1/);
await expect(page.locator('#employer-eyebrow .ei-chip')).toHaveCount(0);
console.log('verified badge passed');
assert.deepEqual(errors, []); await browser.close();
