// Clicks every visible non-header/footer button on every page and fails on runtime errors or
// unclickable controls. Signed-in pages use throwaway accounts so clicks never change demo data.
// AUDIT_PAGE=<slug> audits one page.
import { chromium, expect } from '@playwright/test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { STORAGE_KEY, cleanup, ready, roleFor, sessionFor, throwawayEmployer, throwawayStudent } from './session.mjs';
import { createUser, service } from './e2e/helpers.mjs';

const base = process.env.APP_URL || 'http://127.0.0.1:5173';
const browser = await chromium.launch();
const sessions = {};
const pages = {};
async function pageFor(role) {
  if (pages[role ?? 'guest']) return pages[role ?? 'guest'];
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  await context.addInitScript(([key, value]) => {
    if (!sessionStorage.getItem('audit-init')) {   // only once per tab, so in-page sign-outs stick
      sessionStorage.setItem('audit-init', '1');
      Object.keys(localStorage).forEach(k => localStorage.removeItem(k));
      if (value) localStorage.setItem(key, value);
    }
    // Each click starts from a fresh page. A previous template click can leave a CV
    // draft that opens a recovery modal on the next navigation.
    if (location.pathname === '/pages/cv-builder/') {
      Object.keys(localStorage).filter(k => k.startsWith('internships:cv-draft:')).forEach(k => localStorage.removeItem(k));
    }
    window.print = () => { document.body.dataset.printRequested = 'true'; };
  }, [STORAGE_KEY, role ? sessions[role] : null]);
  const page = await context.newPage(); page.setDefaultTimeout(4000);
  await page.route('https://fonts.googleapis.com/**', r => r.abort()); await page.route('https://fonts.gstatic.com/**', r => r.abort());
  page.on('pageerror', e => errors.push({ url: page.url(), error: e.message })); page.on('download', () => downloads++);
  return (pages[role ?? 'guest'] = page);
}
const failures = [], noChange = [], errors = []; let tested = 0, downloads = 0;
const snapshot = page => page.evaluate(() => {
  const text = document.body.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify([...document.querySelectorAll('input,textarea,select')].map(e => [e.value, e.checked]));
  let hash = 0; for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return [location.href, hash, Math.round(scrollY), document.queryCommandState('bold'), document.queryCommandState('italic'), document.queryCommandState('underline')].join('|');
});
let universityId;
try {
  const slugs = ['jobs', ...fs.readdirSync(new URL('../pages', import.meta.url)).filter(s => !s.startsWith('admin'))]
    .filter(slug => !process.env.AUDIT_PAGE || slug === process.env.AUDIT_PAGE);
  const roles = new Set(slugs.map(roleFor));
  if (roles.has('student')) sessions.student = await throwawayStudent();
  if (roles.has('employer')) sessions.employer = await throwawayEmployer();
  if (roles.has('officer')) {
    const { data: university, error } = await service.from('universities')
      .insert({ name: `Trường Kiểm Thử Nút Bấm ${Date.now()}` }).select('id').single();
    assert.ifError(error);
    universityId = university.id;
    const officer = await createUser({ role: 'university_officer', university_id: universityId, full_name: 'Cán Bộ Kiểm Thử' });
    assert.ifError((await service.from('profiles').update({ status: 'active' }).eq('id', officer.id)).error);
    sessions.officer = await sessionFor(officer.email);
  }
  // Detail pages need a real, visible job and its company.
  const query = {};
  if (slugs.some(slug => slug === 'job-detail' || slug === 'company')) {
    const { data: sampleJob, error } = await service.from('jobs').select('id, company_id')
      .eq('status', 'active').is('university_id', null).gt('deadline', new Date().toISOString()).limit(1).single();
    assert.ifError(error);
    query['job-detail'] = `?id=${sampleJob.id}`;
    query.company = `?id=${sampleJob.company_id}`;
  }
  for (const slug of slugs) {
    const path = slug === 'jobs' ? '/' : `/pages/${slug}/${query[slug] ?? ''}`;
    const page = await pageFor(roleFor(slug));
    const visit = async () => {
      // A control may navigate after a slow request (e.g. start a conversation, then open it); when that lands during
      // this reload, load the page again
      await page.goto(base + path, { waitUntil: 'domcontentloaded' }).catch(async e => {
        if (!/interrupted by another navigation/.test(e.message)) throw e;
        await page.waitForLoadState('domcontentloaded');
        await page.goto(base + path, { waitUntil: 'domcontentloaded' });
      });
      await ready(page);
      assert.equal(new URL(page.url()).pathname, new URL(base + path).pathname, `Expected to audit ${slug}`);
    };
    await visit();
    const buttons = await page.locator('button').evaluateAll(bs => bs.map((b, index) => ({ index, text: b.innerText.trim().replace(/\s+/g, ' '), id: b.id, title: b.title, visible: !!b.getClientRects().length && !b.disabled, skip: !!b.closest('header,footer,dialog') || (b.type === 'submit' && !!b.form) || /Đăng xuất/.test(b.innerText) })).filter(b => b.visible && !b.skip));
    for (const target of buttons) {
      await visit(); const b = page.locator('button').nth(target.index);
      if (!await b.isVisible() || await b.isDisabled()) continue;
      const before = await snapshot(page), count = downloads;
      try {
        await b.click();
        tested++;
        // Many handlers wait for Supabase before updating the document.
        const changed = await expect.poll(async () => downloads !== count || before !== await snapshot(page), {
          timeout: 2000,
        }).toBe(true).then(() => true, () => false);
        if (!changed) noChange.push({ slug, ...target });
      } catch (e) { failures.push({ slug, ...target, error: e.message }); }
    }
    console.log(`${slug}: checked ${buttons.length} initial visible controls`);
  }
  console.log(JSON.stringify({ tested, failures, noChange, errors }, null, 2));
  assert.deepEqual(errors, [], 'No runtime errors when clicking controls'); assert.deepEqual(failures, [], 'Every visible control must be clickable');
} finally {
  await browser.close();
  try { await cleanup(); }
  finally {
    if (universityId) assert.ifError((await service.from('universities').delete().eq('id', universityId)).error);
  }
}
