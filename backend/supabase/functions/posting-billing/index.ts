import { paymentsDb, sepayMode, uuid } from '../_shared/sepay.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: cors });
const problem = (error: string, status: number) => json({ error }, status);

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return problem('Phương thức không hợp lệ.', 405);
  const token = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return problem('Vui lòng đăng nhập lại.', 401);

  const db = paymentsDb();
  const { data: { user }, error: authError } = await db.auth.getUser(token);
  if (authError || !user) return problem('Vui lòng đăng nhập lại.', 401);
  const body = await request.json().catch(() => null);
  if (!body || typeof body.company !== 'string' || !uuid.test(body.company)) return problem('Doanh nghiệp không hợp lệ.', 400);

  const args = { p_company: body.company, p_user: user.id };
  const mode = sepayMode();
  const bank = (Deno.env.get('SEPAY_BANK_CODE') ?? '').trim();
  const account = (Deno.env.get('SEPAY_BANK_ACCOUNT') ?? '').trim();
  const configured = /^[a-z0-9_-]{2,32}$/i.test(bank) && /^[a-z0-9]{4,32}$/i.test(account) && Boolean(Deno.env.get('SEPAY_WEBHOOK_SECRET')?.trim());
  const report = (error: { code: string; message: string }) => error.code === '42501' ? problem(error.message, 403)
    : error.code === 'P0001' ? problem(error.message, 409)
    : error.code === 'P0002' ? problem(error.message, 404) : problem('Chưa thể tải thông tin thanh toán. Vui lòng thử lại.', 503);

  if (body.action === 'start') {
    if (typeof body.package !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(body.package)) return problem('Gói đăng tin không hợp lệ.', 400);
    if (!configured) return problem('Thanh toán SePay chưa được cấu hình.', 503);
    const { error } = await db.rpc('start_posting_checkout', { ...args, p_package: body.package, p_bank: bank, p_account: account });
    if (error) return report(error);
  } else if (body.action === 'cancel') {
    if (typeof body.order !== 'string' || !uuid.test(body.order)) return problem('Đơn thanh toán không hợp lệ.', 400);
    const { error } = await db.rpc('cancel_posting_checkout', { ...args, p_order: body.order });
    if (error) return report(error);
  } else if (body.action === 'feature') {
    if (body.job !== null && (typeof body.job !== 'string' || !uuid.test(body.job))) return problem('Tin tuyển dụng không hợp lệ.', 400);
    const { error } = await db.rpc('set_posting_feature', { ...args, p_job: body.job });
    if (error) return report(error);
  } else if (body.action !== 'view') {
    return problem('Thao tác không hợp lệ.', 400);
  }

  const { data, error } = await db.rpc('get_posting_billing', args);
  if (error) return report(error);
  const { pending, feature_available, ...billing } = data;
  let checkout = null;
  if (pending) {
    const qr = new URL('https://vietqr.app/img');
    qr.search = new URLSearchParams({ acc: pending.receiving_account, bank: pending.bank_code,
      amount: String(pending.amount_vnd), des: pending.payment_code, template: 'compact' }).toString();
    checkout = {
      id: pending.id, package_name: pending.package_name, amount_vnd: pending.amount_vnd,
      expires_at: pending.expires_at, payment_code: pending.payment_code,
      bank_code: mode === 'live' ? pending.bank_code : null,
      receiving_account: mode === 'live' ? pending.receiving_account : null,
      qr_url: mode === 'live' ? qr.href : null,
    };
  }
  return json({ ...billing, mode, configured, pending: checkout, feature_enabled: feature_available === true });
});
