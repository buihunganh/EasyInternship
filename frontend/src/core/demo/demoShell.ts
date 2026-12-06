import { dialog, toast } from '../ui/feedback';
import { label, routes, destination } from '../navigation';
import { apply } from '../forms';
import { bind, share } from '../ui/actions';

/** Shown by design buttons that have no real feature behind them yet. Nothing is saved or faked. */
export const NOT_READY = 'Tính năng này đang được phát triển.';

/** Icon ligature spans are decorative for screen readers. */
export function markDecorativeIcons() {
  document.querySelectorAll('.material-symbols-outlined').forEach(icon=>{if(icon.tagName!=='BUTTON'&&icon.getAttribute('role')!=='img')icon.setAttribute('aria-hidden','true');});
}

/** "…" (more_horiz / more_vert) buttons must not submit forms. Modules attach the actual menus. */
export function prepareOptionButtons(page:string){
  if(page==='messages')return; // Conversation menus are owned by the messages module.
  for(const button of document.querySelectorAll<HTMLButtonElement>('button')){
    const icon=button.querySelector('.material-symbols-outlined')?.textContent?.trim();
    if(!['more_horiz','more_vert'].includes(icon || ''))continue;
    button.type='button';button.setAttribute('aria-label','Tùy chọn bài viết');
  }
}

/** The aria-label common controls give a button. Modules that bind a button themselves can call this to match. */
export function controlLabel(b: HTMLButtonElement) {
  const text=label(b), icon=b.querySelector('.material-symbols-outlined')?.textContent?.trim()|| (b.classList.contains('material-symbols-outlined')?b.textContent?.trim():'')||'';
  return b.getAttribute('aria-label')||b.title||text||({'close':'Đóng','edit':'Chỉnh sửa','delete':'Xóa','bookmark':'Lưu','bookmark_border':'Lưu'} as Record<string,string>)[icon]||icon;
}

/**
 * Generic handling for every design-HTML button the modules did not bind, matched by visible label or icon.
 * Buttons created at runtime by modules are never touched (they lack data-design-button).
 * Runs AFTER module page setup: anything a module already bound (data-app-control) is skipped,
 * so a module takes over a button by binding it first.
 */
export function setupCommonControls(page:string) {
  const nativeIds=['toggle-password','toggle-pw','faq-toggle','btn-contact-career','close-modal','cancel-modal','closeDrawerBtn'];
  document.querySelectorAll<HTMLButtonElement>('button').forEach((b,i)=>{
    if(!('designButton' in b.dataset))return; // created by a module, which owns its behaviour
    if(b.dataset.appControl||b.closest('dialog')||b.matches('.role-btn')||nativeIds.includes(b.id))return;
    if(b.type==='submit'&&b.form)return;
    const text=label(b), icon=b.querySelector('.material-symbols-outlined')?.textContent?.trim()|| (b.classList.contains('material-symbols-outlined')?b.textContent?.trim():'')||'', design=b.dataset.designClick||'';
    b.setAttribute('aria-label',controlLabel(b));
    if(/closeApplyModal/.test(design)){b.dataset.generic='close-apply';bind(b,()=>document.getElementById('application-dialog')?.classList.add('hidden'));return;}
    if(/applyModal/.test(design)||/^(Ứng tuyển ngay|Nộp đơn ứng tuyển)$/i.test(text)){b.dataset.generic='apply';bind(b,()=>apply(design.match(/'([^']+)'/)?.[1]));return;}
    if(/Chia sẻ|Xuất liên kết/.test(text)||icon==='share'){b.dataset.generic='share';bind(b,()=>share('Chia sẻ liên kết'));return;}
    if(/Về Công Ty|Hồ sơ công ty|trang tuyển dụng công ty/i.test(text)){b.dataset.generic='nav-company';bind(b,()=>location.assign(routes.company));return;}
    if(/Chi Tiết Công Việc/i.test(text)){b.dataset.generic='scroll-details';bind(b,()=>document.querySelector('main h2')?.scrollIntoView({behavior:'smooth',block:'center'}));return;}
    const href=destination(text);if(href){b.dataset.generic='nav';bind(b,()=>location.assign(href));return;}
    // No real feature behind this button yet: say so instead of faking a result in the browser.
    b.dataset.generic='not-ready';
    bind(b,()=>toast(NOT_READY));
  });
  // Keep informational/footer destinations in the preview instead of sending users to unrelated pages.
  document.querySelectorAll<HTMLAnchorElement>('footer a').forEach(a=>{
    // Only links that still have no destination; real links (help#lien-he, about, terms…) navigate normally
    const text=label(a);if(a.getAttribute('href')==='#')a.dataset.generic='footer-placeholder',bind(a,()=>dialog(text||a.getAttribute('aria-label')||'Thông tin','<p>Internships.io kết nối sinh viên, nhà tuyển dụng và trường đại học.</p><p>Đây là nội dung xem trước. Các chính sách và kênh liên hệ sẽ được hoàn thiện khi nền tảng ra mắt.</p>','Đóng'));
  });
  document.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input,select,textarea').forEach((el,i)=>{
    if(el.labels?.length||el.hasAttribute('aria-label'))return;
    el.setAttribute('aria-label',el.parentElement?.querySelector('label')?.textContent?.trim()||el.getAttribute('placeholder')||el.id||`Trường thông tin ${i+1}`);
  });
}
