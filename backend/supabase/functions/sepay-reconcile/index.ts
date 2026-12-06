import { authorized } from '../_shared/email.ts';
import { paymentsDb, recordSePayTransfer, sepayMode, uuid } from '../_shared/sepay.ts';

const PER_PAGE = 100;

Deno.serve(async request => {
  if (request.method !== 'POST') return Response.json({ success: false }, { status: 405 });
  if (!authorized(request)) return Response.json({ success: false }, { status: 401 });
  const apiKey = Deno.env.get('SEPAY_API_KEY')?.trim();
  const bankAccountId = Deno.env.get('SEPAY_BANK_ACCOUNT_ID')?.trim();
  const receivingAccount = Deno.env.get('SEPAY_BANK_ACCOUNT')?.trim();
  if (!apiKey || !bankAccountId || !uuid.test(bankAccountId) || !receivingAccount) {
    return Response.json({ skipped: 'not_configured' });
  }

  const db = paymentsDb();
  const { data: state, error } = await db.rpc('sepay_reconciliation_state', { p_bank_account: bankAccountId, p_account: receivingAccount });
  if (error) return Response.json({ success: false }, { status: 503 });
  if (!state.date_from) return Response.json({ scanned: 0 });

  const base = sepayMode() === 'live' ? 'https://userapi.sepay.vn' : 'https://userapi-sandbox.sepay.vn';
  const params = new URLSearchParams({ bank_account_id: bankAccountId, transfer_type: 'in', transaction_date_sort: 'asc', per_page: String(PER_PAGE) });
  if (state.since_id) params.set('since_id', state.since_id);
  else params.set('transaction_date_from', state.date_from);

  let lastId: string | undefined;
  let scanned = 0;
  try {
    for (let page = 1; ; page++) {
      params.set('page', String(page));
      const result = await fetch(`${base}/v2/transactions?${params}`, {
        headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10000),
      });
      if (!result.ok) throw new Error('SePay transaction list unavailable');
      const { data } = await result.json();
      if (!Array.isArray(data) || data.length > PER_PAGE) throw new Error('Unexpected SePay transaction list');
      for (const transfer of data) {
        if (typeof transfer?.id !== 'string' || !uuid.test(transfer.id)) throw new Error('Invalid SePay transaction identity');
        if (transfer.bank_account_id === bankAccountId) await recordSePayTransfer(db, 'reconciliation', transfer);
        lastId = transfer.id;
        scanned++;
      }
      if (data.length < PER_PAGE) break;
    }

    if (lastId) {
      const { error: cursorError } = await db.rpc('advance_sepay_cursor', {
        p_bank_account: bankAccountId, p_previous: state.since_id, p_next: lastId,
      });
      if (cursorError) throw new Error('Could not save the SePay reconciliation cursor');
    }
    return Response.json({ scanned });
  } catch {
    // The cursor stays on the previous completed scan. Database event IDs make retry safe.
    return Response.json({ success: false }, { status: 503 });
  }
});
