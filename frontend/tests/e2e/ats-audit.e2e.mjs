// ATS audit (ATS_AUDIT.md A1–A9) on the eight-state fixture (ats-fixture.mjs): "Đang xét" leaves out hires, filters come
// from the applicants with live chips, KPIs by column kind, closed cards off the kanban, only valid drawer actions,
// headcount chip + "filled" banner + offer warning, restoring a rejection, default job = the busiest one.
// Throwaway accounts only; cleanup() removes them.
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { atsFixture } from './ats-fixture.mjs';
import { APP, cleanup, ready, service, trackErrors } from './helpers.mjs';
import { sessionFor, setSession } from '../session.mjs';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = trackErrors(page);
const step = s => console.log(`  ✓ ${s}`);
const rows = () => page.locator('.cand-table tbody tr').evaluateAll(rs => rs.map(r => r.innerText.replace(/\s+/g, ' ')));
const tab = name => page.locator('.cand-tabs button', { hasText: name }).first();
const count = async name => Number((await tab(name).locator('.ui-chip').textContent()).trim());
const drawerButtons = () => page.locator('#candidateDrawer button:visible').evaluateAll(bs => bs.map(b => b.innerText.trim()).filter(Boolean));

try {
  const fx = await atsFixture({ openings: 2 });
  await page.goto(`${APP}/pages/login/`); await setSession(page, await sessionFor(fx.owner.email));

  // A4: no ?job= → the job with applications opens (the company also gets an empty job first)
  await service.from('jobs').insert({ company_id: fx.companyId, title: 'Tin trống để kiểm tra', status: 'active', published_at: new Date().toISOString(), description: 'Mô tả '.repeat(20) });
  await page.goto(`${APP}/pages/candidates/`); await ready(page);
  assert.match(await page.textContent('#candidatePositionTitle'), /Frontend/);
  step('A4: without ?job= the board opens the job with applications, not an empty one');

  await page.getByRole('button', { name: 'Bảng', exact: true }).click();
  // A1: tabs
  assert.equal(await count('Đang xét'), 5, 'Đang xét = new, viewed, screening, interviewing, offered');
  assert.equal(await count('Đã tuyển'), 1);
  assert.equal(await count('Đã loại'), 2);
  assert.ok(!(await rows()).some(r => /hired/.test(r)), 'no hire under Đang xét');
  step('A1: "Đang xét" 5 · "Đã tuyển" 1 · "Đã loại" 2 (hires are not counted as in progress)');

  // A6: KPIs
  const kpi = await page.locator('.candidate-metrics > div').evaluateAll(cs => cs.map(c => c.innerText.replace(/\s+/g, ' ')));
  assert.match(kpi[0], /8.*5 đang xét · 1 đã tuyển/);
  assert.match(kpi[2], /\b1\b/); assert.match(kpi[3], /\b1\b.*chờ phản hồi/);
  step(`A6: KPIs ${JSON.stringify(kpi)}`);

  // A2/A3: filters from the applicants, exact matching, live chips
  await page.locator('details summary').first().click();
  const sel = page.locator('.candidate-filters select');
  const uniOptions = await sel.nth(1).locator('option').allTextContents();
  assert.ok(uniOptions.some(o => o.startsWith('HCMUT')) && !uniOptions.some(o => /RMIT/.test(o)), `university options: ${uniOptions}`);
  const hcmut = fx.students.filter(s => s.university === 'HCMUT' && !['rejected', 'withdrawn', 'hired'].includes(s.state)).length;
  await sel.nth(1).selectOption({ label: uniOptions.find(o => o.startsWith('HCMUT')) });
  assert.equal((await rows()).length, hcmut, 'university filter by id');
  assert.equal(await page.locator('[data-active-filters] .cand-filter-chip').count(), 1);
  await page.locator('[data-active-filters] .cand-filter-chip').click();
  assert.equal(await sel.nth(1).inputValue(), '');
  const skillOption = (await sel.nth(3).locator('option').allTextContents()).find(o => o.startsWith('React'));
  assert.ok(skillOption, 'React comes from the submitted CVs');
  await sel.nth(3).selectOption({ label: skillOption });
  const react = fx.students.filter(s => s.skills.includes('React') && !['rejected', 'withdrawn', 'hired'].includes(s.state)).length;
  assert.equal((await rows()).length, react, 'skill filter on CV skills');
  await sel.nth(3).selectOption({ index: 0 });
  assert.equal(await page.locator('[data-active-filters]').isHidden(), true);
  step(`A2/A3: filter options from applicants, exact by school (${hcmut}) and CV skill (${react}), chips mirror and clear filters`);

  // A7: kanban without closed cards
  await page.getByRole('button', { name: 'Kanban', exact: true }).click();
  for (const s of [fx.by.rejected, fx.by.withdrawn]) assert.equal(await page.locator(`.candidate-board [data-application-id="${s.appId}"]`).count(), 0);
  // A12: a hired card has no "Chuyển vòng"; the move dialog never offers the "Đã tuyển" column
  const hiredCard = page.locator(`.candidate-board [data-application-id="${fx.by.hired.appId}"]`);
  assert.equal(await hiredCard.locator('button:visible', { hasText: 'Chuyển vòng' }).count(), 0);
  await page.locator(`.candidate-board [data-application-id="${fx.by.new.appId}"] button`, { hasText: 'Chuyển vòng' }).click();
  const targets = await page.locator('dialog[open] select[name=stage_id] option').allTextContents();
  assert.ok(!targets.includes('Đã tuyển'), `move targets: ${targets}`);
  await page.keyboard.press('Escape');
  step('A12: finished cards cannot move; "Đã tuyển" is not a drag target');
  await page.locator('.cand-closed-note button').click();
  assert.equal(await count('Đã loại'), 2); assert.equal((await rows()).length, 2);
  step('A7: rejected / withdrawn cards are off the kanban; the note opens the "Đã loại" list');

  // A8: drawer actions per state
  const expectations = {
    new: { has: ['Xếp lịch phỏng vấn', 'Từ chối hồ sơ'] },
    offered: { has: ['Rút lại offer đã gửi'], not: ['Xếp lịch phỏng vấn'] },
    hired: { has: ['Đánh giá thực tập sinh'], not: ['Xếp lịch phỏng vấn', 'Từ chối hồ sơ', 'Đánh giá lại'] },
    withdrawn: { not: ['Xếp lịch phỏng vấn', 'Từ chối hồ sơ', 'Khôi phục hồ sơ', 'Đánh giá lại'] },
    rejected: { has: ['Khôi phục hồ sơ'], not: ['Xếp lịch phỏng vấn', 'Đánh giá lại'] },
  };
  for (const [state, rule] of Object.entries(expectations)) {
    await page.goto(`${APP}/pages/candidates/?job=${fx.jobId}&application=${fx.by[state].appId}`); await ready(page);
    await page.locator('#candidateDrawer h2, #candidateDrawer h3').first().waitFor(); await page.waitForTimeout(800);
    const buttons = (await drawerButtons()).join(' | ');
    for (const b of rule.has ?? []) assert.ok(buttons.includes(b), `${state}: missing "${b}" in ${buttons}`);
    for (const b of rule.not ?? []) assert.ok(!buttons.includes(b), `${state}: should not show "${b}" in ${buttons}`);
  }
  step('A8: the drawer only offers actions valid for the state');

  // A9: restore the rejection
  await page.locator('#candidateRejectBtn').click();
  await page.click('dialog[open] .app-primary');
  await page.waitForFunction(() => /Đã khôi phục/.test(document.getElementById('app-feedback')?.textContent || ''));
  assert.equal((await service.from('applications').select('status').eq('id', fx.by.rejected.appId).single()).data.status, 'shortlisted');
  step('A9: a rejected application is restored to "shortlisted"');

  // A5: headcount — 1/2 not full; then openings = 1 → banner closes the job and answers the remaining applicants
  assert.match(await page.textContent('.cand-capacity'), /Đã tuyển 1\/2/);
  assert.equal(await page.locator('.cand-capacity-banner').isHidden(), true);
  await page.goto(`${APP}/pages/candidates/?job=${fx.jobId}&application=${fx.by.interviewing.appId}`); await ready(page);
  await service.from('jobs').update({ openings: 1 }).eq('id', fx.jobId);
  await page.reload(); await ready(page);
  await page.locator('#makeOfferBtn').click();
  await page.waitForSelector('dialog[open] .ei-banner-warning');
  assert.match(await page.textContent('dialog[open] .ei-banner-warning'), /vượt chỉ tiêu/);
  await page.keyboard.press('Escape');
  const banner = page.locator('.cand-capacity-banner');
  await banner.waitFor();
  assert.match(await banner.textContent(), /Đã tuyển đủ 1\/1/);
  await banner.locator('button').click();
  await page.click('dialog[open] .app-primary');
  await page.waitForFunction(() => /Đã đóng tin/.test(document.getElementById('app-feedback')?.textContent || ''));
  const after = (await service.from('applications').select('status').eq('job_id', fx.jobId)).data.map(a => a.status).sort();
  assert.deepEqual(after, ['hired', 'offered', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'withdrawn'].sort());
  assert.equal((await service.from('jobs').select('status').eq('id', fx.jobId).single()).data.status, 'closed');
  step('A5: "Đã tuyển x/y" chip, offer warning over headcount, "filled" banner closes the job and answers the rest (pending offer untouched)');

  assert.deepEqual(errors, [], 'no uncaught page errors');
  console.log('ATS audit E2E passed.');
} finally {
  await browser.close();
  await cleanup();
}

