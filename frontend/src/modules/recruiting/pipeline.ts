import { openConversation } from '../../core/chat';
import { pagedList } from '../../core/ui/pager';
// Candidate board (Phase 7): real ATS pipeline, Kanban columns from pipeline_stages,
// applicant drawer with CV preview, screening answers, status history, interview scheduling,
// scorecards, offers, and Excel export (talent search lives on the dashboard).
import { flash } from '../../core/auth';
import { jobHref, label, routes } from '../../core/navigation';
import { dialog, toast } from '../../core/ui/feedback';
import { openInterviewForm } from '../../core/ui/interviewForm';
import { bind, esc, field, value } from '../../core/ui/actions';
import { downloadExcelReport, excelDate, excelFormats, excelReportDate } from '../../core/ui/excelReport';
import { AppError, showError } from '../../core/errors';
import {
  applicationStatusLabel, formatDate, formatDateTime, formatVnd, jobStatusLabel, localDateTimeInput, relativeTime, rsvpStatusLabel
} from '../../core/format';
import { el, setText, stateBlock } from '../../core/render';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { publicUrl } from '../../core/supabase';
import { read, write } from '../../core/storage';
import { createCandidateTable, isClosed, isHired } from './candidateTable';
import type { CvContent } from '../../core/models';
import type { Json } from '../../core/database.types';
import { openReviewModal, scoreSummary } from '../../core/cvReview';
import { renderCvSheet } from '../../core/cvSheet';
import {
  addPipelineStage, busiestJob, changeJobStatus, companyJobs, dashboardJobById, createPipelineStage, cvSignedUrl, deletePipelineStage, getApplicationDetail, getJobApplications,
  getPipelineStages, listMembers, markApplicationViewed, moveApplicationStage, myCompany, myEvaluation,
  rateIntern, requestApplicationReview, rescoreApplication, saveEvaluation, scheduleInterview, sendOffer,
  startConversation, updateApplicationStatus, updateInterview, updatePipelineStage,
  uploadOfferLetter, withdrawOffer, type ApplicationDetail, type DashboardJob,
  type JobApplication, type MyCompany, type PipelineStage, sendTextMessage } from './api';

const DEFAULT_STAGES = ['Hồ sơ mới nộp', 'Sàng lọc & Test', 'Phỏng vấn', 'Đã gửi thư mời', 'Đã nhận việc'];
const RUBRIC_CRITERIA = [
  ['technical', 'tech', 'Kỹ thuật', 'Kỹ năng Kỹ thuật & Code'],
  ['culture', 'culture', 'Văn hóa', 'Thái độ & Văn hóa Đội ngũ'],
  ['communication', 'comm', 'Giao tiếp', 'Tiếng Anh & Giao tiếp'],
] as const;

function rubricScore(criteria: Json | undefined, key: string) {
  const score = criteria && typeof criteria === 'object' && !Array.isArray(criteria) ? criteria[key] : null;
  return typeof score === 'number' && score >= 0 && score <= 10 ? score : null;
}

export async function setupCandidates() {
  // Clear sample KPIs while loading the selected job.
  document.querySelectorAll('.candidate-metrics > div .my-sm > span').forEach(span => { span.textContent = '–'; });
  const updatedLine = document.getElementById('candidateUpdated');
  const company = await myCompany().catch(error => { showError(error); return null; });
  if (!company) {
    flash('Hãy tạo hồ sơ doanh nghiệp trước khi truy cập quản lý ứng viên.');
    location.replace(routes['company-settings']);
    return;
  }
  const activeCompany = company;
  // Team accounts carry the company's name: scorecard authors are shown by their "Người phụ trách" when set
  const teamNames = new Map<string, string>();
  void listMembers(activeCompany.id).then(rows => rows.forEach(m => { if (m.contact_name) teamNames.set(m.user_id, m.contact_name); })).catch(() => {});
  const evaluatorName = (e: { evaluator_id: string | null; evaluator?: { full_name: string | null } | null }) =>
    (e.evaluator_id && teamNames.get(e.evaluator_id)) || e.evaluator?.full_name || '';
  setText(document, '#candidateCompany', company.name);

  const params = new URLSearchParams(location.search);
  const requestedJobId = params.get('job');
  // A slot picked on the student's "Lịch rảnh" chat card: open that application's interview form with the time filled
  // in, once (dropped from the URL so a reload does not reopen it)
  let pendingSchedule: { app: string; at: Date } | null = null;
  const scheduleParam = params.get('schedule'), scheduleApp = params.get('application');
  if (scheduleParam && scheduleApp && !Number.isNaN(new Date(scheduleParam).getTime())) pendingSchedule = { app: scheduleApp, at: new Date(scheduleParam) };
  if (scheduleParam) {
    params.delete('schedule');
    history.replaceState(history.state, '', `${location.pathname}?${params}${location.hash}`);
  }
  const initial = requestedJobId ? await dashboardJobById(company.id, requestedJobId) : undefined;
  // No job asked for: open the live job with the most applications, not an empty one
  const firstJob = initial ?? (await busiestJob(company.id).catch(() => undefined));
  const jobs = firstJob ? [firstJob] : await companyJobs(company.id, 1, [], '', '', 1).then(r => r.rows).catch(err => { showError(err); return []; });
  if (!jobs.length) {
    const main = document.querySelector('main');
    if (main) {
      main.replaceChildren(el('div', { className: 'candidate-workspace flex flex-col w-full px-gutter py-md gap-lg' },
        el('div', { className: 'app-state' },
          el('h2', {}, 'Chưa có tin tuyển dụng nào'),
          el('p', {}, 'Bạn cần đăng tin tuyển dụng trước khi quản lý ứng viên.'),
          el('a', { className: 'ei-button ei-button-primary', href: routes['post-job'] }, 'Đăng tin tuyển dụng ngay')
        )
      ));
    }
    return;
  }

  // Determine active job from query param or first job
  let currentJob: DashboardJob = jobs[0];

  const jobBtn = document.getElementById('jobSelectorBtn') as HTMLButtonElement | null;
  const boardEl = document.querySelector('.candidate-board') as HTMLElement | null;
  const drawerEl = document.getElementById('candidateDrawer') as HTMLElement | null;
  const drawerContent = document.getElementById('candidateDrawerContent');
  const drawerStatus = document.getElementById('candidateDrawerStatus');
  // Filters: [0] AI match, [1] university, [2] study year, [3] skill, [4] GPA. University and skill options come from
  // this job's applicants (fillFilterOptions); chosen filters show as removable chips ([data-active-filters]).
  const filterSelects = [...document.querySelectorAll<HTMLSelectElement>('.candidate-filters select')];
  const activeFilters = document.querySelector<HTMLElement>('[data-active-filters]');
  const resetFiltersBtn = document.querySelector('.candidate-filters [class*="cursor-pointer"]') as HTMLElement | null;

  // Clone column and card templates from initial static HTML
  const colTemplate = boardEl?.firstElementChild?.cloneNode(true) as HTMLElement | null;
  let cardTemplate: HTMLElement | null = null;
  if (colTemplate) {
    cardTemplate = (colTemplate.querySelector('.bg-surface-container-lowest') ?? colTemplate.children[1])?.cloneNode(true) as HTMLElement | null;
  }

  let stages: PipelineStage[] = [];
  let applications: JobApplication[] = [];
  let selectedAppId: string | null = null;
  let drawerRequest = 0;

  // ── Views: table (candidateTable.ts) or kanban. An explicit choice (?view= or the toggle, remembered) wins;
  // otherwise a job with more than 15 applicants opens as a table, a small pipeline as the kanban.
  type CandidateView = 'table' | 'board';
  const VIEW_KEY = 'recruiting:candidates-view';
  const viewParam = params.get('view');
  let chosenView: CandidateView | null = viewParam === 'table' || viewParam === 'board' ? viewParam : read<CandidateView | null>(VIEW_KEY, null);
  const currentView = (): CandidateView => chosenView ?? (applications.length > 15 ? 'table' : 'board');
  let searchTerm = '';

  const tableHost = el('div', { className: 'cand-table-view' });
  boardEl?.before(tableHost);
  const table = createCandidateTable(tableHost, {
    open: id => void openDrawer(id),
    move: app => promptMoveStage(app),
    bulkMove: apps => promptBulkMove(apps),
    bulkMessage: apps => promptBulkMessage(apps),
    bulkExport: apps => exportCandidates(apps, true),
    bulkReject: apps => promptBulkReject(apps),
  });
  const search = el('input', { type: 'search', placeholder: 'Tìm theo tên, email, trường, kỹ năng', 'aria-label': 'Tìm ứng viên' });
  let searchTimer = 0;
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { searchTerm = search.value.trim().toLocaleLowerCase('vi'); render(); }, 150);
  });
  const viewButton = (view: CandidateView, icon: string, text: string) => {
    const button = el('button', { type: 'button', className: 'ui-pill cand-view-btn', 'data-cand-view': view },
      el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, icon), text);
    button.addEventListener('click', () => { chosenView = view; write(VIEW_KEY, view); render(); });
    return button;
  };
  const viewToggle = el('div', { className: 'cand-view-toggle', role: 'group', 'aria-label': 'Kiểu hiển thị' },
    viewButton('table', 'table_rows', 'Bảng'), viewButton('board', 'view_kanban', 'Kanban'));
  boardEl?.parentElement?.before(el('div', { className: 'cand-viewbar' },
    el('label', { className: 'cand-search' }, el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'search'), search),
    viewToggle));
  const viewJob = el('a', { className: 'ui-btn ui-btn--neutral' }, 'Xem tin tuyển dụng');
  const empty = el('section', { className: 'ui-empty', hidden: true },
    el('h2', {}, 'Vị trí này chưa có ứng viên'), viewJob);
  boardEl?.parentElement?.before(empty);

  /** Draws the active view (and the KPI strip) from the loaded applications, filters and search. */
  function render() {
    empty.hidden = applications.length > 0;
    document.body.toggleAttribute('data-candidates-empty', !empty.hidden);
    if (!empty.hidden) {
      viewJob.href = jobHref(currentJob.id);
      return;
    }
    renderActiveFilters();
    renderCapacity();
    const view = currentView();
    document.body.dataset.candView = view;
    viewToggle.querySelectorAll<HTMLElement>('[data-cand-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.candView === view)));
    if (view === 'table') { closedNote.hidden = true; renderKpiMetrics(); table.update(stages, getFilteredApplications()); }
    else { tableHost.replaceChildren(); renderBoard(); }
  }

  // ── Headcount (jobs.openings): "Đã tuyển x/y" next to the job status; once full, a banner offers to close the job and
  // send the remaining applicants a result (Greenhouse closes a job on its last opening and leaves the rest to reject).
  const capacityChip = el('span', { className: 'ui-chip ui-chip--neutral cand-capacity' });
  document.getElementById('candidatePositionStatus')?.after(capacityChip);
  const capacityBanner = el('div', { className: 'ei-banner cand-capacity-banner', role: 'status', hidden: true });
  boardEl?.parentElement?.before(capacityBanner);
  const headcount = () => {
    const hired = applications.filter(isHired).length;
    const pendingOffers = applications.filter(a => a.status === 'offered').length;
    const remaining = applications.filter(a => !isClosed(a) && !isHired(a) && a.status !== 'offered');
    return { hired, pendingOffers, remaining, openings: currentJob.openings ?? 1 };
  };
  function renderCapacity() {
    const { hired, pendingOffers, remaining, openings } = headcount();
    capacityChip.textContent = `Đã tuyển ${hired}/${openings}`;
    capacityChip.className = `ui-chip ${hired >= openings ? 'ui-chip--success' : 'ui-chip--neutral'} cand-capacity`;
    capacityChip.title = pendingOffers ? `${pendingOffers} offer đang chờ phản hồi` : `Chỉ tiêu: ${openings} sinh viên`;
    const full = hired >= openings;
    const live = ['active', 'paused'].includes(currentJob.status);
    capacityBanner.hidden = !full || (!live && !remaining.length);
    if (capacityBanner.hidden) return;
    const action = el('button', { type: 'button', className: 'ui-btn ui-btn--primary ui-btn--sm' },
      live ? (remaining.length ? `Đóng tin & gửi kết quả cho ${remaining.length} ứng viên` : 'Đóng tin tuyển dụng') : `Gửi kết quả cho ${remaining.length} ứng viên còn lại`);
    action.addEventListener('click', () => closeFilledJob(live));
    capacityBanner.replaceChildren(el('span', {}, el('strong', {}, `Đã tuyển đủ ${hired}/${openings} chỉ tiêu. `),
      remaining.length ? `${remaining.length} hồ sơ vẫn đang xét.` : 'Không còn hồ sơ nào đang xét.'), action);
  }
  function closeFilledJob(live: boolean) {
    const { remaining } = headcount();
    dialog(live ? 'Đóng tin tuyển dụng' : 'Gửi kết quả cho ứng viên còn lại', `
      <p>${live ? `Tin "${esc(currentJob.title)}" sẽ ngừng nhận hồ sơ. ` : ''}${remaining.length ? `${remaining.length} ứng viên đang xét sẽ nhận kết quả kèm lý do dưới đây; lịch phỏng vấn đang chờ của họ được hủy.` : ''}</p>
      ${remaining.length ? `<label>Lý do gửi ứng viên<textarea name="reason" rows="3" required>${esc(REJECT_TEMPLATES[1])}</textarea></label>` : ''}
      <p class="app-muted">Offer đang chờ phản hồi không bị ảnh hưởng.</p>`, live ? 'Đóng tin' : 'Gửi kết quả', async form => {
      const reason = remaining.length ? value(form, 'reason').trim() : '';
      if (remaining.length && !reason) throw new Error('Vui lòng nhập lý do gửi ứng viên.');
      let failed = 0;
      for (const app of remaining) { try { await updateApplicationStatus(app.id, 'rejected', reason); } catch { failed += 1; } }
      if (live) { await changeJobStatus(currentJob.id, 'closed'); currentJob = { ...currentJob, status: 'closed' }; renderJobSelector(); }
      await load();
      if (failed) throw new Error(`${failed}/${remaining.length} hồ sơ chưa cập nhật được. Thử lại.`);
      toast(live ? 'Đã đóng tin và gửi kết quả cho ứng viên.' : 'Đã gửi kết quả cho ứng viên còn lại.');
    }, { keepOpen: true });
  }

  const closedNoteLink = el('button', { type: 'button', className: 'ui-link' });
  closedNoteLink.addEventListener('click', () => { chosenView = 'table'; write(VIEW_KEY, chosenView); table.showTab('closed'); render(); });
  const closedNote = el('p', { className: 'cand-closed-note ui-meta', hidden: true }, 'Hồ sơ đã loại không hiện trên Kanban. ', closedNoteLink);
  boardEl?.parentElement?.after(closedNote);

  /** Columns a card can be moved to: "Đã tuyển" is reached only by accepting an offer. */
  const movableStages = () => stages.filter(s => s.kind !== 'hired');
  function promptBulkMove(apps: JobApplication[]) {
    apps = apps.filter(a => !isHired(a) && !isClosed(a));
    if (!apps.length) { toast('Các hồ sơ đã chọn đều đã kết thúc (đã tuyển, bị loại hoặc rút đơn).'); return; }
    dialog(`Chuyển vòng — ${apps.length} ứng viên`, `
      <label>Vòng tuyển dụng mục tiêu
        <select name="stage_id">
          ${movableStages().map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}
        </select>
      </label>
    `, 'Chuyển vòng', async form => {
      const target = value(form, 'stage_id');
      if (!target) return;
      let failed = 0;
      for (const app of apps) {
        if (app.stage_id === target) continue;
        try { await moveApplicationStage(app.id, target); } catch { failed += 1; }
      }
      table.clearSelection();
      await load();
      if (failed) throw new Error(`Đã chuyển ${apps.length - failed}/${apps.length} ứng viên. ${failed} hồ sơ không chuyển được (có thể đã rút đơn hoặc bị từ chối).`);
      toast(`Đã chuyển ${apps.length} ứng viên.`);
    }, { keepOpen: true });
  }

  /** Common rejection reasons (the reason is saved on the application and shown to the student). */
  const REJECT_TEMPLATES = [
    'Hồ sơ chưa phù hợp với yêu cầu của vị trí ở thời điểm này.',
    'Vị trí đã tuyển đủ người. Cảm ơn bạn đã quan tâm và ứng tuyển.',
    'Kết quả phỏng vấn chưa đạt yêu cầu của vòng này.',
    'Lịch thực tập của bạn chưa khớp với thời gian doanh nghiệp cần.',
  ];

  function promptBulkReject(apps: JobApplication[]) {
    const open = apps.filter(app => !isClosed(app));
    if (!open.length) { toast('Các hồ sơ đã chọn đều đã bị loại hoặc rút đơn.'); return; }
    const dlg = dialog(`Từ chối ${open.length} hồ sơ`, `
      <p>Ứng viên sẽ nhận thông báo kèm lý do bên dưới. Lịch phỏng vấn đang chờ và offer chưa phản hồi của các hồ sơ này sẽ bị hủy.</p>
      <label>Lý do mẫu
        <select name="template">
          ${REJECT_TEMPLATES.map(t => `<option>${esc(t)}</option>`).join('')}
        </select>
      </label>
      <label>Lý do gửi ứng viên
        <textarea name="reason" required rows="3">${esc(REJECT_TEMPLATES[0])}</textarea>
      </label>
      ${open.length < apps.length ? `<p class="app-muted">${apps.length - open.length} hồ sơ đã bị loại hoặc rút đơn trước đó sẽ được bỏ qua.</p>` : ''}
    `, 'Từ chối hồ sơ', async form => {
      const reason = value(form, 'reason').trim();
      if (!reason) throw new Error('Vui lòng nhập lý do từ chối.');
      let failed = 0;
      for (const app of open) {
        try { await updateApplicationStatus(app.id, 'rejected', reason); } catch { failed += 1; }
      }
      table.clearSelection();
      await load();
      if (failed) throw new Error(`Đã từ chối ${open.length - failed}/${open.length} hồ sơ. ${failed} hồ sơ không cập nhật được.`);
      toast(`Đã từ chối ${open.length} hồ sơ.`);
    }, { keepOpen: true });
    dlg.querySelector('[type=submit]')?.classList.add('app-danger');
    // The template picker fills the textarea, which stays editable
    const picker = dlg.querySelector<HTMLSelectElement>('select[name=template]');
    const text = dlg.querySelector<HTMLTextAreaElement>('textarea[name=reason]');
    picker?.addEventListener('change', () => { if (text) text.value = picker.value; });
  }

  /** One in-app message per candidate (their conversation with this company); {ten} becomes the candidate's name. */
  function promptBulkMessage(apps: JobApplication[]) {
    const students = [...new Map(apps.filter(a => a.student_id).map(a => [a.student_id, a])).values()];
    if (!students.length) { toast('Chưa chọn ứng viên nào.'); return; }
    dialog(`Nhắn tin tới ${students.length} ứng viên`, `
      <p>Mỗi ứng viên nhận một tin nhắn riêng trong mục Tin nhắn của Internship (không ai thấy danh sách người nhận khác).</p>
      <label>Nội dung
        <textarea name="body" required rows="5" placeholder="Chào {ten}, cảm ơn bạn đã ứng tuyển vị trí ${esc(currentJob.title)}..."></textarea>
      </label>
      <p class="app-muted">Viết <strong>{ten}</strong> để chèn tên từng ứng viên.</p>
    `, 'Gửi tin nhắn', async form => {
      const body = value(form, 'body').trim();
      if (!body) throw new Error('Vui lòng nhập nội dung tin nhắn.');
      let failed = 0;
      for (const app of students) {
        try {
          const conversation = await startConversation(app.student_id, activeCompany.id);
          await sendTextMessage(conversation, body.replaceAll('{ten}', app.student?.full_name || 'bạn'));
        } catch { failed += 1; }
      }
      table.clearSelection();
      if (failed) throw new Error(`Đã gửi ${students.length - failed}/${students.length} tin nhắn. ${failed} tin không gửi được.`);
      toast(`Đã gửi tin nhắn tới ${students.length} ứng viên.`);
    }, { keepOpen: true });
  }

  function exportCandidates(list: JobApplication[], selected = false) {
    const date = excelReportDate();
    const file = `ung-vien-${selected ? 'da-chon-' : ''}${date}-${currentJob.title.replace(/\s+/g, '-').toLowerCase()}`;
    void downloadExcelReport(file, [{
      name: 'Ứng viên',
      title: selected ? 'Danh sách ứng viên đã chọn' : 'Danh sách ứng viên',
      columns: [
        ['Họ và tên', 29], ['Email', 35], ['Vị trí', 35], ['Trường đại học', 34], ['GPA', 10, excelFormats.decimal],
        ['Vòng tuyển dụng', 24], ['Trạng thái', 24], ['Điểm đánh giá', 18, excelFormats.decimal], ['Ngày nộp', 17],
      ],
      rows: list.map(a => [
        a.student?.full_name,
        a.student?.email,
        currentJob.title,
        a.student?.student_profile?.university?.name || '',
        a.student?.student_profile?.gpa,
        stages.find(s => s.id === a.stage_id)?.name || stages[0]?.name || '',
        applicationStatusLabel[a.status] || a.status,
        a.score,
        excelDate(a.applied_at),
      ]),
    }]).catch(showError);
  }

  // ── Drawer: Trước / Sau through the list the recruiter is looking at (table order or kanban columns), J / K keys
  const navButton = (icon: string, text: string) => el('button', { type: 'button', className: 'cand-nav-btn', 'aria-label': text, title: text },
    el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, icon));
  const navPrev = navButton('chevron_left', 'Ứng viên trước (K)');
  const navNext = navButton('chevron_right', 'Ứng viên tiếp theo (J)');
  const navPos = el('span', { className: 'cand-nav-pos' });
  document.getElementById('closeDrawerBtn')?.before(el('div', { className: 'cand-drawer-nav' }, navPrev, navPos, navNext));
  const navOrder = () => currentView() === 'table'
    ? table.order()
    : (() => { const list = getFilteredApplications(); return stages.flatMap((st, i) => list.filter(a => a.stage_id === st.id || (!a.stage_id && i === 0)).map(a => a.id)); })();
  function updateNav() {
    const order = navOrder();
    const index = selectedAppId ? order.indexOf(selectedAppId) : -1;
    navPos.textContent = index >= 0 ? `${index + 1}/${order.length}` : '';
    navPrev.disabled = index <= 0;
    navNext.disabled = index < 0 || index >= order.length - 1;
    if (currentView() === 'table' && selectedAppId) table.reveal(selectedAppId);
  }
  function stepDrawer(delta: number) {
    const order = navOrder();
    const nextId = order[order.indexOf(selectedAppId ?? '') + delta];
    if (nextId) void openDrawer(nextId);
  }
  bind(navPrev, () => stepDrawer(-1));
  bind(navNext, () => stepDrawer(1));
  document.addEventListener('keydown', event => {
    if (!drawerEl || drawerEl.classList.contains('hidden') || document.querySelector('dialog[open]')) return;
    const target = event.target as HTMLElement;
    if (target.closest('input:not([type=checkbox]), textarea, select, [contenteditable="true"]') || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'j' || event.key === 'J') { event.preventDefault(); stepDrawer(1); }
    else if (event.key === 'k' || event.key === 'K') { event.preventDefault(); stepDrawer(-1); }
    else if (event.key === 'Escape') { drawerEl.classList.add('hidden'); selectedAppId = null; }
  });

  function renderJobSelector() {
    if (!jobBtn) return;
    setText(jobBtn, '#candidatePositionTitle', currentJob.title);
    setText(document, '#candidatePositionLocation', currentJob.department || currentJob.city);
    jobBtn.setAttribute('aria-label', `Chọn vị trí tuyển dụng: ${currentJob.title}`);
    const status = document.getElementById('candidatePositionStatus');
    if (status) {
      status.className = `ei-chip ei-chip-${currentJob.status}`;
      status.textContent = jobStatusLabel[currentJob.status];
    }
    bind(jobBtn, () => {
      let choices = [currentJob];
      const modal = dialog('Chọn vị trí tuyển dụng', `
        <label>Vị trí tuyển dụng
          <select name="job_id">
            ${choices.map(j => `<option value="${j.id}" ${j.id === currentJob.id ? 'selected' : ''}>${esc(j.title)} (${j.application_count} hồ sơ)</option>`).join('')}
          </select>
        </label>
      `, 'Xem ứng viên', form => {
        const picked = value(form, 'job_id');
        if (picked && picked !== currentJob.id) {
          const target = choices.find(j => j.id === picked);
          if (target) {
            currentJob = target;
            const u = new URL(location.href);
            u.searchParams.set('job', currentJob.id);
            history.pushState(null, '', u.toString());
            renderJobSelector();
            void load();
          }
        }
      });
      const select = modal.querySelector('select')!;
      void pagedList(select.parentElement!, 'vị trí', page => companyJobs(activeCompany.id, page), ({ rows }) => {
        choices = rows;
        select.replaceChildren(...rows.map(j => new Option(`${j.title} (${j.application_count} hồ sơ)`, j.id, false, j.id === currentJob.id)));
      }, error => showError(error))();
    });
  }

  async function ensureDefaultStages(jobId: string) {
    let list = await getPipelineStages(jobId);
    if (!list.length) {
      for (const [idx, name] of DEFAULT_STAGES.entries()) {
        await createPipelineStage(jobId, name, idx);
      }
      list = await getPipelineStages(jobId);
    }
    return list;
  }

  function renderKpiMetrics() {
    const cards = document.querySelectorAll('.candidate-metrics > div');
    if (!cards.length) return;
    // Counted on the applications still in play, by column kind (renamed columns keep counting right)
    const total = applications.length;
    const open = applications.filter(a => !isClosed(a));
    const potential = open.filter(a => (a.match_score ?? 0) >= 80).length;
    const stageIds = (kind: string) => new Set(stages.filter(s => s.kind === kind).map(s => s.id));
    const interviewIds = stageIds('interview');
    const interviewing = open.filter(a => (a.stage_id && interviewIds.has(a.stage_id)) || a.status === 'interviewing').length;
    const offered = open.filter(a => a.status === 'offered').length;   // offers waiting for the student's answer

    const values = [
      { num: String(total), label: `${open.filter(a => !isHired(a)).length} đang xét · ${applications.filter(isHired).length} đã tuyển` },
      { num: String(potential), label: `${open.length ? Math.round((potential / open.length) * 100) : 0}% hồ sơ còn hiệu lực` },
      { num: String(interviewing), label: 'ở vòng phỏng vấn' },
      { num: String(offered), label: `${offered} chờ phản hồi` },
    ];

    cards.forEach((card, idx) => {
      const v = values[idx];
      if (!v) return;
      const numEl = card.querySelector('.my-sm > span:first-child');
      if (numEl) numEl.textContent = v.num;
      const subEl = card.querySelector('.my-sm > span:last-child');
      if (subEl) subEl.textContent = v.label;
    });
  }

  const cvSkills = (app: JobApplication) => ((app.cv_snapshot as unknown as Partial<CvContent> | null)?.skills ?? []).map(String).filter(Boolean);

  /** University and skill options from this job's applicants (a choice no longer present falls back to "all"). */
  function fillFilterOptions() {
    const fill = (select: HTMLSelectElement | undefined, all: string, options: [string, string][]) => {
      if (!select) return;
      const keep = select.value;
      select.replaceChildren(new Option(all, ''), ...options.map(([v, t]) => new Option(t, v)));
      select.value = options.some(([v]) => v === keep) ? keep : '';
    };
    const unis = new Map<string, string>();
    applications.forEach(a => { const u = a.student?.student_profile?.university; if (u) unis.set(u.id, u.short_name ? `${u.short_name} — ${u.name}` : u.name); });
    fill(filterSelects[1], 'Tất cả trường', [...unis].sort((a, b) => a[1].localeCompare(b[1], 'vi')));
    const skills = new Map<string, { name: string; n: number }>();
    applications.forEach(a => new Set(cvSkills(a).map(sk => sk.trim())).forEach(sk => {
      const key = sk.toLocaleLowerCase('vi'); const cur = skills.get(key);
      skills.set(key, { name: cur?.name ?? sk, n: (cur?.n ?? 0) + 1 });
    }));
    fill(filterSelects[3], 'Tất cả kỹ năng', [...skills].sort((a, b) => b[1].n - a[1].n || a[1].name.localeCompare(b[1].name, 'vi')).slice(0, 40)
      .map(([key, v]) => [key, `${v.name} (${v.n})`]));
  }

  /** One chip per chosen filter; × resets that filter. */
  function renderActiveFilters() {
    if (!activeFilters) return;
    const chosen = filterSelects.filter(sel => sel.selectedIndex > 0);
    activeFilters.hidden = !chosen.length;
    activeFilters.replaceChildren(...(chosen.length ? [el('span', { className: 'ui-meta' }, 'Đang lọc:'), ...chosen.map(sel => {
      const label = sel.closest('div')?.querySelector('label')?.textContent?.trim() ?? '';
      const chip = el('button', { type: 'button', className: 'ui-chip ui-chip--neutral cand-filter-chip', 'aria-label': `Bỏ lọc ${label}: ${sel.selectedOptions[0].text}` },
        sel.selectedOptions[0].text.replace(/\s\(\d+\)$/, ''), el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'close'));
      chip.addEventListener('click', () => { sel.selectedIndex = 0; render(); });
      return chip;
    })] : []));
  }

  function getFilteredApplications() {
    return applications.filter(app => {
      if (searchTerm) {
        const profile = app.student?.student_profile;
        const skills = ((app.cv_snapshot as unknown as Partial<CvContent> | null)?.skills ?? []).join(' ');
        const haystack = [app.student?.full_name, app.student?.email, profile?.university?.name, profile?.university?.short_name, profile?.major, skills]
          .filter(Boolean).join(' ').toLocaleLowerCase('vi');
        if (!haystack.includes(searchTerm)) return false;
      }
      // 0: AI Match Score
      const matchIdx = filterSelects[0]?.selectedIndex ?? 0;
      const score = app.match_score ?? 0;
      if (matchIdx === 1 && score < 90) return false;
      if (matchIdx === 2 && score < 80) return false;
      if (matchIdx === 3 && (score < 60 || score > 80)) return false;

      // 1: University (by id)
      const uniId = filterSelects[1]?.value;
      if (uniId && app.student?.student_profile?.university?.id !== uniId) return false;

      // 2: Study Year
      const yearIdx = filterSelects[2]?.selectedIndex ?? 0;
      // Study year is derived from the graduation year (final-year students graduate this academic year)
      const gradYear = app.student?.student_profile?.graduation_year ?? null;
      const now = new Date();
      const finalYear = now.getMonth() >= 7 ? now.getFullYear() + 1 : now.getFullYear();
      if (yearIdx === 1 && gradYear !== finalYear + 1) return false;
      if (yearIdx === 2 && gradYear !== finalYear) return false;
      if (yearIdx === 3 && (gradYear === null || gradYear >= finalYear)) return false;

      // 3: Skill (from the CV submitted with the application)
      const skill = filterSelects[3]?.value;
      if (skill && !cvSkills(app).some(sk => sk.toLocaleLowerCase('vi') === skill)) return false;

      // 4: GPA
      const gpaIdx = filterSelects[4]?.selectedIndex ?? 0;
      const gpa = app.student?.student_profile?.gpa ?? 0;
      if (gpaIdx === 1 && gpa < 3.0) return false;
      if (gpaIdx === 2 && gpa < 3.2) return false;
      if (gpaIdx === 3 && gpa < 3.6) return false;

      return true;
    });
  }

  function cardElement(app: JobApplication) {
    if (!cardTemplate) return el('div', {}, app.id);
    const c = cardTemplate.cloneNode(true) as HTMLElement;
    c.dataset.applicationId = app.id;
    c.dataset.demoCard = app.id; // Compatibility for test scripts
    c.tabIndex = 0;
    c.style.cursor = 'pointer';

    const name = app.student?.full_name || app.student?.email || 'Ứng viên';
    const profile = app.student?.student_profile;
    const uniName = profile?.university?.short_name || profile?.university?.name || 'Chưa cập nhật trường';
    const gpa = profile?.gpa != null ? `GPA: ${profile.gpa.toFixed(1)}/4.0` : 'Chưa có GPA';
    const yearText = profile?.study_year ? `Năm ${profile.study_year}` : (profile?.graduation_year ? `Khóa ${profile.graduation_year}` : 'Sinh viên');

    // Avatar & Name
    const avatarImg = c.querySelector('img') as HTMLImageElement | null;
    if (avatarImg) {
      avatarImg.src = publicUrl('avatars', app.student?.avatar_path) || initialsAvatar(name);
      avatarImg.alt = name;
    }
    const nameEl = c.querySelector('.font-headline-md') as HTMLElement | null;
    if (nameEl) nameEl.textContent = name;
    const schoolEl = nameEl?.nextElementSibling as HTMLElement | null;
    if (schoolEl) schoolEl.textContent = uniName;

    // Finished applications keep their column but say so: hired (green), rejected / withdrawn / declined offer (dimmed)
    c.classList.toggle('cand-card--closed', isClosed(app));
    if (app.status === 'hired' || isClosed(app)) {
      schoolEl?.after(el('span', { className: `ui-chip ${app.status === 'hired' ? 'ui-chip--success' : 'ui-chip--neutral'} cand-status-chip` },
        applicationStatusLabel[app.status] ?? app.status));
    }

    // Match score chip
    const matchEl = c.querySelector('.font-label-sm.font-bold, .font-label-sm.font-medium, [class*="Match"]') as HTMLElement | null;
    if (matchEl) {
      matchEl.textContent = app.match_score == null ? 'Chưa có % phù hợp'
        : app.match_source === 'ai' ? `${app.match_score}% phù hợp` : `${app.match_score}% kỹ năng`;
      if (app.match_source === 'ai') matchEl.append(el('span', { className: 'cvr-ai' }, 'AI'));
      matchEl.title = app.match_source === 'ai' ? 'Điểm phù hợp do AI đánh giá CV đã nộp' : app.match_source === 'skills' ? 'Tỉ lệ kỹ năng trùng khớp (chưa có đánh giá AI)' : '';
      matchEl.classList.toggle('cand-nomatch', app.match_score == null);
      matchEl.classList.toggle('cand-match', app.match_score != null);
      matchEl.classList.toggle('is-high', (app.match_score ?? 0) >= 85);
    }

    // Skills (from the CV submitted with the application) instead of the design's sample chips
    const snapshot = app.cv_snapshot as unknown as Partial<CvContent> | null;
    const skillRow = c.querySelector<HTMLElement>('.flex.flex-wrap.gap-1');
    const skillChip = skillRow?.firstElementChild;
    if (skillRow && skillChip) {
      const skills = (snapshot?.skills ?? []).filter(Boolean).slice(0, 4);
      skillRow.replaceChildren(...skills.map(sk => { const chip = skillChip.cloneNode(true) as HTMLElement; chip.textContent = sk; return chip; }));
      skillRow.hidden = !skills.length;
    }

    // CV row: an uploaded PDF or the online CV, never the design's sample file name
    const cvName = [...c.querySelectorAll<HTMLElement>('span.truncate')].find(sp => /\.pdf$|CV/i.test(sp.textContent || ''));
    if (cvName) {
      cvName.textContent = app.cv_file_path ? (app.cv_file_path.split('/').pop() || 'CV đính kèm.pdf') : 'CV trực tuyến';
      const icon = cvName.previousElementSibling;
      if (icon && !app.cv_file_path) icon.textContent = 'description';
    }

    // GPA & Year
    const metaRow = c.querySelector('.flex.items-center.gap-sm.text-label-sm') as HTMLElement | null;
    if (metaRow) {
      const gpaSpan = metaRow.querySelector('span:first-child') as HTMLElement | null;
      if (gpaSpan) gpaSpan.textContent = gpa;
      const yearSpan = metaRow.lastElementChild as HTMLElement | null;
      if (yearSpan) yearSpan.textContent = yearText;
    }

    // Knockout alert
    if (app.knockout_passed === false) {
      const koBadge = el('div', { className: 'ei-chip ei-chip-rejected', style: 'font-size:11px; margin-top:4px;' } as never, 'Knockout: Không đạt');
      const headerBox = c.firstElementChild;
      if (headerBox) headerBox.after(koBadge);
    }

    // Card click -> Open Drawer
    c.addEventListener('click', e => {
      if ((e.target as Element).closest('button, a, input, select')) return;
      void openDrawer(app.id);
    });
    c.addEventListener('keydown', e => {
      if (e.key === 'Enter') void openDrawer(app.id);
    });

    // Action buttons inside card
    c.querySelectorAll<HTMLButtonElement>('button').forEach(b => {
      const text = label(b);
      if (/Xem chi tiết/.test(text)) {
        bind(b, () => void openDrawer(app.id));
      } else if (/Chuyển vòng/.test(text)) {
        b.hidden = isHired(app) || isClosed(app);   // finished applications don't change column (DB rule)
        bind(b, () => promptMoveStage(app));
      } else if (/Chat/.test(text)) {
        bind(b, async () => {
          try {
            const convId = await startConversation(app.student_id, activeCompany.id);
            openConversation(convId);
          } catch (err) {
            showError(err);
          }
        });
      } else if (/Đánh giá|grading/.test(text) || b.id === 'openScorecardBtn') {
        bind(b, () => promptEvaluation(app));
      }
    });

    // Ensure a "Chuyển vòng" button exists on the card if missing
    if (!isHired(app) && !isClosed(app) && ![...c.querySelectorAll('button')].some(b => /Chuyển vòng/.test(label(b)))) {
      const moveBtn = el('button', {
        type: 'button',
        className: 'px-2 py-1 rounded bg-surface-container hover:bg-surface-container-high font-label-sm text-[12px] text-on-surface transition-colors',
      }, 'Chuyển vòng');
      bind(moveBtn, () => promptMoveStage(app));
      c.append(moveBtn);
    }

    // Scorecards (BR-29): the design only has a "Đánh giá" button on one sample card, so add it to every card
    if (![...c.querySelectorAll('button')].some(b => /Đánh giá/.test(label(b)))) {
      const scoreBtn = el('button', {
        type: 'button',
        className: 'px-2 py-1 rounded bg-surface-container hover:bg-surface-container-high font-label-sm text-[12px] text-on-surface transition-colors',
      }, 'Đánh giá');
      bind(scoreBtn, () => promptEvaluation(app));
      c.append(scoreBtn);
    }

    // One compact action row: small tertiary buttons, "Chuyển vòng" is the only outlined one
    const actionButtons = [...c.querySelectorAll<HTMLButtonElement>('button')].filter(b => /Xem chi tiết|Chuyển vòng|Đánh giá|Chat 1-1/.test(label(b)));
    if (actionButtons.length) {
      const row = el('div', { className: 'cand-actions' });
      actionButtons.forEach(b => { b.classList.toggle('cand-secondary', /Chuyển vòng/.test(label(b))); row.append(b); });
      c.append(row);
    }

    return c;
  }

  /** Kanban columns show this many cards until "Xem thêm"; long lists belong in the table view. */
  const KANBAN_LIMIT = 10;
  const expandedStages = new Set<string>();

  function renderBoard() {
    if (!boardEl || !colTemplate) return;
    const filtered = getFilteredApplications();
    renderKpiMetrics();

    boardEl.replaceChildren(...stages.map((stage, stageIdx) => {
      const col = colTemplate.cloneNode(true) as HTMLElement;
      col.dataset.stageId = stage.id;
      const titleEl = col.querySelector('h2');
      if (titleEl) titleEl.textContent = stage.name;

      // Rejected / withdrawn / declined applications leave the board (listed under "Đã loại" in the table view)
      const stageApps = filtered.filter(a => !isClosed(a) && (a.stage_id === stage.id || (!a.stage_id && stageIdx === 0)));
      const countEl = col.firstElementChild?.lastElementChild as HTMLElement | null;
      if (countEl) { countEl.textContent = String(stageApps.length); countEl.title = `${stageApps.length} ứng viên`; }

      // Keep only column header, remove dummy cards
      const children = [...col.children];
      children.slice(1).forEach(child => child.remove());

      if (stageApps.length) {
        const limit = expandedStages.has(stage.id) ? stageApps.length : KANBAN_LIMIT;
        col.append(...stageApps.slice(0, limit).map(cardElement));
        if (stageApps.length > limit) {
          const more = el('button', { type: 'button', className: 'cand-more-btn' }, `Xem thêm ${stageApps.length - limit} ứng viên`);
          more.addEventListener('click', () => { expandedStages.add(stage.id); renderBoard(); });
          col.append(more);
        }
      } else {
        col.append(el('div', {
          className: 'p-md rounded-xl bg-surface-container-lowest/40 border-dashed border border-outline-variant/40 flex flex-col items-center justify-center text-center gap-xs py-lg'
        }, el('span', { className: 'font-label-sm text-label-sm text-on-surface-variant' }, 'Chưa có ứng viên trong vòng này')));
      }

      return col;
    }));
    // Below the board row (the board shares a flex row with the drawer)
    const closed = filtered.filter(isClosed).length;
    closedNote.hidden = !closed;
    closedNoteLink.textContent = `Xem ${closed} hồ sơ đã loại / rút đơn`;
  }

  function promptMoveStage(app: JobApplication) {
    const studentName = app.student?.full_name || 'Ứng viên';
    dialog(`Chuyển vòng — ${studentName}`, `
      <label>Vòng tuyển dụng mục tiêu
        <select name="stage_id">
          ${movableStages().map(s => `<option value="${s.id}" ${s.id === app.stage_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
      </label>
      <label>Ghi chú tiến trình (tùy chọn)
        <textarea name="note" placeholder="Nhập nhận xét hoặc lý do chuyển vòng..."></textarea>
      </label>
    `, 'Chuyển vòng', async form => {
      const targetStageId = value(form, 'stage_id');
      const note = value(form, 'note');
      if (!targetStageId) return;
      try {
        // The note is kept in the status history by the RPC (it used to be lost for most statuses)
        await moveApplicationStage(app.id, targetStageId, note);
        toast('Đã cập nhật vòng tuyển dụng.');
        await load();
      } catch (err) {
        showError(err);
      }
    });
  }

  async function promptEvaluation(app: JobApplication) {
    const studentName = app.student?.full_name || 'Ứng viên';
    let evaluation;
    try {
      evaluation = await myEvaluation(app.id);
    } catch (err) {
      showError(err);
      return;
    }
    dialog(`Đánh giá ứng viên — ${studentName}`, `
      <label>Điểm tổng kết (0–100)
        <input type="number" name="score" min="0" max="100" value="${evaluation?.score ?? ''}" required>
      </label>
      <div class="grid grid-cols-3 gap-sm" style="margin-top:8px">
        ${RUBRIC_CRITERIA.map(([key, name, title]) => `<label class="font-label-sm">${title} (0-10)
          <input type="number" name="${name}" min="0" max="10" step="0.5" value="${rubricScore(evaluation?.criteria, key) ?? ''}" class="w-full bg-surface-container-low p-xs rounded">
        </label>`).join('')}
      </div>
      <label style="margin-top:8px">Nhận xét chi tiết
        <textarea name="comment" required placeholder="Ghi chú đánh giá chuyên môn và văn hóa...">${esc(evaluation?.comment ?? '')}</textarea>
      </label>
    `, 'Lưu đánh giá', async form => {
      const score = Number(value(form, 'score'));
      const criteria = Object.fromEntries(RUBRIC_CRITERIA.flatMap(([key, name]) => {
        const input = value(form, name);
        return input ? [[key, Number(input)]] : [];
      }));
      const comment = value(form, 'comment');
      await saveEvaluation(app.id, score, criteria, comment);
      toast('Đã lưu phiếu đánh giá.');
      await load();
    }, { keepOpen: true });
  }

  async function openSubmittedCv(app: Pick<JobApplication, 'id' | 'cv_snapshot' | 'cv_file_path'>) {
    const candidate = applications.find(item => item.id === app.id);
    const snapshot = app.cv_snapshot as unknown as Partial<CvContent> | null;
    const name = candidate?.student?.full_name || snapshot?.personal?.name || 'Ứng viên';
    const modal = dialog(`CV — ${name}`, '', 'Đóng');
    modal.classList.add('cand-cv-dialog');
    const content = modal.querySelector<HTMLElement>('.app-dialog-content')!;
    if (app.cv_file_path) {
      content.replaceChildren(stateBlock('loading'));
      try {
        const url = await cvSignedUrl(app.cv_file_path);
        if (!modal.open) return;
        if (!url) throw new Error('Chưa thể mở tệp CV đã nộp.');
        content.replaceChildren(el('a', { href: url, target: '_blank', rel: 'noopener', className: 'ui-link' }, 'Mở PDF trong tab mới'),
          el('iframe', { src: url, title: `Bản PDF đã nộp của ${name}` }));
      } catch {
        if (modal.open) content.replaceChildren(stateBlock('error', 'Chưa thể mở tệp CV đã nộp. Hãy đóng và thử lại.'));
        return;
      }
    } else if (snapshot && Object.keys(snapshot).length) {
      const sheet = el('article', { id: 'a4-cv-sheet', 'aria-label': 'CV đã nộp' });
      renderCvSheet(sheet, snapshot);
      content.replaceChildren(sheet);
    } else {
      content.replaceChildren(stateBlock('empty', 'Đơn ứng tuyển này chưa có CV.'));
      return;
    }
  }

  let primaryButtonClass: string | undefined, secondaryButtonClass: string | undefined;
  async function openDrawer(appId: string) {
    if (!drawerEl || !drawerContent || !drawerStatus) return;
    const request = ++drawerRequest;
    selectedAppId = appId;
    drawerContent.classList.add('hidden');
    drawerStatus.hidden = false;
    drawerStatus.textContent = 'Đang tải hồ sơ ứng viên...';
    drawerEl.classList.remove('hidden');
    const opened = applications.find(a => a.id === appId);
    if (opened && !opened.viewed_at) { opened.viewed_at = new Date().toISOString(); render(); }
    updateNav();

    // BR-25: First view calls mark_application_viewed
    try {
      await markApplicationViewed(appId);
    } catch {
      // Ignore if already viewed or not allowed
    }

    try {
      const detail = await getApplicationDetail(appId);
      if (request !== drawerRequest || selectedAppId !== appId) return;
      renderDrawerContent(detail);
      drawerStatus.hidden = true;
      drawerContent.classList.remove('hidden');
    } catch (err) {
      if (request !== drawerRequest || selectedAppId !== appId) return;
      drawerStatus.textContent = 'Không tải được hồ sơ ứng viên. Vui lòng thử lại.';
      showError(err);
    }
  }

  function renderAiReview(box: HTMLElement, appId: string) {
    const target = applications.find(a => a.id === appId);
    const review = target?.ai_review ?? null;
    const rescore = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm cand-ai-review__rescore' },
      el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'auto_awesome'), review ? 'Đánh giá lại' : 'Đánh giá bằng AI');
    // A finished application (hired, rejected, withdrawn, declined) is not scored again
    rescore.hidden = !target || isHired(target) || isClosed(target);
    const bodyBox = el('div', { className: 'cand-ai-review__body', 'aria-live': 'polite' });
    if (review) {
      const student = applications.find(a => a.id === appId)?.student;
      const open = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm cand-ai-review__toggle', 'aria-haspopup': 'dialog' }, 'Xem chi tiết');
      bind(open, () => openReviewModal(review, 'recruiter', `Đánh giá AI — ${student?.full_name || student?.email || 'Ứng viên'}`));
      bodyBox.append(scoreSummary(review, 'recruiter'), open);
    } else {
      bodyBox.append(el('p', { className: 'cand-ai-review__empty' }, 'Chưa có đánh giá AI cho CV đã nộp.'));
    }
    bind(rescore, async () => {
      rescore.disabled = true;
      rescore.lastChild!.textContent = 'Đang đánh giá…';
      try {
        const fresh = await rescoreApplication(appId);
        const target = applications.find(a => a.id === appId);
        if (target) { target.ai_review = fresh; target.match_score = fresh.score; target.match_source = 'ai'; }
        render();
        if (selectedAppId === appId) renderAiReview(box, appId);
        toast('Đã cập nhật đánh giá AI.');
      } catch (err) {
        showError(err);
        rescore.disabled = false;
        rescore.lastChild!.textContent = review ? 'Đánh giá lại' : 'Đánh giá bằng AI';
      }
    });
    box.replaceChildren(
      el('div', { className: 'cand-ai-review__head' }, el('h4', {}, 'Đánh giá AI'), rescore),
      bodyBox);
  }

  function renderDrawerContent(detail: ApplicationDetail) {
    if (!drawerEl) return;
    const app = detail.application;
    const student = app.student as unknown as JobApplication['student'];
    const name = student?.full_name || student?.email || 'Ứng viên';
    const profile = student?.student_profile;
    const uniName = profile?.university?.name || profile?.university?.short_name || 'Chưa cập nhật trường';

    // Header info
    const nameEl = drawerEl.querySelector('h3') as HTMLElement | null;
    if (nameEl) nameEl.textContent = name;
    drawerEl.querySelector('#candidateDrawerAvatar')?.replaceChildren(el('img', {
      className: 'w-16 h-16 rounded-xl object-cover shadow-sm',
      src: publicUrl('avatars', student?.avatar_path) || initialsAvatar(name),
      alt: name,
    }));
    const schoolEl = nameEl?.parentElement?.nextElementSibling as HTMLElement | null;
    if (schoolEl) schoolEl.textContent = `${profile?.major || 'Chuyên ngành'} • ${uniName}`;

    // GPA & Links
    const linksRow = schoolEl?.nextElementSibling as HTMLElement | null;
    if (linksRow) {
      const links = (profile?.links ?? {}) as Record<string, string>;
      linksRow.replaceChildren();
      if (links.github) {
        linksRow.append(el('a', { href: links.github, target: '_blank', rel: 'noopener', className: 'font-label-sm text-primary hover:underline' }, 'GitHub'));
        linksRow.append(document.createTextNode(' • '));
      }
      if (links.linkedin) {
        linksRow.append(el('a', { href: links.linkedin, target: '_blank', rel: 'noopener', className: 'font-label-sm text-primary hover:underline' }, 'LinkedIn'));
        linksRow.append(document.createTextNode(' • '));
      }
      linksRow.append(el('span', { className: 'font-label-sm text-tertiary font-semibold' }, profile?.gpa != null ? `GPA: ${profile.gpa.toFixed(2)}/4.0` : 'Chưa có GPA'));
    }

    const cvBox = drawerEl.querySelector('#candidateDrawerCv');
    const hasCv = Boolean(app.cv_file_path || (app.cv_snapshot && Object.keys(app.cv_snapshot).length));
    cvBox?.classList.toggle('hidden', !hasCv);
    if (hasCv) bind(cvBox?.querySelector('button'), () => void openSubmittedCv(app));

    // AI review of the submitted CV (cv_job_reviews via application_reviews), with "Đánh giá lại"
    let aiBox = drawerEl.querySelector<HTMLElement>('.drawer-ai-review');
    if (!aiBox) {
      aiBox = el('section', { className: 'drawer-ai-review cand-ai-review', 'aria-label': 'Đánh giá AI' });
      (drawerEl.querySelector('#candidateDrawerCv') ?? drawerEl.querySelector('#candidateDrawerRubric'))?.before(aiBox);
    }
    renderAiReview(aiBox, app.id);

    // Rubric / Scorecard section
    const rubricBox = drawerEl.querySelector('#candidateDrawerRubric');
    if (rubricBox) {
      const latestEval = detail.evaluations[0];
      const score = latestEval?.score ?? app.score;
      setText(rubricBox, '[data-rubric-summary]', score == null ? 'Chưa đánh giá' : `Tổng kết: ${(score / 10).toFixed(1)}/10 (${score}đ)`);
      const criteriaRows = RUBRIC_CRITERIA.flatMap(([key, , , title]) => {
        const value = rubricScore(latestEval?.criteria, key);
        return value != null
          ? [el('div', { className: 'flex items-center justify-between text-body-sm font-body-sm' },
              el('span', {}, title), el('strong', {}, `${value.toFixed(1)} / 10`))]
          : [];
      });
      const criteriaBox = rubricBox.querySelector('[data-rubric-criteria]');
      criteriaBox?.replaceChildren(...criteriaRows);
      criteriaBox?.classList.toggle('hidden', !criteriaRows.length);
      const noteBox = rubricBox.querySelector('[data-rubric-note]');
      const comment = latestEval?.comment?.trim();
      noteBox?.replaceChildren(...(comment ? [
        el('p', { className: 'font-label-sm text-on-surface-variant' },
          evaluatorName(latestEval) ? `Ghi chú của ${evaluatorName(latestEval)}` : 'Ghi chú đánh giá'),
        el('p', { className: 'mt-1 p-xs bg-surface-container-lowest rounded-lg font-body-sm' }, comment),
      ] : []));
      noteBox?.classList.toggle('hidden', !comment);
    }

    // Screening Answers section
    let answersContainer = drawerEl.querySelector('.drawer-answers-container') as HTMLElement | null;
    if (!answersContainer) {
      answersContainer = el('div', { className: 'drawer-answers-container flex flex-col gap-xs bg-surface-container-low p-md rounded-xl' });
      rubricBox?.after(answersContainer);
    }
    answersContainer.replaceChildren(
      el('h4', { className: 'font-label-md text-on-surface font-bold mb-1' }, 'Câu hỏi sàng lọc & Trả lời'),
      ...(detail.answers.length ? detail.answers.map(ans => {
        const q = ans.question;
        const passText = ans.passed === true ? 'Đạt' : ans.passed === false ? 'Không đạt' : 'Đã trả lời';
        const passClass = ans.passed === true ? 'ei-chip-active' : ans.passed === false ? 'ei-chip-rejected' : 'ei-chip-draft';
        return el('div', { className: 'p-xs bg-surface-container-lowest rounded-lg mb-1' },
          el('div', { className: 'flex items-center justify-between font-label-sm' },
            el('strong', {}, q?.question || 'Câu hỏi sàng lọc'),
            el('span', { className: `ei-chip ${passClass}` }, passText)
          ),
          el('p', { className: 'font-body-sm text-on-surface mt-1' }, `Trả lời: ${ans.answer}`)
        );
      }) : [el('p', { className: 'ei-muted' }, 'Công việc này không có câu hỏi sàng lọc.')])
    );

    // Status Timeline
    let timelineContainer = drawerEl.querySelector('.drawer-timeline-container') as HTMLElement | null;
    if (!timelineContainer) {
      timelineContainer = el('div', { className: 'drawer-timeline-container flex flex-col gap-xs bg-surface-container-low p-md rounded-xl mt-2' });
      answersContainer.after(timelineContainer);
    }
    timelineContainer.replaceChildren(
      el('h4', { className: 'font-label-md text-on-surface font-bold mb-1' }, 'Tiến trình tuyển dụng'),
      el('ul', { className: 'apps-timeline flex flex-col gap-1 text-[12px]' },
        ...detail.history.map(h => el('li', { className: 'flex items-baseline justify-between py-0.5' },
          el('span', {}, `${applicationStatusLabel[h.to_status] || h.to_status}${h.note ? `: ${h.note}` : ''}`),
          el('span', { className: 'ei-muted' }, relativeTime(h.changed_at))
        ))
      )
    );

    // Footer actions
    const makeOfferBtn = drawerEl.querySelector('#makeOfferBtn') as HTMLButtonElement | null;
    const scheduleInterviewBtn = drawerEl.querySelector<HTMLButtonElement>('#candidateInterviewBtn');
    const rejectBtn = drawerEl.querySelector<HTMLButtonElement>('#candidateRejectBtn');

    // Interview action
    if (scheduleInterviewBtn) {
      const activeInterview = detail.interviews.find(i => i.status === 'scheduled');
      scheduleInterviewBtn.hidden = false;
      if (activeInterview) {
        scheduleInterviewBtn.textContent = 'Cập nhật lịch PV';
        bind(scheduleInterviewBtn, () => {
          dialog(`Cập nhật lịch PV — ${name}`, `
            <p>Trạng thái: <strong>${rsvpStatusLabel[activeInterview.rsvp] || activeInterview.rsvp}</strong></p>
            ${activeInterview.proposed_at ? `<p class="ei-chip-warning">Ứng viên đề xuất đổi sang: <strong>${formatDateTime(activeInterview.proposed_at)}</strong> (${esc(activeInterview.rsvp_note || '')})</p>` : ''}
            <label>Thời gian mới (nếu đổi)
              <input type="datetime-local" name="scheduled_at">
            </label>
            <label>Link phòng họp
              <input type="url" name="meeting_url" value="${esc(activeInterview.meeting_url || '')}">
            </label>
            <label>Hành động
              <select name="action">
                <option value="keep">Giữ nguyên lịch</option>
                <option value="completed">Đánh dấu đã hoàn thành</option>
                <option value="cancelled">Hủy buổi phỏng vấn này</option>
              </select>
            </label>
          `, 'Cập nhật', async form => {
            const newTime = value(form, 'scheduled_at');
            const act = value(form, 'action');
            const newUrl = value(form, 'meeting_url');
            if (act === 'completed' || act === 'cancelled') {
              await updateInterview(activeInterview.id, { status: act });
            } else {
              const linkChanged = newUrl !== (activeInterview.meeting_url ?? '');
              if (!newTime && !linkChanged) return;
              await updateInterview(activeInterview.id, {
                scheduled_at: newTime ? new Date(newTime).toISOString() : undefined,
                meeting_url: linkChanged ? newUrl : undefined,
              });
            }
            toast('Đã cập nhật lịch phỏng vấn.');
            await load();
            if (selectedAppId !== app.id) await openDrawer(app.id);
          }, { keepOpen: true });
        });
      } else {
        scheduleInterviewBtn.textContent = 'Xếp lịch phỏng vấn';
        // Same statuses schedule_interview accepts: after an offer or the end of the application there is no interview
        const schedulable = ['applied', 'cv_viewed', 'shortlisted', 'interviewing'].includes(app.status);
        scheduleInterviewBtn.disabled = !schedulable;
        // After an offer, a hire or the end of the application there is nothing to schedule: hide it, don't grey it out
        scheduleInterviewBtn.hidden = !schedulable;
        const openSchedule = (prefill?: Date) => openInterviewForm(`Lên lịch phỏng vấn — ${name}`, async values => {
          await scheduleInterview(app.id, { scheduled_at: values.scheduled_at, mode: values.mode, meeting_url: values.meeting_url, location: values.location });
          if (values.notes) {
            try {
              const convId = await startConversation(app.student_id, company?.id);
              await sendTextMessage(convId, `Ghi chú phỏng vấn: ${values.notes}`);
            } catch { /* the invite is sent; the note is best effort */ }
          }
          toast('Đã lên lịch và gửi thông báo phỏng vấn.');
          await load();
          await openDrawer(app.id);
        }, prefill);
        bind(scheduleInterviewBtn, () => openSchedule());
        if (pendingSchedule?.app === app.id) {
          const at = pendingSchedule.at;
          pendingSchedule = null;
          if (!schedulable) toast('Hồ sơ đã qua bước phỏng vấn nên không thể lên lịch.');
          else if (at.getTime() <= Date.now()) toast('Khung giờ ứng viên chọn đã qua, hãy chọn giờ khác.');
          else openSchedule(at);
        }
      }
      if (activeInterview && pendingSchedule?.app === app.id) {
        pendingSchedule = null;
        toast('Ứng viên đã có lịch phỏng vấn: dùng "Cập nhật lịch PV" nếu cần đổi giờ.');
      }
    }

    // Rejection action; a rejected application can be restored ("Khôi phục hồ sơ"), a withdrawal or a declined offer cannot
    if (rejectBtn) {
      rejectBtn.hidden = ['hired', 'withdrawn', 'offer_declined'].includes(app.status);
      if (app.status === 'rejected') {
        rejectBtn.textContent = 'Khôi phục hồ sơ';
        rejectBtn.title = 'Đưa hồ sơ về vòng sàng lọc nếu đã từ chối nhầm';
        bind(rejectBtn, () => dialog(`Khôi phục hồ sơ — ${name}`, `
            <p>Hồ sơ của <strong>${esc(name)}</strong> quay lại danh sách đang xét (trạng thái "Qua vòng hồ sơ"). Lý do từ chối cũ được xoá và sinh viên nhận thông báo.</p>`,
          'Khôi phục', async () => {
            await updateApplicationStatus(app.id, 'shortlisted', 'Khôi phục hồ sơ');
            toast('Đã khôi phục hồ sơ.');
            await load();
            await openDrawer(app.id);
          }, { keepOpen: true }));
      } else if (!rejectBtn.hidden) {
        rejectBtn.textContent = 'Từ chối hồ sơ';
        rejectBtn.title = '';
        bind(rejectBtn, () => {
          const modal = dialog(`Từ chối hồ sơ — ${name}`, `
            <p>Hồ sơ của <strong>${esc(name)}</strong> sẽ chuyển sang trạng thái Từ chối. Lịch phỏng vấn đang chờ và offer chưa phản hồi được hủy.</p>
            <label>Lý do mẫu<select name="template">${REJECT_TEMPLATES.map(t => `<option>${esc(t)}</option>`).join('')}</select></label>
            <label>Lý do từ chối (bắt buộc, sẽ hiển thị cho sinh viên)
              <textarea name="reason" required rows="3">${esc(REJECT_TEMPLATES[0])}</textarea>
            </label>
          `, 'Xác nhận từ chối', async form => {
            const reason = value(form, 'reason').trim();
            if (!reason) throw new Error('Vui lòng nhập lý do từ chối.');
            await updateApplicationStatus(app.id, 'rejected', reason);
            toast('Đã từ chối hồ sơ.');
            await load();
            await openDrawer(app.id);
          }, { keepOpen: true });
          modal.querySelector('[type=submit]')?.classList.add('app-danger');
          const template = modal.querySelector<HTMLSelectElement>('select[name=template]')!;
          template.addEventListener('change', () => { modal.querySelector<HTMLTextAreaElement>('textarea[name=reason]')!.value = template.value; });
        });
      }
    }

    // Offer action
    if (makeOfferBtn) {
      const activeOffer = detail.offers.find(o => o.status === 'sent');
      if (activeOffer) {
        makeOfferBtn.innerHTML = '<span class="material-symbols-outlined text-[18px]" aria-hidden="true">cancel</span><span>Rút lại offer đã gửi</span>';
        bind(makeOfferBtn, () => {
          dialog(`Rút lại thư mời — ${name}`, `
            <p>Rút lại thư mời làm việc gửi tới <strong>${esc(name)}</strong>?</p>
            <label>Lý do rút lại offer (bắt buộc)
              <textarea name="reason" required placeholder="Lý do thay đổi kế hoạch tuyển dụng..."></textarea>
            </label>
          `, 'Rút offer', async form => {
            const reason = value(form, 'reason');
            if (!reason.trim()) { toast('Vui lòng nhập lý do.'); return; }
            try {
              await withdrawOffer(activeOffer.id, reason.trim());
              toast('Đã rút lại thư mời.');
              await load();
              await openDrawer(app.id);
            } catch (err) { showError(err); }
          });
        });
      } else if (app.status === 'hired') {
        makeOfferBtn.innerHTML = '<span class="material-symbols-outlined text-[18px]" aria-hidden="true">star</span><span>Đánh giá thực tập sinh</span>';
        bind(makeOfferBtn, () => {
          dialog(`Đánh giá thực tập sinh — ${name}`, `
            <label>Số sao đánh giá (1–5)
              <select name="rating">
                <option value="5" selected>5 sao (Xuất sắc)</option>
                <option value="4">4 sao (Tốt)</option>
                <option value="3">3 sao (Khá)</option>
                <option value="2">2 sao (Trung bình)</option>
                <option value="1">1 sao (Chưa đạt)</option>
              </select>
            </label>
            <label>Nhận xét quá trình thực tập
              <textarea name="comment" required placeholder="Nhận xét thái độ, chuyên môn, đóng góp..."></textarea>
            </label>
          `, 'Lưu đánh giá thực tập', async form => {
            const rating = Number(value(form, 'rating'));
            const comment = value(form, 'comment');
            try {
              await rateIntern(app.id, rating, comment);
              toast('Đã lưu đánh giá thực tập sinh.');
            } catch (err) { showError(err); }
          });
        });
      } else if (['rejected', 'withdrawn', 'offer_declined'].includes(app.status)) {
        makeOfferBtn.hidden = true;
      } else {
        makeOfferBtn.hidden = false;
        makeOfferBtn.innerHTML = '<span class="material-symbols-outlined text-[18px]" aria-hidden="true">verified</span><span>Phê duyệt & Gửi Offer chính thức</span>';
        bind(makeOfferBtn, () => {
          const startDate = new Date(Date.now() + 86400000 * 7).toISOString().slice(0, 10);
          const expireDate = new Date(Date.now() + 86400000 * 5).toISOString().slice(0, 10);
          // Stipend starts from the job's advertised range (like an ATS offer default) and warns outside it
          const { stipend_min: min, stipend_max: max } = currentJob;
          const range = [min, max].filter((v): v is number => v != null).map(v => formatVnd(v)).join(' – ');
          const rangeText = range ? `Tin đăng: ${range}/tháng` : 'Tin đăng: phụ cấp thoả thuận';
          const seats = headcount();
          const overCapacity = seats.hired + seats.pendingOffers >= seats.openings
            ? `<p class="ei-banner ei-banner-warning">Tin chỉ cần ${seats.openings} sinh viên: đã tuyển ${seats.hired}${seats.pendingOffers ? `, ${seats.pendingOffers} offer đang chờ phản hồi` : ''}. Gửi thêm offer sẽ vượt chỉ tiêu.</p>` : '';
          const offerModal = dialog(`Gửi thư mời nhận việc — ${name}`, `${overCapacity}
            ${field('start_date', 'Ngày bắt đầu thực tập', startDate, 'date')}
            ${field('expires_at', 'Hạn phản hồi thư mời', expireDate, 'date')}
            <label>Mức phụ cấp hàng tháng (VNĐ)
              <input name="stipend" type="number" min="0" step="100000" required value="${max ?? min ?? ''}">
              <small class="cand-offer-hint" data-stipend-hint>${esc(rangeText)}</small>
            </label>
            <label>Điều khoản & Cam kết
              <textarea name="terms" placeholder="Thời gian thực tập 3 tháng, hỗ trợ thiết bị làm việc...">Thời gian thực tập 3 tháng, làm việc toàn thời gian.</textarea>
            </label>
            <label>Đính kèm file Offer Letter (PDF tùy chọn)
              <input type="file" name="letter" accept=".pdf,.doc,.docx">
            </label>
          `, 'Gửi thư mời chính thức', async form => {
            const sDate = value(form, 'start_date');
            const expDate = value(form, 'expires_at');
            const stipend = Number(value(form, 'stipend')) || 0;
            const terms = value(form, 'terms');
            const fileInput = form.elements.namedItem('letter') as HTMLInputElement | null;
            let letterPath: string | undefined;

            try {
              if (fileInput?.files?.[0]) {
                letterPath = await uploadOfferLetter(app.id, fileInput.files[0]);
              }
              // If status is still 'applied' or 'cv_viewed', advance to shortlisted first
              if (['applied', 'cv_viewed'].includes(app.status)) {
                await updateApplicationStatus(app.id, 'shortlisted', 'Phê duyệt gửi offer').catch(() => {});
              }
              await sendOffer(app.id, {
                start_date: sDate,
                expires_at: new Date(expDate).toISOString(),
                stipend_amount: stipend,
                terms,
                letter_path: letterPath,
              });
              toast('Đã gửi thư mời nhận việc.');
              await load();
              await openDrawer(app.id);
            } catch (err) { showError(err); }
          });
          const stipendInput = offerModal.querySelector<HTMLInputElement>('input[name=stipend]')!;
          const hint = offerModal.querySelector<HTMLElement>('[data-stipend-hint]')!;
          stipendInput.addEventListener('input', () => {
            const v = Number(stipendInput.value);
            const outside = stipendInput.value !== '' && ((min != null && v < min) || (max != null && v > max));
            hint.textContent = outside ? `Mức này nằm ngoài khoảng đã đăng (${range}/tháng). Kiểm tra lại trước khi gửi.` : rangeText;
            hint.classList.toggle('is-warning', outside);
          });
        });
      }
    }

    // The filled button is the next step for this application (an ATS "advance" action): before any interview it is
    // "Xếp lịch phỏng vấn"; from the interview on it is the offer button (send / withdraw offer, rate the intern).
    if (makeOfferBtn && scheduleInterviewBtn && rejectBtn) {
      primaryButtonClass ??= makeOfferBtn.className;
      secondaryButtonClass ??= `${scheduleInterviewBtn.className} flex items-center justify-center gap-xs`;
      const interviewFirst = ['applied', 'cv_viewed', 'shortlisted'].includes(app.status) && !scheduleInterviewBtn.disabled
        && !detail.interviews.some(i => i.status === 'scheduled');
      const [main, side] = interviewFirst ? [scheduleInterviewBtn, makeOfferBtn] : [makeOfferBtn, scheduleInterviewBtn];
      main.className = `${primaryButtonClass} cand-action--main`;
      side.className = secondaryButtonClass;
      // In the small row the offer button keeps a short label
      const offerLabel = makeOfferBtn.querySelector('span:last-child');
      if (interviewFirst && offerLabel) offerLabel.textContent = 'Gửi offer';
      rejectBtn.parentElement?.parentElement?.prepend(main);
      rejectBtn.before(side);
    }
  }

  bind(document.querySelector('[data-candidate-action="export"]'), () => exportCandidates(getFilteredApplications()));
  bind(document.querySelector('[data-candidate-action="message"]'), () => promptBulkMessage(getFilteredApplications().filter(a => !isClosed(a))));
  bind(document.querySelector('[data-candidate-action="pipeline"]'), () => {
    // Default columns (kind set) drive the status sync: they can be renamed, not removed. Columns the company added can
    // be removed while empty (the database enforces both). New rounds go before "Offer".
    const inUse = (id: string) => applications.some(a => a.stage_id === id);
    dialog('Cấu hình quy trình tuyển chọn (Pipeline)', `
      <p class="ei-muted">Tùy chỉnh các vòng tuyển chọn cho vị trí <strong>${esc(currentJob.title)}</strong>. Vòng mặc định chỉ đổi được tên; vòng bạn thêm có thể xoá khi chưa có ứng viên.</p>
      ${stages.map((st, i) => `${field(`stage_${st.id}`, `Vòng ${i + 1}${st.kind ? ' (mặc định)' : ''}`, st.name)}${!st.kind ? (inUse(st.id)
        ? '<p class="ei-muted">Vòng này đang có ứng viên nên chưa xoá được.</p>'
        : `<label class="cand-stage-delete"><input type="checkbox" name="delete_${st.id}"> Xoá vòng “${esc(st.name)}”</label>`) : ''}`).join('')}
      <div style="margin-top:12px">
        <label>Thêm vòng mới (đặt trước bước Offer)
          <input type="text" name="new_stage" maxlength="60" placeholder="VD: Bài test kỹ thuật, Phỏng vấn vòng 2">
        </label>
      </div>
    `, 'Lưu quy trình', async form => {
      for (const st of stages) {
        if (!st.kind && (form.elements.namedItem(`delete_${st.id}`) as HTMLInputElement | null)?.checked) {
          await deletePipelineStage(st.id);
          continue;
        }
        const updatedName = value(form, `stage_${st.id}`);
        if (updatedName && updatedName !== st.name) await updatePipelineStage(st.id, updatedName);
      }
      const newStageName = value(form, 'new_stage');
      if (newStageName) await addPipelineStage(currentJob.id, newStageName, await getPipelineStages(currentJob.id));
      toast('Đã cập nhật quy trình tuyển dụng.');
      await load();
    }, { keepOpen: true });
  });

  // Wire Drawer close button
  const closeDrawerBtn = document.getElementById('closeDrawerBtn');
  if (closeDrawerBtn) {
    bind(closeDrawerBtn, () => {
      drawerEl?.classList.add('hidden');
      selectedAppId = null;
    });
  }

  // Filter change listeners
  filterSelects.forEach(s => s.addEventListener('change', render));
  if (resetFiltersBtn) {
    resetFiltersBtn.addEventListener('click', () => {
      filterSelects.forEach(s => { s.selectedIndex = 0; });
      render();
    });
  }

  // Load data for active job
  // Applications without an AI review yet (the DB trigger is inactive without Vault, or the applicant closed the tab
  // right after applying): ask for a few, one at a time, in the background. Each application is tried once per page.
  const reviewAttempted = new Set<string>();
  let backfilling = false;
  async function backfillReviews() {
    if (backfilling) return;
    backfilling = true;
    try {
      const missing = applications.filter(a => !a.ai_review && !isClosed(a) && !reviewAttempted.has(a.id)).slice(0, 5);
      for (const app of missing) {
        reviewAttempted.add(app.id);
        let review;
        try { review = await requestApplicationReview(app.id); }
        catch (err) {
          const code = err instanceof AppError ? err.code : '';
          if (code === 'rate_limited' || code === 'busy' || code === 'unavailable') break;   // try again on a later visit
          continue;                                                                        // e.g. CV too empty
        }
        const target = applications.find(a => a.id === app.id);
        if (!review || !target) continue;
        target.ai_review = review; target.match_score = review.score; target.match_source = 'ai';
        render();
        const box = drawerEl?.querySelector<HTMLElement>('.drawer-ai-review');
        if (box && selectedAppId === app.id) renderAiReview(box, app.id);
      }
    } finally {
      backfilling = false;
    }
  }

  async function load() {
    empty.hidden = true;
    document.body.removeAttribute('data-candidates-empty');
    if (boardEl) boardEl.replaceChildren(stateBlock('loading'));
    if (document.body.dataset.candView === 'table') tableHost.replaceChildren(stateBlock('loading'));
    try {
      [stages, applications] = await Promise.all([
        ensureDefaultStages(currentJob.id),
        getJobApplications(currentJob.id),
      ]);
      fillFilterOptions();
      render();
      if (updatedLine) updatedLine.textContent = `Cập nhật lúc ${new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`;
      // If URL had application param or drawer was previously open
      if (selectedAppId) void openDrawer(selectedAppId);
      void backfillReviews();
    } catch (err) {
      if (boardEl) boardEl.replaceChildren(stateBlock('error', undefined, () => void load()));
      if (currentView() === 'table') tableHost.replaceChildren(stateBlock('error', undefined, () => void load()));
      showError(err);
    }
  }

  renderJobSelector();
  await load();
  const applicationId = params.get('application') ?? params.get('cv');
  if (applicationId) {
    if (applications.some(item => item.id === applicationId)) await openDrawer(applicationId);
    else toast('Không tìm thấy đơn ứng tuyển cho vị trí này.');
  }
}
