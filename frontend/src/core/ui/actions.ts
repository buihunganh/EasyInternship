import { dialog, toast } from './feedback';

const actions = new WeakMap<Element, () => void>();
export function startActions() {
  document.addEventListener('click', event => {
    const target = (event.target as Element).closest('button,a,[data-demo-click]');
    const action = target && actions.get(target);
    if (!action) return;
    event.preventDefault(); event.stopImmediatePropagation(); action();
  }, true);
}
export function bind(element: Element | null | undefined, action: () => void) {
  if (!element) return;
  (element as HTMLElement).dataset.appControl = 'demo';
  // startActions() only looks for the closest button, link or [data-demo-click]: mark other elements (whole-row
  // clicks on notifications, job cards, conversations, files) so their action runs. A real button or link inside
  // the row is closer and keeps its own behaviour.
  if (!element.matches('button, a')) (element as HTMLElement).dataset.demoClick ??= 'bound';
  actions.set(element, action);
}
export function button(text: string, action: () => void) {
  const el = document.createElement('button'); el.type = 'button'; el.textContent = text;
  el.className = 'demo-button'; bind(el, action); return el;
}
export const esc = (value: string) => value.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const value = (form: HTMLFormElement, name: string) => (form.elements.namedItem(name) as HTMLInputElement)?.value.trim() || '';
export const normal = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replaceAll('đ','d');
export function field(name: string, title: string, initial = '', type = 'text') {
  return `<label>${esc(title)}<input name="${name}" type="${type}" value="${esc(initial)}" required></label>`;
}
export function download(name: string, text: string, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function csv(name: string, rows: string[][]) {
  download(name, '\uFEFF' + rows.map(r=>r.map(s=>'"'+s.replaceAll('"','""')+'"').join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}
export function share(title = 'Chia sẻ', url = location.href) {
  const modal = dialog(title, field('url','Đường dẫn',url), 'Sao chép', () => {
    if (navigator.clipboard) navigator.clipboard.writeText(url).then(()=>toast('Đã sao chép liên kết.')).catch(()=>toast('Hãy chọn và sao chép đường dẫn trong ô liên kết.'));
  });
  modal.querySelector<HTMLInputElement>('input')!.readOnly = true;
}
export function upload(title: string, accept: string, done: (file: File)=>void) {
  return dialog(title, `<label>Chọn tệp<input name="file" type="file" accept="${accept}" required></label>`, 'Sử dụng tệp', form=>{
    const file=(form.elements.namedItem('file') as HTMLInputElement).files?.[0]; if(file)done(file);
  });
}
