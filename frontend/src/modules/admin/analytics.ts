// Admin "Phân tích" (Phase 11): platform KPIs (get_platform_kpis) and moderation KPIs (get_moderation_kpis)
// from the analytics warehouse, refreshed nightly. And "Cài đặt": platform_settings (admins only, RLS).
import * as api from './api';
import { esc } from '../../core/ui/actions';
import { downloadExcelReport, excelDate, excelFormats } from '../../core/ui/excelReport';
import { toast } from '../../core/ui/feedback';
import { areaChart, donut } from '../../core/ui/charts';
import { showError } from '../../core/errors';
import { formatDate, formatDateTime } from '../../core/format';

const METRICS: [keyof api.PlatformDay, string][] = [
  ['new_students', 'Sinh viên mới'], ['new_employers', 'Nhà tuyển dụng mới'], ['jobs_published', 'Tin được xuất bản'],
  ['applications', 'Đơn ứng tuyển'], ['hires', 'Nhận việc'], ['job_views', 'Lượt xem tin'], ['reports', 'Báo cáo vi phạm'],
];
const HERO_METRICS = new Set<keyof api.PlatformDay>(['applications', 'hires']);
let range = 30;

const dayLabel = (iso: string) => { const [, m, d] = iso.split('-'); return esc(`${d}/${m}`); };
const n = (v: unknown) => Number(v ?? 0);
const fmt = (v: number) => v.toLocaleString('vi-VN');

/** Headline metric: large area chart with its total and date range. */
function heroChart(id: string, title: string, days: string[], values: number[]) {
  const total = values.reduce((a, b) => a + b, 0);
  return `<section class="ui-card admin-ov-card admin-kpi-hero" aria-labelledby="${id}">
    <h3 class="admin-ov-subtitle" id="${id}">${esc(title)}</h3>
    <p class="admin-ov-trend__total"><strong>${fmt(total)}</strong> <span>trong ${values.length} ngày</span></p>
    ${areaChart(values, days.map(dayLabel), title)}
    <div class="admin-ov-xaxis"><span>${days.length ? dayLabel(days[0]) : ''}</span><span>${days.length ? dayLabel(days[days.length - 1]) : ''}</span></div>
  </section>`;
}

/** Secondary metric: total with a sparkline, or just the total when nothing happened. */
function statTile(title: string, days: string[], values: number[]) {
  const total = values.reduce((a, b) => a + b, 0);
  return `<li class="admin-kpi-stat"><span class="admin-kpi-stat__label">${esc(title)}</span><strong>${fmt(total)}</strong>
    ${total ? areaChart(values, days.map(dayLabel), title) : '<span class="admin-kpi-stat__none">Không phát sinh</span>'}</li>`;
}

export async function renderAnalytics(panel: HTMLElement, alive: () => boolean) {
  const to = new Date(), from = new Date(Date.now() - (range - 1) * 86400000);
  const iso = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d);
  const [days, months] = await Promise.all([api.platformKpis(iso(from), iso(to)), api.moderationKpis(12)]);
  if (!alive()) return;
  const dates = days.map(d => d.date);
  const ranges = [7, 30, 90].map(r => `<button type="button" class="ui-pill" data-range="${r}" aria-pressed="${r === range}">${r} ngày</button>`).join('');
  const heroes = METRICS.filter(([key]) => HERO_METRICS.has(key)).map(([key, label], i) => heroChart(`kpi-${i}`, label, dates, days.map(d => n(d[key])))).join('');
  const stats = METRICS.filter(([key]) => !HERO_METRICS.has(key)).map(([key, label]) => statTile(label, dates, days.map(d => n(d[key])))).join('');
  const charts = `<div class="admin-kpi-heroes">${heroes}</div><ul class="ui-card admin-kpi-stats" aria-label="Chỉ số khác, ${days.length} ngày">${stats}</ul>`;
  const pct = (v: unknown) => v == null ? '—' : `${(Number(v) * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`;
  const hours = (v: unknown) => v == null ? '—' : `${Number(v).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} giờ`;
  const monthLabel = (m: string) => { const [y, mm] = m.split('-'); return `${mm}/${y}`; };
  const headings = ['Tháng', 'Duyệt tin', 'Từ chối', 'Tỷ lệ từ chối', 'Gỡ tin', 'Xác thực DN', 'Khóa TK', 'TG duyệt TB', 'Báo cáo mở', 'Đã đóng', 'Lừa phí', 'TG xử lý TB'];
  const monthRows = months.map(m => {
    const values = [n(m.jobs_approved), n(m.jobs_rejected), pct(m.job_reject_rate), n(m.jobs_taken_down),
      n(m.companies_verified), n(m.users_suspended), hours(m.avg_hours_to_job_decision), n(m.reports_opened),
      n(m.reports_closed), n(m.scam_fee_reports), hours(m.avg_hours_to_resolve)];
    const cells = values.map((value, i) => `<td data-label="${headings[i + 1]}">${esc(String(value))}</td>`).join('');
    return `<tr><th scope="row">${esc(monthLabel(m.month))}</th>${cells}</tr>`;
  }).join('');
  const modTable = months.length ? `<div class="admin-table-wrap"><table class="admin-table admin-kpi-table">
    <thead><tr>${headings.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead>
    <tbody>${monthRows}</tbody>
  </table></div>` : '<p class="admin-empty">Chưa có số liệu kiểm duyệt.</p>';

  const latest = months[0];
  const modMix = latest ? `<section class="ui-card admin-ov-card"><h2 class="admin-ov-title">Kết quả kiểm duyệt tin, ${esc(monthLabel(latest.month))}</h2>${donut([
    { label: 'Đã duyệt', value: n(latest.jobs_approved), tone: 'success' }, { label: 'Từ chối', value: n(latest.jobs_rejected), tone: 'warning' },
    { label: 'Gỡ tin', value: n(latest.jobs_taken_down), tone: 'neutral' }, { label: 'Báo cáo mở', value: n(latest.reports_opened), tone: 'primary' }],
    String(n(latest.jobs_approved) + n(latest.jobs_rejected) + n(latest.jobs_taken_down)), 'Kết quả kiểm duyệt tin')}</section>` : '';
  panel.innerHTML = `<div class="admin-analytics">
    <div class="admin-analytics__bar"><div class="ui-pills" role="group" aria-label="Khoảng thời gian">${ranges}</div>
      <span class="admin-muted">Số liệu từ kho dữ liệu, cập nhật hằng đêm</span>
      <button type="button" class="ei-button" data-export="kpi">Xuất Excel</button></div>
    ${days.length ? charts : '<p class="admin-empty">Kho dữ liệu chưa có số liệu cho khoảng thời gian này.</p>'}
    ${modMix}
    <section class="ui-card admin-ov-card"><h2 class="admin-ov-title">Kiểm duyệt theo tháng</h2>${modTable}</section>
  </div>`;
  panel.querySelectorAll<HTMLButtonElement>('[data-range]').forEach(b => b.addEventListener('click', () => {
    range = Number(b.dataset.range);
    panel.innerHTML = '<div class="app-state app-state-loading" role="status"><p>Đang tải dữ liệu...</p></div>';
    renderAnalytics(panel, alive).catch(error => showError(error));
  }));
  panel.querySelector('[data-export=kpi]')?.addEventListener('click', () => {
    void downloadExcelReport(`kpi-nen-tang-${iso(from)}_${iso(to)}`, [{
      name: 'Nền tảng theo ngày',
      title: 'Chỉ số nền tảng theo ngày',
      context: `${formatDate(from)} đến ${formatDate(to)}`,
      columns: [['Ngày', 16], ...METRICS.map(([, name]) => [name, 23] as const)],
      rows: days.map(d => [excelDate(d.date), ...METRICS.map(([key]) => n(d[key]))]),
    }, {
      name: 'Kiểm duyệt theo tháng',
      title: 'Kết quả kiểm duyệt theo tháng',
      columns: [
        ['Tháng', 14, excelFormats.month], ['Duyệt tin', 14], ['Từ chối', 14],
        ['Tỷ lệ từ chối', 18, excelFormats.percent], ['Gỡ tin', 14], ['Xác thực DN', 17], ['Khóa TK', 15],
        ['TG duyệt TB (giờ)', 21, excelFormats.decimal], ['Báo cáo mở', 16], ['Đã đóng', 14], ['Lừa phí', 14],
        ['TG xử lý TB (giờ)', 21, excelFormats.decimal],
      ],
      rows: months.map(m => [
        excelDate(m.month), m.jobs_approved, m.jobs_rejected, m.job_reject_rate, m.jobs_taken_down,
        m.companies_verified, m.users_suspended, m.avg_hours_to_job_decision, m.reports_opened,
        m.reports_closed, m.scam_fee_reports, m.avg_hours_to_resolve,
      ]),
    }]).catch(showError);
  });
}

const settingLabels: Record<string, string> = {
  job_default_duration_days: 'Số ngày tin mở mặc định (khi không đặt hạn)',
  offer_default_expiry_days: 'Số ngày phản hồi offer mặc định',
  default_pipeline_stages: 'Các cột Kanban mặc định cho tin mới',
  commission_rate: 'Tỷ lệ hoa hồng mỗi lượt tuyển thành công',
};

export async function renderSettings(panel: HTMLElement, alive: () => boolean) {
  const rows = await api.listSettings();
  if (!alive()) return;
  panel.innerHTML = rows.length ? `<div class="admin-settings">${rows.map(s => `
    <form class="ui-card admin-setting" data-key="${esc(s.key)}">
      <div class="admin-setting__head"><label for="setting-${esc(s.key)}"><strong>${esc(settingLabels[s.key] ?? s.key)}</strong></label><code>${esc(s.key)}</code></div>
      ${s.description ? `<p class="admin-muted">${esc(s.description)}</p>` : ''}
      <textarea id="setting-${esc(s.key)}" name="value" rows="${Math.min(8, Math.max(2, JSON.stringify(s.value, null, 2).split('\n').length))}" spellcheck="false">${esc(JSON.stringify(s.value, null, 2))}</textarea>
      <p class="app-form-error" role="alert" hidden></p>
      <div class="admin-setting__foot"><small class="admin-muted">Cập nhật ${esc(formatDateTime(s.updated_at))}</small><button type="submit" class="ei-button ei-button-primary">Lưu</button></div>
    </form>`).join('')}</div>` : '<p class="admin-empty">Chưa có cấu hình nào.</p>';
  panel.querySelectorAll<HTMLFormElement>('form[data-key]').forEach(form => form.addEventListener('submit', async e => {
    e.preventDefault();
    const box = form.querySelector<HTMLElement>('.app-form-error')!;
    const text = (form.elements.namedItem('value') as HTMLTextAreaElement).value;
    let value: unknown;
    try { value = JSON.parse(text); } catch { box.textContent = 'Giá trị phải là JSON hợp lệ (số, chuỗi trong dấu ngoặc kép, mảng hoặc đối tượng).'; box.hidden = false; return; }
    box.hidden = true;
    try { await api.updateSetting(form.dataset.key!, value); toast('Đã lưu cấu hình.'); await renderSettings(panel, alive); }
    catch (error) { showError(error, box); }
  }));
}
