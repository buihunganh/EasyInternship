import { readPage, exactCount, TABLE_SIZE } from '../../core/pagination';
import { supabase, signedUrl, type Database, type Enums } from '../../core/supabase';
import { toAppError, unwrap } from '../../core/errors';
import { currentSession } from '../../core/session';

const uid = () => currentSession()?.user.id ?? '';
async function rpc(name: keyof Database['public']['Functions'], args: Record<string, unknown>) {
  const { error } = await supabase.rpc(name as never, args as never);
  if (error) throw toAppError(error);
}

const applicationSelect = `id, status, applied_at, viewed_at, status_changed_at, rejection_reason, withdrawal_reason, cover_letter, knockout_passed,
  job:jobs(id, title, city, status, company:companies(id, name, logo_path)),
  interviews(id, round, scheduled_at, duration_minutes, mode, meeting_url, location, status, rsvp, rsvp_note, proposed_at),
  offers(id, stipend_amount, currency, start_date, end_date, expires_at, terms, letter_path, status, response_note, sent_at),
  answers:application_answers(answer, question:screening_questions(question, position))`;

type Status = Enums<'application_status'>;
export function listApplications(page: number, statuses: Status[]) {
  let q = supabase.from('applications').select(applicationSelect, { count: 'exact' }).eq('student_id', uid());
  if (statuses.length) q = q.in('status', statuses);
  return readPage(q.order('applied_at', { ascending: false }).order('id'), page);
}
export function applicationCount(statuses: Status[]) {
  let q = supabase.from('applications').select('id', { count: 'exact', head: true }).eq('student_id', uid());
  if (statuses.length) q = q.in('status', statuses);
  return exactCount(q);
}
export async function applicationPage(id: string) {
  const row = unwrap(await supabase.from('applications').select('applied_at').eq('student_id', uid()).eq('id', id).maybeSingle());
  if (!row) return 1;
  const preceding = await exactCount(supabase.from('applications').select('id', { count: 'exact', head: true })
    .eq('student_id', uid()).or(`applied_at.gt.${row.applied_at},and(applied_at.eq.${row.applied_at},id.lt.${id})`));
  return 1 + Math.floor(preceding / TABLE_SIZE);
}
export type MyApplication = Awaited<ReturnType<typeof listApplications>>['rows'][number];

export async function statusHistory(applicationId: string) {
  return unwrap(await supabase.from('application_status_history').select('id, from_status, to_status, note, changed_at')
    .eq('application_id', applicationId).order('changed_at'));
}

export const withdraw = (id: string, reason: string) => rpc('withdraw_application', { p_application: id, p_reason: reason || null });
export const respondInterview = (id: string, rsvp: Enums<'rsvp_status'>, note: string | null, proposedAt: string | null) =>
  rpc('respond_interview', { p_interview: id, p_rsvp: rsvp, p_note: note, p_proposed_at: proposedAt });
export const respondOffer = (id: string, accept: boolean, note: string | null) => rpc('respond_offer', { p_offer: id, p_accept: accept, p_note: note });
export const offerLetterUrl = (path: string) => signedUrl('offer-letters', path);

// --- Job alerts ---------------------------------------------------------------------
export async function listAlerts(page = 1) {
  return readPage(supabase.from('job_alerts').select('id, name, keywords, city, industry_id, work_type, min_stipend, frequency, is_active, last_sent_at, created_at', { count: 'exact' })
    .eq('student_id', uid()).order('created_at', { ascending: false }).order('id'), page);
}
export type JobAlert = Awaited<ReturnType<typeof listAlerts>>['rows'][number];
type AlertFields = Pick<Database['public']['Tables']['job_alerts']['Insert'], 'name' | 'keywords' | 'city' | 'industry_id' | 'work_type' | 'min_stipend' | 'frequency'>;

// student_id comes from its column default (auth.uid()); clients may not write it
export async function createAlert(fields: AlertFields) { unwrap(await supabase.from('job_alerts').insert(fields)); }
export async function setAlertActive(id: string, active: boolean) { unwrap(await supabase.from('job_alerts').update({ is_active: active }).eq('id', id)); }
export async function deleteAlert(id: string) { unwrap(await supabase.from('job_alerts').delete().eq('id', id)); }
export async function listIndustries() { return unwrap(await supabase.from('industries').select('id, name').order('name')); }

// --- Internship report (Phase 10): hired students submit, the employer rates, the university certifies ---
export async function getInternshipReport(applicationId: string) {
  const { data, error } = await supabase.from('internship_reports')
    .select('id, status, student_summary, employer_rating, employer_comment, review_note, certified_at, verification_code, updated_at')
    .eq('application_id', applicationId).maybeSingle();
  if (error) throw toAppError(error);
  return data;
}
export async function submitInternshipReport(applicationId: string, summary: string) {
  const { error } = await supabase.rpc('submit_internship_report', { p_application: applicationId, p_summary: summary });
  if (error) throw toAppError(error);
}
