import { createHmac, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';

const MAX_BODY_BYTES = 32 * 1024;
const MAX_CLOCK_SKEW_SECONDS = 300;

type Transfer = Record<string, unknown> & { id: number };

function reply(success: boolean, status = 200) {
  return Response.json({ success }, { status });
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();

  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return bytes.subarray(0, length);
    if (length + value.byteLength > bytes.byteLength) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, length);
    length += value.byteLength;
  }
}

function parseTransfer(bytes: Uint8Array): Transfer | undefined {
  try {
    const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!payload || typeof payload !== 'object' || !('id' in payload)) return;
    if (typeof payload.id === 'number' && Number.isSafeInteger(payload.id) && payload.id > 0) {
      return payload as Transfer;
    }
  } catch {
    return;
  }
}

/** The recorder commits the event and its payment verdict together before returning. */
export async function receiveSePayWebhook(
  request: Request,
  secret: string | undefined,
  recordTransfer: (transfer: Transfer) => Promise<boolean>,
) {
  if (request.method !== 'POST') return reply(false, 405);
  if (!secret?.trim()) return reply(false, 503);

  const timestamp = request.headers.get('x-sepay-timestamp') ?? '';
  const signature = request.headers.get('x-sepay-signature') ?? '';
  if (!/^\d{1,12}$/.test(timestamp) || !/^sha256=[a-f0-9]{64}$/i.test(signature)) return reply(false, 401);
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (skew > MAX_CLOCK_SKEW_SECONDS) return reply(false, 401);

  try {
    const bytes = await readBody(request);
    if (!bytes) return reply(false, 413);

    const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(bytes).digest();
    const supplied = Buffer.from(signature.slice(7), 'hex');
    if (!timingSafeEqual(expected, supplied)) return reply(false, 401);

    const transfer = parseTransfer(bytes);
    if (!transfer) return reply(false, 400);
    return reply(await recordTransfer(transfer));
  } catch {
    return reply(false, 503);
  }
}
