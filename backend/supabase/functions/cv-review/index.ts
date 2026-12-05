// cv-review: Gemini scores a CV against one job (AI_CV_REVIEW_PLAN.md §5, §12).
//   preview     – a student checks one of their CVs on the job page (JWT). Cached per content fingerprint.
//   application – score the CV frozen in an application: called by the applications trigger (x-webhook-secret), by the
//                 student right after applying, or by a recruiter's board for applications still without a review (JWT).
//                 Reuses a matching preview, otherwise charges the company cap. One Gemini call per application (claim).
//   rescore     – a recruiter of the hiring company asks for a fresh review of an application (JWT).
// Env: GEMINI_API_KEY, optional GEMINI_REVIEW_MODEL, EI_WEBHOOK_SECRET (trigger); SUPABASE_* come from the runtime.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';
import { extractText, getDocumentProxy } from 'npm:unpdf@2.2.1';
import { authorized } from '../_shared/email.ts';
import { callGemini, DEFAULT_GEMINI_MODEL, type GeminiPart } from '../_shared/gemini.ts';
import { canonicalJson, cvIsEmpty, isPdf, MIN_PDF_TEXT, normalizeCv, normalizeJob, redactText, sha256Hex, type CvInput, type JobInput } from './normalize.ts';
import { INSTRUCTION, maxOutputTokens, PROMPT_VERSION, responseSchema } from './prompt.ts';
import { builderEvidence, scoreReview, textEvidence, type ScoredReview } from './score.ts';

const MODEL = Deno.env.get('GEMINI_REVIEW_MODEL') || DEFAULT_GEMINI_MODEL;
const MAX_PDF_BYTES = 5 * 1024 * 1024;
const COMPANY_DAILY_REVIEWS = 300;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

class Failure extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

type ReviewRow = {
  id: string; job_id: string; student_id: string; cv_id: string | null; application_id: string | null;
  cv_kind: 'builder' | 'pdf'; cv_fingerprint: string; job_fingerprint: string; prompt_version: number; model: string;
  score: number; skill_score: number | null; fit_score: number; result: Record<string, unknown>; created_at: string;
  cv_updated_at: string | null; job_content_at: string | null;
};
type Source =
  | { kind: 'builder'; cv: CvInput; fingerprint: string }
  | { kind: 'pdf'; bytes: Uint8Array; text: string; fingerprint: string };   // text: redacted, '' for a scanned PDF
type Job = { id: string; company_id: string; status: string; contentAt: string; input: JobInput; fingerprint: string };

const env = (name: string) => Deno.env.get(name) ?? '';
const service = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });

async function readBody(req: Request): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length') ?? 0) > 4096) throw new Failure(413, 'invalid_request');
  const text = await req.text();
  if (text.length > 4096) throw new Failure(413, 'invalid_request');
  try {
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* fall through */ }
  throw new Failure(400, 'invalid_request');
}

function uuid(value: unknown) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Failure(400, 'invalid_request');
  return value.toLowerCase();
}

const fresh = (row: ReviewRow | null, source: Source, job: Job) => !!row && row.cv_fingerprint === source.fingerprint &&
  row.job_fingerprint === job.fingerprint && row.prompt_version === PROMPT_VERSION && row.model === MODEL;
const sameTime = (a: string | null, b: string | null) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();

function present(row: ReviewRow, audience: 'student' | 'recruiter') {
  const result = { ...row.result };
  if (audience === 'recruiter') delete result.improvements;
  return {
    id: row.id, job_id: row.job_id, cv_id: row.cv_id, application_id: row.application_id, cv_kind: row.cv_kind,
    score: row.score, skill_score: row.skill_score, fit_score: row.fit_score, result, created_at: row.created_at,
    cv_updated_at: row.cv_updated_at, job_content_at: row.job_content_at,
  };
}

async function loadJob(client: SupabaseClient, jobId: string): Promise<Job | null> {
  const { data, error } = await client.from('jobs')
    .select('id, company_id, status, content_updated_at, title, description, requirements, duration_months, schedule, work_type, city, job_skills(is_required, skill:skills(name))')
    .eq('id', jobId).maybeSingle();
  if (error) throw new Failure(503, 'unavailable');
  if (!data) return null;
  const input = normalizeJob(data as Record<string, unknown>);
  return { id: data.id, company_id: data.company_id, status: data.status, contentAt: data.content_updated_at, input,
    fingerprint: await sha256Hex(canonicalJson(input)) };
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function pdfText(bytes: Uint8Array) {
  try {
    const { text } = await extractText(await getDocumentProxy(bytes.slice()), { mergePages: true });
    return redactText(Array.isArray(text) ? text.join('\n') : text);
  } catch {
    return '';   // unreadable or image-only: Gemini reads the file instead
  }
}

/** Same rule for previews and applications, so their fingerprints match: structured content first, else the PDF. */
async function resolveSource(client: SupabaseClient, content: unknown, filePath: string | null): Promise<Source> {
  const cv = normalizeCv(content);
  if (!cvIsEmpty(cv)) return { kind: 'builder', cv, fingerprint: await sha256Hex(canonicalJson(cv)) };
  if (!filePath) throw new Failure(422, 'cv_empty');
  if (!/\.pdf$/i.test(filePath)) throw new Failure(415, 'unsupported_file');
  const { data, error } = await client.storage.from('cvs').download(filePath);
  if (error || !data) throw new Failure(404, 'not_found');
  if (data.size > MAX_PDF_BYTES) throw new Failure(413, 'file_too_large');
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (!isPdf(bytes)) throw new Failure(415, 'unsupported_file');
  const text = await pdfText(bytes);
  return { kind: 'pdf', bytes, text: text.length >= MIN_PDF_TEXT ? text : '', fingerprint: await sha256Hex(bytes) };
}

async function reserve(rpc: 'reserve_ai_writing_request' | 'reserve_company_review', args: Record<string, unknown>) {
  const { data, error } = await service.rpc(rpc, args);
  if (error) { console.error('cv-review quota', error.code); throw new Failure(503, 'unavailable'); }
  if (data === 'forbidden') throw new Failure(403, 'forbidden');
  if (data === 'rate_limited') throw new Failure(429, 'rate_limited');
  if (data !== 'allowed') throw new Failure(503, 'unavailable');
}

async function runGemini(job: Job, source: Source): Promise<ScoredReview> {
  const key = env('GEMINI_API_KEY');
  if (!key) throw new Failure(503, 'unavailable');
  // A PDF with readable text is sent as redacted text (no contact details, evidence can be checked);
  // a scanned PDF is sent as the file itself.
  const parts: GeminiPart[] = source.kind === 'builder'
    ? [{ text: JSON.stringify({ job: job.input, cv: source.cv }) }]
    : source.text
      ? [{ text: JSON.stringify({ job: job.input, cv_text: source.text }) }]
      : [{ text: JSON.stringify({ job: job.input, cv: 'CV là tệp PDF đính kèm.' }) },
         { inline_data: { mime_type: 'application/pdf', data: base64(source.bytes) } }];
  const result = await callGemini({
    key, model: MODEL, instruction: INSTRUCTION, parts, responseSchema: responseSchema(job.input),
    maxOutputTokens: maxOutputTokens(job.input), temperature: 0, thinkingLevel: 'LOW', timeoutMs: 50000, retries: 2,
  });
  if (!result.ok) {
    console.error('cv-review Gemini', result.reason, result.status ?? '');
    if (result.reason === 'empty') throw new Failure(502, 'invalid_output');
    if (result.status === 429) throw new Failure(503, 'busy');   // the model's own rate limit, not the user's quota
    throw new Failure(503, 'unavailable');
  }
  const evidence = source.kind === 'builder' ? builderEvidence(source.cv) : source.text ? textEvidence(source.text) : null;
  const scored = result.finishReason === 'STOP' ? scoreReview(result.text, job.input, evidence, source.kind) : null;
  if (!scored) { console.error('cv-review invalid output', result.finishReason); throw new Failure(502, 'invalid_output'); }
  return scored;
}

async function store(fields: Record<string, unknown>, replace = false): Promise<ReviewRow> {
  const { data, error } = await service.rpc('store_cv_review', { p_review: fields, p_replace: replace });
  if (error || !data) { console.error('cv-review store', error?.code); throw new Failure(503, 'unavailable'); }
  return data as ReviewRow;
}

const reviewFields = (job: Job, source: Source, scored: ScoredReview) => ({
  job_id: job.id, cv_kind: source.kind, cv_fingerprint: source.fingerprint, job_fingerprint: job.fingerprint,
  prompt_version: PROMPT_VERSION, model: MODEL, score: scored.score, skill_score: scored.skill_score,
  fit_score: scored.fit_score, result: scored.result, job_content_at: job.contentAt,
});

async function preview(reader: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const cvId = uuid(body.cvId), jobId = uuid(body.jobId);
  const { data: cv, error } = await reader.from('cvs').select('id, student_id, content, file_path, updated_at').eq('id', cvId).maybeSingle();
  if (error) throw new Failure(503, 'unavailable');
  if (!cv || cv.student_id !== userId) throw new Failure(404, 'not_found');
  const job = await loadJob(reader, jobId);
  if (!job || job.status !== 'active') throw new Failure(404, 'not_found');
  const source = await resolveSource(reader, cv.content, cv.file_path);

  const { data: cached } = await service.from('cv_job_reviews').select('*')
    .eq('cv_id', cvId).eq('job_id', jobId).is('application_id', null).maybeSingle<ReviewRow>();
  if (fresh(cached, source, job)) {
    // Content unchanged although a timestamp moved (CV renamed, …): remember the new timestamps so the job page
    // can tell the review is current straight from the table next time.
    if (!sameTime(cached!.cv_updated_at, cv.updated_at) || !sameTime(cached!.job_content_at, job.contentAt)) {
      await service.from('cv_job_reviews').update({ cv_updated_at: cv.updated_at, job_content_at: job.contentAt }).eq('id', cached!.id);
      cached!.cv_updated_at = cv.updated_at; cached!.job_content_at = job.contentAt;
    }
    return { review: present(cached!, 'student'), cached: true };
  }
  if (body.cachedOnly === true) return { review: null, stale: cached ? present(cached, 'student') : null };

  await reserve('reserve_ai_writing_request', { p_user: userId, p_feature: 'cv-review' });
  const scored = await runGemini(job, source);
  const row = await store({ ...reviewFields(job, source, scored), student_id: userId, cv_id: cvId, cv_updated_at: cv.updated_at });
  return { review: present(row, 'student'), cached: false };
}

async function isMember(companyId: string, userId: string) {
  const { data } = await service.from('company_members').select('user_id').eq('company_id', companyId).eq('user_id', userId).maybeSingle();
  return !!data;
}

async function application(client: SupabaseClient, userId: string | null, body: Record<string, unknown>) {
  const applicationId = uuid(body.applicationId ?? body.application_id);
  const { data: app, error } = await client.from('applications')
    .select('id, job_id, student_id, cv_id, cv_snapshot, cv_file_path').eq('id', applicationId).maybeSingle();
  if (error) throw new Failure(503, 'unavailable');
  if (!app) throw new Failure(404, 'not_found');
  const job = await loadJob(service, app.job_id);
  if (!job) throw new Failure(404, 'not_found');
  // The applicant or a member of the hiring company (backfill from the candidates board); the trigger has no user
  const audience = !userId || app.student_id === userId ? 'student' : 'recruiter';
  if (audience === 'recruiter' && !(await isMember(job.company_id, userId!))) throw new Failure(403, 'forbidden');

  const { data: existing } = await service.from('cv_job_reviews').select('*').eq('application_id', applicationId).maybeSingle<ReviewRow>();
  if (existing) return { review: present(existing, audience), cached: true };

  const source = await resolveSource(service, app.cv_snapshot, app.cv_file_path);
  const base = { student_id: app.student_id, cv_id: app.cv_id, application_id: applicationId, cv_updated_at: null };

  if (app.cv_id) {
    const { data: previewRow } = await service.from('cv_job_reviews').select('*')
      .eq('cv_id', app.cv_id).eq('job_id', app.job_id).is('application_id', null).maybeSingle<ReviewRow>();
    if (fresh(previewRow, source, job)) {
      const { id: _id, created_at: _at, application_id: _app, ...copy } = previewRow!;
      return { review: present(await store({ ...copy, ...base }), audience), cached: true };
    }
  }

  // Trigger, applicant and recruiter board may ask at the same moment: only one of them calls Gemini
  const { data: claimed, error: claimError } = await service.rpc('claim_cv_review', { p_application: applicationId });
  if (claimError) { console.error('cv-review claim', claimError.code); throw new Failure(503, 'unavailable'); }
  if (!claimed) return json({ review: null, pending: true }, 202);
  try {
    await reserve('reserve_company_review', { p_company: job.company_id, p_daily_limit: COMPANY_DAILY_REVIEWS });
    const scored = await runGemini(job, source);
    return { review: present(await store({ ...reviewFields(job, source, scored), ...base }), audience), cached: false };
  } finally {
    await service.rpc('release_cv_review', { p_application: applicationId });
  }
}

async function rescore(reader: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const applicationId = uuid(body.applicationId);
  const { data: app, error } = await reader.from('applications')
    .select('id, job_id, student_id, cv_id, cv_snapshot, cv_file_path').eq('id', applicationId).maybeSingle();
  if (error) throw new Failure(503, 'unavailable');
  if (!app) throw new Failure(404, 'not_found');
  const job = await loadJob(service, app.job_id);
  if (!job) throw new Failure(404, 'not_found');
  if (!(await isMember(job.company_id, userId))) throw new Failure(403, 'forbidden');

  // Recruiters can read applicants' CV files through storage RLS (private.can_read_cv_object)
  const source = await resolveSource(reader, app.cv_snapshot, app.cv_file_path);
  await reserve('reserve_ai_writing_request', { p_user: userId, p_feature: 'cv-review-employer' });
  const scored = await runGemini(job, source);
  const row = await store({ ...reviewFields(job, source, scored), student_id: app.student_id, cv_id: app.cv_id,
    application_id: applicationId, cv_updated_at: null }, true);
  return { review: present(row, 'recruiter'), cached: false };
}

const respond = (result: unknown) => result instanceof Response ? result : json(result);

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  try {
    const body = await readBody(req);
    if (req.headers.has('x-webhook-secret')) {
      if (!authorized(req)) return json({ error: 'unauthorized' }, 401);
      if (body.mode !== 'application') throw new Failure(400, 'invalid_request');
      return respond(await application(service, null, body));
    }

    const token = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) return json({ error: 'unauthorized' }, 401);
    const { data: { user }, error } = await service.auth.getUser(token);
    if (error || !user) return json({ error: 'unauthorized' }, 401);
    const reader = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    if (body.mode === 'preview') return respond(await preview(reader, user.id, body));
    if (body.mode === 'application') return respond(await application(reader, user.id, body));
    if (body.mode === 'rescore') return respond(await rescore(reader, user.id, body));
    throw new Failure(400, 'invalid_request');
  } catch (error) {
    if (error instanceof Failure) return json({ error: error.code }, error.status);
    console.error('cv-review failed', error instanceof Error ? error.name : '');
    return json({ error: 'unavailable' }, 503);
  }
});
