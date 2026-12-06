// Side panel: a modal <dialog> that slides in from the right edge (full width on phones) for details that
// belong to the current page, e.g. a recruiting event opened from the home page rail. Closes with ×, Esc or a
// click on the backdrop and gives focus back to the element that opened it. Styles: .app-side-panel in app.css.
import { el } from '../render';

export interface SidePanel {
  root: HTMLDialogElement;
  /** Scrollable body; replace its children to show loading / content / error states. */
  body: HTMLElement;
  /** Sticky footer for the main actions (hidden while empty). */
  footer: HTMLElement;
  close(): void;
}

export function sidePanel(title: string, label = title): SidePanel {
  document.querySelector<HTMLDialogElement>('dialog.app-side-panel[open]')?.close();   // one panel at a time
  const previousFocus = document.activeElement as HTMLElement | null;
  const heading = el('h2', { id: `side-panel-${crypto.randomUUID()}` }, title);
  const closeButton = el('button', { type: 'button', className: 'app-side-panel__close', 'aria-label': 'Đóng' },
    el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'close'));
  const body = el('div', { className: 'app-side-panel__body' });
  const footer = el('div', { className: 'app-side-panel__footer', hidden: true });
  const root = el('dialog', { className: 'app-side-panel', 'aria-label': label },
    el('div', { className: 'app-side-panel__head' }, heading, closeButton), body, footer);
  root.setAttribute('aria-labelledby', heading.id);
  closeButton.addEventListener('click', () => root.close());
  root.addEventListener('click', event => { if (event.target === root) root.close(); });   // the backdrop
  root.addEventListener('close', () => { root.remove(); if (!document.querySelector('dialog[open]')) previousFocus?.focus(); });
  // The footer shows itself as soon as something is put in it
  new MutationObserver(() => { footer.hidden = !footer.childElementCount; }).observe(footer, { childList: true });
  document.body.append(root);
  root.showModal();
  closeButton.focus();
  return { root, body, footer, close: () => root.close() };
}
