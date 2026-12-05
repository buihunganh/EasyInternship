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
    if (request.method() !== 'GET') return route.fulfill({ status: 204 });
    if (path.endsWith('/profiles')) return route.fulfill({ headers,
      json: [{ ...user, role: 'employer', status: 'active', full_name: 'Nhà tuyển dụng', avatar_path: null }] });
    if (path.endsWith('/company_members')) return route.fulfill({ headers, json: [{ company, member_role: 'owner' }] });
    if (path.endsWith('/jobs') && searchParams.get('select')?.includes('deadline')) {
      return route.fulfill({ headers, json: [job] });
    }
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
      active_jobs: 1, max_active_jobs: paid ? 10 : 3, configured: true, mode: 'sandbox', verified: true, feature_enabled: true,
      packages: [plan], pending: status === 'pending' ? order : null,
      active: paid ? { package_name: plan.name, active_until: '2030-01-31T00:00:00Z',
        featured_job: featured ? { id: job.id, title: job.title, visible: true } : null } : null,
      history: status ? [{ ...order, status }] : [],
    } });
  });

  await page.goto(`${app}/pages/employer/`);
  await page.waitForSelector('body[data-ready="true"]');
  await expect(page.locator('#employer-job-list')).toContainText(job.title);
  await page.getByRole('button', { name: 'Gói đăng tin', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Gói đăng tin' });
  const buy = dialog.getByRole('button', { name: 'Chọn gói Gói kiểm thử' });
  await buy.click();
  await expect(dialog.getByText(order.payment_code, { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Chế độ thử nghiệm/)).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Mã VietQR thanh toán' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Hủy đơn', exact: true }).click();
  await expect(dialog.getByText(/Đã hủy/)).toBeVisible();
  await buy.click();
  await expect(dialog.getByText(order.payment_code, { exact: true })).toBeVisible();
  payOnNextCheck = true;
  await expect(dialog.getByText(/Đã thanh toán/)).toBeVisible({ timeout: 10000 });
  await expect(dialog.getByRole('status')).toContainText('1/10 tin đang hoạt động');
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
  assert.deepEqual(errors, []);
  console.log('SePay checkout and featured jobs E2E passed.');
} finally {
  await browser.close();
}
