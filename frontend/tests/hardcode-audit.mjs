// Hardcode audit (HARDCODE_AUDIT_PLAN.md): for each role, opens the pages that role uses and lists
//   * visible controls with no real feature: buttons left to the "Tính năng này đang được phát triển." fallback
//     (data-generic="not-ready") and links that still go nowhere (href="#" with a placeholder dialog);
//   * leftover design sample text (tokens from the design export that no real data contains).
// Read-only: uses the seeded demo accounts but never clicks. Report: test-results/hardcode-audit.json.
// Exit code 1 when anything is found, so a clean run proves the pages have no dead hardcode left.
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import { demoSession, setSession } from './session.mjs';
import { service } from './e2e/helpers.mjs';
const APP = process.env.APP_URL || 'http://127.0.0.1:5173';
const { data: job } = await service.from('jobs').select('id, company_id').eq('status', 'active').limit(1).single();
const { data: cv } = await service.from('cvs').select('public_slug').eq('is_public', true).limit(1).maybeSingle();
const P = s => `/pages/${s}/`;
const common = ['/', P('community'), `${P('job-detail')}?id=${job.id}`, `${P('company')}?id=${job.company_id}`, P('university'), P('notifications'), P('about'), P('help'), P('terms'), P('privacy')];
const roles = {
  guest: ['/', P('community'), `${P('job-detail')}?id=${job.id}`, `${P('company')}?id=${job.company_id}`, P('university'), P('login'), P('register'), P('reset-password'), P('verify'), P('about'), P('help'), P('terms'), P('privacy'), ...(cv ? [`${P('cv')}?slug=${cv.public_slug}`] : [])],
  student: [...common, P('profile'), P('cv-builder'), P('applications'), P('messages')],
  employer: [...common, P('employer'), P('candidates'), P('post-job'), P('company-settings'), P('messages')],
  officer: [...common, P('university-portal')],
  admin: [P('admin'), '/', P('community')],
};
// Design-export tokens only (seeded names such as "Nguyễn Minh Thư" or "TechNova" are real demo data)
const SAMPLE = /Bitexco|Trần Nhật Nam|Internships\.io|technova\.io|Lorem|ipsum|ĐHQG & Bách Khoa|Tier-1|LaunchPad|TN-2024|Cẩm nang & Công cụ/;
const browser = await chromium.launch();
const report = {};
for (const [role, urls] of Object.entries(roles)) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  await page.route('https://fonts.googleapis.com/**', r => r.abort());
  if (role !== 'guest') { await page.goto(`${APP}/pages/login/`); await setSession(page, await demoSession(role)); }
  for (const url of urls) {
    await page.goto(APP + url);
    await page.waitForSelector('body[data-ready="true"]', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const found = await page.evaluate(sample => {
      const visible = e => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length) && !e.closest('[hidden]');
      const txt = e => (e.getAttribute('aria-label') || e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 70);
      // Only controls that still have no destination: modules may give a placeholder link a real href later
      const dead = e => ['not-ready', 'dev-placeholder', 'footer-placeholder'].includes(e.dataset.generic) && (e.tagName !== 'A' || e.getAttribute('href') === '#');
      const generic = [...document.querySelectorAll('[data-generic]')].filter(e => visible(e) && dead(e)).map(e => `${e.dataset.generic}: ${txt(e)}`);
      const samples = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) { const n = walker.currentNode; const t = n.textContent.trim(); if (t && new RegExp(sample).test(t) && n.parentElement && visible(n.parentElement)) samples.push(t.slice(0, 80)); }
      return { landed: location.pathname + location.search, generic, samples: [...new Set(samples)] };
    }, SAMPLE.source);
    (report[role] ??= {})[url] = found;
  }
  await context.close();
}
await browser.close();
fs.mkdirSync('test-results', { recursive: true });
fs.writeFileSync('test-results/hardcode-audit.json', JSON.stringify(report, null, 2));
let found = 0;
for (const [role, pages] of Object.entries(report)) {
  console.log(`\n### ${role}`);
  for (const [url, r] of Object.entries(pages)) {
    if (!r.generic.length && !r.samples.length) continue;
    found++;
    console.log(`- ${url}${r.landed !== url ? ` (→ ${r.landed})` : ''}`);
    [...new Set(r.generic)].forEach(g => console.log(`    ${g}`));
    r.samples.forEach(s => console.log(`    sample: ${s}`));
  }
}
console.log(found ? `\n${found} page(s) with dead hardcode. Details: test-results/hardcode-audit.json` : '\nNo dead hardcode found.');
process.exit(found ? 1 : 0);
