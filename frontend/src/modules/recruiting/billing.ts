import { formatDateTime, formatVnd } from '../../core/format';
import { el, stateBlock } from '../../core/render';
import { dialog } from '../../core/ui/feedback';
import { postingBilling, type PostingBilling } from './api';

const statuses = { pending: 'Chờ chuyển khoản', paid: 'Đã thanh toán', expired: 'Hết hạn', cancelled: 'Đã hủy' };

export function openPostingBilling(companyId: string, candidate?: { id: string; title: string }) {
  const modal = dialog('Gói đăng tin', '', 'Đóng');
  const errorText = el('p', { className: 'app-form-error', role: 'alert', hidden: true });
  const content = el('div', { className: 'rc-billing' }, stateBlock('loading'));
  modal.querySelector('.app-dialog-content')!.append(errorText, content);
  let pendingId: string | undefined;
  let timer = 0;
  let version = 0;

  function action(text: string, run: () => void, kind: 'neutral' | 'primary' | 'tertiary' = 'neutral') {
    const button = el('button', { className: `ui-btn ui-btn--${kind} ui-btn--sm`, type: 'button' }, text);
    button.addEventListener('click', run);
    return button;
  }

  function polling() {
    window.clearTimeout(timer);
    if (modal.open && !document.hidden && pendingId) timer = window.setTimeout(() => void load(undefined, true), 3000);
  }

  async function load(change?: Parameters<typeof postingBilling>[1], automatic = false) {
    const current = ++version;
    window.clearTimeout(timer);
    if (!automatic) {
      errorText.hidden = true;
      content.setAttribute('aria-busy', 'true');
      content.querySelectorAll('button').forEach(button => { button.disabled = true; });
    }
    try {
      const data = await postingBilling(companyId, change);
      if (!modal.open || current !== version) return;
      if (!automatic || pendingId !== data.pending?.id) render(data);
      pendingId = data.pending?.id;
    } catch (error) {
      if (!modal.open || current !== version || automatic) return;
      errorText.textContent = (error as Error).message;
      errorText.hidden = false;
      if (!content.querySelector('button')) content.replaceChildren(action('Thử lại', () => void load()));
    } finally {
      if (current === version) {
        content.removeAttribute('aria-busy');
        content.querySelectorAll<HTMLButtonElement>('button[disabled]').forEach(button => { button.disabled = false; });
        polling();
      }
    }
  }

  function render(data: PostingBilling) {
    const remaining = data.max_active_jobs === null ? `${data.active_jobs} tin đang hoạt động`
      : `${data.active_jobs}/${data.max_active_jobs} tin đang hoạt động`;
    const summary = data.active ? `${data.active.package_name} · đến ${formatDateTime(data.active.active_until)} · ${remaining}` : remaining;
    content.replaceChildren(el('p', { className: 'ui-meta', role: 'status' }, summary));
    if (candidate && !data.feature_enabled) {
      content.append(el('p', {}, 'Tính năng tin nổi bật chưa được bật trên môi trường này.'));
    } else if (data.active && data.feature_enabled) {
      const featured = data.active.featured_job;
      content.append(el('h3', {}, 'Tin nổi bật'),
        el('p', {}, featured ? `${featured.visible ? 'Đang nổi bật' : 'Đã chọn, hiện không hiển thị'} · ${featured.title}`
          : 'Chọn một tin công khai đang nhận đơn trong danh sách tin tuyển dụng.'));
      if (candidate && candidate.id !== featured?.id) {
        content.append(el('p', { className: 'ui-meta' }, 'Tin sẽ được ưu tiên trong thứ tự mặc định trên trang Tìm việc khi gói còn hiệu lực.'),
          el('p', {}, 'Tin muốn làm nổi bật · ', el('strong', {}, candidate.title)),
          action(featured ? 'Đổi tin nổi bật' : 'Làm nổi bật tin',
            () => void load({ action: 'feature', job: candidate.id }), 'primary'));
      }
      if (featured) content.append(action('Bỏ nổi bật', () => void load({ action: 'feature', job: null }), 'tertiary'));
    } else if (candidate && !data.pending) {
      content.append(el('p', {}, 'Bạn cần gói đăng tin còn hiệu lực để đưa tin lên nổi bật.'));
    }
    if (data.pending) {
      const order = data.pending;
      content.append(el('h3', {}, order.package_name),
        order.qr_url ? el('img', { className: 'rc-billing__qr', src: order.qr_url, alt: 'Mã VietQR thanh toán', width: 240 })
          : el('p', { className: 'ui-meta' }, 'Chế độ thử nghiệm. Dùng mã đơn để mô phỏng giao dịch trong SePay.'),
        el('dl', { className: 'rc-billing__details' },
          ...(order.receiving_account ? [el('dt', {}, 'Tài khoản nhận'), el('dd', {}, `${order.bank_code} · ${order.receiving_account}`)] : []),
          el('dt', {}, 'Số tiền'), el('dd', {}, formatVnd(order.amount_vnd)),
          el('dt', {}, 'Nội dung chuyển khoản'), el('dd', {}, order.payment_code),
          el('dt', {}, 'Hết hạn'), el('dd', {}, formatDateTime(order.expires_at))),
        el('p', { className: 'ui-meta' }, 'Chuyển đúng số tiền và giữ nguyên nội dung. Chỉ hủy nếu bạn chưa chuyển khoản.'),
        el('div', { className: 'ei-actions' }, action('Kiểm tra thanh toán', () => void load()),
          action('Hủy đơn', () => void load({ action: 'cancel', order: order.id }), 'tertiary')));
    } else if (!data.active) {
      if (!data.verified) content.append(el('p', {}, 'Xác thực doanh nghiệp để mua gói đăng tin.'));
      else if (!data.packages.length) content.append(el('p', {}, 'Hiện chưa có gói đăng tin mở bán.'));
      else if (!data.configured) content.append(el('p', {}, 'Thanh toán SePay chưa được cấu hình.'));
      else content.append(el('ul', { className: 'rc-billing__list' }, ...data.packages.map(plan =>
        el('li', {}, el('strong', {}, plan.name),
          el('p', { className: 'ui-meta' }, [`${plan.max_active_jobs} tin đang hoạt động`, data.feature_enabled ? '1 tin nổi bật' : '',
            `${plan.duration_days} ngày`, formatVnd(plan.price_vnd)].filter(Boolean).join(' · ')),
          action(`Chọn gói ${plan.name}`, () => void load({ action: 'start', package: plan.code }), 'neutral')))));
    }

    if (data.history.length) content.append(el('h3', {}, 'Đơn thanh toán gần đây'),
      el('ul', { className: 'rc-billing__list' }, ...data.history.map(order =>
        el('li', {}, el('strong', {}, order.package_name, ' · ', statuses[order.status]),
          el('p', { className: 'ui-meta' }, `${order.payment_code} · ${formatVnd(order.amount_vnd)} · ${formatDateTime(order.created_at)}`)))));
  }

  document.addEventListener('visibilitychange', polling);
  modal.addEventListener('close', () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', polling);
  }, { once: true });
  void load();
}
