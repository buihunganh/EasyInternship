import { formatDate, formatDateTime, formatVnd } from '../../core/format';
import { toAppError } from '../../core/errors';
import { el, stateBlock } from '../../core/render';
import { dialog, toast } from '../../core/ui/feedback';
import { postingBilling, type PostingBilling } from './api';

type Order = PostingBilling['history'][number];
type View = 'overview' | 'plans' | 'checkout' | { orderId: string };
type BillingOptions = { candidate?: { id: string; title: string }; quotaReached?: boolean };

const statuses = {
  pending: ['Chờ chuyển khoản', 'warning'],
  paid: ['Đã thanh toán', 'success'],
  expired: ['Hết hạn', 'muted'],
  cancelled: ['Đã hủy', 'muted'],
};

function orderStatus(status: Order['status']) {
  const [label, tone] = statuses[status];
  return el('span', { className: `ui-chip ui-chip--${tone}` }, label);
}

function button(text: string, run: () => void, kind: 'neutral' | 'primary' | 'tertiary' = 'neutral', label?: string) {
  const control = el('button', { className: `ui-btn ui-btn--${kind}`, type: 'button', 'aria-label': label }, text);
  control.addEventListener('click', run);
  return control;
}

function icon(name: string) {
  return el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);
}

function details(entries: [string, string][]) {
  return el('dl', { className: 'rc-billing__details' }, ...entries.flatMap(([label, value]) => [
    el('dt', {}, label), el('dd', {}, value),
  ]));
}

export function showPostingQuotaError(error: unknown, company: { id: string; member_role: string }) {
  const { code } = toAppError(error);
  if (code !== 'PZ001') return false;
  if (company.member_role === 'owner' || company.member_role === 'admin') {
    openPostingBilling(company.id, { quotaReached: true });
  } else {
    toast('Doanh nghiệp đã hết hạn mức tin đang hoạt động. Hãy liên hệ người quản lý để tạm dừng tin hoặc kiểm tra gói hiện tại.');
  }
  return true;
}

export function openPostingBilling(companyId: string, { candidate, quotaReached = false }: BillingOptions = {}) {
  const modal = dialog(quotaReached ? 'Hạn mức đăng tin' : 'Thanh toán', '', 'Đóng');
  modal.classList.add('rc-billing-dialog');
  const heading = modal.querySelector('h2')!;
  heading.tabIndex = -1;
  const scroll = modal.querySelector('.app-dialog-content')!;
  const errorText = el('p', { className: 'app-form-error', role: 'alert', hidden: true });
  const content = el('div', { className: 'rc-billing' }, stateBlock('loading'));
  scroll.append(errorText, content);
  let data: PostingBilling | undefined;
  let view: View = quotaReached ? 'plans' : 'overview';
  let timer = 0;
  let requestId = 0;
  let busy = false;

  function show(next: View) {
    if (!data) return;
    view = next;
    errorText.hidden = true;
    render(data);
    scroll.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }

  function back() {
    const control = button('Quay lại thanh toán', () => show('overview'), 'tertiary');
    control.prepend(icon('arrow_back'));
    control.classList.add('rc-billing__back');
    return control;
  }

  function schedulePoll() {
    window.clearTimeout(timer);
    if (modal.open && !document.hidden && !busy && data?.pending) {
      timer = window.setTimeout(() => void load(undefined, true), 3000);
    }
  }

  async function load(change?: Parameters<typeof postingBilling>[1], automatic = false) {
    const current = ++requestId;
    window.clearTimeout(timer);
    const locked = automatic ? [] : Array.from(content.querySelectorAll<HTMLButtonElement>('button:enabled'));
    if (!automatic) {
      busy = true;
      errorText.hidden = true;
      content.setAttribute('aria-busy', 'true');
      locked.forEach(control => { control.disabled = true; });
    }
    try {
      const next = await postingBilling(companyId, change);
      if (!modal.open || current !== requestId) return;
      const pendingChanged = data?.pending?.id !== next.pending?.id;
      data = next;
      if (change?.action === 'start' && next.pending) show('checkout');
      else if (view === 'checkout' && !next.pending) show('overview');
      else if (!automatic || pendingChanged) render(next);
    } catch (error) {
      if (!modal.open || current !== requestId || automatic) return;
      errorText.textContent = (error as Error).message;
      errorText.hidden = false;
      if (!data) content.replaceChildren(button('Thử lại', () => void load()));
    } finally {
      if (current === requestId) {
        busy = false;
        content.removeAttribute('aria-busy');
        locked.forEach(control => { control.disabled = false; });
        schedulePoll();
      }
    }
  }

  function overview(billing: PostingBilling) {
    const { active, pending, active_jobs, max_active_jobs } = billing;
    const quota = max_active_jobs === null ? `${active_jobs} tin đang hoạt động`
      : `${active_jobs}/${max_active_jobs} tin đang hoạt động`;
    const summary = el('section', { className: 'rc-billing__summary', 'aria-label': 'Gói hiện tại' },
      el('div', { className: 'rc-billing__stack' },
        el('span', { className: 'ui-meta' }, 'Gói hiện tại'),
        el('h3', {}, active?.package_name ?? 'Miễn phí'),
        el('p', { className: 'rc-billing__quota', role: 'status' }, quota),
        active && el('p', { className: 'ui-meta' }, `Có hiệu lực đến ${formatDateTime(active.active_until)}`)),
      button(active || pending ? 'Xem các gói' : 'Xem gói đăng tin', () => show('plans'), active || pending ? 'neutral' : 'primary'));

    const history = el('section', { className: 'rc-billing__section', 'aria-label': 'Lịch sử giao dịch' },
      el('h3', {}, 'Lịch sử giao dịch'),
      billing.history.length ? el('ul', { className: 'rc-billing__history' }, ...billing.history.map(order => {
        const row = el('button', {
          className: 'rc-billing__history-row', type: 'button', 'aria-label': `Xem đơn ${order.payment_code}`,
        },
        el('span', { className: 'rc-billing__stack' },
          el('strong', {}, order.package_name),
          el('time', { className: 'ui-meta', dateTime: order.created_at }, formatDate(order.created_at))),
        orderStatus(order.status),
        el('strong', { className: 'rc-billing__amount' }, formatVnd(order.amount_vnd)),
        icon('chevron_right'));
        row.addEventListener('click', () => show(pending?.id === order.id ? 'checkout' : { orderId: order.id }));
        return el('li', {}, row);
      })) : el('p', { className: 'rc-billing__message' }, 'Chưa có giao dịch.'));

    content.replaceChildren(summary);
    if (pending) {
      content.append(el('section', { className: 'rc-billing__pending', 'aria-label': 'Đơn chờ chuyển khoản' },
        el('div', { className: 'rc-billing__stack' },
          orderStatus('pending'), el('strong', {}, pending.package_name, ' · ', formatVnd(pending.amount_vnd))),
        button('Tiếp tục thanh toán', () => show('checkout'), 'primary')));
    }
    appendFeatured(billing);
    content.append(history);
  }

  function appendFeatured(billing: PostingBilling) {
    if (candidate && !billing.feature_enabled) {
      content.append(el('p', { className: 'rc-billing__message' }, 'Tính năng tin nổi bật chưa được bật trên môi trường này.'));
      return;
    }
    if (!billing.active || !billing.feature_enabled) {
      if (candidate && !billing.pending) {
        content.append(el('p', { className: 'rc-billing__message' }, 'Bạn cần gói đăng tin còn hiệu lực để đưa tin lên nổi bật.'));
      }
      return;
    }
    const featured = billing.active.featured_job;
    const section = el('section', { className: 'rc-billing__section', 'aria-label': 'Tin nổi bật' },
      el('h3', {}, 'Tin nổi bật'),
      el('p', { className: 'rc-billing__message' }, featured
        ? `${featured.visible ? 'Đang nổi bật' : 'Đã chọn, hiện không hiển thị'} · ${featured.title}`
        : 'Chọn một tin công khai đang nhận đơn trong danh sách tin tuyển dụng.'));
    const controls = el('div', { className: 'rc-billing__actions' });
    if (candidate && candidate.id !== featured?.id) {
      section.append(el('p', {}, 'Tin muốn làm nổi bật · ', el('strong', {}, candidate.title)));
      controls.append(button(featured ? 'Đổi tin nổi bật' : 'Làm nổi bật tin',
        () => void load({ action: 'feature', job: candidate.id }), 'primary'));
    }
    if (featured) controls.append(button('Bỏ nổi bật', () => void load({ action: 'feature', job: null }), 'tertiary'));
    if (controls.childElementCount) section.append(controls);
    content.append(section);
  }

  function plans(billing: PostingBilling) {
    const { active, pending, verified, configured, packages } = billing;
    const canBuy = !active && !pending && verified && configured;
    const availablePlans = canBuy ? packages.filter(plan => !quotaReached || plan.max_active_jobs > billing.active_jobs) : [];
    const grid = el('div', { className: 'rc-billing__plans', role: 'region', 'aria-label': 'Danh sách gói đăng tin', tabIndex: 0 },
      el('article', { className: 'rc-billing__plan' },
        el('div', { className: 'rc-billing__stack' }, el('h3', {}, 'Miễn phí'),
          el('p', { className: 'rc-billing__price' }, formatVnd(0))),
        el('ul', {}, el('li', {}, !active && billing.max_active_jobs !== null
          ? `Tối đa ${billing.max_active_jobs} tin hoạt động` : 'Đăng tin theo hạn mức miễn phí')),
        !active && el('span', { className: 'ui-chip ui-chip--muted rc-billing__plan-action' }, 'Gói đang dùng')),
      ...packages.map(plan => el('article', { className: 'rc-billing__plan' },
        el('div', { className: 'rc-billing__stack' },
          el('h3', {}, plan.name),
          el('p', { className: 'rc-billing__price' }, formatVnd(plan.price_vnd),
            el('span', {}, `cho ${plan.duration_days} ngày`))),
        el('ul', {}, el('li', {}, `Tối đa ${plan.max_active_jobs} tin hoạt động`),
          el('li', {}, `Với số tin hiện tại, có thể đăng thêm ${Math.max(0, plan.max_active_jobs - billing.active_jobs)} tin`),
          billing.feature_enabled && el('li', {}, 'Ưu tiên hiển thị 1 tin nổi bật')),
        canBuy && (availablePlans.includes(plan)
          ? button('Chọn gói', () => void load({ action: 'start', package: plan.code }),
            availablePlans.length === 1 ? 'primary' : 'neutral', `Chọn gói: ${plan.name}`)
          : el('p', { className: 'ui-meta' }, 'Hạn mức chưa đủ để đăng thêm tin.')))));

    content.replaceChildren(back());
    if (quotaReached && billing.max_active_jobs !== null && billing.active_jobs >= billing.max_active_jobs) {
      const slotsToFree = billing.active_jobs - billing.max_active_jobs + 1;
      content.append(el('p', { className: 'rc-billing__message', role: 'alert' },
        `Doanh nghiệp đã hết hạn mức (${billing.active_jobs}/${billing.max_active_jobs} tin). Tạm dừng ${slotsToFree} tin đang tuyển để đăng thêm 1 tin.`));
    }
    if (pending) {
      content.append(el('div', { className: 'rc-billing__pending' },
        el('p', {}, 'Bạn có một đơn đang chờ chuyển khoản.'),
        button('Tiếp tục thanh toán', () => show('checkout'), 'primary')));
    } else {
      const notice = active ? `Bạn có thể mua gói khác sau ${formatDateTime(active.active_until)}.`
        : !verified ? 'Xác thực doanh nghiệp để mua gói đăng tin.'
          : !packages.length ? 'Hiện chưa có gói đăng tin mở bán.'
            : !configured ? 'Thanh toán SePay chưa được cấu hình.' : '';
      if (notice) content.append(el('p', { className: 'rc-billing__message' }, notice));
    }
    content.append(grid);
  }

  function checkout(order: NonNullable<PostingBilling['pending']>) {
    const entries: [string, string][] = [];
    if (order.receiving_account) entries.push(['Tài khoản nhận', `${order.bank_code} · ${order.receiving_account}`]);
    entries.push(['Số tiền', formatVnd(order.amount_vnd)], ['Nội dung chuyển khoản', order.payment_code],
      ['Hết hạn', formatDateTime(order.expires_at)]);
    content.replaceChildren(back(),
      el('div', { className: 'rc-billing__stack' }, orderStatus('pending'), el('h3', {}, order.package_name)),
      order.qr_url ? el('img', { className: 'rc-billing__qr', src: order.qr_url, alt: 'Mã VietQR thanh toán', width: 240 })
        : el('p', { className: 'rc-billing__message' }, 'Chế độ thử nghiệm. Dùng mã đơn để mô phỏng giao dịch trong SePay.'),
      details(entries),
      el('p', { className: 'rc-billing__message' }, 'Chuyển đúng số tiền và giữ nguyên nội dung. Chỉ hủy nếu bạn chưa chuyển khoản.'),
      el('div', { className: 'rc-billing__actions' },
        button('Kiểm tra thanh toán', () => void load(), 'primary'),
        button('Hủy đơn', () => void load({ action: 'cancel', order: order.id }), 'tertiary')));
  }

  function render(billing: PostingBilling) {
    if (view === 'plans') {
      heading.textContent = quotaReached && billing.active ? 'Hạn mức đăng tin' : 'Chọn gói đăng tin';
      plans(billing);
    } else if (view === 'checkout' && billing.pending) {
      heading.textContent = 'Thanh toán đơn';
      checkout(billing.pending);
    } else if (typeof view === 'object') {
      const { orderId } = view;
      const order = billing.history.find(item => item.id === orderId);
      heading.textContent = 'Chi tiết giao dịch';
      content.replaceChildren(back(), order ? el('div', { className: 'rc-billing__section' },
        el('h3', {}, order.package_name), orderStatus(order.status),
        details([['Mã đơn', order.payment_code], ['Ngày tạo đơn', formatDateTime(order.created_at)],
          ['Số tiền', formatVnd(order.amount_vnd)]])) : stateBlock('empty', 'Không tìm thấy giao dịch.'));
    } else {
      heading.textContent = 'Thanh toán';
      overview(billing);
    }
  }

  document.addEventListener('visibilitychange', schedulePoll);
  modal.addEventListener('close', () => {
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', schedulePoll);
  }, { once: true });
  void load();
}
