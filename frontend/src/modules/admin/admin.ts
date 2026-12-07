import { renderPager as renderNumberedPager } from '../../core/ui/pager';
import { allPages } from '../../core/pagination';
// Admin console (Phase 5 core): overview, company verification, job moderation, accounts,
// reports and the audit log, all on live data through the admin RPCs.
import { currentProfile, currentRole, initSession, signOut } from '../../core/session';
import { dialog, toast } from '../../core/ui/feedback';
import { changePassword } from '../../core/ui/changePassword';
import { esc } from '../../core/ui/actions';
import { el } from '../../core/render';
import { downloadExcelReport, excelDate, excelFormats, excelReportDate } from '../../core/ui/excelReport';
import { renderAnalytics, renderSettings } from './analytics';
import { showError } from '../../core/errors';
import { formatDate, formatDateTime, formatStipend, formatVnd, jobStatusLabel, relativeTime, verifyStatusLabel, workTypeLabel } from '../../core/format';
import { companyHref, jobHref } from '../../core/navigation';
import * as api from './api';
import { auditTable, formatAuditAction, reportReason, reportTarget, roleNames } from './labels';
import { overviewSkeleton, renderOverview } from './overview';
import { renderPostingPackages } from './postingPackages';
import { createTransferFilters, renderPostingTransfers, transferStatuses } from './postingTransfers';
import '../../styles/platform.css';

type Tab = 'overview' | 'companies' | 'jobs' | 'users' | 'reports' | 'audit' | 'analytics' | 'posting-packages' | 'posting-orders' | 'posting-transfers' | 'settings';
const titles: Record<Tab, string> = {
  overview: 'Tổng quan hệ thống', companies: 'Thẩm định doanh nghiệp', jobs: 'Duyệt tin tuyển dụng',
  users: 'Quản lý tài khoản', reports: 'Báo cáo vi phạm', audit: 'Nhật ký thao tác',
  analytics: 'Phân tích nền tảng', 'posting-packages': 'Gói đăng tin', 'posting-orders': 'Đơn gói đăng tin',
  'posting-transfers': 'Đối soát thanh toán', settings: 'Cài đặt nền tảng',
};
/** Tabs that render their own panel (no search / filters / pager). */
const panelTabs: Tab[] = ['overview', 'analytics', 'posting-packages', 'settings'];
const descriptions: Record<Tab, string> = {
  overview: 'Những việc cần xử lý trên nền tảng.',
  companies: 'Kiểm tra mã số thuế và giấy phép kinh doanh trước khi cấp tích xanh.',
  jobs: 'Kiểm tra nội dung trước khi cho phép tin xuất hiện.',
  users: 'Kích hoạt cán bộ nhà trường, tạm khóa tài khoản vi phạm.',
  reports: 'Xem phản ánh, ghi nhận kết quả xác minh và xử lý.',
  audit: 'Mọi quyết định quản trị kèm người thực hiện và lý do.',
  analytics: 'Chỉ số tăng trưởng, tuyển dụng và kiểm duyệt theo ngày và theo tháng.',
  'posting-packages': 'Quản lý giá, hạn mức tin hoạt động và thời hạn của từng gói.',
  'posting-orders': 'Xem doanh nghiệp đã chọn gói nào, trạng thái thanh toán và thời hạn sử dụng.',
  'posting-transfers': 'Tra giao dịch SePay theo mã đơn, số tiền hoặc tham chiếu ngân hàng. Ngày lọc tính theo giờ Việt Nam.',
  settings: 'Tham số vận hành dùng chung, như thời hạn tin và cột Kanban mặc định.',
};
const postingOrderLabels = {
  active: 'Đang hiệu lực', pending: 'Chờ thanh toán', ended: 'Gói đã hết hiệu lực', expired: 'Đơn đã hết hạn', cancelled: 'Đã hủy',
} satisfies Record<api.PostingOrder['status'], string>;
const statusFilters: Partial<Record<Tab, [string, string][]>> = {
  companies: [['pending', 'Chờ thẩm định'], ['verified', 'Đã xác thực'], ['rejected', 'Bị từ chối'], ['revoked', 'Đã thu hồi'], ['unverified', 'Chưa gửi hồ sơ']],
  jobs: [['pending_approval', 'Chờ duyệt'], ['active', 'Đang tuyển'], ['rejected', 'Bị từ chối'], ['paused', 'Tạm dừng'], ['closed', 'Đã đóng'], ['expired', 'Hết hạn']],
  users: [['pending_verification', 'Chờ kích hoạt'], ['active', 'Hoạt động'], ['suspended', 'Tạm khóa']],
  reports: [['open', 'Chờ xử lý'], ['in_review', 'Đang xem xét'], ['resolved', 'Đã xử lý'], ['dismissed', 'Không vi phạm']],
  audit: [['job', 'Tin tuyển dụng'], ['company', 'Doanh nghiệp'], ['user', 'Tài khoản'], ['report', 'Báo cáo'], ['payment', 'Thanh toán']],
  'posting-orders': Object.entries(postingOrderLabels),
  'posting-transfers': Object.entries(transferStatuses),
};
const defaultFilter: Partial<Record<Tab, string>> = { companies: 'pending', jobs: 'pending_approval', users: '', reports: 'open', 'posting-transfers': 'open' };
const accountStatus: Record<string, string> = { active: 'Hoạt động', pending_verification: 'Chờ kích hoạt', suspended: 'Tạm khóa', deactivated: 'Ngừng hoạt động' };
const reportStatus: Record<string, string> = { open: 'Chờ xử lý', in_review: 'Đang xem xét', resolved: 'Đã xử lý', dismissed: 'Không vi phạm' };

const tabs = Object.keys(titles) as Tab[];

const panel = document.getElementById('admin-panel')!;
const search = document.getElementById('admin-search') as HTMLInputElement;
const defaultSearchPlaceholder = search.placeholder;
const defaultSearchLabel = search.getAttribute('aria-label') ?? 'Tìm kiếm';
const roleSelect = document.getElementById('admin-role') as HTMLSelectElement | null;
const transferFilters = createTransferFilters();
document.getElementById('admin-toolbar')!.append(transferFilters.node);
const filters = document.getElementById('admin-filters')!;
const count = document.getElementById('admin-count')!;
const pager = document.getElementById('admin-pager')!;
const pagerTop = document.getElementById('admin-pager-top')!;
const board = document.getElementById('admin-board')!;
const PAGE_SIZE = 15;
let tab: Tab = 'overview';
let status = '';
let pageNo = 1;
let rows: Record<string, unknown>[] = [];
let targetNames = new Map<string, string>();
let targetCounts = new Map<string, number>();
let searchTimer = 0;
let loadToken = 0;
let exportingPostingOrders = false;

const chip = (status: string, text: string) => `<span class="ei-chip ei-chip-${esc(status)}">${esc(text)}</span>`;
const table = (headings: string[], body: string) =>
  `<div class="admin-table-wrap"><table class="admin-table"><thead><tr>${headings.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
const button = (id: string, action: string, text: string) => `<button type="button" data-id="${esc(id)}" data-action="${action}">${text}</button>`;
const empty = (text = 'Không có mục nào cần xử lý.') => `<p class="admin-empty" role="status"><span class="material-symbols-outlined" aria-hidden="true">inbox</span>${esc(text)}</p>`;

/** Status filter pills ("Tất cả" + the tab's statuses); the pressed one is the active filter. */
function renderFilters() {
  const options: [string, string][] = [['', 'Tất cả'], ...(statusFilters[tab] ?? [])];
  filters.hidden = !statusFilters[tab];
  filters.innerHTML = options.map(([value, text]) =>
    `<button type="button" class="ui-pill" data-status="${value}" aria-pressed="${value === status}">${esc(text)}</button>`).join('');
}

/** Pager under the table: "Hiển thị 16–30 trên 42" and prev / numbered / next buttons (1 … 4 5 6 … 14). */
function renderPager(total: number) {
  pager.classList.remove('admin-pager');
  const pages = Math.ceil(total / PAGE_SIZE);
  pager.hidden = pagerTop.hidden = pages <= 1;
  if (pages <= 1) { pager.innerHTML = pagerTop.innerHTML = ''; return; }
  // Compact copy above the table, so paging is visible without scrolling to the bottom.
  pagerTop.innerHTML = `<button type="button" data-page="${pageNo - 1}" aria-label="Trang trước (đầu bảng)"${pageNo === 1 ? ' disabled' : ''}><span class="material-symbols-outlined" aria-hidden="true">chevron_left</span></button>
    <span>Trang <strong>${pageNo}</strong>/${pages}</span>
    <button type="button" data-page="${pageNo + 1}" aria-label="Trang sau (đầu bảng)"${pageNo === pages ? ' disabled' : ''}><span class="material-symbols-outlined" aria-hidden="true">chevron_right</span></button>`;
  renderNumberedPager(pager, pageNo, total, '', changePage, PAGE_SIZE);
}

/** The KPI strip only shows on the overview, which rebuilds it on every visit (overview.ts); list-tab actions need no refresh here. */
async function renderStats() {
  if (tab === 'overview') await load();
}

async function chooseTab() {
  clearTimeout(searchTimer);
  const [fragment, query] = location.hash.slice(1).split('?', 2);
  const hash = fragment as Tab;
  tab = tabs.includes(hash) ? hash : 'overview';
  const isPostingOrders = tab === 'posting-orders';
  const isPostingTransfers = tab === 'posting-transfers';
  const billingSearch = isPostingOrders ? 'Tìm doanh nghiệp, tên gói hoặc mã đơn'
    : isPostingTransfers ? 'Mã đơn, tham chiếu, số tiền hoặc doanh nghiệp' : '';
  search.value = isPostingOrders || isPostingTransfers ? new URLSearchParams(query).get('term')?.slice(0, 200) ?? '' : '';
  search.placeholder = billingSearch || defaultSearchPlaceholder;
  search.setAttribute('aria-label', billingSearch || defaultSearchLabel);
  status = search.value && isPostingTransfers ? '' : defaultFilter[tab] ?? '';
  transferFilters.reset();
  transferFilters.node.hidden = !isPostingTransfers;
  pageNo = 1;
  targetNames.clear();
  const isUsers = tab === 'users';
  if (roleSelect) {
    roleSelect.hidden = !isUsers;
    if (!isUsers) roleSelect.value = '';
  }
  renderFilters();
  document.getElementById('admin-title')!.textContent = titles[tab];
  document.getElementById('admin-description')!.textContent = descriptions[tab];
  document.querySelectorAll<HTMLElement>('[data-tab]').forEach(link => link.dataset.tab === tab ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current'));
  document.getElementById('admin-toolbar')!.hidden = panelTabs.includes(tab);
  document.getElementById('admin-stats')!.hidden = tab !== 'overview';
  document.getElementById('admin-refresh')!.hidden = false;
  if (matchMedia('(max-width: 767px)').matches) {
    const active = document.querySelector<HTMLElement>('.admin-sidebar nav [aria-current=page]')!;
    const nav = active.parentElement!;
    nav.scrollLeft += active.getBoundingClientRect().left - nav.getBoundingClientRect().left
      - (nav.clientWidth - active.offsetWidth) / 2;
  }
  board.classList.toggle('is-list', !panelTabs.includes(tab));
  await load();
}

async function load() {
  const token = ++loadToken;
  panel.innerHTML = tab === 'overview' ? overviewSkeleton() : '<div class="app-state app-state-loading" role="status"><p>Đang tải dữ liệu...</p></div>';
  pager.hidden = pagerTop.hidden = true;
  try {
    if (tab === 'overview') {
      await renderOverview(document.getElementById('admin-stats')!, panel, () => token === loadToken);
      if (token !== loadToken) return;
      const time = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
      document.getElementById('admin-description')!.textContent = `${descriptions.overview} Cập nhật lúc ${time}.`;
      return;
    }
    if (tab === 'analytics') { await renderAnalytics(panel, () => token === loadToken); return; }
    if (tab === 'posting-packages') {
      await renderPostingPackages(panel, () => token === loadToken, () => { void load(); });
      return;
    }
    if (tab === 'settings') { await renderSettings(panel, () => token === loadToken); return; }
    const options = { page: pageNo, size: PAGE_SIZE, term: search.value.trim() };
    if (tab === 'posting-orders') {
      const result = await api.listPostingOrders(status, options);
      if (token !== loadToken) return;
      pageNo = result.page;
      renderPostingOrders(result);
      renderPager(result.total);
      return;
    }
    if (tab === 'posting-transfers') {
      const query = { status, term: options.term, ...transferFilters.values() };
      const result = await api.listPostingTransfers(query, options);
      if (token !== loadToken) return;
      pageNo = result.page;
      count.textContent = `${result.total.toLocaleString('vi-VN')} bản ghi`;
      renderPostingTransfers(panel, result.rows, query, () => { if (tab === 'posting-transfers') void load(); });
      renderPager(result.total);
      return;
    }
    const result = tab === 'companies' ? await api.listCompanies(status as never, options)
      : tab === 'jobs' ? await api.listJobs(status as never, options)
      : tab === 'users' ? await api.listUsers({ status, role: roleSelect?.value }, options)
      : tab === 'reports' ? await api.listReports(status as never, options)
      : await api.listAudit(options, status);
    if (token !== loadToken) return;
    if (tab === 'reports' || tab === 'audit') {
      const targets = result.rows as (Report | Audit)[];
      const [names, counts] = await Promise.all([api.resolveTargetNames(targets),
        tab === 'reports' ? api.reportTargetCounts((targets as Report[]).map(r => r.target_id), status as never) : new Map<string, number>()]);
      if (token !== loadToken) return;
      targetNames = names;
      targetCounts = counts;
    }
    rows = result.rows;
    pageNo = result.page;
    render(result.total);
  } catch (error) {
    if (token !== loadToken) return;
    panel.innerHTML = '';
    panel.append(Object.assign(document.createElement('div'), { className: 'app-state app-state-error' }));
    showError(error, panel.firstElementChild as HTMLElement);
  }
}

type Company = Awaited<ReturnType<typeof api.listCompanies>>['rows'][number];
type Job = Awaited<ReturnType<typeof api.listJobs>>['rows'][number];
type User = Awaited<ReturnType<typeof api.listUsers>>['rows'][number];
type Report = Awaited<ReturnType<typeof api.listReports>>['rows'][number];
type Audit = Awaited<ReturnType<typeof api.listAudit>>['rows'][number];

function render(total: number) {
  if (tab === 'companies') {
    const list = rows as Company[];
    count.textContent = `${total} doanh nghiệp`;
    panel.innerHTML = list.length ? table(['Doanh nghiệp', 'Trạng thái', 'Thao tác'], list.map(c => {
      const docs = (c.documents ?? []).length;
      const actions = [button(c.id, 'company-docs', `Giấy tờ (${docs})`)];
      if (c.verification_status === 'pending') actions.push(button(c.id, 'company-verify', 'Xác thực'), button(c.id, 'company-reject', 'Từ chối'));
      if (c.verification_status === 'verified') actions.push(button(c.id, 'company-revoke', 'Thu hồi'));
      return `<tr><td><strong>${esc(c.name)}</strong><small>MST: ${esc(c.tax_code ?? '—')} · ${esc(c.city ?? '')} · gửi lúc ${esc(formatDateTime(c.created_at))}</small>${c.verification_note ? `<small>Ghi chú: ${esc(c.verification_note)}</small>` : ''}</td>
        <td>${chip(c.verification_status, verifyStatusLabel[c.verification_status] ?? c.verification_status)}</td><td><div class="admin-actions">${actions.join('')}</div></td></tr>`;
    }).join('')) : empty();
  } else if (tab === 'jobs') {
    const list = rows as Job[];
    count.textContent = `${total} tin`;
    panel.innerHTML = list.length ? table(['Tin tuyển dụng', 'Trạng thái', 'Thao tác'], list.map(j => {
      const actions = [button(j.id, 'job-view', 'Chi tiết')];
      if (j.status === 'pending_approval') actions.push(button(j.id, 'job-approve', 'Duyệt'), button(j.id, 'job-reject', 'Từ chối'));
      if (['active', 'paused'].includes(j.status)) actions.push(button(j.id, 'job-takedown', 'Gỡ tin'));
      const isOverdue = j.status === 'pending_approval' && j.submitted_at && (Date.now() - new Date(j.submitted_at).getTime() > 60 * 60 * 1000);
      const overdueChip = isOverdue ? ` <span class="ei-chip ei-chip-pending admin-overdue">Quá hạn 60 phút</span>` : '';
      const submittedRel = j.submitted_at ? ` · gửi ${esc(relativeTime(j.submitted_at))}` : '';
      return `<tr><td><strong>${esc(j.title)}</strong>${overdueChip}<small>${esc(j.company?.name ?? '')} · ${esc(j.city ?? '')} · ${esc(formatStipend(j.stipend_min, j.stipend_max))}${submittedRel}</small>${j.rejection_reason ? `<small>Lý do: ${esc(j.rejection_reason)}</small>` : ''}</td>
        <td>${chip(j.status, jobStatusLabel[j.status] ?? j.status)}</td><td><div class="admin-actions">${actions.join('')}</div></td></tr>`;
    }).join('')) : empty();
  } else if (tab === 'users') {
    const me = currentProfile()?.id;
    const list = rows as User[];
    count.textContent = `${total} tài khoản`;
    panel.innerHTML = list.length ? table(['Tài khoản', 'Trạng thái', 'Thao tác'], list.map(u => {
      const officer = (Array.isArray(u.officer) ? u.officer[0] : u.officer) as { university?: { name: string } | null } | null;
      const actions: string[] = [];
      if (u.role !== 'admin' && u.id !== me) {
        if (u.status !== 'active') actions.push(button(u.id, 'user-activate', u.status === 'pending_verification' ? 'Kích hoạt' : 'Mở khóa'));
        if (u.status === 'active') actions.push(button(u.id, 'user-suspend', 'Tạm khóa'));
      }
      const regDate = u.created_at ? ` · đăng ký ${esc(formatDate(u.created_at))}` : '';
      return `<tr><td><strong>${esc(u.full_name || '(chưa đặt tên)')}</strong><small>${esc(roleNames[u.role] ?? u.role)} · ${esc(u.email ?? '')}${officer?.university ? ` · ${esc(officer.university.name)}` : ''}${regDate}</small>${u.status_reason ? `<small>Lý do: ${esc(u.status_reason)}</small>` : ''}</td>
        <td>${chip(u.status === 'pending_verification' ? 'pending' : u.status, accountStatus[u.status] ?? u.status)}</td><td><div class="admin-actions">${actions.join('') || '—'}</div></td></tr>`;
    }).join('')) : empty();
  } else if (tab === 'reports') {
    const list = rows as Report[];
    count.textContent = `${total} báo cáo`;
    panel.innerHTML = list.length ? table(['Báo cáo', 'Trạng thái', 'Thao tác'], list.map(r => {
      const actions = ['open', 'in_review'].includes(r.status)
        ? [button(r.id, 'report-review', 'Đang xem xét'), button(r.id, 'report-resolve', 'Xử lý vi phạm'), button(r.id, 'report-dismiss', 'Không vi phạm')] : [];
      const targetName = (r.target_id ? targetNames.get(r.target_id) : null) || r.target_id;
      const numReports = r.target_id ? (targetCounts.get(r.target_id) || 0) : 0;
      const countChip = numReports > 1 ? ` <span class="ei-chip ei-chip-pending">${numReports} báo cáo</span>` : '';
      let targetHtml = '';
      if (r.target_type === 'job' && r.target_id) {
        targetHtml = `<a href="${esc(jobHref(r.target_id))}" target="_blank" rel="noopener" title="${esc(r.target_id)}"><strong>${esc(targetName)}</strong></a>`;
      } else if (r.target_type === 'company' && r.target_id) {
        targetHtml = `<a href="${esc(companyHref(r.target_id))}" target="_blank" rel="noopener" title="${esc(r.target_id)}"><strong>${esc(targetName)}</strong></a>`;
      } else {
        targetHtml = `<strong title="${esc(r.target_id)}">${esc(targetName)}</strong>`;
      }
      return `<tr><td><strong>${esc(reportReason[r.reason] ?? r.reason)} · ${esc(reportTarget[r.target_type] ?? r.target_type)}</strong><small>${esc(r.details ?? '')}</small><small>${targetHtml}${countChip} · ${esc(formatDateTime(r.created_at))}</small>${r.resolution_note ? `<small>Kết quả: ${esc(r.resolution_note)}</small>` : ''}</td>
        <td>${chip(r.status === 'open' ? 'pending' : r.status === 'resolved' ? 'active' : r.status, reportStatus[r.status] ?? r.status)}</td><td><div class="admin-actions">${actions.join('') || '—'}</div></td></tr>`;
    }).join('')) : empty();
  } else if (tab === 'audit') {
    const list = rows as Audit[];
    count.textContent = `${total} thao tác`;
    panel.innerHTML = (list.length ? `<div class="admin-export"><button type="button" class="ei-button" data-export="audit"><span class="material-symbols-outlined" aria-hidden="true">download</span>Xuất Excel (${total})</button></div>` : '') + (list.length ? table(['Thời gian', 'Thao tác', 'Đối tượng', 'Lý do'], list.map(a => {
      const actor = a.actor as { full_name?: string; email?: string } | null;
      // Organisation accounts share the company / university name: the e-mail tells the people apart
      const actorName = actor ? [actor.full_name, actor.email].filter(Boolean).join(' · ') || 'Hệ thống' : 'Hệ thống';
      const actionText = formatAuditAction(a.action);
      const targetName = a.target_id ? targetNames.get(a.target_id) : null;
      let targetCellContent = '';
      if (targetName) {
        targetCellContent = `<strong>${esc(targetName)}</strong><small>${esc(a.target_table)}</small>`;
      } else {
        // Not found: the row was deleted since (e.g. a test company), or it is a table without a name lookup
        const kind = auditTable[a.target_table] ?? a.target_table;
        targetCellContent = a.target_id && auditTable[a.target_table]
          ? `${esc(kind)} <span class="admin-muted">(đã xóa)</span><small>${esc(a.target_id)}</small>`
          : `${esc(kind)}${a.target_id ? `<small>${esc(a.target_id)}</small>` : ''}`;
      }
      const titleAttr = a.target_id ? ` title="${esc(a.target_id)}"` : '';
      const reasonText = a.reason?.trim() ? esc(a.reason) : '—';
      return `<tr><td>${esc(formatDateTime(a.created_at))}<small>${esc(actorName)}</small></td>
        <td data-label="Thao tác">${esc(actionText)}</td><td data-label="Đối tượng"${titleAttr}>${targetCellContent}</td>
        <td data-label="Lý do">${reasonText}</td></tr>`;
    }).join('')) : empty('Chưa có thao tác nào.'));
  }
  renderPager(total);
}

function renderPostingOrders({ rows: orders, total, paid_count, paid_total_vnd }: Awaited<ReturnType<typeof api.listPostingOrders>>) {
  count.textContent = `${total} đơn`;
  const revenue = paid_total_vnd == null || paid_count == null
    ? '<p class="admin-muted">Cần cập nhật cơ sở dữ liệu để xem doanh thu.</p>'
    : `<strong>${esc(formatVnd(paid_total_vnd))}</strong>
       <p class="admin-muted">${paid_count.toLocaleString('vi-VN')} đơn đã xác nhận thanh toán theo bộ lọc hiện tại</p>`;
  const overview = `<section class="admin-order-revenue" aria-labelledby="admin-order-revenue-title">
    <h2 id="admin-order-revenue-title">Doanh thu gói đăng tin</h2>
    ${revenue}
  </section>`;
  const orderTable = orders.length ? `<div class="admin-export"><button type="button" class="ei-button" data-export="posting-orders" ${exportingPostingOrders ? 'disabled aria-busy="true"' : ''}><span class="material-symbols-outlined" aria-hidden="true">download</span>Xuất Excel</button></div>`
    + table(['Doanh nghiệp', 'Gói đăng tin', 'Thanh toán', 'Trạng thái'], orders.map(order => {
    const statusStyle = order.status === 'active' ? 'active' : order.status === 'pending' ? 'pending' : 'closed';
    return `<tr><td><a href="${esc(companyHref(order.company_id))}" target="_blank" rel="noopener"><strong>${esc(order.company_name)}</strong></a></td>
      <td data-label="Gói đăng tin"><strong>${esc(order.package_name)}</strong><small>${esc(order.package_code)} · ${order.max_active_jobs} tin · ${order.duration_days} ngày</small></td>
      <td data-label="Thanh toán"><strong>${esc(formatVnd(order.amount_vnd))}</strong><small>${esc(order.payment_code)} · Tạo ${esc(formatDateTime(order.created_at))}</small>${order.paid_at ? `<small>Đã thanh toán ${esc(formatDateTime(order.paid_at))}</small>` : ''}<small><a class="admin-transfer-link" href="#posting-transfers?term=${encodeURIComponent(order.payment_code)}">Tra giao dịch</a></small></td>
      <td data-label="Trạng thái">${chip(statusStyle, postingOrderLabels[order.status])}${order.active_until ? `<small>Hạn gói ${esc(formatDateTime(order.active_until))}</small>`
        : order.status === 'pending' ? `<small>Hạn thanh toán ${esc(formatDateTime(order.expires_at))}</small>` : ''}</td></tr>`;
  }).join('')) : empty('Không có đơn gói đăng tin khớp với bộ lọc.');
  panel.innerHTML = overview + orderTable;
}

/** Ask for a reason (required unless `optional`), then run `fn`. */
function confirmWithReason(title: string, subject: string, fn: (reason: string) => Promise<void>, { optional = false, extra = '' } = {}) {
  dialog(title, `<p><strong>${esc(subject)}</strong></p>${extra}<label>${optional ? 'Ghi chú (không bắt buộc)' : 'Lý do / kết quả xác minh'}<textarea name="reason" ${optional ? '' : 'required'} maxlength="1000" placeholder="Ghi rõ lý do để lưu vào nhật ký..."></textarea></label>`, 'Xác nhận', async form => {
    const reason = (form.elements.namedItem('reason') as HTMLTextAreaElement).value.trim();
    if (!optional && !reason) { toast('Vui lòng nhập lý do cụ thể.'); return; }
    try { await fn(reason); toast('Đã lưu quyết định.'); await renderStats(); await load(); }
    catch (error) { showError(error); }
  });
}

panel.addEventListener('click', async event => {
  const exportOrders = (event.target as Element).closest<HTMLButtonElement>('button[data-export=posting-orders]');
  if (exportOrders) {
    if (exportingPostingOrders) return;
    const term = search.value.trim();
    const filter = status;
    exportingPostingOrders = true;
    exportOrders.disabled = true;
    exportOrders.setAttribute('aria-busy', 'true');
    try {
      const [report, { exportPostingOrdersExcel }] = await Promise.all([
        api.listPostingOrders(filter, { term, exportAll: true }),
        import('./postingOrdersExcel'),
      ]);
      if (!report.rows.length) { toast('Không có đơn gói đăng tin khớp với bộ lọc.'); return; }
      await exportPostingOrdersExcel(report.rows, postingOrderLabels, {
        term, status: postingOrderLabels[filter as api.PostingOrder['status']] ?? 'Tất cả trạng thái',
      });
    } catch (error) { showError(error); }
    finally {
      exportingPostingOrders = false;
      const current = panel.querySelector<HTMLButtonElement>('button[data-export=posting-orders]');
      if (current) { current.disabled = false; current.removeAttribute('aria-busy'); }
    }
    return;
  }
  if ((event.target as Element).closest('button[data-export=audit]')) {
    const term = search.value.trim(), prefix = status;
    try {
      const audit = await allPages((page, size) => api.listAudit({ term, page, size }, prefix));
      const names = await api.resolveTargetNames(audit);
      await downloadExcelReport(`nhat-ky-quan-tri-${excelReportDate()}`, [{
        name: 'Nhật ký quản trị',
        title: 'Nhật ký thao tác quản trị',
        columns: [
          ['Thời gian', 23, excelFormats.dateTime], ['Người thực hiện', 32], ['Vai trò', 21], ['Thao tác', 30],
          ['Bảng', 22], ['Đối tượng', 34], ['Mã đối tượng', 38], ['Lý do', 47],
        ],
        rows: audit.map(a => {
          const actor = a.actor as { full_name?: string; email?: string } | null;
          return [
            excelDate(a.created_at), actor ? [actor.full_name, actor.email].filter(Boolean).join(' · ') || 'Hệ thống' : 'Hệ thống',
            a.actor_role ? roleNames[a.actor_role] ?? a.actor_role : '',
            formatAuditAction(a.action), a.target_table, a.target_id ? names.get(a.target_id) : null,
            a.target_id, a.reason,
          ];
        }),
      }]);
    } catch (error) { showError(error); }
    return;
  }
  const target = (event.target as Element).closest<HTMLButtonElement>('button[data-action]');
  if (!target) return;
  const id = target.dataset.id!;
  const action = target.dataset.action!;
  const row = rows.find(r => r.id === id) as Record<string, unknown> | undefined;
  if (!row) return;
  if (action === 'company-docs') {
    const company = row as unknown as Company;
    const docs = company.documents ?? [];
    const modal = dialog(`Giấy tờ — ${company.name}`, docs.length ? `<ul class="ei-list">${docs.map(d => `<li class="ei-row"><span><strong>${esc(d.doc_type === 'business_license' ? 'Giấy phép kinh doanh' : d.doc_type)}</strong><small class="ei-muted"> · ${esc(formatDateTime(d.created_at))}</small></span><button type="button" class="ei-button" data-path="${esc(d.file_path)}">Mở tệp</button></li>`).join('')}</ul>` : '<p>Doanh nghiệp chưa tải lên giấy tờ.</p>', 'Đóng');
    modal.querySelectorAll<HTMLButtonElement>('[data-path]').forEach(b => b.addEventListener('click', async () => {
      try { window.open(await api.documentUrl(b.dataset.path!), '_blank', 'noopener'); } catch (error) { showError(error); }
    }));
    return;
  }
  if (action === 'company-verify') {
    dialog('Xác thực doanh nghiệp', `<p>Cấp tích xanh cho <strong>${esc(String(row.name))}</strong> (MST ${esc(String(row.tax_code ?? '—'))})?</p>`, 'Xác thực', async () => {
      try { await api.reviewCompany(id, 'verified', null); toast('Đã xác thực doanh nghiệp.'); await renderStats(); await load(); } catch (error) { showError(error); }
    });
    return;
  }
  if (action === 'company-reject') return confirmWithReason('Từ chối hồ sơ thẩm định', String(row.name), reason => api.reviewCompany(id, 'rejected', reason));
  if (action === 'company-revoke') return confirmWithReason('Thu hồi tích xanh', `${row.name} — các tin đang tuyển sẽ bị tạm dừng`, reason => api.reviewCompany(id, 'revoked', reason));
  if (action === 'job-view') {
    const job = row as unknown as Job;
    const compStatus = job.company?.verification_status ? (verifyStatusLabel[job.company.verification_status] ?? job.company.verification_status) : 'Chưa xác thực';
    const submittedAtStr = job.submitted_at ? formatDateTime(job.submitted_at) : '—';
    const content = `<p><strong>Doanh nghiệp:</strong> ${esc(job.company?.name ?? '—')} (${esc(compStatus)}) · <strong>Gửi duyệt:</strong> ${esc(submittedAtStr)}</p>
      <p class="admin-detail">${esc(job.city ?? '')} · ${esc(workTypeLabel[job.work_type] ?? job.work_type)} · ${esc(formatStipend(job.stipend_min, job.stipend_max))}</p>
      <p><strong>Hạn nộp:</strong> ${esc(formatDateTime(job.deadline) || 'mặc định 30 ngày sau khi duyệt')}</p>
      <h3>Mô tả</h3><p class="admin-detail">${esc(job.description)}</p>
      ${job.requirements ? `<h3>Yêu cầu</h3><p class="admin-detail">${esc(job.requirements)}</p>` : ''}
      ${job.status === 'pending_approval' ? `<div style="margin-top:var(--ui-space-4)"><button type="button" class="ei-button ei-button-danger" id="dialog-job-reject">Từ chối tin</button></div>` : ''}`;

    if (job.status === 'pending_approval') {
      const modal = dialog(job.title, content, 'Duyệt tin', async () => {
        try {
          await api.moderateJob(id, true, null);
          toast('Đã duyệt và xuất bản tin.');
          await renderStats();
          await load();
        } catch (error) {
          showError(error);
        }
      });
      modal.querySelector('#dialog-job-reject')?.addEventListener('click', () => {
        modal.close();
        confirmWithReason('Từ chối tin', String(job.title), reason => api.moderateJob(id, false, reason));
      });
    } else {
      dialog(job.title, content, 'Đóng');
    }
    return;
  }
  if (action === 'job-approve') {
    dialog('Duyệt tin', `<p>Xuất bản <strong>${esc(String(row.title))}</strong>?</p>`, 'Duyệt tin', async () => {
      try { await api.moderateJob(id, true, null); toast('Đã duyệt và xuất bản tin.'); await renderStats(); await load(); } catch (error) { showError(error); }
    });
    return;
  }
  if (action === 'job-reject') return confirmWithReason('Từ chối tin', String(row.title), reason => api.moderateJob(id, false, reason));
  if (action === 'job-takedown') return confirmWithReason('Gỡ tin vi phạm', String(row.title), reason => api.takeDownJob(id, reason));
  if (action === 'user-activate') return confirmWithReason(row.status === 'pending_verification' ? 'Kích hoạt tài khoản' : 'Mở khóa tài khoản', String(row.full_name || row.email), reason => api.setUserStatus(id, 'active', reason || null), { optional: true });
  if (action === 'user-suspend') return confirmWithReason('Tạm khóa tài khoản', String(row.full_name || row.email), reason => api.setUserStatus(id, 'suspended', reason));
  if (action === 'report-review') { try { await api.resolveReport(id, 'in_review', null, 'none'); toast('Đã chuyển sang đang xem xét.'); await load(); } catch (error) { showError(error); } return; }
  if (action === 'report-dismiss') return confirmWithReason('Không vi phạm', 'Đóng báo cáo, không áp dụng biện pháp', reason => api.resolveReport(id, 'dismissed', reason, 'none'));
  if (action === 'report-resolve') {
    const options = [['none', 'Chỉ ghi nhận'], ['hide_content', 'Ẩn nội dung'], ['close_job', 'Đóng tin tuyển dụng'], ['suspend_user', 'Tạm khóa tài khoản vi phạm']];
    const extra = `<label>Biện pháp<select name="action">${options.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
    dialog('Xử lý vi phạm', `<p><strong>${esc(reportReason[String(row.reason)] ?? '')} · ${esc(String(row.target_type))}</strong></p>${extra}<label>Kết quả xác minh<textarea name="reason" required maxlength="1000"></textarea></label>`, 'Xác nhận', async form => {
      const reason = (form.elements.namedItem('reason') as HTMLTextAreaElement).value.trim();
      const measure = (form.elements.namedItem('action') as HTMLSelectElement).value;
      if (!reason) { toast('Vui lòng nhập kết quả xác minh.'); return; }
      try { await api.resolveReport(id, 'resolved', reason, measure); toast('Đã xử lý báo cáo.'); await renderStats(); await load(); } catch (error) { showError(error); }
    });
  }
});

search.addEventListener('input', () => {
  clearTimeout(searchTimer);
  pageNo = 1;
  searchTimer = window.setTimeout(load, 250);
});
roleSelect?.addEventListener('change', () => { pageNo = 1; void load(); });
transferFilters.node.addEventListener('change', () => { pageNo = 1; void load(); });
filters.addEventListener('click', event => {
  const pill = (event.target as Element).closest<HTMLButtonElement>('button[data-status]');
  if (!pill || pill.dataset.status === status) return;
  status = pill.dataset.status!;
  pageNo = 1;
  renderFilters();
  void load();
});
function changePage(next: number) {
  pageNo = next;
  void load();
  if (board.getBoundingClientRect().top < 0) board.scrollIntoView({ block: 'start' });
}
pagerTop.addEventListener('click', event => {
  const step = (event.target as Element).closest<HTMLButtonElement>('button[data-page]');
  if (step && !step.disabled) changePage(Number(step.dataset.page));
});
window.addEventListener('hashchange', () => { void chooseTab(); });
document.getElementById('admin-refresh')!.addEventListener('click', () => { void load(); });
document.getElementById('exit-admin')!.addEventListener('click', async () => {
  await signOut();
  location.replace('/pages/admin-login/');
});

/** Reuse the desktop shortcuts in a native, dismissible popover inside the mobile brand row. */
function setupMobileHeader() {
  const sidebar = document.querySelector<HTMLElement>('.admin-sidebar')!;
  const top = document.querySelector<HTMLElement>('.admin-top')!;
  const shortcuts = top.querySelector('nav')!;
  const account = shortcuts.querySelector<HTMLElement>('.admin-account')!;
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'admin-shortcut-toggle';
  trigger.setAttribute('aria-label', shortcuts.getAttribute('aria-label')!);
  const mobile = matchMedia('(max-width: 767px)');
  const password = el('button', { type: 'button', className: 'admin-top__link' },
    el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'lock'),
    'Đổi mật khẩu');
  password.addEventListener('click', () => {
    if (mobile.matches) { top.hidePopover(); trigger.focus(); }
    changePassword();
  });
  shortcuts.insertBefore(password, shortcuts.querySelector('.admin-top__divider'));
  function arrange() {
    if (mobile.matches) {
      top.popover = 'auto';
      trigger.popoverTargetElement = top;
      trigger.append(account);
      sidebar.insertBefore(trigger, document.getElementById('exit-admin'));
    } else {
      top.removeAttribute('popover');
      shortcuts.append(account);
      trigger.remove();
    }
  }
  top.addEventListener('click', event => {
    if (mobile.matches && (event.target as Element).closest('a')) top.hidePopover();
  });
  arrange();
  mobile.addEventListener('change', arrange);
}

async function main() {
  await initSession();
  if (currentRole() !== 'admin') { location.replace('/pages/admin-login/'); return; }
  const profile = currentProfile()!;
  document.getElementById('admin-name')!.textContent = profile.full_name || 'Quản trị viên';
  document.getElementById('admin-email-label')!.textContent = profile.email ?? '';
  document.getElementById('admin-initials')!.textContent = (profile.full_name || 'AD').split(/\s+/).slice(-2).map(w => w[0]).join('').toUpperCase();
  setupMobileHeader();
  document.getElementById('admin-app')!.hidden = false;
  await renderStats();
  await chooseTab();
  document.body.dataset.ready = 'true';
}
void main();
