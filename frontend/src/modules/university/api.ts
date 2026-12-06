import { readPage, exactCount, textSearch } from '../../core/pagination';
// University data (UseCase_University, DFD 8.3 / 8.4). Officers act through RPCs that check
// officer_university_id() and write audit logs; the public page reads only public rows.
import { supabase, type Database, type Enums } from '../../core/supabase';
import { toAppError, unwrap, unwrapMaybe } from '../../core/errors';
import { currentSession } from '../../core/session';

const uid = () => currentSession()?.user.id ?? '';
async function rpc<T = unknown>(name: keyof Database['public']['Functions'], args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(name as never, args as never);
  if (error) throw toAppError(error);
  return data as T;
}

// --- Public page --------------------------------------------------------------------------
export async function listUniversities() {
  return unwrap(await supabase.from('universities').select('id, name, short_name, city, email_domain, website, logo_path, description, address, founded_year').order('name'));
}
export async function getUniversity(id: string) {
  return unwrapMaybe(await supabase.from('universities').select('id, name, short_name, city, email_domain, website, logo_path, description, address, founded_year, faculties, campuses, contact_email, contact_phone').eq('id', id).maybeSingle());
}
export type University = NonNullable<Awaited<ReturnType<typeof getUniversity>>>;
/** One entry of universities.campuses. */
export interface Campus { name?: string | null; address: string }
export const campusesOf = (u: { campuses: unknown }): Campus[] =>
  (Array.isArray(u.campuses) ? u.campuses : []).filter((c): c is Campus => !!c && typeof c === 'object' && typeof (c as Campus).address === 'string');

export interface UniversityProfileFields {
  description: string | null; address: string | null; city: string | null; website: string | null; founded_year: number | null;
  faculties: string[]; campuses: Campus[]; contact_email: string | null; contact_phone: string | null;
}
/** Officers edit their own university's public profile (update_university_profile checks the university). */
export async function updateUniversityProfile(id: string, f: UniversityProfileFields) {
  await rpc('update_university_profile', {
    p_university: id, p_description: f.description, p_address: f.address, p_city: f.city, p_website: f.website,
    p_founded_year: f.founded_year, p_faculties: f.faculties, p_campuses: f.campuses,
    p_contact_email: f.contact_email, p_contact_phone: f.contact_phone,
  });
}

/** Active MoU partners (public), with each company's open job count. */
type ReportStatus = Database['public']['Tables']['internship_reports']['Row']['status'];
const head = { count: 'exact', head: true } as const;
const exact = { count: 'exact' } as const;

export async function activePartners(universityId: string, page = 1) {
  const result = await readPage(supabase.from('university_partnerships')
    .select('id, company:companies!inner(id, name, logo_path, city, verification_status)', exact)
    .eq('university_id', universityId).eq('status', 'active').order('id'), page);
  const rows = await Promise.all(result.rows.map(async ({ company }) => ({ ...company,
    openJobs: await exactCount(supabase.from('jobs').select('id', head).eq('status', 'active').eq('company_id', company.id)) })));
  return { ...result, rows };
}
export function recentPartnerJobs(id: string) {
  return readPage(supabase.from('jobs').select('id, title, companies!inner(name, university_partnerships!inner(university_id,status))', exact)
    .eq('status', 'active').or(`deadline.is.null,deadline.gt.${new Date().toISOString()}`)
    .eq('companies.university_partnerships.status', 'active').eq('companies.university_partnerships.university_id', id)
    .order('published_at', { ascending: false, nullsFirst: false }).order('id'), 1, 3);
}

const eventColumns = 'id, title, description, organizer_university_id, starts_at, ends_at, location, is_virtual, capacity, status, cover_path, created_at';
export async function universityEvents(universityId: string, upcomingOnly = true, page = 1) {
  let q = supabase.from('events').select(eventColumns, exact).eq('organizer_university_id', universityId).in('status', ['published', 'completed']);
  if (upcomingOnly) q = q.gt('ends_at', new Date().toISOString());
  return readPage(q.order('starts_at').order('id'), page);
}
export type EventRow = Awaited<ReturnType<typeof universityEvents>>['rows'][number];

/** The signed-in student's tickets for these events. */
export async function myRegistrations(eventIds: string[]) {
  if (!uid() || !eventIds.length) return new Map<string, { ticket_code: string; checked_in_at: string | null }>();
  const rows = unwrap(await supabase.from('event_registrations').select('event_id, ticket_code, checked_in_at')
    .eq('student_id', uid()).in('event_id', eventIds));
  return new Map(rows.map(r => [r.event_id, { ticket_code: r.ticket_code, checked_in_at: r.checked_in_at }]));
}
export const registerForEvent = (eventId: string) => rpc<string>('register_for_event', { p_event: eventId });
export async function cancelRegistration(eventId: string) {
  unwrap(await supabase.from('event_registrations').delete().eq('event_id', eventId).eq('student_id', uid()));
}

/** Booths the signed-in employer's companies requested (status per event). */
export async function myBooths(eventIds: string[]) {
  if (!uid() || !eventIds.length) return new Map<string, Enums<'approval_status'>>();
  const rows = unwrap(await supabase.from('event_booths').select('event_id, status, company_id').in('event_id', eventIds));
  return new Map(rows.map(r => [r.event_id, r.status]));
}
export async function requestBooth(eventId: string, companyId: string, note: string | null) {
  unwrap(await supabase.from('event_booths').insert({ event_id: eventId, company_id: companyId, note }));
}
/** Companies the signed-in employer manages (owner/admin), for booth requests. */
export async function managedCompanies() {
  const rows = unwrap(await supabase.from('company_members').select('member_role, company:companies(id, name, verification_status)')
    .eq('user_id', uid()).in('member_role', ['owner', 'admin']));
  return rows.map(r => r.company).filter((c): c is NonNullable<typeof c> => !!c);
}

export async function sendInquiry(fields: { university_id: string; contact_name: string; company_name: string | null; email: string; phone: string | null; message: string | null }) {
  unwrap(await supabase.from('partner_inquiries').insert(fields));
}

/** The officer's own university (null for everyone else). */
export async function myOfficerUniversity() {
  if (!uid()) return null;
  return unwrapMaybe(await supabase.from('university_officers').select('university_id, department, title, university:universities(id, name, short_name)')
    .eq('user_id', uid()).maybeSingle());
}
/** The signed-in student's university id (for the default public page). */
export async function myStudentUniversity() {
  if (!uid()) return null;
  return unwrapMaybe(await supabase.from('student_profiles').select('university_id').eq('user_id', uid()).maybeSingle())?.university_id ?? null;
}

// --- Officer portal -----------------------------------------------------------------------
export interface Placement {
  academic_year: string; registered_students: number; verified_students: number; students_applied: number;
  students_interviewed: number; students_offered: number; students_hired: number; placement_rate: number | null;
  avg_days_to_hire: number | null; avg_hired_stipend: number | null;
}
export const placement = () => rpc<Placement[]>('get_university_placement', {});

/** Students linked to the officer's university, with their application statuses. */
export function studentCount(id: string, status = 'all') {
  let q = supabase.from('student_profiles').select('user_id', head).eq('university_id', id);
  if (status === 'other') q = q.in('verification_status', ['unverified', 'rejected', 'revoked']);
  else if (status !== 'all') q = q.eq('verification_status', status as Enums<'verify_status'>);
  return exactCount(q);
}
export function placementStudentCount(id: string, statuses: Enums<'application_status'>[] = []) {
  let q = supabase.from('profiles')
    .select('id, student_profiles!student_profiles_user_id_fkey!inner(university_id), applications!applications_student_id_fkey!inner(status)', head)
    .eq('student_profiles.university_id', id);
  if (statuses.length) q = q.in('applications.status', statuses);
  return exactCount(q);
}
export async function listStudents(universityId: string, page = 1, filter = 'all', term = '', size = 20) {
  let q = supabase.from('student_profiles')
    .select('user_id, student_code, major, gpa, graduation_year, verification_status, verification_note, verified_at, is_looking_for_job, profile:profiles!student_profiles_user_id_fkey(full_name,email,phone,avatar_path,status), matched:profiles!student_profiles_user_id_fkey()', exact)
    .eq('university_id', universityId);
  if (filter === 'other') q = q.in('verification_status', ['unverified', 'rejected', 'revoked']);
  else if (filter !== 'all') q = q.eq('verification_status', filter as Enums<'verify_status'>);
  if (term) q = q.or(textSearch(term, ['full_name', 'email']).join(','), { referencedTable: 'matched' })
    .or([...textSearch(term, ['student_code', 'major']), 'matched.not.is.null'].join(','));
  const result = await readPage(q.order('verification_status').order('user_id'), page, size);
  const rows = await Promise.all(result.rows.map(async s => {
    const q = () => supabase.from('applications').select('id', head).eq('student_id', s.user_id);
    const [applications, hired, latest] = await Promise.all([exactCount(q()), studentApplications(s.user_id, 1, true),
      supabase.from('applications').select('status').eq('student_id', s.user_id).order('applied_at', { ascending: false }).order('id').limit(1)]);
    return { ...s, applications, latest: unwrap(latest)[0], hired: hired.rows[0] };
  }));
  return { ...result, rows };
}
export function studentApplications(id: string, page: number, hired = false) {
  let q = supabase.from('applications').select('id, status, applied_at, job:jobs(title, company:companies(name))', exact).eq('student_id', id);
  if (hired) q = q.eq('status', 'hired');
  return readPage(q.order('applied_at', { ascending: false }).order('id'), page, hired ? 1 : 20);
}
export type PortalStudent = Awaited<ReturnType<typeof listStudents>>['rows'][number];
export const verifyStudent = (id: string, approve: boolean, note: string | null) => rpc('verify_student', { p_student: id, p_approve: approve, p_note: note });

/** Jobs posted exclusively for the officer's students. */
export async function exclusiveJobs(universityId: string, page = 1, size = 20) {
  let q = supabase.from('jobs')
    .select('id, title, status, university_approval, university_note, city, work_type, stipend_min, stipend_max, deadline, created_at, company:companies(id, name)', exact)
    .eq('university_id', universityId).neq('status', 'draft').order('created_at', { ascending: false }).order('id');
  return readPage(q, page, size);
}
export const reviewExclusiveJob = (id: string, approve: boolean, note: string | null) => rpc('review_exclusive_job', { p_job: id, p_approve: approve, p_note: note });

export async function internshipReports(universityId: string, page = 1, status = 'all', size = 20) {
  let q = supabase.from('internship_reports')
    .select('id, status, student_summary, employer_rating, employer_comment, review_note, certified_at, verification_code, created_at, updated_at, student_id, application:applications(id, hired_at, job:jobs(title, company:companies(name)))', exact)
    .eq('university_id', universityId).order('updated_at', { ascending: false }).order('id');
  q = status === 'all' ? q.neq('status', 'draft') : q.eq('status', status as ReportStatus);
  return readPage(q, page, size);
}
export type ReportRow = Awaited<ReturnType<typeof internshipReports>>['rows'][number];
export const certifyReport = (id: string, approve: boolean, note: string | null) => rpc<string | null>('certify_internship_report', { p_report: id, p_approve: approve, p_note: note });

/** Names for a set of profile ids (officers may read their students' profiles). */
export async function profileNames(ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const names = new Map<string, string>();
  const unique = [...new Set(ids)];
  for (let i = 0; i < unique.length; i += 80) {
    const rows = unwrap(await supabase.from('profiles').select('id, full_name, email').in('id', unique.slice(i, i + 80)));
    rows.forEach(r => names.set(r.id, r.full_name || r.email || 'Sinh viên'));
  }
  return names;
}

// Events (officer CRUD; RLS: organizer_university_id = officer's university)
export async function officerEvents(universityId: string, page = 1, size = 20) {
  let q = supabase.from('events').select(`${eventColumns}, event_booths(count), pending:event_booths(count), event_registrations(count)`, exact)
    .eq('pending.status', 'pending').eq('organizer_university_id', universityId).order('starts_at', { ascending: false }).order('id');
  return readPage(q, page, size);
}
export type OfficerEvent = Awaited<ReturnType<typeof officerEvents>>['rows'][number];
export type EventFields = Pick<Database['public']['Tables']['events']['Insert'], 'title' | 'description' | 'starts_at' | 'ends_at' | 'location' | 'is_virtual' | 'capacity' | 'status'>;
export async function createEvent(universityId: string, fields: EventFields) {
  unwrap(await supabase.from('events').insert({ ...fields, organizer_university_id: universityId }));
}
export async function updateEvent(id: string, fields: Partial<EventFields>) { unwrap(await supabase.from('events').update(fields).eq('id', id)); }
export async function deleteEvent(id: string) { unwrap(await supabase.from('events').delete().eq('id', id)); }
export async function eventRegistrations(eventId: string, page = 1, size = 20) {
  const q = supabase.from('event_registrations').select('student_id, ticket_code, checked_in_at, created_at', exact).eq('event_id', eventId).order('created_at').order('student_id');
  const result = await readPage(q, page, size);
  const names = await profileNames(result.rows.map(r => r.student_id));
  const checked = await exactCount(supabase.from('event_registrations').select('student_id', head).eq('event_id', eventId).not('checked_in_at', 'is', null));
  return { ...result, checked, rows: result.rows.map(r => ({ ...r, name: names.get(r.student_id) ?? 'Sinh viên' })) };
}
export const checkIn = (eventId: string, code: string) => rpc('check_in_event', { p_event: eventId, p_ticket_code: code });
export const reviewBooth = (id: string, approve: boolean, note: string | null) => rpc('review_event_booth', { p_booth: id, p_approve: approve, p_note: note });

// Partner inquiries
export async function inquiries(universityId: string, page = 1, size = 20) {
  let q = supabase.from('partner_inquiries').select('id, contact_name, company_name, email, phone, message, status, created_at', exact)
    .eq('university_id', universityId).order('created_at', { ascending: false }).order('id');
  return readPage(q, page, size);
}
export async function setInquiryStatus(id: string, status: Enums<'inquiry_status'>) {
  unwrap(await supabase.from('partner_inquiries').update({ status }).eq('id', id));
}

// Partnerships (MoU)
export async function partnerships(universityId: string, page = 1, size = 20) {
  let q = supabase.from('university_partnerships').select('id, status, starts_on, ends_on, note, document_path, created_at, company:companies(id, name)', exact)
    .eq('university_id', universityId).order('created_at', { ascending: false }).order('id');
  return readPage(q, page, size);
}
export async function searchCompanies(term: string) {
  let q = supabase.from('companies').select('id, name, city, verification_status').order('name').limit(20);
  if (term) q = q.ilike('name', `%${term.replace(/[%_,()]/g, ' ')}%`);
  return unwrap(await q);
}
type PartnershipFields = { status: Enums<'partnership_status'>; starts_on: string | null; ends_on: string | null; note: string | null };
export async function createPartnership(universityId: string, companyId: string, fields: PartnershipFields) {
  unwrap(await supabase.from('university_partnerships').insert({ university_id: universityId, company_id: companyId, ...fields }));
}
export async function updatePartnership(id: string, fields: PartnershipFields) { unwrap(await supabase.from('university_partnerships').update(fields).eq('id', id)); }
export async function deletePartnership(id: string) { unwrap(await supabase.from('university_partnerships').delete().eq('id', id)); }

// --- Certificates -------------------------------------------------------------------------
export interface Certificate {
  student_name: string; student_code: string | null; university: string | null; company: string; job_title: string;
  hired_at: string | null; employer_rating: number | null; certified_at: string;
}
export const verifyCertificate = (code: string) => rpc<Certificate | null>('verify_internship_certificate', { p_code: code });

export function reportCount(id: string, status: string) {
  let q = supabase.from('internship_reports').select('id', head).eq('university_id', id);
  q = status === 'all' ? q.neq('status', 'draft') : q.eq('status', status as ReportStatus);
  return exactCount(q);
}
export async function pendingCounts(id: string) {
  const [students, jobs, reports, events, inquiries] = await Promise.all([
    studentCount(id, 'pending'),
    exactCount(supabase.from('jobs').select('id', head).eq('university_id', id).neq('status', 'draft').eq('university_approval', 'pending')),
    reportCount(id, 'submitted'),
    exactCount(supabase.from('event_booths').select('id, events!inner(organizer_university_id)', head).eq('events.organizer_university_id', id).eq('status', 'pending')),
    exactCount(supabase.from('partner_inquiries').select('id', head).eq('university_id', id).eq('status', 'new')),
  ]);
  return { students, jobs, reports, events, inquiries };
}
export function eventBooths(id: string, page: number) {
  return readPage(supabase.from('event_booths').select('id, status, note, booth_label, company:companies(name)', exact)
    .eq('event_id', id).order('id'), page);
}

export function upcomingCount(id: string) {
  return exactCount(supabase.from('events').select('id', head).eq('organizer_university_id', id)
    .eq('status', 'published').gt('ends_at', new Date().toISOString()));
}
export async function publicEventPage(id: string, eventId: string) {
  const event = unwrap(await supabase.from('events').select('starts_at').eq('id', eventId).maybeSingle());
  if (!event) return 1;
  const count = await exactCount(supabase.from('events').select('id', head).eq('organizer_university_id', id)
    .in('status', ['published', 'completed']).gt('ends_at', new Date().toISOString())
    .or(`starts_at.lt.${event.starts_at},and(starts_at.eq.${event.starts_at},id.lt.${eventId})`));
  return 1 + Math.floor(count / 20);
}

export function activePartnerCount(id: string) {
  return exactCount(supabase.from('university_partnerships').select('id, companies!inner(id)', head)
    .eq('university_id', id).eq('status', 'active'));
}
