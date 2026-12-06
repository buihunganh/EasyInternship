// University demo contact, plus the real community feed and CV builder (as a throwaway student).
// Registration, search, applying, job posting, the
// candidate board and messages (real data since Phases 7–8) are covered by the suites in tests/e2e/.
import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import { cleanup, ready, setSession, throwawayStudent } from './session.mjs';
import { service } from './e2e/helpers.mjs';
const base=process.env.APP_URL||'http://127.0.0.1:5173';
const browser=await chromium.launch();const page=await browser.newPage({viewport:{width:1366,height:900}});page.setDefaultTimeout(8000);
page.setDefaultNavigationTimeout(30000);
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const goto=async slug=>{await page.goto(base+(slug?`/pages/${slug}/`:'/'),{waitUntil:'domcontentloaded'});await ready(page);};
const submit=()=>page.locator('dialog[open] button[type=submit]').click();
try{
  await page.goto(base+'/');await setSession(page,null);
  await page.goto(base+'/pages/messages/');await expect(page).toHaveURL(/login/);
  const student=await throwawayStudent();
  await setSession(page,student);

  await goto('cv-builder');await page.locator('#input-fullname').fill('Demo Tester');await page.locator('#input-school').fill('Demo University');await page.locator('#input-github').fill('github.com/demo');await expect(page.locator('#a4-cv-sheet')).toContainText('Demo University');await expect(page.locator('#preview-links')).toContainText('github.com/demo');
  const summary = page.locator('#input-summary');
  const suggestion = 'Tôi mong muốn vận dụng kiến thức từ Demo University trong kỳ thực tập.';
  const cvPrompt = 'Mình ứng tuyển Frontend Intern ở Đà Nẵng. Mình dùng React làm dự án Sổ chi tiêu.';
  const project = { title: 'Sổ chi tiêu', stack: 'React', description: 'Xây dựng ứng dụng theo dõi chi tiêu bằng React.' };
  const aiRoute = '**/functions/v1/cv-summary';
  const sent = [];
  await page.route(aiRoute, async route => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = route.request().postDataJSON();
    sent.push(body);
    const json = body.prompt ? { suggestions: {
      title: 'Frontend Intern',
      location: 'Đà Nẵng',
      school: 'Trường do phản hồi AI đề xuất',
      summary: 'Đoạn tóm tắt có sẵn cần được giữ lại.',
      skills: ['React'],
      projectTitle: project.title,
      projectStack: project.stack,
      projectDescription: project.description,
    } } : { summary: suggestion };
    await route.fulfill({ headers, json });
  });
  await summary.fill('Tóm tắt do sinh viên viết.');
  const suggest = page.getByRole('button', { name: 'Gợi ý viết bằng AI', exact: true });
  await suggest.click();
  assert.equal(sent.length, 0);
  await submit();
  await expect(page.locator('dialog[open]')).toContainText(suggestion);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].school, 'Demo University');
  assert.deepEqual(Object.keys(sent[0]).sort(), ['major', 'projects', 'school', 'skills', 'title']);
  await expect(summary).toHaveValue('Tóm tắt do sinh viên viết.');
  await page.getByRole('button', { name: 'Áp dụng gợi ý', exact: true }).click();
  await expect(summary).toHaveValue(suggestion);
  await expect(page.locator('#preview-summary')).toHaveText(suggestion);

  const title = page.locator('#input-title');
  const location = page.locator('#input-location');
  await title.fill('');
  await location.fill('');
  await suggest.click();
  const writingDialog = page.getByRole('dialog', { name: 'Gợi ý viết bằng AI' });
  await writingDialog.getByLabel('Yêu cầu cho AI').fill(cvPrompt);
  assert.equal(sent.length, 1);
  await submit();
  await expect(writingDialog).toContainText('Chọn các mục bạn muốn điền vào CV.');
  assert.equal(sent[1].prompt, cvPrompt);
  assert.deepEqual(Object.keys(sent[1]).sort(), ['fields', 'major', 'projects', 'prompt', 'school', 'skills', 'title']);
  assert.ok(sent[1].fields.includes('title') && sent[1].fields.includes('projectTitle'));
  for (const field of ['fullname', 'school', 'summary', 'github']) assert.ok(!sent[1].fields.includes(field));
  await expect(writingDialog).not.toContainText('Trường do phản hồi AI đề xuất');
  await expect(title).toHaveValue('');
  await expect(page.locator('[data-demo-project]')).toBeHidden();
  await writingDialog.getByRole('checkbox', { name: /^Địa điểm/ }).uncheck();
  const projectName = writingDialog.getByRole('checkbox', { name: /^Tên dự án/ });
  const applySuggestions = writingDialog.getByRole('button', { name: 'Áp dụng gợi ý', exact: true });
  await projectName.uncheck();
  await applySuggestions.click();
  await expect(writingDialog.getByRole('alert')).toContainText('Chọn tên dự án');
  await expect(title).toHaveValue('');
  await projectName.check();
  await applySuggestions.click();
  await expect(title).toHaveValue('Frontend Intern');
  await expect(location).toHaveValue('');
  await expect(page.locator('#input-school')).toHaveValue('Demo University');
  await expect(summary).toHaveValue(suggestion);
  await expect(page.locator('[data-demo-project]')).toBeVisible();
  await expect(page.locator('.cvb-extra--skill')).toContainText('React');
  await expect(page.locator('#a4-cv-sheet')).toContainText(project.title);
  await expect(page.locator('#a4-cv-sheet')).toContainText(project.description);
  await page.unroute(aiRoute);
  await page.getByRole('button',{name:'Thêm dự án mới',exact:true}).click();await page.locator('dialog input[name=title]').fill('Demo Project');await page.locator('dialog textarea').fill('Project description');await submit();await expect(page.locator('#a4-cv-sheet')).toContainText('Demo Project');await page.getByRole('button',{name:/Lưu & Cập nhật/}).click();await expect(page.locator('#app-feedback')).toContainText(/Đã tạo CV|Đã lưu CV/);await expect(page).toHaveURL(/[?&]id=/);await page.reload();await ready(page);await expect(page.locator('#preview-name')).toHaveText('DEMO TESTER');await expect(page.locator('#a4-cv-sheet')).toContainText('Demo Project');
  await page.evaluate(()=>window.dispatchEvent(new Event('beforeprint')));await page.emulateMedia({media:'print'});await expect(page.locator('input:visible')).toHaveCount(0);await expect(page.locator('#demo-print-region')).toBeVisible();await page.emulateMedia({media:'screen'});await page.evaluate(()=>window.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('#preview-target')).toHaveText('Frontend Intern');
  await expect(page.locator('#a4-cv-sheet')).toContainText(project.description);
  console.log('CV summary, AI field selection, project CRUD, persistence and print isolation passed.');

  await page.getByRole('link', { name: 'Liên hệ hỗ trợ', exact: true }).click();
  await expect(page).toHaveURL(/\/pages\/help\/#lien-he$/);
  await expect(page.locator('#lien-he')).toBeVisible();

  await setSession(page,student);
  await goto('community');
  const body = `Demo community post ${Date.now()}`;
  await page.getByRole('button', { name: /Chia sẻ kinh nghiệm phỏng vấn/ }).click();
  await page.locator('dialog[open] textarea[name=body]').fill(body);
  await submit();
  const post = page.locator('#community-feed article').filter({ hasText: body });
  await expect(post).toBeVisible();
  const commentButton = post.getByRole('button', { name: /Bình luận/ });
  await commentButton.click();
  await page.locator('dialog[open] textarea[name=comment]').fill('Demo comment');
  await submit();
  await expect(page.locator('dialog[open] .community-comments')).toContainText('Demo comment');
  await page.reload();
  await ready(page);
  await commentButton.click();
  await expect(page.locator('dialog[open] .community-comments')).toContainText('Demo comment');
  await page.keyboard.press('Escape');
  // The partnership form is for companies and guests (students don't get its button): send it as a guest
  const guest=await browser.newPage({viewport:{width:1366,height:900}});guest.on('pageerror',e=>errors.push(e.message));await guest.goto(base+'/pages/university/');await ready(guest);await guest.locator('#btn-contact-career').click();const contact=guest.locator('#partner-inquiry-form');await contact.locator('input').nth(0).fill('Demo Tester');await contact.locator('input').nth(1).fill('Demo Company');await contact.locator('input').nth(2).fill('demo@example.com');await contact.locator('button[type=submit]').click();await expect(guest.locator('#contact-modal')).not.toBeVisible();await guest.close();
  await goto('university');await expect(page.locator('#btn-contact-career')).toBeHidden();
  // Remove the inquiry this test just sent, so the university's demo inbox stays clean
  await service.from('partner_inquiries').delete().eq('contact_name','Demo Tester').eq('email','demo@example.com');
  console.log('Community posting, comments, persistence and university contact passed.');
  assert.deepEqual(errors,[]);console.log('All demo integration checks passed.');
}finally{await browser.close();await cleanup();}
