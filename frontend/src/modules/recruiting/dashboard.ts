import { openConversation } from '../../core/chat';
import { renderPager, pagerAfter } from '../../core/ui/pager';
import { allPages, TABLE_SIZE } from '../../core/pagination';
// Employer dashboard (Phase 5, updated Phase 7): own jobs with status, counts and lifecycle actions; KPI tiles;
// today's interviews; AI top matching candidates; talent search dialog.
import { flash } from '../../core/auth';
import { label, routes, jobHref } from '../../core/navigation';
import { dialog, toast } from '../../core/ui/feedback';
import { bind, esc, value } from '../../core/ui/actions';
import { downloadExcelReport, excelDate, excelReportDate } from '../../core/ui/excelReport';
import { showError } from '../../core/errors';
import { formatDateTime, formatStipend, jobStatusLabel, relativeTime, scheduleLabel, workTypeLabel } from '../../core/format';
import { el, stateBlock, verifiedBadge } from '../../core/render';
import { areaChart } from '../../core/ui/charts';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { publicUrl } from '../../core/supabase';
import { bindLocationSelects } from '../../core/locations';
import { openPostingBilling, showPostingQuotaError } from './billing';
import {
  applicationsByDay, companyJobCount, departments, applicationStats, changeJobStatus, companyFunnel, companyJobs, deleteDraft, duplicateJob, myCompany,
  searchCandidates, startConversation, submitJob, todayInterviews,
  type DashboardJob, type MyCompany,
} from './api';

type JobCounts = { fresh: number; interviewing: number };
const iconText = (el: Element | null | undefined, text: string) => {
  if (!el) return;
  const icon = el.querySelector('.material-symbols-outlined');
  el.replaceChildren(...(icon ? [icon, document.createTextNode(` ${text}`)] : [document.createTextNode(text)]));
};

function renderHeader(company: MyCompany) {
  const h1 = document.getElementById('employer-title');
  if (h1) {
    h1.textContent = `Trung tâm Tuyển dụng ${company.name}`;
    if (company.verification_status === 'verified') h1.append(verifiedBadge());
  }
  const eyebrow = document.getElementById('employer-eyebrow');
  if (eyebrow) eyebrow.hidden = true;
  const intro = document.getElementById('employer-intro');
  if (company.verification_status !== 'verified' && intro) {
    const text = company.verification_status === 'pending'
      ? 'Hồ sơ doanh nghiệp đang chờ quản trị viên thẩm định. Bạn có thể soạn tin nháp; tin chỉ được gửi duyệt sau khi doanh nghiệp được xác thực.'
      : `Doanh nghiệp chưa được xác thực${company.verification_note ? ` (${company.verification_note})` : ''}. Hoàn thiện mã số thuế và giấy phép kinh doanh để bắt đầu đăng tin.`;
    intro.after(el('div', { className: 'ei-banner ei-banner-warning rc-banner', role: 'status' },
      el('span', {}, text, ' ', el('a', { href: routes['company-settings'] }, 'Mở hồ sơ doanh nghiệp'))));
  }
}

function renderKpis(active: number, pending: number, awaiting: number, newToday: number, interviewing: number, offered: number, hired: number, interviewsToday: number) {
  const tiles: [string, string, string][] = [
    [String(active), 'vị trí mở', pending ? `Thêm ${pending} tin đang chờ duyệt` : 'Không có tin chờ duyệt'],
    // Applications still waiting for a decision (new or CV opened), like an ATS "applications to review" list
    [String(awaiting), 'hồ sơ', newToday ? `+${newToday} hồ sơ mới hôm nay` : 'Chưa có hồ sơ mới hôm nay'],
    [String(interviewing), 'ứng viên', interviewsToday ? `${interviewsToday} ca phỏng vấn hôm nay` : 'Không có phỏng vấn hôm nay'],
    [String(offered + hired), 'ứng viên', hired ? `${hired} ứng viên đã chấp thuận` : 'Chưa có ứng viên chấp thuận'],
  ];
  document.querySelectorAll('#employer-stats .rc-stat').forEach((card, i) => {
    const [value, unit, foot] = tiles[i] ?? [];
    const number = card.querySelector('.rc-stat__value strong');
    const unitEl = card.querySelector('.rc-stat__value span');
    const footEl = card.querySelector('.rc-stat__foot');
    if (number) number.textContent = value;
    if (unitEl) unitEl.textContent = unit;
    if (footEl) footEl.textContent = foot;
  });
}

const statusFilters: [string, string, DashboardJob['status'][]][] = [
  ['all', 'Tất cả', []],
  ['active', 'Đang nhận đơn', ['active']],
  ['pending_approval', 'Chờ duyệt', ['pending_approval']],
  ['paused', 'Tạm dừng', ['paused']],
  ['draft', 'Bản nháp', ['draft','rejected']],
  ['closed', 'Đã đóng', ['closed','expired']],
];

/** "Còn N ngày" clock (signal colour at 3 days or fewer). */
function deadlineCell(job: DashboardJob) {
  if (!job.deadline || ['draft', 'rejected', 'closed', 'expired'].includes(job.status)) return el('span', { className: 'ui-deadline' }, '—');
  const days = Math.ceil((new Date(job.deadline).getTime() - Date.now()) / 86_400_000);
  if (days < 0) return el('span', { className: 'ui-deadline' }, 'Đã hết hạn');
  return el('span', { className: `ui-deadline${days <= 3 ? ' is-soon' : ''}` }, days === 0 ? 'Hết hạn hôm nay' : `Còn ${days} ngày`);
}

/** Applications per day for the last 30 days. */
async function renderTrend(companyId: string) {
  const trend = document.querySelector('#employer-chart-trend');
  try {
    const days = await applicationsByDay(companyId, 30);
    const total = days.reduce((a, d) => a + d.count, 0);
    const short = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    trend?.querySelector('.ui-skeleton, .rc-chart__body')?.remove();
    trend?.insertAdjacentHTML('beforeend', `<div class="rc-chart__body"><p class="rc-chart__summary"><strong class="rc-chart__total">${total}</strong> hồ sơ</p>${areaChart(days.map(d => d.count), days.map(d => short(d.date)), 'Hồ sơ nhận được mỗi ngày')}<div class="rc-chart__axis"><span>${short(days[0].date)}</span><span>${short(days[days.length - 1].date)}</span></div></div>`);
  } catch { trend?.remove(); }
}

export async function setupDashboard() {
  const company = await myCompany().catch(error => { showError(error); return null; });
  if (!company) { flash('Hãy tạo hồ sơ doanh nghiệp trước khi đăng tin.'); location.replace(routes['company-settings']); return; }
  renderHeader(company);
  const canManageBilling = company.member_role === 'owner' || company.member_role === 'admin';
  const canFeatureJob = canManageBilling && company.verification_status === 'verified';
  if (canManageBilling) {
    const billing = el('button', { className: 'ui-btn ui-btn--neutral', type: 'button', 'aria-haspopup': 'dialog' }, 'Gói đăng tin');
    bind(billing, () => openPostingBilling(company.id));
    document.querySelector('.rc-actions')?.prepend(billing);
  }

  // Header actions
  document.querySelectorAll<HTMLButtonElement>('.rc-actions button').forEach(b => {
    const text = label(b);
    if (/^Đăng tin tuyển dụng$/.test(text)) bind(b, () => location.assign(routes['post-job']));
    if (/Tìm kiếm hồ sơ sinh viên/.test(text)) bind(b, () => openTalentSearch(company.id));
  });

  const jobSection = document.getElementById('employer-jobs')!;
  const list = document.getElementById('employer-job-list')!;
  const tabBar = document.getElementById('employer-tabs')!;
  const search = jobSection.querySelector<HTMLInputElement>('input');
  const department = jobSection.querySelector<HTMLSelectElement>('select');
  const exportButton = jobSection.querySelector<HTMLButtonElement>('.rc-jobs__head button');
  let filter = 'all';

  const id = company.id;
  const nav = pagerAfter(list);
  const interviewsHost = document.getElementById('employer-interviews')!;
  const interviewsNav = pagerAfter(interviewsHost);
  let counts = new Map<string, number>(), pageNo = 1, listVersion = 0, interviewVersion = 0;
  async function loadInterviews(page = 1) {
    const version = ++interviewVersion;
    const result = await todayInterviews(id, page);
    if (version === interviewVersion) {
      renderInterviews(result.rows, result.total);
      renderPager(interviewsNav, result.page, result.total, 'ca phỏng vấn', n => loadInterviews(n).catch(showError));
    }
    return result.total;
  }
  async function load() {
    list.replaceChildren(stateBlock('loading'));
    try {
      const [totals, awaiting, fresh, interviewing, offered, hired, interviews, depts] = await Promise.all([
        Promise.all(statusFilters.map(async ([key, , statuses]) => [key, await companyJobCount(id, statuses)] as const)),
        applicationStats(id, ['applied', 'cv_viewed']), applicationStats(id, undefined, true), applicationStats(id, 'interviewing'), applicationStats(id, 'offered'),
        applicationStats(id, 'hired'), loadInterviews(), departments(id),
      ]);
      counts = new Map(totals);
      renderKpis(counts.get('active')!, counts.get('pending_approval')!, awaiting, fresh, interviewing, offered, hired, interviews);
      void renderTalentMatching(id);
      void renderFunnel(id);
      void renderTrend(id);
      if (department) {
        const current = department.value;
        department.replaceChildren(new Option('Tất cả phòng ban', ''), ...depts.map(([name, n]) => new Option(`${name} (${n})`, name)));
        department.value = depts.some(([name]) => name === current) ? current : '';
      }
      await render(pageNo);
    } catch (error) {
      list.replaceChildren(stateBlock('error', undefined, () => void load()));
      showError(error);
    }
  }

  function renderTabs() {
    tabBar.replaceChildren(...statusFilters.map(([key, name]) => {
      const tab = el('button', { type: 'button', className: 'ui-pill' }, el('span', {}, name), el('span', { className: 'rc-count' }, String(counts.get(key) ?? 0)));
      tab.setAttribute('aria-pressed', String(key === filter));
      bind(tab, () => { filter = key; void render(1); });
      return tab;
    }));
  }

  function card(job: DashboardJob, { fresh, interviewing }: JobCounts) {
    const cell = (name: string, ...content: (Node | string)[]) => el('div', { className: 'rc-cell' }, el('span', { className: 'rc-cell__label' }, name), ...content);
    const line1 = [job.department || 'Chưa chọn phòng ban', job.city ?? job.address ?? 'Chưa có địa chỉ', workTypeLabel[job.work_type] ?? scheduleLabel[job.work_type] ?? (job.work_type ? String(job.work_type).replace(/_/g, ' ') : '')].filter(Boolean).join(' · ');
    const line2 = [
      `${formatStipend(job.stipend_min, job.stipend_max)}/tháng`,
      job.openings != null ? `Cần tuyển: ${job.openings} SV` : '',
      job.published_at ? `Đăng ${relativeTime(job.published_at)}` : `Tạo ${relativeTime(job.created_at)}`,
    ].filter(Boolean).join(' · ');
    const link = el('a', { className: 'rc-job__link' }, 'Xem Pipeline ATS') as HTMLAnchorElement;
    if (job.status === 'active' || (job.application_count ?? 0) > 0) { link.href = `${routes.candidates}?job=${job.id}`; link.dataset.appControl = 'pipeline'; }
    else { link.href = jobHref(job.id); link.dataset.appControl = 'preview'; link.textContent = 'Xem trước tin'; }
    const links = el('div', { className: 'rc-job__links' }, link);
    if (canFeatureJob && job.status === 'active' && !job.university_id && (!job.deadline || Date.parse(job.deadline) > Date.now())) {
      const promote = el('button', { className: 'ui-btn ui-btn--tertiary ui-btn--sm', type: 'button',
        'aria-label': `Đưa lên nổi bật: ${job.title}`, 'aria-haspopup': 'dialog' }, 'Đưa lên nổi bật');
      bind(promote, () => openPostingBilling(id, { candidate: job }));
      links.append(promote);
    }
    const c = el('div', { className: 'ui-row rc-job' },
      el('div', { className: 'ui-row__body rc-job__main' },
        el('h3', { className: 'ui-row__title' }, job.title),
        el('p', { className: 'rc-meta rc-meta--1' }, line1),
        el('p', { className: 'rc-meta rc-meta--2' }, line2),
        links),
      el('div', { className: 'rc-cell rc-cell--status' }, el('span', { className: `ei-chip ei-chip-${job.status}` }, jobStatusLabel[job.status] ?? job.status)),
      cell('Tổng hồ sơ nộp', el('strong', {}, String(job.application_count ?? 0)), fresh ? el('small', {}, ` (+${fresh} mới)`) : ''),
      cell('Lượt xem tin', el('strong', {}, String(job.view_count ?? 0))),
      cell('Đang phỏng vấn', el('strong', {}, String(interviewing))),
      cell('Hạn nộp', deadlineCell(job)));
    c.dataset.jobId = job.id;
    if (job.status === 'rejected' && job.rejection_reason) {
      c.querySelector('.rc-job__main')!.append(el('div', { className: 'ei-banner ei-banner-danger rc-banner' }, `Lý do từ chối: ${job.rejection_reason}`));
    }

    const make = (icon: string, title: string, run: () => void) => {
      const b = el('button', { type: 'button', className: 'ui-btn ui-btn--icon ui-btn--sm', title }, el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, icon)) as HTMLButtonElement;
      b.setAttribute('aria-label', `${title}: ${job.title}`);
      bind(b, run); return b;
    };
    const act = (fn: () => Promise<unknown>, done: string) => async () => {
      try { await fn(); toast(done); await load(); }
      catch (error) { if (!showPostingQuotaError(error, company!)) showError(error); }
    };
    const buttons: HTMLButtonElement[] = [make('content_copy', 'Sao chép tin', act(() => duplicateJob(job.id), 'Đã tạo bản sao ở dạng nháp.'))];
    if (job.status === 'active') buttons.push(make('pause_circle', 'Tạm dừng nhận đơn', act(() => changeJobStatus(job.id, 'paused'), 'Đã tạm dừng nhận đơn.')));
    if (job.status === 'paused') buttons.push(make('play_circle', 'Mở lại nhận đơn', act(() => changeJobStatus(job.id, 'active'), 'Đã mở lại nhận đơn.')));
    if (['draft', 'rejected'].includes(job.status)) buttons.push(make('send', 'Gửi duyệt', act(() => submitJob(job.id), 'Đã gửi tin để quản trị viên duyệt.')));
    if (job.status === 'pending_approval') buttons.push(make('undo', 'Rút về bản nháp', act(() => changeJobStatus(job.id, 'draft'), 'Đã rút tin về bản nháp.')));
    if (!['closed', 'expired'].includes(job.status)) buttons.push(make('edit', 'Chỉnh sửa chi tiết', () => location.assign(`${routes['post-job']}?id=${job.id}`)));
    if (['active', 'paused', 'rejected'].includes(job.status)) buttons.push(make('cancel', 'Đóng tin', () => dialog('Đóng tin tuyển dụng', `<p>Đóng <strong>${esc(job.title)}</strong>? Tin sẽ ngừng nhận hồ sơ và không thể mở lại.</p>`, 'Đóng tin', act(() => changeJobStatus(job.id, 'closed'), 'Đã đóng tin.'))));
    if (job.status === 'draft') buttons.push(make('delete', 'Xóa bản nháp', () => dialog('Xóa bản nháp', '<p>Bản nháp sẽ bị xóa vĩnh viễn.</p>', 'Xóa', act(() => deleteDraft(job.id), 'Đã xóa bản nháp.'))));
    c.append(el('div', { className: 'ui-row__actions rc-job__actions' }, ...buttons));
    return c;
  }

  async function render(page: number) {
    const version = ++listVersion;
    renderTabs();
    try {
      const result = await companyJobs(id, page, statusFilters.find(([key]) => key === filter)![2], department?.value, search?.value.trim());
      if (version !== listVersion) return;
      const cards = await Promise.all(result.rows.map(async job => {
        const [fresh, interviewing] = await Promise.all([applicationStats(id, undefined, true, job.id), applicationStats(id, 'interviewing', false, job.id)]);
        return card(job, { fresh, interviewing });
      }));
      if (version !== listVersion) return;
      pageNo = result.page;
      renderPager(nav, pageNo, result.total, 'tin tuyển dụng', render);
      if (!counts.get('all')) {
        list.replaceChildren(el('div', { className: 'ui-empty' }, el('p', {}, 'Bạn chưa có tin tuyển dụng nào.'), el('a', { className: 'ui-btn ui-btn--primary', href: routes['post-job'] }, 'Đăng tin đầu tiên')));
      } else list.replaceChildren(...(cards.length ? cards : [stateBlock('empty', 'Không có tin nào khớp bộ lọc.')]));
    } catch (error) { if (version === listVersion) showError(error, list); }
  }
  function renderInterviews(rows: Awaited<ReturnType<typeof todayInterviews>>['rows'], total: number) {
    const cardBox = document.getElementById('employer-interviews');
    if (!cardBox) return;
    const count = cardBox.querySelector('.ui-chip');
    if (count) count.textContent = `${rows.length} ca`;
    const listBox = cardBox.querySelector('.rc-side-list')!;
    cardBox.classList.toggle('rc-side--empty', !rows.length);
    if (!rows.length) listBox.replaceChildren(el('p', { className: 'ei-muted rc-side-note' }, 'Hôm nay không có lịch phỏng vấn.'));
    else listBox.replaceChildren(...rows.map(r => {
      const mode = r.mode === 'online' ? 'Phỏng vấn trực tuyến' : r.mode === 'onsite' ? (r.location ?? 'Tại văn phòng') : 'Qua điện thoại';
      const a = el('a', { className: 'ui-link' }) as HTMLAnchorElement;
      if (r.meeting_url) { a.href = r.meeting_url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Vào phòng họp'; }
      else { a.href = `${routes.candidates}?application=${r.application_id}`; a.textContent = 'Chi tiết'; }
      a.dataset.appControl = 'interview';
      return el('div', { className: 'rc-side-item' },
        el('div', { className: 'rc-side-item__top' }, el('strong', {}, r.candidate_name), el('span', { className: 'ui-chip ui-chip--neutral' }, `Vòng ${r.round}`)),
        el('p', { className: 'ui-meta' }, el('span', {}, formatDateTime(r.scheduled_at).split(' ')[0]), el('span', {}, r.job_title)),
        el('div', { className: 'rc-side-item__foot' }, el('span', { className: 'ui-meta' }, mode), a));
    }));
    const all = cardBox.querySelector<HTMLButtonElement>('.ui-card__footer button');
    if (all) bind(all, () => location.assign(routes.candidates));
  }

  /** Hiring funnel card in the right rail (analytics warehouse, one series on one scale). */
  async function renderFunnel(companyId: string) {
    let card = document.getElementById('employer-funnel');
    if (!card) {
      card = el('section', { className: 'ui-card', id: 'employer-funnel', 'aria-labelledby': 'employer-funnel-title' });
      const anchor = document.getElementById('employer-matching') ?? document.getElementById('employer-interviews');
      if (!anchor) return;
      anchor.after(card);
    }
    try {
      const { company: f, refreshed_at } = await companyFunnel(companyId);
      const steps: [string, number][] = f ? [['Ứng tuyển', f.applications], ['Đã xem CV', f.cv_viewed], ['Qua hồ sơ', f.shortlisted], ['Phỏng vấn', f.interviewed], ['Offer', f.offered], ['Nhận việc', f.hired]] : [];
      const max = Math.max(1, ...steps.map(s => Number(s[1]) || 0));
      const pct = (v: number | null) => v == null ? '—' : `${Math.round(Number(v) * 100)}%`;
      card.replaceChildren(
        el('div', { className: 'ui-card__header' }, el('h3', { className: 'ui-card__title ui-card__title--sm', id: 'employer-funnel-title' }, 'Phễu tuyển dụng'), el('span', { className: 'ui-meta' }, 'Toàn bộ tin')),
        ...(f && f.applications ? [
          el('div', { className: 'rc-funnel', role: 'table', 'aria-label': 'Phễu tuyển dụng' }, ...steps.map(([label, n]) => el('div', { className: 'rc-funnel__row', role: 'row' },
            el('span', { className: 'rc-funnel__label', role: 'rowheader' }, label),
            el('span', { className: 'rc-funnel__track', role: 'cell' }, (() => { const bar = el('span', { className: 'rc-funnel__bar' }); bar.style.width = `${(Number(n) || 0) / max * 100}%`; return bar; })()),
            el('span', { className: 'rc-funnel__value', role: 'cell' }, String(n ?? 0))))),
          el('dl', { className: 'rc-funnel__rates' },
            el('div', {}, el('dt', {}, 'Xem CV'), el('dd', {}, pct(f.cv_view_rate))),
            el('div', {}, el('dt', {}, 'Nhận offer'), el('dd', {}, pct(f.offer_acceptance_rate))),
            el('div', {}, el('dt', {}, 'TG tuyển TB'), el('dd', {}, f.avg_days_to_hire != null ? `${Math.round(Number(f.avg_days_to_hire))} ngày` : '—'))),
        ] : [el('p', { className: 'ui-meta' }, 'Chưa có số liệu. Phễu cập nhật hằng đêm khi có đơn ứng tuyển.')]),
        ...(refreshed_at ? [el('p', { className: 'ui-meta rc-funnel__meta' }, `Cập nhật lúc ${formatDateTime(refreshed_at)}`)] : []));
    } catch { card.remove(); }
  }

  async function renderTalentMatching(companyId: string) {
    const matchCard = document.getElementById('employer-matching');
    if (!matchCard) return;
    // Only verified companies can search candidates
    if (company!.verification_status !== 'verified') { matchCard.hidden = true; return; }
    try {
      const candidates = await searchCandidates({ limit: 3 });
      const listBox = matchCard.querySelector('.rc-side-list')!;
      matchCard.hidden = false;
      if (!candidates.length) {
        listBox.replaceChildren(el('div', { className: 'ui-empty rc-empty' }, el('span', { className: 'ui-empty__icon' }, el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'person_search')), el('p', {}, 'Chưa có ứng viên mới bật chế độ tìm việc.')));
        return;
      }
      listBox.replaceChildren(...candidates.map(c => {
        const message = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral ui-btn--sm ui-btn--block' }, el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'send'), 'Nhắn tin cho ứng viên');
        bind(message, async () => {
          try {
            const convId = await startConversation(c.user_id, companyId);
            openConversation(convId);
          } catch (err) { showError(err); }
        });
        return el('div', { className: 'rc-side-item' },
          el('div', { className: 'rc-person' },
            el('img', { className: 'ui-avatar', src: publicUrl('avatars', c.avatar_path) || initialsAvatar(c.full_name || 'SV'), alt: c.full_name || 'SV' }),
            el('div', { className: 'rc-person__body' },
              el('span', { className: 'rc-person__name' }, el('strong', { title: c.full_name || 'Sinh viên' }, c.full_name || 'Sinh viên'), c.is_verified ? verifiedBadge() : null),
              el('p', { className: 'ui-meta' }, el('span', {}, c.major || 'Chuyên ngành'), c.university_name ? el('span', {}, c.university_name) : null))),
          el('div', { className: 'ui-pills' }, ...(c.skills || []).slice(0, 3).map(sk => el('span', { className: 'ui-chip ui-chip--neutral' }, sk))),
          message);
      }));
    } catch {
      matchCard.hidden = true;
    }
  }

  function openTalentSearch(companyId: string) {
    let version = 0;
    let nav: HTMLElement | undefined;
    // Keywords are matched one by one (spaces / commas) against name, major, headline, bio, university, city and
    // skills; the city is one of the 34 provinces. Only students who turned on "cho phép nhà tuyển dụng tìm thấy" appear.
    const modal = dialog('Tìm kiếm hồ sơ sinh viên', `
      <div class="rc-talent-form">
        <label>Từ khóa (tên, chuyên ngành, kỹ năng, trường…)
          <input type="search" name="query" placeholder="vd: React, NodeJS, Bách Khoa">
        </label>
        <div class="rc-talent-form__row">
          <label>Tỉnh / thành phố
            <select name="city"></select>
          </label>
          <label>Năm tốt nghiệp
            <input type="number" name="grad_year" min="2000" max="2100" placeholder="vd: 2026">
          </label>
        </div>
      </div>
      <div id="dashboard-talent-results" class="rc-talent-results" aria-live="polite"></div>
    `, 'Tìm kiếm', async form => {
      await searchPage(1, form);
      return false;
    }, { keepOpen: true });
    const form = modal.querySelector('form')!;
    const results = modal.querySelector<HTMLElement>('#dashboard-talent-results')!;
    void bindLocationSelects(form.querySelector<HTMLSelectElement>('select[name=city]')!, null, { anyProvince: 'Tất cả tỉnh/thành' });
    void searchPage(1, form);   // show discoverable students right away instead of an empty dialog

    async function searchPage(page: number, f: HTMLFormElement = form) {
      const request = ++version;
      const q = value(f, 'query');
      const cty = value(f, 'city');
      const yr = Number(value(f, 'grad_year')) || undefined;
      results.replaceChildren(el('p', { className: 'ei-muted' }, 'Đang tìm kiếm...'));
      nav ??= pagerAfter(results);
      try {
        const hits = await searchCandidates({ query: q, city: cty, graduationYear: yr, limit: TABLE_SIZE, offset: (page - 1) * TABLE_SIZE });
        if (request !== version) return;
        renderPager(nav!, page, hits[0]?.total_count ?? 0, 'ứng viên', next => searchPage(next));
        if (!hits.length) {
          results.replaceChildren(el('p', { className: 'ei-muted' }, q || cty || yr
            ? 'Không tìm thấy sinh viên phù hợp. Thử bớt từ khóa hoặc bỏ bộ lọc tỉnh/thành, năm tốt nghiệp.'
            : 'Chưa có sinh viên nào bật "Cho phép nhà tuyển dụng tìm thấy hồ sơ".'));
          return;
        }
        results.replaceChildren(
          ...hits.map(student => {
            const card = el('div', { className: 'ui-row rc-hit' },
              el('div', { className: 'rc-person' },
                el('img', {
                  className: 'ui-avatar',
                  src: publicUrl('avatars', student.avatar_path) || initialsAvatar(student.full_name || 'SV'),
                  alt: student.full_name || 'SV'
                }),
                el('div', { className: 'rc-person__body' },
                  el('span', { className: 'rc-person__name' }, el('strong', {}, student.full_name || 'Sinh viên'), student.is_verified ? verifiedBadge() : null),
                  student.headline ? el('p', { className: 'ui-meta' }, student.headline) : null,
                  el('p', { className: 'ui-meta' }, el('span', {}, student.major || 'Chuyên ngành'), student.university_name ? el('span', {}, student.university_name) : null,
                    student.city ? el('span', {}, student.city) : null, student.graduation_year ? el('span', {}, `Tốt nghiệp ${student.graduation_year}`) : null),
                  el('div', { className: 'ui-pills' }, ...(student.skills || []).slice(0, 4).map(sk => el('span', { className: 'ui-chip ui-chip--neutral' }, sk)))
                )
              ),
              el('button', {
                type: 'button',
                className: 'ui-btn ui-btn--neutral ui-btn--sm',
              }, el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'chat'), 'Nhắn tin')
            );
            const chatBtn = card.querySelector('button');
            if (chatBtn) {
              chatBtn.addEventListener('click', async () => {
                try {
                  const convId = await startConversation(student.user_id, companyId);
                  openConversation(convId);
                } catch (err) { showError(err); }
              });
            }
            return card;
          })
        );
      } catch (err) { if (request === version) showError(err, results); }
    }
  }

  let timer = 0;
  search?.addEventListener('input', () => { clearTimeout(timer); timer = window.setTimeout(() => render(1), 250); });
  department?.addEventListener('change', () => render(1));
  if (exportButton) bind(exportButton, async () => {
    try {
      const jobs = await allPages((page, size) => companyJobs(id, page, [], '', '', size));
      await downloadExcelReport(`tin-tuyen-dung-${excelReportDate()}`, [{
        name: 'Tin tuyển dụng',
        title: 'Danh sách tin tuyển dụng',
        columns: [['Vị trí', 40], ['Trạng thái', 22], ['Phòng ban', 25], ['Số lượng', 14],
          ['Hồ sơ', 13], ['Lượt xem', 14], ['Ngày đăng', 17]],
        rows: jobs.map(j => [
          j.title, jobStatusLabel[j.status] ?? j.status, j.department, j.openings ?? 0,
          j.application_count ?? 0, j.view_count ?? 0, excelDate(j.published_at),
        ]),
      }]);
    } catch (error) { showError(error); }
  });
  await load();
}
