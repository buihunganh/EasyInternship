import { readPage, exactCount, textSearch } from '../../core/pagination';
import { supabase, signedUrl, type Database, type Enums, type Tables } from '../../core/supabase';
import { toAppError, unwrap, unwrapMaybe } from '../../core/errors';
import { currentSession } from '../../core/session';
import { cvReviewError, type CvReview, type CvReviewResponse } from '../../core/cvReview';

const uid = () => currentSession()?.user.id ?? '';
async function rpc<T = unknown>(name: keyof Database['public']['Functions'], args: Record<string, unknown>) {
  const { data, error } = await supabase.rpc(name as never, args as never);
  if (error) throw toAppError(error);
  return data as T;
}

// --- Company ---------------------------------------------------------------------
export type MyCompany = Tables<'companies'> & { member_role: Enums<'company_member_role'> };

/** The employer's first company (with their role in it), or null when they have none yet. */
export async function myCompany(): Promise<MyCompany | null> {
  const row = unwrapMaybe(await supabase.from('company_members')
    .select('member_role, company:companies(*)').eq('user_id', uid()).order('created_at').limit(1).maybeSingle());
  if (!row?.company) return null;
  return { ...(row.company as Tables<'companies'>), member_role: row.member_role };
}

export async function listIndustries() {
  return unwrap(await supabase.from('industries').select('id, name, slug').order('name'));
}

export interface CompanyFields {
  name: string; tax_code: string | null; industry_id: number | null; city: string | null; address: string | null;
  website: string | null; company_size: string | null; description: string | null; founded_year: number | null;
}

export async function createCompany(fields: CompanyFields) {
  const id = await rpc<string>('create_company', {
    p_name: fields.name, p_tax_code: fields.tax_code, p_industry_id: fields.industry_id, p_city: fields.city,
    p_address: fields.address, p_website: fields.website, p_company_size: fields.company_size, p_description: fields.description,
  });
  if (fields.founded_year) unwrap(await supabase.from('companies').update({ founded_year: fields.founded_year }).eq('id', id));
  return id;
}

export async function updateCompany(id: string, fields: Partial<CompanyFields> & { profile?: Tables<'companies'>['profile']; logo_path?: string; cover_path?: string }) {
  unwrap(await supabase.from('companies').update(fields).eq('id', id));
}

export async function uploadCompanyAsset(companyId: string, kind: 'logo' | 'cover', file: File) {
  const ext = (file.name.split('.').pop() || 'png').toLowerCase();
  const path = `${companyId}/${kind}-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from('company-assets').upload(path, file, { contentType: file.type, upsert: true });
  if (error) throw toAppError(error);
  await updateCompany(companyId, kind === 'logo' ? { logo_path: path } : { cover_path: path });
  return path;
}

export async function listDocuments(companyId: string) {
  return unwrap(await supabase.from('company_documents').select('id, doc_type, file_path, status, review_note, created_at')
    .eq('company_id', companyId).order('created_at', { ascending: false }));
}

export async function uploadDocument(companyId: string, docType: string, file: File) {
  const safe = file.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '-');
  const path = `${companyId}/${Date.now()}-${safe}`;
  const { error } = await supabase.storage.from('company-documents').upload(path, file, { contentType: file.type });
  if (error) throw toAppError(error);
  unwrap(await supabase.from('company_documents').insert({ company_id: companyId, doc_type: docType, file_path: path }));
}

export async function deleteDocument(id: string, path: string) {
  unwrap(await supabase.from('company_documents').delete().eq('id', id));
  await supabase.storage.from('company-documents').remove([path]);
}

export const documentUrl = (path: string) => signedUrl('company-documents', path);
export const submitVerification = (companyId: string) => rpc('submit_company_verification', { p_company: companyId });

export async function listMembers(companyId: string) {
  return unwrap(await supabase.from('company_members')
    .select('user_id, member_role, position_title, contact_name, created_at, profile:profiles(full_name, email)')
    .eq('company_id', companyId).order('created_at'));
}
/** "Người phụ trách" and title of one member (RPC: the member themself or a manager). */
export async function updateMemberContact(companyId: string, userId: string, contactName: string, title: string) {
  unwrap(await supabase.rpc('update_member_contact', { p_company: companyId, p_user: userId, p_contact_name: contactName, p_position_title: title }));
}
/** Adds an existing employer account, or invites the e-mail (returns null) until it signs up. */
export const addMember = (companyId: string, email: string, role: Enums<'company_member_role'>) =>
  rpc<string | null>('add_company_member', { p_company: companyId, p_email: email, p_role: role });
/** Invitations waiting for their e-mail to sign up (visible to managers). */
export async function listInvitations(companyId: string) {
  return unwrap(await supabase.from('company_invitations').select('email, member_role, created_at').eq('company_id', companyId).order('created_at'));
}
export async function cancelInvitation(companyId: string, email: string) {
  unwrap(await supabase.from('company_invitations').delete().eq('company_id', companyId).eq('email', email));
}
export async function setMemberRole(companyId: string, userId: string, role: Enums<'company_member_role'>) {
  unwrap(await supabase.from('company_members').update({ member_role: role }).eq('company_id', companyId).eq('user_id', userId));
}
export async function removeMember(companyId: string, userId: string) {
  unwrap(await supabase.from('company_members').delete().eq('company_id', companyId).eq('user_id', userId));
}

// --- Jobs --------------------------------------------------------------------------
const dashboardJob = 'id, title, status, department, city, address, work_type, stipend_min, stipend_max, openings, application_count, view_count, published_at, created_at, submitted_at, rejection_reason, deadline, university_id';

type JobStatus = Enums<'job_status'>;
const head = { count: 'exact', head: true } as const;
export function companyJobs(id: string, page: number, statuses: JobStatus[] = [], department = '', term = '', size = 20) {
  let q = supabase.from('jobs').select(dashboardJob, { count: 'exact' }).eq('company_id', id);
  if (statuses.length) q = q.in('status', statuses);
  if (department) q = q.eq('department', department);
  if (term) q = q.or(textSearch(term, ['title', 'department']).join(','));
  return readPage(q.order('created_at', { ascending: false }).order('id'), page, size);
}
export type DashboardJob = Awaited<ReturnType<typeof companyJobs>>['rows'][number];

export function companyJobCount(id: string, statuses: JobStatus[] = [], department = '') {
  let q = supabase.from('jobs').select('id', head).eq('company_id', id);
  if (statuses.length) q = q.in('status', statuses);
  if (department) q = q.eq('department', department);
  return exactCount(q);
}
// Seek to the next distinct department without transferring every job to populate the picker.
export async function departments(id: string) {
  let previous = '';
  const result: [string, number][] = [];
  while (true) {
    const rows = unwrap(await supabase.from('jobs').select('department').eq('company_id', id)
      .gt('department', previous).order('department').limit(1));
    if (!rows[0]?.department) return result;
    previous = rows[0].department;
    result.push([previous, await companyJobCount(id, [], previous)]);
  }
}
export function applicationStats(company: string, status?: Enums<'application_status'> | Enums<'application_status'>[], today = false, job?: string) {
  let q = supabase.from('applications').select('id, jobs!inner(company_id)', head).eq('jobs.company_id', company);
  if (job) q = q.eq('job_id', job);
  if (Array.isArray(status)) q = q.in('status', status);
  else if (status) q = q.eq('status', status);
  if (today) { const start = new Date(); start.setHours(0, 0, 0, 0); q = q.gte('applied_at', start.toISOString()); }
  return exactCount(q);
}
export function todayInterviews(companyId: string, page = 1) {
  return readPage(supabase.rpc('company_interviews', { p_company: companyId }, { count: 'exact' })
    .order('scheduled_at').order('interview_id'), page);
}

export const changeJobStatus = (id: string, status: Enums<'job_status'>) => rpc('change_job_status', { p_job: id, p_status: status });
export const duplicateJob = (id: string) => rpc<string>('duplicate_job', { p_job: id });
export const submitJob = (id: string) => rpc('submit_job', { p_job: id });
export async function deleteDraft(id: string) { unwrap(await supabase.from('jobs').delete().eq('id', id)); }

export async function getJobForEdit(id: string) {
  return unwrapMaybe(await supabase.from('jobs').select(`*, skills:job_skills(is_required, skill:skills(id, name)),
    questions:screening_questions(id, position, question, kind, options, is_required, is_knockout, key:screening_question_keys(ideal_answer))`).eq('id', id).maybeSingle());
}
export type EditableJob = NonNullable<Awaited<ReturnType<typeof getJobForEdit>>>;

export type JobFields = Pick<Database['public']['Tables']['jobs']['Insert'],
  'title' | 'description' | 'department' | 'openings' | 'work_type' | 'schedule' | 'address' | 'city' | 'target_study_years' |
  'target_majors' | 'perks' | 'stipend_min' | 'stipend_max' | 'stipend_negotiable' | 'deadline' | 'industry_id' | 'university_id'>;

export async function generateJobDescription(title: string, prompt: string) {
  const { data, error } = await supabase.functions.invoke<{ description?: string }>('job-description', {
    body: { title, prompt },
    timeout: 30000,
  });
  const status = error?.context instanceof Response ? error.context.status : null;
  if (status === 401) throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
  if (status === 403) throw new Error('Tính năng này dành cho tài khoản nhà tuyển dụng đang hoạt động.');
  if (status === 429) throw new Error('Bạn đã đạt giới hạn tạo gợi ý. Vui lòng thử lại sau.');
  const description = typeof data?.description === 'string' ? data.description.trim() : '';
  if (error || !description || description.length > 4000) {
    throw new Error('Chưa thể tạo mô tả công việc. Vui lòng thử lại sau.');
  }
  return description;
}

type BillingAction = { action: 'view' } | { action: 'start'; package: string }
  | { action: 'cancel'; order: string } | { action: 'feature'; job: string | null };
export interface PostingBilling {
  verified: boolean;
  configured: boolean;
  mode: 'sandbox' | 'live';
  feature_enabled?: boolean;
  active_jobs: number;
  max_active_jobs: number | null;
  packages: { code: string; name: string; price_vnd: number; max_active_jobs: number; duration_days: number }[];
  active: { package_name: string; active_until: string; featured_job?: { id: string; title: string; visible: boolean } | null } | null;
  pending: { id: string; package_name: string; amount_vnd: number; expires_at: string; payment_code: string;
    bank_code: string | null; receiving_account: string | null; qr_url: string | null } | null;
  history: { id: string; package_name: string; payment_code: string; amount_vnd: number; created_at: string;
    status: 'pending' | 'paid' | 'expired' | 'cancelled' }[];
}

export async function postingBilling(company: string, action: BillingAction = { action: 'view' }) {
  const { data, error } = await supabase.functions.invoke<PostingBilling>('posting-billing', {
    body: { company, ...action }, timeout: 12000,
  });
  if (error || !data) {
    const response = error?.context instanceof Response ? error.context : null;
    const detail = await response?.json().catch(() => null);
    if (typeof detail?.error === 'string') throw new Error(detail.error);
    throw new Error('Chưa thể tải thông tin gói đăng tin. Vui lòng thử lại.');
  }
  return data;
}

/** Company hiring funnel from the analytics warehouse (refreshed nightly, Phase 11). */
/** Applications received per day for the last `days` days (oldest first), counted client-side from one bounded read. */
export async function applicationsByDay(company: string, days = 30) {
  const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (days - 1));
  const rows = unwrap(await supabase.from('applications').select('applied_at, jobs!inner(company_id)').eq('jobs.company_id', company).gte('applied_at', start.toISOString()).limit(5000));
  const day = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(day(new Date(r.applied_at)), (counts.get(day(new Date(r.applied_at))) ?? 0) + 1);
  return Array.from({ length: days }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return { date: d, count: counts.get(day(d)) ?? 0 }; });
}
export interface CompanyFunnel {
  applications: number; cv_viewed: number; shortlisted: number; interviewed: number; offered: number; hired: number;
  cv_view_rate: number | null; offer_acceptance_rate: number | null; avg_hours_to_first_view: number | null; avg_days_to_hire: number | null;
}
export async function companyFunnel(companyId: string) {
  const data = await rpc<{ company: CompanyFunnel | null; refreshed_at: string | null }>('get_company_funnel', { p_company: companyId });
  return data ?? { company: null, refreshed_at: null };
}

/** Universities with an active MoU with this company: the only targets for exclusive postings (Phase 10). */
export async function partnerUniversities(companyId: string) {
  const rows = unwrap(await supabase.from('university_partnerships').select('university:universities(id, name, short_name)')
    .eq('company_id', companyId).eq('status', 'active'));
  return rows.map(r => r.university).filter((u): u is NonNullable<typeof u> => !!u);
}

export async function saveJob(companyId: string, jobId: string | null, fields: JobFields) {
  if (jobId) { unwrap(await supabase.from('jobs').update(fields).eq('id', jobId)); return jobId; }
  return unwrap(await supabase.from('jobs').insert({ ...fields, company_id: companyId }).select('id').single()).id;
}

/** Make the job's skills exactly `names` (creating unknown skills with ensure_skill). */
export async function syncSkills(jobId: string, names: string[]) {
  const ids = [...new Set(await Promise.all(names.map(name => rpc<number>('ensure_skill', { p_name: name }))))];
  const existing = unwrap(await supabase.from('job_skills').select('skill_id').eq('job_id', jobId)).map(r => r.skill_id);
  const remove = existing.filter(id => !ids.includes(id));
  if (remove.length) unwrap(await supabase.from('job_skills').delete().eq('job_id', jobId).in('skill_id', remove));
  const add = ids.filter(id => !existing.includes(id));
  if (add.length) unwrap(await supabase.from('job_skills').insert(add.map(skill_id => ({ job_id: jobId, skill_id }))));
}

export interface QuestionInput { question: string; kind: Enums<'question_kind'>; options: string[]; is_required: boolean; is_knockout: boolean; ideal_answer: string }

/** Replace the screening questions (only while the job has no applications, so answers are never lost). */
export async function replaceQuestions(jobId: string, questions: QuestionInput[]) {
  unwrap(await supabase.from('screening_questions').delete().eq('job_id', jobId));
  for (const [position, q] of questions.entries()) {
    const row = unwrap(await supabase.from('screening_questions').insert({
      job_id: jobId, position, question: q.question, kind: q.kind, options: q.options, is_required: q.is_required, is_knockout: q.is_knockout,
    }).select('id').single());
    if (q.ideal_answer.trim()) unwrap(await supabase.from('screening_question_keys').insert({ question_id: row.id, ideal_answer: q.ideal_answer.trim() }));
  }
}

// --- ATS Pipeline, Interviews, Scorecards, Offers (Phase 7) -----------------------

export type PipelineStage = Tables<'pipeline_stages'>;

export async function getPipelineStages(jobId: string): Promise<PipelineStage[]> {
  return unwrap(await supabase.from('pipeline_stages').select('*').eq('job_id', jobId).order('position'));
}

export async function updatePipelineStage(id: string, name: string) {
  unwrap(await supabase.from('pipeline_stages').update({ name }).eq('id', id));
}

export async function createPipelineStage(jobId: string, name: string, position: number) {
  return unwrap(await supabase.from('pipeline_stages').insert({ job_id: jobId, name, position }).select('id').single()).id;
}

/**
 * Add a column before "Offer": extra rounds (test, second interview…) sit between screening and the offer, as in
 * common ATS interview plans; columns from "Offer" on move one place right. Without an "Offer" column it goes last.
 */
export async function addPipelineStage(jobId: string, name: string, stages: PipelineStage[]) {
  const offer = stages.find(s => s.kind === 'offer');
  const position = offer ? offer.position : Math.max(-1, ...stages.map(s => s.position)) + 1;
  for (const s of stages.filter(s => s.position >= position).sort((a, b) => b.position - a.position)) {
    unwrap(await supabase.from('pipeline_stages').update({ position: s.position + 1 }).eq('id', s.id));
  }
  return createPipelineStage(jobId, name, position);
}

export async function deletePipelineStage(id: string) {
  unwrap(await supabase.from('pipeline_stages').delete().eq('id', id));
}

export interface StudentProfileData {
  major: string | null;
  graduation_year: number | null;
  study_year?: number | null;
  gpa: number | null;
  headline: string | null;
  bio: string | null;
  city: string | null;
  verification_status: string;
  links: Record<string, unknown> | null;
  university: { id: string; name: string; short_name: string } | null;
}

export interface ApplicantProfile {
  id: string;
  full_name: string | null;
  email: string | null;
  avatar_path: string | null;
  student_profile: StudentProfileData | null;
}

export async function getJobApplications(jobId: string) {
  const [appsRes, scoresRes, reviewsRes] = await Promise.all([
    supabase.from('applications')
      .select(`
        id, job_id, student_id, status, stage_id, score, knockout_passed,
        cv_id, cv_snapshot, cv_file_path, viewed_at, rejection_reason, withdrawal_reason, hired_at, applied_at,
        student:profiles!applications_student_id_fkey(
          id, full_name, email, avatar_path,
          student_profile:student_profiles!student_profiles_user_id_fkey(
            major, graduation_year, gpa, headline, bio, city, verification_status, links,
            university:universities(id, name, short_name)
          )
        )
      `)
      .eq('job_id', jobId)
      .order('applied_at', { ascending: false }),
    rpc<Database['public']['Functions']['application_match_scores']['Returns']>('application_match_scores', { p_job: jobId }).catch(() => []),
    applicationReviews(jobId).catch(() => [] as CvReview[]),
  ]);

  const apps = unwrap(appsRes);
  const scoreMap = new Map<string, number>();
  for (const s of (scoresRes ?? [])) {
    if (s.match_score !== null) scoreMap.set(s.application_id, s.match_score);
  }
  const reviewMap = new Map(reviewsRes.map(r => [r.application_id!, r]));

  return apps.map(app => {
    const student = app.student as unknown as ApplicantProfile | null;
    const ai_review = reviewMap.get(app.id) ?? null;
    const skillScore = scoreMap.get(app.id) ?? null;
    return {
      ...app,
      student,
      ai_review,
      // "% phù hợp": the AI review of the submitted CV; the skills-only score is the fallback until it exists
      match_score: ai_review?.score ?? skillScore,
      match_source: (ai_review ? 'ai' : skillScore != null ? 'skills' : null) as 'ai' | 'skills' | null,
    };
  });
}

/** AI reviews of this job's applications (RPC application_reviews: company members only, no student advice). */
export async function applicationReviews(jobId: string): Promise<CvReview[]> {
  const rows = await rpc<Database['public']['Functions']['application_reviews']['Returns']>('application_reviews', { p_job: jobId });
  return (rows ?? []).map(r => ({ ...r, id: r.application_id, job_id: jobId, cv_id: null, cv_kind: r.cv_kind as CvReview['cv_kind'],
    result: r.result as unknown as CvReview['result'] }));
}

/** Review an application that has none yet (company daily cap; reuses the student's matching preview).
    Returns null while another call is already reviewing it. */
export async function requestApplicationReview(applicationId: string): Promise<CvReview | null> {
  const { data, error } = await supabase.functions.invoke<CvReviewResponse>('cv-review', { body: { mode: 'application', applicationId }, timeout: 75000 });
  if (error) throw await cvReviewError(error);
  return data?.review ?? null;
}

/** Ask Gemini for a fresh review of one application (quota cv-review-employer). */
export async function rescoreApplication(applicationId: string): Promise<CvReview> {
  const { data, error } = await supabase.functions.invoke<CvReviewResponse>('cv-review', { body: { mode: 'rescore', applicationId }, timeout: 75000 });
  if (error) throw await cvReviewError(error);
  if (!data?.review) throw await cvReviewError(null);
  return data.review;
}
export type JobApplication = Awaited<ReturnType<typeof getJobApplications>>[number];

export async function getApplicationDetail(applicationId: string) {
  const [appRes, answersRes, historyRes, interviewsRes, offersRes, evalRes] = await Promise.all([
    supabase.from('applications')
      .select(`
        *,
        student:profiles!applications_student_id_fkey(
          id, full_name, email, avatar_path,
          student_profile:student_profiles!student_profiles_user_id_fkey(
            major, graduation_year, gpa, headline, bio, city, verification_status, links,
            university:universities(id, name, short_name)
          )
        ),
        job:jobs(id, title, company_id)
      `)
      .eq('id', applicationId)
      .single(),
    supabase.from('application_answers')
      .select('question_id, answer, passed, question:screening_questions(question, kind, is_required, is_knockout, options)')
      .eq('application_id', applicationId),
    supabase.from('application_status_history')
      .select('id, from_status, to_status, note, changed_at, changer:profiles(full_name)')
      .eq('application_id', applicationId)
      .order('changed_at', { ascending: true }),
    supabase.from('interviews')
      .select('*')
      .eq('application_id', applicationId)
      .order('scheduled_at', { ascending: false }),
    supabase.from('offers')
      .select('*')
      .eq('application_id', applicationId)
      .order('created_at', { ascending: false }),
    supabase.from('evaluations')
      .select('id, application_id, evaluator_id, score, criteria, comment, created_at, evaluator:profiles(full_name)')
      .eq('application_id', applicationId)
      .order('created_at', { ascending: false }),
  ]);

  return {
    application: unwrap(appRes),
    answers: unwrap(answersRes),
    history: unwrap(historyRes),
    interviews: unwrap(interviewsRes),
    offers: unwrap(offersRes),
    evaluations: unwrap(evalRes),
  };
}
export type ApplicationDetail = Awaited<ReturnType<typeof getApplicationDetail>>;

export const myEvaluation = (applicationId: string) =>
  supabase.from('evaluations').select('id, score, criteria, comment')
    .eq('application_id', applicationId).eq('evaluator_id', uid()).maybeSingle().then(unwrapMaybe);

export const markApplicationViewed = (applicationId: string) =>
  rpc('mark_application_viewed', { p_application: applicationId });

export const updateApplicationStatus = (applicationId: string, status: Enums<'application_status'>, note?: string) =>
  rpc('update_application_status', { p_application: applicationId, p_status: status, p_note: note || null });

/** Move a card to a kanban column. The note goes to the status history; a card still "applied" / "cv_viewed" moved to a
    later column becomes "shortlisted" (migration …070000_ats_stage_sync). Status changes move cards on their own. */
export const moveApplicationStage = (applicationId: string, stageId: string, note?: string) =>
  rpc('move_application_stage', { p_application: applicationId, p_stage: stageId, p_note: note?.trim() || null });

export interface ScheduleInterviewParams {
  scheduled_at: string;
  duration_minutes?: number;
  mode?: Enums<'interview_mode'>;
  meeting_url?: string;
  location?: string;
}
export const scheduleInterview = (applicationId: string, params: ScheduleInterviewParams) =>
  rpc<string>('schedule_interview', {
    p_application: applicationId,
    p_scheduled_at: params.scheduled_at,
    p_duration_minutes: params.duration_minutes ?? 45,
    p_mode: params.mode ?? 'online',
    p_meeting_url: params.meeting_url || null,
    p_location: params.location || null,
  });

export interface UpdateInterviewParams {
  status?: Enums<'interview_status'>;
  scheduled_at?: string;
  meeting_url?: string;
  location?: string;
}
export const updateInterview = (interviewId: string, params: UpdateInterviewParams) =>
  rpc('update_interview', {
    p_interview: interviewId,
    p_status: params.status || null,
    p_scheduled_at: params.scheduled_at || null,
    p_meeting_url: params.meeting_url ?? null,
    p_location: params.location || null,
  });

export async function saveEvaluation(applicationId: string, score: number, criteria: Record<string, number>, comment?: string) {
  const existing = await myEvaluation(applicationId);
  if (existing) {
    unwrap(await supabase.from('evaluations').update({
      score,
      criteria,
      comment: comment || null,
    }).eq('id', existing.id));
    return existing.id;
  }
  // evaluator_id comes from its column default (auth.uid()); clients may not write it
  return unwrap(await supabase.from('evaluations').insert({
    application_id: applicationId,
    score,
    criteria,
    comment: comment || null,
  }).select('id').single()).id;
}

export async function uploadOfferLetter(applicationId: string, file: File) {
  const ext = (file.name.split('.').pop() || 'pdf').toLowerCase();
  const path = `${applicationId}/offer-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from('offer-letters').upload(path, file, { contentType: file.type });
  if (error) throw toAppError(error);
  return path;
}

export interface SendOfferParams {
  start_date: string;
  expires_at: string;
  stipend_amount?: number;
  letter_path?: string;
  terms?: string;
}
export const sendOffer = (applicationId: string, params: SendOfferParams) =>
  rpc<string>('send_offer', {
    p_application: applicationId,
    p_start_date: params.start_date,
    p_expires_at: params.expires_at,
    p_stipend_amount: params.stipend_amount || null,
    p_letter_path: params.letter_path || null,
    p_terms: params.terms || null,
  });

export const withdrawOffer = (offerId: string, reason: string) =>
  rpc('withdraw_offer', { p_offer: offerId, p_reason: reason });

export const rateIntern = (applicationId: string, rating: number, comment?: string) =>
  rpc('rate_intern', { p_application: applicationId, p_rating: rating, p_comment: comment || null });

/** Post a text message as the signed-in recruiter (sender_id defaults to auth.uid()). */
export async function sendTextMessage(conversationId: string, body: string) {
  unwrap(await supabase.from('messages').insert({ conversation_id: conversationId, kind: 'text', body }));
}

export const startConversation = (withUser: string, companyId?: string) =>
  rpc<string>('start_conversation', { p_with_user: withUser, p_company: companyId || null });

export interface SearchCandidatesParams {
  query?: string;
  skillIds?: number[];
  universityId?: string;
  city?: string;
  graduationYear?: number;
  limit?: number;
  offset?: number;
}
export async function searchCandidates(params: SearchCandidatesParams) {
  return rpc<Database['public']['Functions']['search_candidates']['Returns']>('search_candidates', {
    p_query: params.query || null,
    p_skill_ids: params.skillIds?.length ? params.skillIds : null,
    p_university_id: params.universityId || null,
    p_city: params.city || null,
    p_graduation_year: params.graduationYear || null,
    p_limit: params.limit ?? 20,
    p_offset: params.offset ?? 0,
  });
}

export const cvSignedUrl = (path: string) => signedUrl('cvs', path);
export const offerLetterSignedUrl = (path: string) => signedUrl('offer-letters', path);

/** The live job with the most applications (the candidates board opens on it when no job is asked for). */
export async function busiestJob(company: string) {
  return unwrap(await supabase.from('jobs').select(dashboardJob).eq('company_id', company).in('status', ['active', 'paused'])
    .order('application_count', { ascending: false }).order('published_at', { ascending: false, nullsFirst: false }).limit(1)).at(0);
}

export async function dashboardJobById(company: string, id: string) {
  return unwrap(await supabase.from('jobs').select(dashboardJob).eq('company_id', company).eq('id', id).maybeSingle());
}
