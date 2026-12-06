import { formatDateTime, formatVnd } from '../../core/format';
import { el } from '../../core/render';
import { showError } from '../../core/errors';
import { esc } from '../../core/ui/actions';
import { dialog, toast } from '../../core/ui/feedback';
import { downloadExcelReport, excelDate, excelFormats, excelReportDate } from '../../core/ui/excelReport';
import { listPostingTransfers, reviewPostingTransfer, type PostingTransfer, type ReviewOutcome, type TransferFilters } from './api';

export const transferStatuses = {
  open: 'Chờ đối soát', reviewed: 'Đã xử lý', matched: 'Đã khớp đơn',
} satisfies Record<PostingTransfer['status'], string>;

const reasons: Record<string, string> = {
  unknown_code: 'Không tìm thấy mã đơn',
  wrong_account: 'Sai tài khoản nhận',
  wrong_amount: 'Sai số tiền',
  outside_payment_window: 'Ngoài hạn thanh toán',
  already_paid: 'Đơn đã thanh toán',
  cancelled: 'Đơn đã hủy',
  other_package_active: 'Đang có gói khác hiệu lực',
  paid: 'Khớp đơn tự động',
};

const outcomes: Record<ReviewOutcome, string> = {
  explained: 'Đã xác minh và giải thích',
  resolved: 'Đã xử lý qua kênh hỗ trợ',
  unrelated: 'Không liên quan đến đơn gói',
};

const sourceNames = { webhook: 'Thông báo SePay', reconciliation: 'Đồng bộ SePay' };
const reasonLabel = (transfer: PostingTransfer) =>
  transfer.reason === 'unknown_code' && !transfer.payment_code ? 'Thiếu mã đơn hợp lệ' : reasons[transfer.reason] ?? 'Cần kiểm tra';
const date = (value: string | null) => value ? formatDateTime(value) : '—';
const money = (value: number | null) => value == null ? '—' : formatVnd(value);

export function createTransferFilters() {
  const reason = el('select', { 'aria-label': 'Lý do đối soát' },
    el('option', { value: '' }, 'Tất cả lý do'),
    ...Object.entries(reasons).map(([value, text]) => el('option', { value }, text)));
  const from = el('input', { type: 'date' });
  const to = el('input', { type: 'date' });
  const node = el('div', { className: 'admin-transfer-filters', hidden: true },
    el('label', {}, 'Lý do', reason),
    el('label', {}, 'Từ ngày giao dịch', from),
    el('label', {}, 'Đến ngày giao dịch', to));
  return {
    node,
    values: () => ({ reason: reason.value, from: from.value, to: to.value }),
    reset: () => { reason.value = from.value = to.value = ''; },
  };
}

function transferDetail(transfer: PostingTransfer, onReview: () => void) {
  const relatedOrder = transfer.company_name && transfer.payment_code;
  const entries: [string, string][] = [
    ['Kết quả tự động', reasonLabel(transfer)],
    ['Số tiền nhận', money(transfer.transfer_amount)],
    ['Số tiền của đơn', money(transfer.order_amount_vnd)],
    ['Thời điểm ngân hàng báo', date(transfer.booked_at)],
    ['Hệ thống ghi nhận lúc', date(transfer.received_at)],
    ['Nguồn', sourceNames[transfer.source]],
    ['Mã đơn', transfer.payment_code ?? '—'],
    ['Tham chiếu ngân hàng', transfer.reference_code ?? '—'],
  ];
  if (relatedOrder) {
    entries.push(['Doanh nghiệp', transfer.company_name!], ['Gói đăng tin', transfer.package_name ?? '—'],
      ['Tạo đơn lúc', date(transfer.order_created_at)], ['Hạn thanh toán', date(transfer.order_expires_at)]);
    if (transfer.order_paid_at) entries.push(['Đơn đã thanh toán lúc', date(transfer.order_paid_at)]);
    if (transfer.order_cancelled_at) entries.push(['Đơn đã hủy lúc', date(transfer.order_cancelled_at)]);
  }
  if (transfer.review_outcome) {
    entries.push(['Kết quả xử lý', outcomes[transfer.review_outcome]],
      ['Ghi chú', transfer.review_note ?? '—'],
      ['Người xử lý', transfer.reviewer_name ?? 'Quản trị viên'],
      ['Xử lý lúc', date(transfer.reviewed_at)]);
  }
  const detail = `<dl class="admin-transfer-detail">${entries.map(([label, value]) =>
    `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
  const link = relatedOrder ? `<p><a class="ei-link" data-transfer-order href="#posting-orders?term=${encodeURIComponent(transfer.payment_code!)}">Xem đơn gói đăng tin</a></p>` : '';
  let modal: HTMLDialogElement;
  if (transfer.status !== 'open') {
    modal = dialog('Chi tiết giao dịch', detail + link, 'Đóng');
  } else {
    const fields = `<label>Kết quả xử lý<select name="outcome" required><option value="">Chọn kết quả</option>
      ${Object.entries(outcomes).map(([value, label]) => `<option value="${value}">${esc(label)}</option>`).join('')}
      </select></label><label>Ghi chú đối soát<textarea name="note" required maxlength="1000"
      placeholder="Ghi kết quả đã xác minh và cách đã xử lý"></textarea></label>`;
    modal = dialog('Đối soát giao dịch', detail + link + fields, 'Lưu kết quả', async form => {
      const data = new FormData(form);
      const note = String(data.get('note') ?? '').trim();
      await reviewPostingTransfer(transfer, data.get('outcome') as ReviewOutcome, note);
      toast('Đã lưu kết quả đối soát.');
      onReview();
    }, { keepOpen: true });
  }
  modal.querySelector('[data-transfer-order]')?.addEventListener('click', () => modal.close());
}

async function exportTransfers(filters: TransferFilters) {
  const { rows } = await listPostingTransfers(filters, { exportAll: true });
  if (!rows.length) { toast('Không có giao dịch khớp bộ lọc.'); return; }
  await downloadExcelReport(`doi-soat-thanh-toan-${excelReportDate()}`, [{
    name: 'Đối soát thanh toán',
    title: 'Đối soát thanh toán gói đăng tin',
    context: [
      transferStatuses[filters.status as PostingTransfer['status']] ?? 'Tất cả trạng thái',
      reasons[filters.reason], filters.term && `Tìm “${filters.term}”`,
      filters.from && `Từ ${filters.from}`, filters.to && `Đến ${filters.to}`,
    ].filter(Boolean).join(' · '),
    columns: [
      ['Mã đơn', 23], ['Tham chiếu ngân hàng', 26], ['Doanh nghiệp', 31], ['Gói đăng tin', 25],
      ['Tiền nhận (VND)', 19], ['Giá đơn (VND)', 18], ['Thời điểm giao dịch', 23, excelFormats.dateTime],
      ['Hệ thống ghi nhận', 23, excelFormats.dateTime], ['Nguồn', 23], ['Kết quả tự động', 27], ['Trạng thái', 19],
      ['Kết quả xử lý', 29], ['Ghi chú', 45], ['Người xử lý', 24], ['Xử lý lúc', 23, excelFormats.dateTime],
    ],
    rows: rows.map(t => [
      t.payment_code, t.reference_code, t.company_name, t.package_name, t.transfer_amount, t.order_amount_vnd,
      excelDate(t.booked_at), excelDate(t.received_at), sourceNames[t.source], reasonLabel(t), transferStatuses[t.status],
      t.review_outcome && outcomes[t.review_outcome], t.review_note, t.reviewer_name, excelDate(t.reviewed_at),
    ]),
  }]);
}

export function renderPostingTransfers(
  panel: HTMLElement, rows: PostingTransfer[], filters: TransferFilters, onReview: () => void,
) {
  if (!rows.length) {
    panel.replaceChildren(el('p', { className: 'admin-empty', role: 'status' }, 'Không có giao dịch khớp bộ lọc.'));
    return;
  }
  const exportButton = el('button', { type: 'button', className: 'ei-button' },
    el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'download'), 'Xuất Excel');
  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true;
    exportButton.setAttribute('aria-busy', 'true');
    try { await exportTransfers(filters); } catch (error) { showError(error); }
    finally { exportButton.disabled = false; exportButton.removeAttribute('aria-busy'); }
  });

  const headings = ['Giao dịch', 'Số tiền', 'Kết quả tự động', 'Trạng thái', 'Thao tác'];
  const body = el('tbody', {}, ...rows.map(t => {
    const button = el('button', { type: 'button' }, t.status === 'open' ? 'Đối soát' : 'Xem chi tiết');
    button.addEventListener('click', () => transferDetail(t, onReview));
    const tone = t.status === 'open' ? 'pending' : t.status === 'matched' ? 'active' : 'closed';
    return el('tr', {},
      el('td', {}, el('strong', {}, t.payment_code ?? 'Thiếu mã đơn'),
        el('small', {}, date(t.booked_at ?? t.received_at)),
        el('small', {}, [t.company_name, t.reference_code].filter(Boolean).join(' · '))),
      el('td', { 'data-label': 'Số tiền' }, el('strong', {}, money(t.transfer_amount)),
        t.order_amount_vnd == null ? null : el('small', {}, `Giá đơn ${money(t.order_amount_vnd)}`)),
      el('td', { 'data-label': 'Kết quả tự động' }, reasonLabel(t), el('small', {}, sourceNames[t.source])),
      el('td', { 'data-label': 'Trạng thái' }, el('span', { className: `ei-chip ei-chip-${tone}` }, transferStatuses[t.status]),
        t.review_outcome ? el('small', {}, outcomes[t.review_outcome]) : null),
      el('td', { 'data-label': 'Thao tác' }, el('div', { className: 'admin-actions' }, button)));
  }));
  panel.replaceChildren(el('div', { className: 'admin-export' }, exportButton),
    el('div', { className: 'admin-table-wrap' }, el('table', { className: 'admin-table' },
      el('thead', {}, el('tr', {}, ...headings.map(text => el('th', { scope: 'col' }, text)))), body)));
}
