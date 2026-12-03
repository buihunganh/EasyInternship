// Admin overview ("Tổng quan"): what needs a decision now, platform health, 14-day activity, recent admin actions.
// Order follows the moderator's day: queues first (with their SLA), context after.
import * as api from './api';
import { esc } from '../../core/ui/actions';
import { formatDate } from '../../core/format';
import { auditTable, formatAuditAction, reportReason, reportTarget, roleNames } from './labels';

type QueueTab = 'companies' | 'jobs' | 'users' | 'reports';
type Item = { tab: QueueTab; title: string; sub: string; since: string };

/** Target handling time per queue, in minutes (jobs: 60, the same promise as the "Quá hạn 60 phút" chip in the jobs tab). */
const SLA: Record<QueueTab, number> = { jobs: 60, reports: 24 * 60, companies: 48 * 60, users: 48 * 60 };
const QUEUES: { tab: QueueTab; label: string; unit: string; kind: string; countKey: keyof api.Overview }[] = [
  { tab: 'companies', label: 'Doanh nghiệp chờ thẩm định', unit: 'hồ sơ', kind: 'Thẩm định', countKey: 'companies_pending' },
  { tab: 'jobs', label: 'Tin chờ duyệt', unit: 'tin', kind: 'Duyệt tin', countKey: 'jobs_pending' },
  { tab: 'users', label: 'Cán bộ chờ kích hoạt', unit: 'tài khoản', kind: 'Kích hoạt', countKey: 'officers_pending' },
  { tab: 'reports', label: 'Báo cáo cần xử lý', unit: 'báo cáo', kind: 'Báo cáo', countKey: 'reports_open' },
];
const DAYS = 14;

const minutesSince = (iso: string) => Math.max(0, (Date.now() - new Date(iso).getTime()) / 60000);
const isOverdue = (i: Item) => minutesSince(i.since) > SLA[i.tab];
/** "12 phút" / "5 giờ" / "3 ngày": how long an item has waited. */
function waited(iso: string) {
  const min = Math.round(minutesSince(iso));
  if (min < 60) return `${min} phút`;
  const hours = Math.round(min / 60);
  return hours < 48 ? `${hours} giờ` : `${Math.round(hours / 24)} ngày`;
}

async function loadQueues() {
  const options = { size: 6, oldest: true };
  const [jobs, companies, users, reports, overdue] = await Promise.all([
    api.listJobs('pending_approval', options), api.listCompanies('pending', options),
    api.listUsers({ status: 'pending_verification' }, options), api.listReports('open', options),
    api.overdueCounts(Object.fromEntries(QUEUES.map(q => [q.tab, new Date(Date.now() - SLA[q.tab] * 60000).toISOString()])) as Record<QueueTab, string>),
  ]);
  const sentAt = (c: typeof companies.rows[number]) => (c.documents ?? []).map(d => d.created_at).sort().pop() ?? c.created_at;
  // Creation time is a lower bound on the latest document date. Stop once later companies cannot enter the top six.
  let oldestCompanies = companies.rows;
  let batch = companies;
  while (batch.page * options.size < batch.total && batch.rows[batch.rows.length - 1].created_at < oldestCompanies.map(sentAt).sort()[5]) {
    batch = await api.listCompanies('pending', { ...options, page: batch.page + 1 });
    oldestCompanies = oldestCompanies.concat(batch.rows).sort((a, b) => sentAt(a).localeCompare(sentAt(b))).slice(0, 6);
  }
  const now = new Date().toISOString();
  const items: Item[] = [
    ...jobs.rows.map(j => ({ tab: 'jobs' as const, title: j.title, sub: j.company?.name ?? '', since: j.submitted_at ?? now })),
    ...oldestCompanies.map(c => {
      // The newest uploaded document marks when the file was (re)submitted for review
      const sent = (c.documents ?? []).map(d => d.created_at).sort().pop();
      return { tab: 'companies' as const, title: c.name, sub: `MST ${c.tax_code ?? '—'}${c.city ? ` · ${c.city}` : ''}`, since: sent ?? c.created_at };
    }),
    ...users.rows.map(u => ({ tab: 'users' as const, title: u.full_name || u.email || '(chưa đặt tên)', sub: `${roleNames[u.role] ?? u.role}${u.email ? ` · ${u.email}` : ''}`, since: u.created_at })),
    ...reports.rows.map(r => ({ tab: 'reports' as const, title: reportReason[r.reason] ?? r.reason, sub: `${reportTarget[r.target_type] ?? r.target_type}${r.details ? ` · ${r.details}` : ''}`, since: r.created_at })),
  ];
  return { items, overdue, totals: { jobs: jobs.total, users: users.total, reports: reports.total, companies: companies.total } };
}

/** KPI row: one tile per queue; the value is the RPC count, the foot says how old the oldest item is and how many are overdue. */
function renderTiles(stats: HTMLElement, o: api.Overview | null, queue: Awaited<ReturnType<typeof loadQueues>>) {
  const { items, totals, overdue } = queue;
  stats.innerHTML = QUEUES.map(q => {
    const mine = items.filter(i => i.tab === q.tab);
    const count = o ? Number(o[q.countKey]) : totals[q.tab];
    const oldest = mine.map(i => i.since).sort()[0];
    const late = overdue[q.tab];
    const foot = !count
      ? `<span class="admin-stat__foot admin-stat__foot--done"><span class="material-symbols-outlined" aria-hidden="true">check_circle</span>Đã xử lý hết</span>`
      : `<span class="admin-stat__foot admin-stat__foot--meta">${oldest ? `Lâu nhất: chờ ${esc(waited(oldest))}` : 'Xem danh sách'}</span>${late ? `<span class="ei-chip ei-chip-pending admin-stat__late"><span class="material-symbols-outlined" aria-hidden="true">schedule</span>${late} quá hạn</span>` : ''}`;
    return `<a class="admin-stat" href="#${q.tab}"><span class="admin-stat__label">${q.label}</span><span class="admin-stat__value"><strong>${count}</strong><span>${q.unit}</span></span><span class="admin-stat__feet">${foot}</span></a>`;
  }).join('');
}

/** The most urgent items across every queue, ranked by how far past their SLA they are. */
function priorityQueue(items: Item[], total: number) {
  const ranked = [...items].sort((a, b) => minutesSince(b.since) / SLA[b.tab] - minutesSince(a.since) / SLA[a.tab]).slice(0, 6);
  const kind = (tab: QueueTab) => QUEUES.find(q => q.tab === tab)!.kind;
  const body = ranked.length
    ? `<ul class="admin-ov-queue">${ranked.map(i => {
        const late = isOverdue(i);
        return `<li class="admin-ov-queue__row">
          <span class="ei-chip admin-ov-queue__kind">${kind(i.tab)}</span>
          <span class="admin-ov-queue__body"><strong>${esc(i.title)}</strong><small>${esc(i.sub)}</small></span>
          <span class="admin-ov-queue__wait${late ? ' is-late' : ''}">${late ? '<span class="material-symbols-outlined" aria-hidden="true">schedule</span>' : ''}Chờ ${esc(waited(i.since))}${late ? '<span class="sr-only"> (quá hạn)</span>' : ''}</span>
          <a class="ui-btn ui-btn--neutral ui-btn--sm" href="#${i.tab}">Xử lý</a>
        </li>`;
      }).join('')}</ul>`
    : `<div class="admin-ov-clear"><span class="material-symbols-outlined" aria-hidden="true">task_alt</span><p><strong>Không còn việc tồn đọng</strong><br>Mọi hàng đợi đều đã được xử lý.</p></div>`;
  return `<section class="admin-ov-work__main" aria-labelledby="ov-queue">
    <div class="admin-ov-card__head"><h2 class="admin-ov-title" id="ov-queue">Cần xử lý trước</h2><span class="admin-ov-note">${total ? `${Math.min(6, total)} / ${total} việc · xếp theo mức quá hạn` : ''}</span></div>
    ${body}</section>`;
}

/** Context column beside the queue: three platform figures, then users by role as a ranked meter list (one hue). */
function health(o: api.Overview | null) {
  const roles = Object.entries(o?.users_by_role ?? {}).sort((a, b) => b[1] - a[1]);
  const totalUsers = roles.reduce((s, [, n]) => s + n, 0);
  const max = Math.max(1, ...roles.map(([, n]) => n));
  return `<aside class="admin-ov-work__aside" aria-labelledby="ov-health">
    <h2 class="admin-ov-title" id="ov-health">Sức khỏe nền tảng</h2>
    <dl class="admin-ov-figures">
      <div><dt>Tin đang tuyển</dt><dd>${o?.jobs_active ?? 0}</dd></div>
      <div><dt>Đơn ứng tuyển hôm nay</dt><dd>${o?.applications_today ?? 0}</dd></div>
      <div><dt>Tuyển thành công tháng này</dt><dd>${o?.hires_this_month ?? 0}</dd></div>
    </dl>
    <h3 class="admin-ov-subtitle">Người dùng <span>${totalUsers}</span></h3>
    <ul class="admin-ov-meters">${roles.map(([role, n]) =>
      `<li><span class="admin-ov-meters__name">${esc(roleNames[role] ?? role)}</span><span class="admin-ov-meters__track" aria-hidden="true"><span style="width:${(n / max) * 100}%"></span></span><span class="admin-ov-meters__value">${n}</span></li>`).join('')}</ul>
  </aside>`;
}

/** Local midnights of the last DAYS days, oldest first. */
function lastDays() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Array.from({ length: DAYS }, (_, i) => { const d = new Date(today); d.setDate(today.getDate() - (DAYS - 1 - i)); return d; });
}
const dayLabel = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;

type SeriesKey = 'applications' | 'signups' | 'approvals';
const SERIES: { key: SeriesKey; label: string }[] = [
  { key: 'applications', label: 'Đơn ứng tuyển' },
  { key: 'signups', label: 'Tài khoản mới' },
  { key: 'approvals', label: 'Tin được duyệt' },
];

/** Series switch: each button carries its series' 7-day total and the change against the 7 days before. */
function seriesButton(key: SeriesKey, label: string, values: number[], pressed: boolean) {
  const last7 = values.slice(-7).reduce((a, b) => a + b, 0), prev7 = values.slice(-14, -7).reduce((a, b) => a + b, 0);
  const diff = last7 - prev7;
  const delta = diff === 0
    ? `<span class="admin-ov-delta">Không đổi so với 7 ngày trước</span>`
    : `<span class="admin-ov-delta ${diff > 0 ? 'is-up' : 'is-down'}"><span class="material-symbols-outlined" aria-hidden="true">${diff > 0 ? 'arrow_upward' : 'arrow_downward'}</span>${diff > 0 ? '+' : '−'}${Math.abs(diff)} so với 7 ngày trước</span>`;
  return `<button type="button" class="admin-ov-series__btn" data-series="${key}" aria-pressed="${pressed}">
    <span class="admin-ov-series__name">${label}</span>
    <span class="admin-ov-series__total"><strong>${last7}</strong> trong 7 ngày qua</span>
    ${delta}
  </button>`;
}

/**
 * One column chart for the selected series: past days recessive, today in the accent (its one use on the page).
 * Columns are HTML so they never distort; each is a focusable band driving the shared tooltip.
 * Gridlines mark 0, half and the top of the scale; the table view below carries every value too.
 */
function plot(label: string, values: number[], days: Date[]) {
  const top = Math.max(2, Math.ceil(Math.max(...values) / 2) * 2);
  const cols = values.map((v, i) => {
    const today = i === values.length - 1;
    const when = today ? 'Hôm nay' : dayLabel(days[i]);
    return `<div class="admin-ov-col${today ? ' is-today' : ''}${v === 0 ? ' is-zero' : ''}" tabindex="0" role="img" aria-label="${when}: ${v}" data-tip-value="${v}" data-tip-label="${when}" data-x="${((i + 0.5) / values.length) * 100}">
      <span class="admin-ov-col__bar" style="height:${v === 0 ? 0 : Math.max(3, (v / top) * 100)}%"></span>
      <span class="admin-ov-col__day" aria-hidden="true">${when}</span>
    </div>`;
  }).join('');
  return `<div class="admin-ov-plot" role="group" aria-label="${label}, ${DAYS} ngày gần nhất">
    <div class="admin-ov-grid" aria-hidden="true">${[top, top / 2, 0].map(t => `<span><small>${t}</small></span>`).join('')}</div>
    <div class="admin-ov-cols">${cols}</div>
    <div class="admin-ov-tip" role="status" hidden></div>
  </div>`;
}

function trends(series: Record<SeriesKey, number[]>, days: Date[]) {
  const table = `<details class="admin-ov-table"><summary>Xem số liệu dạng bảng</summary><div class="admin-table-wrap"><table class="admin-table">
    <thead><tr><th scope="col">Ngày</th>${SERIES.map(s => `<th scope="col">${s.label}</th>`).join('')}</tr></thead>
    <tbody>${days.map((d, i) => `<tr><td>${dayLabel(d)}</td>${SERIES.map(s => `<td>${series[s.key][i]}</td>`).join('')}</tr>`).reverse().join('')}</tbody></table></div></details>`;
  return `<section class="ui-card admin-ov-card admin-ov-trends" aria-labelledby="ov-trends">
    <div class="admin-ov-card__head"><h2 class="admin-ov-title" id="ov-trends">Hoạt động ${DAYS} ngày qua</h2><span class="admin-ov-note">Cột đậm là hôm nay</span></div>
    <div class="admin-ov-series" role="group" aria-label="Chọn số liệu">${SERIES.map((s, i) => seriesButton(s.key, s.label, series[s.key], i === 0)).join('')}</div>
    <div class="admin-ov-plot-host">${plot(SERIES[0].label, series[SERIES[0].key], days)}</div>
    ${table}
  </section>`;
}

/** Recent admin actions as a dense log: time, actor, action, target. */
async function recent() {
  const rows = (await api.listAudit({ size: 6 })).rows;
  const names = await api.resolveTargetNames(rows.map(a => ({ target_table: a.target_table, target_id: a.target_id })));
  const items = rows.map(a => {
    const actor = a.actor as { full_name?: string; email?: string } | null;
    const target = (a.target_id && names.get(a.target_id)) || `${auditTable[a.target_table] ?? a.target_table} (đã xóa)`;
    const time = `${formatDate(a.created_at)} ${new Date(a.created_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`;
    return `<tr><td class="admin-ov-log__time">${esc(time)}</td><td data-label="Người thực hiện">${esc(actor?.full_name || actor?.email || 'Hệ thống')}</td>
      <td data-label="Thao tác"><strong>${esc(formatAuditAction(a.action))}</strong></td><td data-label="Đối tượng">${esc(target)}</td></tr>`;
  }).join('');
  return `<section class="ui-card admin-ov-card admin-ov-log" aria-labelledby="ov-recent">
    <div class="admin-ov-card__head"><h2 class="admin-ov-title" id="ov-recent">Hoạt động quản trị gần đây</h2><a class="admin-ov-link" href="#audit">Xem nhật ký →</a></div>
    ${items ? `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th scope="col">Thời gian</th><th scope="col">Người thực hiện</th><th scope="col">Thao tác</th><th scope="col">Đối tượng</th></tr></thead><tbody>${items}</tbody></table></div>`
      : '<p class="admin-ov-note">Chưa có thao tác nào.</p>'}</section>`;
}

function bindTooltips(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>('.admin-ov-plot').forEach(chart => {
    const tip = chart.querySelector<HTMLElement>('.admin-ov-tip')!;
    const show = (col: Element) => {
      const value = document.createElement('strong'); value.textContent = col.getAttribute('data-tip-value') ?? '';
      const label = document.createElement('span'); label.textContent = col.getAttribute('data-tip-label') ?? '';
      tip.replaceChildren(value, label);
      tip.style.left = `${col.getAttribute('data-x')}%`;
      tip.hidden = false;
    };
    chart.querySelectorAll('.admin-ov-col').forEach(col => {
      col.addEventListener('pointerenter', () => show(col));
      col.addEventListener('focus', () => show(col));
    });
    chart.addEventListener('pointerleave', () => { tip.hidden = true; });
    chart.addEventListener('focusout', () => { tip.hidden = true; });
  });
}

function bindSeries(root: HTMLElement, series: Record<SeriesKey, number[]>, days: Date[]) {
  const host = root.querySelector<HTMLElement>('.admin-ov-plot-host');
  root.querySelectorAll<HTMLButtonElement>('.admin-ov-series__btn').forEach(button => button.addEventListener('click', () => {
    const pick = SERIES.find(s => s.key === button.dataset.series)!;
    root.querySelectorAll('.admin-ov-series__btn').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    host!.innerHTML = plot(pick.label, series[pick.key], days);
    bindTooltips(host!);
  }));
}

/** Placeholder with the same regions as the loaded overview, so nothing jumps when data arrives. */
export function overviewSkeleton() {
  const line = (w: string) => `<span class="ui-skeleton ui-skeleton--text" style="width:${w}"></span>`;
  return `<div class="admin-ov" role="status" aria-label="Đang tải dữ liệu...">
    <div class="ui-card admin-ov-work"><div class="admin-ov-work__main admin-ov-skel">${line('40%')}${line('100%')}${line('100%')}${line('85%')}</div>
      <div class="admin-ov-work__aside admin-ov-skel">${line('60%')}${line('100%')}${line('100%')}${line('70%')}</div></div>
    <div class="ui-card admin-ov-card admin-ov-skel">${line('30%')}<span class="ui-skeleton admin-ov-skel__plot"></span></div>
  </div>`;
}

/** Render the whole overview into the KPI strip and the panel. Returns the RPC overview (or null). */
export async function renderOverview(stats: HTMLElement, panel: HTMLElement, isCurrent: () => boolean) {
  const days = lastDays();
  const [o, queue, activity, recentHtml] = await Promise.all([
    api.overview().catch(() => null),
    loadQueues(),
    api.dailyActivity(days).catch(() => null),
    recent().catch(() => '<section class="ui-card admin-ov-card"><p class="admin-ov-note">Không tải được nhật ký.</p></section>'),
  ]);
  if (!isCurrent()) return o;
  renderTiles(stats, o, queue);
  const series = activity ? { applications: activity.applications, signups: activity.signups, approvals: activity.approvals } : null;
  panel.innerHTML = `<div class="admin-ov">
    <div class="ui-card admin-ov-work">${priorityQueue(queue.items, Object.values(queue.totals).reduce((a, b) => a + b, 0))}${health(o)}</div>
    ${series ? trends(series, days) : '<section class="ui-card admin-ov-card"><p class="admin-ov-note">Không tải được số liệu hoạt động.</p></section>'}
    ${recentHtml}
  </div>`;
  bindTooltips(panel);
  if (series) bindSeries(panel, series, days);
  return o;
}
