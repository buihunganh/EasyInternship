import { createClient } from 'npm:@supabase/supabase-js@2.118.0';

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const sepayMode = () => Deno.env.get('SEPAY_MODE') === 'live' ? 'live' : 'sandbox';
export const paymentsDb = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;

function bankTimestamp(value: unknown) {
  const raw = text(value);
  if (!raw || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw.replace(' ', 'T')}+07:00`);
  if (!Number.isFinite(date.valueOf())) return null;
  const roundTrip = new Date(date.valueOf() + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  return roundTrip === raw ? date.toISOString() : null;
}

export async function recordSePayTransfer(db: ReturnType<typeof paymentsDb>, source: 'webhook' | 'reconciliation', payload: Record<string, unknown>) {
  const webhook = source === 'webhook';
  const amount = webhook ? payload.transferType === 'in' && payload.transferAmount : payload.amount_in;
  const code = text(payload.code)?.toUpperCase();
  const { data, error } = await db.rpc('record_sepay_transfer', {
    p_source: source,
    p_provider_id: String(payload.id),
    p_code: code && /^EI[A-F0-9]{16}$/.test(code) ? code : null,
    p_amount: typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0 ? amount : null,
    p_account: text(webhook ? payload.accountNumber : payload.account_number),
    p_booked_at: bankTimestamp(webhook ? payload.transactionDate : payload.transaction_date),
    p_reference: text(webhook ? payload.referenceCode : payload.reference_number),
    p_payload: payload,
  });
  if (error || typeof data !== 'boolean') throw new Error('Could not store the SePay verdict');
  return data;
}
