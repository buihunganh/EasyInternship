import { allPages, exactCount, readPage, textSearch, type Page } from '../../core/pagination';
import { auditActionLabels, formatAuditAction, reportReason, reportTarget, roleNames } from './labels';
import { jobStatusLabel } from '../../core/format';
import { supabase, signedUrl, type Enums } from '../../core/supabase';
import { toAppError, unwrap } from '../../core/errors';

export type Overview = {
  users_by_role: Record<string, number>; jobs_pending: number; jobs_active: number; companies_pending: number;
  reports_open: number; officers_pending: number; applications_today: number; hires_this_month: number;
};

export async function overview() {
  return unwrap(await supabase.rpc('admin_overview')) as unknown as Overview;
}

type ListOptions = { page?: number; size?: number; term?: string; oldest?: boolean };
const exact = { count: 'exact' } as const;
function labelFilters(field: string, labels: Record<string, string>, term: string) {
  return Object.entries(labels).filter(([, label]) => label.toLocaleLowerCase('vi').includes(term.toLocaleLowerCase('vi')))
    .map(([key]) => field + '.eq.' + key);
}

// Polymorphic targets have no FK to embed. Resolve matching names with bounded id-only reads.
async function matchingTargets(term: string) {
  const lookup = (table: 'companies' | 'jobs' | 'profiles', field: string) =>
    allPages((page, size) => readPage(supabase.from(table).select('id', exact)
      .or(textSearch(term, [field]).join(',')).order('id'), page, size));
  const groups = await Promise.all([lookup('jobs', 'title'), lookup('companies', 'name'), lookup('profiles', 'full_name'),
    allPages((page, size) => readPage(supabase.from('profiles').select('id', exact)
      .or('full_name.is.null,full_name.eq.""').or(textSearch(term, ['email']).join(',')).order('id'), page, size))]);
  return [...new Set(groups.flat().map(row => row.id))];
}

/** When matching ids exceed GET URL lengths, merge ordering keys and hydrate only the visible page. */
async function targetPage<T extends { id: string | number; created_at: string }>(
  ids: string[], direct: string[], options: ListOptions,
  fetch: (filters: string[], page: number, size: number) => Promise<Page<T>>,
  keys: (filters: string[], page: number, size: number) => Promise<Page<Pick<T, 'id' | 'created_at'>>>,
) {
  const { page = 1, size = 15 } = options;
  const targetFilter = (chunk: string[]) => 'target_id.in.(' + chunk.join(',') + ')';
  if (ids.length <= 80) return fetch(ids.length ? [...direct, targetFilter(ids)] : direct, page, size);
  const found = new Map<T['id'], Pick<T, 'id' | 'created_at'>>();
  for (const row of await allPages((p, n) => keys(direct, p, n))) found.set(row.id, row);
  for (let i = 0; i < ids.length; i += 80) {
    const filter = [targetFilter(ids.slice(i, i + 80))];
    for (const row of await allPages((p, n) => keys(filter, p, n))) found.set(row.id, row);
  }
  const sorted = [...found.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const current = Math.min(page, Math.max(1, Math.ceil(found.size / size)));
  const selected = sorted.slice((current - 1) * size, current * size);
  const rows: T[] = [];
  for (let i = 0; i < selected.length; i += 80) {
    const chunk = selected.slice(i, i + 80);
    rows.push(...(await fetch(['id.in.(' + chunk.map(r => r.id).join(',') + ')'], 1, chunk.length)).rows);
  }
  return { rows, page: current, total: found.size };
}

// --- Companies -----------------------------------------------------------------
export async function listCompanies(status: Enums<'verify_status'> | '' = 'pending', { page = 1, size = 15, term = '', oldest = false }: ListOptions = {}) {
  let query = supabase.from('companies')
    .select('id, name, tax_code, city, website, verification_status, verification_note, created_at, documents:company_documents(id, doc_type, file_path, status, created_at)', exact)
    .order(oldest ? 'created_at' : 'updated_at', { ascending: oldest }).order('id');
  if (status) query = query.eq('verification_status', status);
  if (term) query = query.or(textSearch(term, ['name', 'tax_code', 'city']).join(','));
  return readPage(query, page, size);
}

export const documentUrl = (path: string) => signedUrl('company-documents', path);

export async function reviewCompany(company: string, decision: 'verified' | 'rejected' | 'revoked', note: string | null) {
  const { error } = await supabase.rpc('review_company_verification', { p_company: company, p_decision: decision, p_note: note ?? undefined });
  if (error) throw toAppError(error);
}

// --- Jobs ----------------------------------------------------------------------
export async function listJobs(status: Enums<'job_status'> | '' = 'pending_approval', { page = 1, size = 15, term = '', oldest = false }: ListOptions = {}) {
  const ascending = status === 'pending_approval';
  let query = supabase.from('jobs')
    .select('id, title, status, city, work_type, stipend_min, stipend_max, deadline, description, requirements, rejection_reason, submitted_at, published_at, company:companies(id, name, verification_status), match_company:companies()', exact)
    .order('submitted_at', { ascending, nullsFirst: false }).order('id');
  query = status ? query.eq('status', status) : query.neq('status', 'draft');
  if (term) query = query.or(textSearch(term, ['name']).join(','), { referencedTable: 'match_company' })
    .or([...textSearch(term, ['title', 'city']), 'match_company.not.is.null'].join(','));
  return readPage(query, page, size);
}

export async function moderateJob(job: string, approve: boolean, reason: string | null) {
  const { error } = await supabase.rpc('moderate_job', { p_job: job, p_approve: approve, p_reason: reason ?? undefined });
  if (error) throw toAppError(error);
}

export async function takeDownJob(job: string, reason: string) {
  const { error } = await supabase.rpc('admin_close_job', { p_job: job, p_reason: reason });
  if (error) throw toAppError(error);
}

// --- Users ---------------------------------------------------------------------
export async function listUsers(filter: { role?: string; status?: string }, { page = 1, size = 15, term = '', oldest = false }: ListOptions = {}) {
  let query = supabase.from('profiles')
    .select('id, full_name, email, role, status, status_reason, created_at, officer:university_officers(university:universities(name))', exact)
    .order('created_at', { ascending: oldest }).order('id');
  if (filter.role) query = query.eq('role', filter.role as Enums<'user_role'>);
  if (filter.status) query = query.eq('status', filter.status as Enums<'account_status'>);
  if (term) query = query.or([...textSearch(term, ['full_name', 'email']), ...labelFilters('role', roleNames, term)].join(','));
  return readPage(query, page, size);
}

export async function setUserStatus(user: string, status: Enums<'account_status'>, reason: string | null) {
  const { error } = await supabase.rpc('set_user_status', { p_user: user, p_status: status, p_reason: reason ?? undefined });
  if (error) throw toAppError(error);
}

// --- Reports & audit -----------------------------------------------------------
export async function listReports(status: Enums<'report_status'> | '' = 'open', { page = 1, size = 15, term = '', oldest = false }: ListOptions = {}) {
  const columns = 'id, target_type, target_id, reason, details, status, resolution_note, action_taken, created_at';
  const query = (filters: string[]) => {
    let q = supabase.from('reports').select(columns, exact).order('created_at', { ascending: oldest }).order('id');
    if (status) q = q.eq('status', status);
    if (filters.length) q = q.or(filters.join(','));
    return q;
  };
  const direct = term ? [...textSearch(term, ['details', 'target_id->>0']), ...labelFilters('reason', reportReason, term),
    ...labelFilters('target_type', Object.fromEntries(Object.keys(reportTarget).map(k => [k, k])), term)] : [];
  return targetPage(term ? await matchingTargets(term) : [], direct, { page, size },
    (f, p, n) => readPage(query(f), p, n), (f, p, n) => readPage(query(f).select('id, created_at'), p, n));
}

export async function resolveReport(report: string, status: Enums<'report_status'>, note: string | null, action: string) {
  const { error } = await supabase.rpc('resolve_report', { p_report: report, p_status: status, p_note: note ?? undefined, p_action: action });
  if (error) throw toAppError(error);
}

export async function listAudit({ page = 1, size = 15, term = '' }: ListOptions = {}, prefix = '') {
  const columns = 'id, action, target_table, target_id, reason, created_at, actor_role, actor:profiles(full_name, email), match_actor:profiles()';
  const query = (filters: string[]) => {
    let q = supabase.from('audit_logs').select(columns, exact).order('created_at', { ascending: false }).order('id');
    if (prefix) q = q.like('action', prefix + '.%');
    if (term) q = q.or(textSearch(term, ['full_name', 'email']).join(','), { referencedTable: 'match_actor' });
    if (filters.length) q = q.or(filters.join(','));
    return q;
  };
  const labels = { ...Object.fromEntries(Object.keys(jobStatusLabel).map(s => ['job.' + s, formatAuditAction('job.' + s)])), ...auditActionLabels };
  const direct = term ? [...textSearch(term, ['action', 'target_table', 'target_id', 'reason']),
    ...labelFilters('action', labels, term), 'match_actor.not.is.null'] : [];
  return targetPage(term ? await matchingTargets(term) : [], direct, { page, size },
    (f, p, n) => readPage(query(f), p, n), (f, p, n) => readPage(query(f).select('id, created_at, match_actor:profiles()'), p, n));
}

export async function reportTargetCounts(ids: string[], status: Enums<'report_status'> | '') {
  return new Map(await Promise.all([...new Set(ids)].map(async id => {
    let query = supabase.from('reports').select('id', { count: 'exact', head: true }).eq('target_id', id);
    if (status) query = query.eq('status', status);
    return [id, await exactCount(query)] as const;
  })));
}

export type TargetReference = {
  target_table?: string;
  target_type?: string;
  target_id: string | null;
};

export async function resolveTargetNames(targets: TargetReference[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const jobIds = new Set<string>();
  const companyIds = new Set<string>();
  const profileIds = new Set<string>();

  for (const t of targets) {
    if (!t.target_id) continue;
    const table = t.target_table || (
      t.target_type === 'job' ? 'jobs' :
      t.target_type === 'company' ? 'companies' :
      t.target_type === 'user' ? 'profiles' :
      t.target_type
    );
    if (table === 'jobs' || table === 'job') jobIds.add(t.target_id);
    else if (table === 'companies' || table === 'company') companyIds.add(t.target_id);
    else if (table === 'profiles' || table === 'user' || table === 'profile') profileIds.add(t.target_id);
  }

  // Batches of 100 ids keep each `?id=in.(…)` URL well under proxy limits. On failure the UUID is kept.
  const chunks = (ids: Set<string>) => { const all = [...ids]; return Array.from({ length: Math.ceil(all.length / 100) }, (_, i) => all.slice(i * 100, i * 100 + 100)); };
  const queries: PromiseLike<unknown>[] = [
    ...chunks(jobIds).map(ids => supabase.from('jobs').select('id, title').in('id', ids)
      .then(({ data }) => data?.forEach(j => map.set(j.id, j.title)))),
    ...chunks(companyIds).map(ids => supabase.from('companies').select('id, name').in('id', ids)
      .then(({ data }) => data?.forEach(c => map.set(c.id, c.name)))),
    ...chunks(profileIds).map(ids => supabase.from('profiles').select('id, full_name, email').in('id', ids)
      .then(({ data }) => data?.forEach(p => map.set(p.id, p.full_name || p.email || p.id)))),
  ];
  await Promise.allSettled(queries);
  return map;
}

// --- Overview activity -----------------------------------------------------------
/** Timestamps since `sinceIso` for the overview's daily charts (only one column each; counted per day on the client). */
const head = { count: 'exact', head: true } as const;
export function overdueCounts(before: Record<'jobs' | 'companies' | 'reports' | 'users', string>) {
  return Promise.all([
    exactCount(supabase.from('jobs').select('id', head).eq('status', 'pending_approval').lt('submitted_at', before.jobs)),
    exactCount(supabase.from('companies').select('id,recent:company_documents()', head).eq('verification_status', 'pending').lt('created_at', before.companies).gte('recent.created_at', before.companies).is('recent', null)),
    exactCount(supabase.from('profiles').select('id', head).eq('status', 'pending_verification').lt('created_at', before.users)),
    exactCount(supabase.from('reports').select('id', head).eq('status', 'open').lt('created_at', before.reports)),
  ]).then(([jobs, companies, users, reports]) => ({ jobs, companies, users, reports }));
}
export async function dailyActivity(days: Date[]) {
  const result = await Promise.all(days.map(day => {
    const end = new Date(day); end.setDate(end.getDate() + 1);
    const from = day.toISOString(), to = end.toISOString();
    return Promise.all([
      exactCount(supabase.from('applications').select('id', head).gte('applied_at', from).lt('applied_at', to)),
      exactCount(supabase.from('profiles').select('id', head).gte('created_at', from).lt('created_at', to)),
      exactCount(supabase.from('audit_logs').select('id', head).eq('action', 'job.approve').gte('created_at', from).lt('created_at', to)),
    ]);
  }));
  return { applications: result.map(v => v[0]), signups: result.map(v => v[1]), approvals: result.map(v => v[2]) };
}

// --- Analytics & settings (Phase 11) ------------------------------------------------
export interface PlatformDay {
  date: string; new_students: number; new_employers: number; new_officers: number; jobs_published: number;
  job_views: number; applications: number; hires: number; reports: number;
}
export interface ModerationMonth {
  month: string; jobs_approved: number; jobs_rejected: number; job_reject_rate: number | null; jobs_taken_down: number;
  companies_verified: number; users_suspended: number; avg_hours_to_job_decision: number | null;
  reports_opened: number; reports_closed: number; scam_fee_reports: number; avg_hours_to_resolve: number | null;
}
export async function platformKpis(from: string, to: string) {
  const { data, error } = await supabase.rpc('get_platform_kpis', { p_from: from, p_to: to });
  if (error) throw toAppError(error);
  return (data ?? []) as unknown as PlatformDay[];
}
export async function moderationKpis(months = 12) {
  const { data, error } = await supabase.rpc('get_moderation_kpis', { p_months: months });
  if (error) throw toAppError(error);
  return (data ?? []) as unknown as ModerationMonth[];
}
export async function listSettings() {
  return unwrap(await supabase.from('platform_settings').select('key, value, description, updated_at').order('key'));
}
export async function updateSetting(key: string, value: unknown) {
  unwrap(await supabase.from('platform_settings').update({ value: value as never }).eq('key', key));
}

/** Audit rows as CSV (newest first), with resolved target names. */
export function auditCsvRows(rows: Awaited<ReturnType<typeof listAudit>>['rows'], names: Map<string, string>, action: (a: string) => string) {
  return [['Thời gian', 'Người thực hiện', 'Vai trò', 'Thao tác', 'Bảng', 'Đối tượng', 'Mã đối tượng', 'Lý do'],
    ...rows.map(a => {
      const actor = a.actor as { full_name?: string; email?: string } | null;
      return [a.created_at, actor?.full_name || actor?.email || 'Hệ thống', a.actor_role ?? '', action(a.action), a.target_table, (a.target_id && names.get(a.target_id)) || '', a.target_id ?? '', a.reason ?? ''];
    })];
}
