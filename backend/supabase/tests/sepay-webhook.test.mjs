import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { receiveSePayWebhook } from '../functions/sepay-webhook/webhook.ts';

const secret = 'test-only-sepay-secret';
const raw = '{"id":4351, "content":"Thanh toán thử", "transferAmount":20000}';

function signedRequest(body = raw, { timestamp = Math.floor(Date.now() / 1000), signedBody = body } = {}) {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${signedBody}`).digest('hex');
  return new Request('https://example.test/sepay-webhook', {
    method: 'POST', body,
    headers: { 'x-sepay-timestamp': String(timestamp), 'x-sepay-signature': `sha256=${signature}` },
  });
}

const unexpectedTransfer = () => assert.fail('Unauthenticated or malformed transfers must not reach the recorder');

test('SePay signature verifies the exact UTF-8 bytes and returns the recorded verdict', async () => {
  for (const verdict of [true, false]) {
    const response = await receiveSePayWebhook(signedRequest(), secret, async transfer => {
      assert.deepEqual(transfer, JSON.parse(raw));
      return verdict;
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: verdict });
  }
});

test('SePay webhook rejects an altered payload or a signature outside the time window', async () => {
  const now = Math.floor(Date.now() / 1000);
  const attempts = [
    signedRequest(JSON.stringify(JSON.parse(raw)), { signedBody: raw }),
    signedRequest(raw, { timestamp: now - 301 }),
    signedRequest(raw, { timestamp: now + 301 }),
  ];
  for (const attempt of attempts) {
    const response = await receiveSePayWebhook(attempt, secret, unexpectedTransfer);
    assert.equal(response.status, 401);
  }
});

test('SePay webhook fails closed when its secret is empty', async () => {
  let recorded = 0;
  for (const value of [undefined, '', '   ']) {
    const response = await receiveSePayWebhook(signedRequest(), value, async () => { recorded++; return true; });
    assert.equal(response.status, 503);
  }
  assert.equal(recorded, 0);
});

test('SePay webhook rejects unidentifiable and oversized transfers', async () => {
  const malformed = await receiveSePayWebhook(signedRequest('{"id":"4351"}'), secret, unexpectedTransfer);
  assert.equal(malformed.status, 400);
  const oversized = await receiveSePayWebhook(signedRequest(' '.repeat(32 * 1024 + 1)), secret, unexpectedTransfer);
  assert.equal(oversized.status, 413);
});

test('SePay webhook returns a retryable failure when the database cannot commit the verdict', async () => {
  const response = await receiveSePayWebhook(signedRequest(), secret, async () => { throw new Error('database unavailable'); });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { success: false });
});
