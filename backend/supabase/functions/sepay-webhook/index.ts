import { paymentsDb, recordSePayTransfer } from '../_shared/sepay.ts';
import { receiveSePayWebhook } from './webhook.ts';

Deno.serve(request => receiveSePayWebhook(request, Deno.env.get('SEPAY_WEBHOOK_SECRET'),
  transfer => recordSePayTransfer(paymentsDb(), 'webhook', transfer)));
