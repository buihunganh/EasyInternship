// Exercises the employer checkout UI with an isolated Supabase/SePay fixture. No bank request is sent.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const app = process.env.APP_URL || 'http://127.0.0.1:5173';
const user = { id: 'a1b2c3d4-e5f6-4a01-b123-000000000001', email: 'billing-test@example.test' };
const company = { id: 'a1b2c3d4-e5f6-4a01-b123-000000000002', name: 'Doanh nghiệp kiểm thử', verification_status: 'verified' };
const job = { id: 'a1b2c3d4-e5f6-4a01-b123-000000000004', title: 'Thực tập Frontend kiểm thử', status: 'active',
  company_name: company.name, company_id: company.id, work_type: 'remote', city: 'Hà Nội',
  created_at: '2026-12-05T00:00:00Z', published_at: '2026-12-05T01:00:00Z', deadline: '2030-01-01T00:00:00Z' };
const plan = { code: 'test', name: 'Gói kiểm thử', max_active_jobs: 10, duration_days: 30, price_vnd: 20000 };
const order = { id: 'a1b2c3d4-e5f6-4a01-b123-000000000003', payment_code: 'EI0123456789ABCDEF',
  package_name: plan.name, amount_vnd: plan.price_vnd, expires_at: '2030-01-01T00:30:00Z',
  created_at: '2030-01-01T00:00:00Z', bank_code: null, receiving_account: null, qr_url: null };
const browser = await chromium.launch();

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  let featured = false;
  let quotaBlocked = false;
  const pausedJob = { ...job, id: 'a1b2c3d4-e5f6-4a01-b123-000000000005', title: 'Thực tập thiết kế', status: 'paused' };
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(({ user }) => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (/^sb-.+-auth-token$/.test(key)) {
        return JSON.stringify({ access_token: 'fixture', refresh_token: 'fixture', user,
          expires_at: Math.floor(Date.now() / 1000) + 3600 });
      }
      return original.call(this, key);
    };
  }, { user });
  await page.route('**/rest/v1/**', async route => {
    const request = route.request();
    const { pathname: path, searchParams } = new URL(request.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'content-range',
      'content-range': path.endsWith('/jobs') ? '0-0/1' : '*/0' };
    if (request.method() === 'HEAD') return route.fulfill({ status: 200, headers });
    if (path.endsWith('/rpc/search_jobs') && request.method() === 'POST') return route.fulfill({ json: [
      { ...job, total_count: 1, is_featured: featured, skills: [], perks: [], application_count: 0 },
    ] });
    if (quotaBlocked && path.endsWith('/rpc/change_job_status')) return route.fulfill({
      status: 400, headers,
      json: { code: 'PZ001', message: 'Doanh nghiệp đã hết hạn mức tin đang hoạt động. Để đăng thêm tin cùng lúc, hãy mua gói có hạn mức cao hơn.' },
    });
    if (path.endsWith('/rpc/application_match_scores')) return route.fulfill({ json: [] });
    if (request.method() !== 'GET') return route.fulfill({ status: 204 });
    if (path.endsWith('/profiles')) return route.fulfill({ headers,
      json: [{ ...user, role: 'employer', status: 'active', full_name: 'Nhà tuyển dụng', avatar_path: null }] });
    if (path.endsWith('/company_members')) return route.fulfill({ headers, json: [{ company, member_role: 'owner' }] });
    if (path.endsWith('/jobs') && searchParams.get('select')?.includes('deadline')) {
      if (page.url().includes('/pages/candidates/')) {
        return route.fulfill({ headers, json: searchParams.has('status') ? [job] : [job, pausedJob] });
      }
      return route.fulfill({ headers, json: [quotaBlocked ? { ...job, status: 'paused' } : job] });
    }
    if (path.endsWith('/pipeline_stages')) return route.fulfill({ headers, json: [{ id: 'stage-1', name: 'Mới', position: 0 }] });
    return route.fulfill({ headers, json: [] });
  });

  let status;
  let payOnNextCheck = false;
  const actions = [];
  await page.route('**/functions/v1/posting-billing', async route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204 });
    const payload = route.request().postDataJSON();
    assert.equal(payload.company, company.id);
    actions.push(payload.action);
    if (payload.action === 'start') {
      assert.equal(payload.package, plan.code);
      assert.equal(payload.amount_vnd, undefined);
      status = 'pending';
    } else if (payload.action === 'cancel') {
      assert.equal(payload.order, order.id);
      status = 'cancelled';
    } else if (payload.action === 'feature') {
      assert.equal(status, 'paid');
      assert.ok(payload.job === null || payload.job === job.id);
      featured = payload.job !== null;
    } else if (payOnNextCheck) status = 'paid';
    const paid = status === 'paid';
    await route.fulfill({ json: {
      active_jobs: quotaBlocked ? (paid ? 10 : 5) : 1, max_active_jobs: paid ? 10 : 5, configured: true, mode: 'sandbox', verified: true, feature_enabled: true,
      packages: [quotaBlocked ? { ...plan, max_active_jobs: 5 } : plan, { ...plan, code: 'plus', name: 'Plus', max_active_jobs: 100 }],
      pending: status === 'pending' ? order : null,
      active: paid ? { package_name: plan.name, active_until: '2030-01-31T00:00:00Z',
        featured_job: featured ? { id: job.id, title: job.title, visible: true } : null } : null,
      history: status ? [{ ...order, status }] : [],
    } });
  });

  await page.goto(`${app}/pages/employer/`);
  await page.waitForSelector('body[data-ready="true"]');
  await expect(page.locator('#employer-job-list')).toContainText(job.title);
  await page.getByRole('button', { name: 'Gói đăng tin', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const heading = dialog.getByRole('heading', { level: 2 });
  const history = dialog.getByRole('region', { name: 'Lịch sử giao dịch' });
  const plans = dialog.getByRole('region', { name: 'Danh sách gói đăng tin' });
  const choose = dialog.getByRole('button', { name: 'Xem gói đăng tin', exact: true });
  const buy = dialog.getByRole('button', { name: 'Chọn gói: Gói kiểm thử', exact: true });
  const back = dialog.getByRole('button', { name: 'Quay lại thanh toán', exact: true });
  await expect(heading).toHaveText('Thanh toán');
  await expect(history).toContainText('Chưa có giao dịch.');
  await expect(buy).toHaveCount(0);
  await choose.click();
  await expect(heading).toHaveText('Chọn gói đăng tin');
  await expect(history).toHaveCount(0);
  await expect(dialog.getByRole('heading', { name: 'Miễn phí', exact: true })).toBeVisible();
  await expect(dialog.getByText('Tối đa 10 tin hoạt động', { exact: true })).toBeVisible();
  await expect(plans).toContainText('có thể đăng thêm 9 tin');
  assert.equal(await dialog.locator('.app-dialog-content').evaluate(body => body.scrollWidth <= body.clientWidth), true);
  assert.equal(await plans.evaluate(list => list.scrollWidth > list.clientWidth), true);
  await plans.getByRole('button', { name: 'Chọn gói: Plus' }).focus();
  await expect.poll(() => plans.evaluate(list => list.scrollLeft)).toBeGreaterThan(0);
  assert.equal(actions.includes('start'), false);
  await buy.click();
  await expect(heading).toHaveText('Thanh toán đơn');
  await expect(dialog.getByText(order.payment_code, { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Chế độ thử nghiệm/)).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Mã VietQR thanh toán' })).toHaveCount(0);
  await back.click();
  await expect(history).toContainText('Chờ chuyển khoản');
  await dialog.getByRole('button', { name: 'Tiếp tục thanh toán', exact: true }).click();
  await expect(heading).toHaveText('Thanh toán đơn');
  await dialog.getByRole('button', { name: 'Hủy đơn', exact: true }).click();
  await expect(history).toContainText('Đã hủy');
  await history.getByRole('button', { name: `Xem đơn ${order.payment_code}` }).click();
  await expect(heading).toHaveText('Chi tiết giao dịch');
  await expect(dialog.getByText(order.payment_code, { exact: true })).toBeVisible();
  await back.click();
  await choose.click();
  await buy.click();
  await expect(dialog.getByText(order.payment_code, { exact: true })).toBeVisible();
  payOnNextCheck = true;
  await expect(history).toContainText('Đã thanh toán', { timeout: 10000 });
  await expect(dialog.getByRole('region', { name: 'Gói hiện tại' }).getByRole('status')).toContainText('1/10 tin đang hoạt động');
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.getByRole('button', { name: 'Xem các gói', exact: true }).click();
  await expect(dialog.getByText(/Bạn có thể mua gói khác sau/)).toBeVisible();
  await expect(buy).toHaveCount(0);
  assert.equal(await plans.evaluate(list => {
    const cards = [...list.children];
    return cards.length === 3 && cards.every(card => card.getBoundingClientRect().top === cards[0].getBoundingClientRect().top)
      && list.scrollWidth === list.clientWidth;
  }), true);
  assert.ok(actions.includes('cancel'));

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: `Đưa lên nổi bật: ${job.title}` }).click();
  await dialog.getByRole('button', { name: 'Làm nổi bật tin', exact: true }).click();
  await expect(dialog.getByText(`Đang nổi bật · ${job.title}`)).toBeVisible();

  await page.goto(`${app}/`);
  const featuredResult = page.locator(`#job-results [data-job-id="${job.id}"]`);
  await expect(featuredResult.getByText('Nổi bật', { exact: true })).toBeVisible();

  await page.goto(`${app}/pages/employer/`);
  await page.getByRole('button', { name: 'Gói đăng tin', exact: true }).click();
  await dialog.getByRole('button', { name: 'Bỏ nổi bật', exact: true }).click();
  await expect(dialog.getByText(/Chọn một tin công khai đang nhận đơn/)).toBeVisible();
  assert.equal(featured, false);

  quotaBlocked = true;
  status = undefined;
  payOnNextCheck = false;
  const checkoutCount = actions.filter(action => action === 'start').length;
  await page.goto(`${app}/pages/employer/`);
  await page.getByRole('button', { name: `Mở lại nhận đơn: ${job.title}`, exact: true }).click();
  await expect(heading).toHaveText('Chọn gói đăng tin');
  await expect(dialog.getByRole('alert')).toContainText('đã hết hạn mức');
  await expect(plans.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Miễn phí', exact: true }) }))
    .toContainText('Tối đa 5 tin hoạt động');
  await expect(buy).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Chọn gói: Plus', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Gói đăng tin', exact: true }).click();
  await choose.click();
  const equalQuotaPlan = plans.getByRole('article').filter({ has: page.getByRole('heading', { name: plan.name, exact: true }) });
  await expect(buy).toBeVisible();
  await expect(equalQuotaPlan).toContainText('có thể đăng thêm 0 tin');
  await expect(equalQuotaPlan).toContainText('Ưu tiên hiển thị 1 tin nổi bật');
  await page.keyboard.press('Escape');
  status = 'paid';
  await page.getByRole('button', { name: `Mở lại nhận đơn: ${job.title}`, exact: true }).click();
  await expect(heading).toHaveText('Hạn mức đăng tin');
  await expect(dialog.getByRole('alert')).toContainText('Tạm dừng 1 tin đang tuyển');
  await expect(dialog.getByText(/Bạn có thể mua gói khác sau/)).toBeVisible();
  await expect(plans.getByRole('button')).toHaveCount(0);
  assert.equal(actions.filter(action => action === 'start').length, checkoutCount);

  await page.goto(`${app}/pages/candidates/`);
  await expect(page.locator('#candidateCompany')).toHaveText(company.name);
  await expect(page.locator('#candidatePositionStatus')).toHaveText('Đang tuyển');
  await expect(page.getByRole('heading', { name: 'Vị trí này chưa có ứng viên' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Xem tin tuyển dụng', exact: true })).toHaveAttribute('href', new RegExp(job.id));
  await expect(page.locator('.candidate-metrics')).toBeHidden();
  const toolbar = page.getByRole('group', { name: 'Thao tác với ứng viên' });
  await toolbar.getByRole('button', { name: 'Quy trình', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(job.title);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: `Chọn vị trí tuyển dụng: ${job.title}` }).click();
  await page.getByRole('dialog').getByRole('combobox').selectOption(pausedJob.id);
  await page.getByRole('dialog').getByRole('button', { name: 'Xem ứng viên', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#candidatePositionTitle')).toHaveText(pausedJob.title);
  await expect(page.locator('#candidatePositionStatus')).toHaveText('Tạm dừng');
  await expect(page.getByRole('link', { name: 'Xem tin tuyển dụng', exact: true })).toHaveAttribute('href', new RegExp(pausedJob.id));
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(toolbar.getByRole('button', { name: 'Nhắn tin loạt' })).toBeVisible();
    assert.ok(await page.locator('.cand-header').evaluate(header =>
      header.scrollWidth <= header.clientWidth && header.getBoundingClientRect().right <= innerWidth));
  }
  assert.deepEqual(errors, []);
  console.log('Billing overview, plan comparison, order history, checkout and featured jobs E2E passed.');
} finally {
  await browser.close();
}
