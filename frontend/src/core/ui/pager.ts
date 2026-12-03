import { el } from '../render';
import { TABLE_SIZE, type Page } from '../pagination';

export function renderPager(host: HTMLElement, page: number, total: number, noun: string, change: (page: number) => void, size = TABLE_SIZE) {
  const pages = Math.ceil(total / size);
  const restoreFocus = host.contains(document.activeElement);
  host.classList.add('ui-pager');
  host.hidden = pages <= 1;
  host.replaceChildren();
  if (host.hidden) return;
  const controls = el('div', { className: 'ui-pager__controls' });
  const step = (to: number, label: string, text: string) => {
    const b = el('button', { type: 'button', 'aria-label': label }, text);
    b.disabled = to < 1 || to > pages;
    if (to === page) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => { if (page !== to) change(to); });
    controls.append(b);
  };
  step(page - 1, 'Trang trước', 'Trước');
  let previous = 0;
  for (const n of [...new Set([1, page - 1, page, page + 1, pages])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b)) {
    if (n > previous + 1) controls.append(el('span', { 'aria-hidden': 'true' }, '…'));
    step(n, `Trang ${n}`, String(n));
    previous = n;
  }
  step(page + 1, 'Trang sau', 'Sau');
  host.append(el('p', { 'aria-live': 'polite' }, `Hiển thị ${(page - 1) * size + 1}–${Math.min(page * size, total)} trên ${total}${noun ? ' ' + noun : ''}`), controls);
  if (restoreFocus) host.querySelector<HTMLButtonElement>('[aria-current]')?.focus();
}

export function pagerAfter(list: Element) {
  const nav = el('nav', { className: 'ui-pager', 'aria-label': 'Phân trang', hidden: true });
  list.after(nav);
  return nav;
}

/** One independent list; only the newest filter/page request may update it. */
export function pagedList<T>(list: Element, noun: string, fetch: (page: number) => Promise<Page<T>>,
  display: (result: Page<T>) => void, onError: (error: unknown) => void) {
  const nav = pagerAfter(list);
  let page = 1, version = 0;
  async function load(next = page) {
    const request = ++version;
    try {
      const result = await fetch(next);
      if (request !== version) return;
      page = result.page;
      display(result);
      renderPager(nav, page, result.total, noun, load);
    } catch (error) {
      if (request === version) onError(error);
    }
  }
  return load;
}
