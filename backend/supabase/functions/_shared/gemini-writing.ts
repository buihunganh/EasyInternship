import { createClient } from 'npm:@supabase/supabase-js@2.118.0';
import { callGemini } from './gemini.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function readJson(req: Request): Promise<unknown> {
  const reader = req.body?.getReader();
  if (!reader) return null;

  const bytes = new Uint8Array(32_768);
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > bytes.length) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, length);
    length += value.length;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
}

export function readWritingContext(value: unknown, limits: Record<string, number>) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  const context: Record<string, string> = {};
  for (const [field, maxLength] of Object.entries(limits)) {
    const input = data[field];
    if (typeof input !== 'string' || input.length > maxLength) return null;
    context[field] = input.trim();
  }
  return context;
}

type WritingTask = {
  context: Record<string, string>;
  instruction: string;
  responseSchema?: Record<string, unknown>;
  maxOutputTokens: number;
  output: (text: string) => Record<string, unknown> | null;
};

export function plainTextTask(context: Record<string, string>, instruction: string, field: string,
  limit: number, maxOutputTokens: number, normalize = (text: string) => text): WritingTask {
  return {
    context,
    instruction,
    maxOutputTokens,
    output(text) {
      const result = normalize(text);
      return result && result.length <= limit ? { [field]: result } : null;
    },
  };
}

export function geminiWritingHandler(feature: 'cv-summary' | 'job-description',
  readTask: (value: unknown) => WritingTask | null) {
  return async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

    const token = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return json({ error: 'unauthorized' }, 401);
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);
    if (authError || !user) return json({ error: 'unauthorized' }, 401);

    const task = readTask(await readJson(req).catch(() => null));
    if (!task) return json({ error: 'invalid_context' }, 400);

    const key = Deno.env.get('GEMINI_API_KEY');
    if (!key) return json({ error: 'unavailable' }, 503);
    const { data: reservation, error: quotaError } = feature === 'cv-summary'
      ? await supabase.rpc('reserve_cv_summary_request', { p_student: user.id })
      : await supabase.rpc('reserve_ai_writing_request', { p_user: user.id, p_feature: feature });
    if (quotaError) {
      console.error(feature, 'quota', quotaError.code);
      return json({ error: 'unavailable' }, 503);
    }
    if (reservation === 'forbidden') return json({ error: 'forbidden' }, 403);
    if (reservation === 'rate_limited') return json({ error: 'rate_limited' }, 429);
    if (reservation !== 'allowed') return json({ error: 'unavailable' }, 503);

    const result = await callGemini({
      key,
      instruction: task.instruction,
      parts: [{ text: JSON.stringify(task.context) }],
      maxOutputTokens: task.maxOutputTokens,
      responseSchema: task.responseSchema,
    });
    if (!result.ok && result.reason !== 'empty') {
      console.error(feature, 'Gemini request failed', result.reason, result.status ?? '');
      return json({ error: 'unavailable' }, 503);
    }
    const output = result.ok && result.finishReason === 'STOP' ? task.output(result.text) : null;
    return output ? json(output) : json({ error: 'invalid_output' }, 502);
  };
}
