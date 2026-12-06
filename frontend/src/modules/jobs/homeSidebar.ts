// Home page side widgets on real data: the signed-in student's profile card (hidden for other roles),
// featured companies (most open jobs) with follow buttons, upcoming published events (each opens a side panel).
import { currentRole } from '../../core/session';
import { publicUrl } from '../../core/supabase';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { renderProfileCard } from '../../core/layout/profileCard';
import { renderRailFooter } from '../../core/layout/siteFooter';
import { companyHref } from '../../core/navigation';
import { requireSignIn } from '../../core/auth';
import { bind } from '../../core/ui/actions';
import { toast } from '../../core/ui/feedback';
import { showError } from '../../core/errors';
import { formatDateTime } from '../../core/format';
import { el, stateBlock } from '../../core/render';
import { sidePanel, type SidePanel } from '../../core/ui/sidePanel';
import {
  cancelEventRegistration, eventDetail, featuredCompanies, followedCompanyIds, myEventTicket, registerForEvent, setFollowing, upcomingEvents,
  type EventDetail,
} from './api';

/** Student profile card on the job list (shared component, same as the community page). */
export async function setupProfileCard() {
  const card = document.querySelector<HTMLElement>('aside.home-filters > [data-auth-only]');
  if (card) await renderProfileCard(card, { roles: ['student'] });   // the job list card is about a student profile
}

/** Section boxes of the right-hand column, found by their heading text. */
function discoveryBox(heading: RegExp) {
  return [...document.querySelectorAll<HTMLElement>('aside.home-discovery > div')].find(d => heading.test(d.firstElementChild?.textContent || ''));
}

function emptyLine(host: HTMLElement, text: string) {
  const p = document.createElement('p');
  p.className = 'jobs-rail-empty';
  p.textContent = text;
  host.replaceChildren(p);
}

export async function setupFeaturedCompanies() {
  const box = discoveryBox(/Doanh nghiệp nổi bật/);
  const list = box?.children[1] as HTMLElement | undefined;
  const template = list?.firstElementChild?.cloneNode(true) as HTMLElement | undefined;
  if (!box || !list || !template) return;
  const all = box.querySelector<HTMLAnchorElement>(':scope > div:first-child a');
  if (all) all.hidden = true;   // there is no company directory page yet
  list.replaceChildren();
  let companies: Awaited<ReturnType<typeof featuredCompanies>>, followed: Set<string>;
  try { [companies, followed] = await Promise.all([featuredCompanies(), followedCompanyIds()]); }
  catch { box.hidden = true; return; }
  if (!companies.length) { emptyLine(list, 'Chưa có doanh nghiệp đang tuyển.'); return; }
  const canFollow = currentRole() === 'student' || currentRole() === null;   // follows belong to students
  list.replaceChildren(...companies.map(c => {
    const row = template.cloneNode(true) as HTMLElement;
    const left = row.firstElementChild as HTMLElement;
    const link = document.createElement('a');
    link.className = left.className; link.href = companyHref(c.id);
    link.append(...left.childNodes); left.replaceWith(link);
    const img = link.querySelector('img');
    if (img) { img.src = publicUrl('company-assets', c.logo_path) || initialsAvatar(c.name); img.alt = c.name; }
    const [name, count] = [...link.querySelectorAll('p')];
    if (name) name.textContent = c.name;
    if (count) count.textContent = `${c.open_jobs} vị trí tuyển`;
    const follow = row.querySelector<HTMLButtonElement>('button');
    if (follow) {
      if (!canFollow) follow.remove();
      else {
        let on = followed.has(c.id);
        const paint = () => { follow.textContent = on ? 'Đang theo dõi' : '+ Theo dõi'; follow.setAttribute('aria-pressed', String(on)); };
        paint();
        bind(follow, async () => {
          if (!requireSignIn()) return;
          try { await setFollowing(c.id, !on); on = !on; paint(); toast(on ? `Đã theo dõi ${c.name}` : `Đã bỏ theo dõi ${c.name}`); }
          catch (error) { showError(error); }
        });
      }
    }
    return row;
  }));
}

export async function setupUpcomingEvents() {
  const box = discoveryBox(/Sự kiện tuyển dụng/);
  const list = box?.children[1] as HTMLElement | undefined;
  const templates = [...(list?.children ?? [])].map(e => e.cloneNode(true) as HTMLElement);
  if (!box || !list || !templates.length) return;
  list.replaceChildren();
  let events: Awaited<ReturnType<typeof upcomingEvents>>;
  try { events = await upcomingEvents(); }
  catch { box.hidden = true; return; }
  if (!events.length) { box.hidden = true; return; }   // an empty card is noise: hide the whole "Sự kiện tuyển dụng sắp tới" box
  // Each event opens a side panel on this page (details + register / ticket) instead of leaving the job list
  list.replaceChildren(...events.map((e, i) => {
    const template = templates[i % templates.length];
    const item = document.createElement('button');
    item.type = 'button';
    item.className = template.className;
    item.append(...[...template.childNodes].map(n => n.cloneNode(true)));
    const [title, meta] = [...item.querySelectorAll('p')];
    const uni = e.university as { name?: string; short_name?: string } | null;
    if (title) title.textContent = e.title;
    if (meta) meta.textContent = [formatDateTime(e.starts_at), e.is_virtual ? 'Trực tuyến' : e.location, uni?.short_name || uni?.name].filter(Boolean).join(' • ');
    item.setAttribute('aria-haspopup', 'dialog');
    item.setAttribute('aria-label', `${e.title} — xem chi tiết sự kiện`);
    bind(item, () => openEventPanel(e.id));
    return item;
  }));
}

const dayFormat = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit' });
const monthFormat = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', month: 'numeric' });
const icon = (name: string) => el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);

/** Event details in a side panel: date, organizer, time, place, capacity, description and the student's actions. */
async function openEventPanel(eventId: string) {
  const panel = sidePanel('Chi tiết sự kiện');
  panel.body.replaceChildren(stateBlock('loading'));
  let event: EventDetail | null;
  try { event = await eventDetail(eventId); } catch (error) { showError(error, panel.body); return; }
  if (!event) { panel.body.replaceChildren(stateBlock('empty', 'Sự kiện không còn tồn tại.')); return; }
  const e = event;
  const uni = e.university as { name: string; short_name: string | null; logo_path: string | null } | null;
  const start = new Date(e.starts_at);
  const ended = e.status === 'completed' || new Date(e.ends_at) < new Date();
  const fact = (name: string, text: string) => el('li', {}, icon(name), el('span', {}, text));
  panel.body.replaceChildren(el('article', { className: 'jobs-event-panel' },
    el('div', { className: 'jobs-event-panel__top' },
      el('div', { className: 'jobs-event-panel__date', 'aria-hidden': 'true' }, el('span', {}, `Th.${monthFormat.format(start)}`), el('strong', {}, dayFormat.format(start))),
      el('div', {},
        el('div', { className: 'ui-pills' }, el('span', { className: 'ui-chip ui-chip--neutral' }, e.is_virtual ? 'Trực tuyến' : 'Trực tiếp'),
          e.status === 'cancelled' ? el('span', { className: 'ui-chip ui-chip--danger' }, 'Đã hủy') : ended ? el('span', { className: 'ui-chip ui-chip--neutral' }, 'Đã kết thúc') : null),
        el('h3', { className: 'jobs-event-panel__title' }, e.title),
        uni ? el('p', { className: 'ui-meta' }, `Tổ chức bởi ${uni.name}`) : null)),
    el('ul', { className: 'jobs-event-panel__facts' },
      fact('schedule', `${formatDateTime(e.starts_at)} – ${formatDateTime(e.ends_at)}`),
      fact(e.is_virtual ? 'videocam' : 'location_on', e.is_virtual ? 'Trực tuyến (link gửi qua email cho người đăng ký)' : e.location || 'Địa điểm đang cập nhật'),
      e.capacity ? fact('group', `Giới hạn ${e.capacity} người`) : null),
    el('h4', { className: 'jobs-event-panel__label' }, 'Giới thiệu'),
    el('p', { className: 'jobs-event-panel__desc' }, e.description || 'Ban tổ chức chưa cập nhật mô tả.'),
    e.organizer_university_id ? el('a', { className: 'ui-link', href: `/pages/university/?id=${encodeURIComponent(e.organizer_university_id)}` }, `Xem trang ${uni?.short_name || 'của trường'}`) : null));
  if (!ended && e.status === 'published') await renderEventActions(e, panel);
}

/** Footer actions: guests and students register (or see / cancel their ticket); other roles just read. */
async function renderEventActions(e: EventDetail, panel: SidePanel) {
  const role = currentRole();
  if (role && role !== 'student') return;
  const ticket = role === 'student' ? await myEventTicket(e.id).catch(() => null) : null;
  if (!panel.root.open) return;
  if (ticket) {
    panel.body.append(el('div', { className: 'jobs-event-panel__ticket' },
      el('span', { className: 'ui-meta' }, 'Vé tham dự của bạn'), el('strong', {}, ticket.ticket_code),
      el('span', { className: 'ui-meta' }, ticket.checked_in_at ? `Đã điểm danh lúc ${formatDateTime(ticket.checked_in_at)}` : 'Xuất trình mã vé này tại quầy điểm danh.')));
    if (ticket.checked_in_at) return;
    const cancel = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral' }, 'Hủy đăng ký');
    cancel.addEventListener('click', async () => {
      if (!confirm('Hủy đăng ký sự kiện này?')) return;
      cancel.disabled = true;
      try { await cancelEventRegistration(e.id); toast('Đã hủy đăng ký.'); panel.close(); void openEventPanel(e.id); }
      catch (error) { showError(error); cancel.disabled = false; }
    });
    panel.footer.replaceChildren(cancel);
    return;
  }
  const register = el('button', { type: 'button', className: 'ui-btn ui-btn--primary' }, 'Đăng ký tham gia');
  register.addEventListener('click', async () => {
    if (!requireSignIn()) return;
    register.disabled = true; register.setAttribute('aria-busy', 'true');
    try { await registerForEvent(e.id); toast('Đăng ký thành công!'); panel.close(); void openEventPanel(e.id); }
    catch (error) { showError(error); register.disabled = false; register.removeAttribute('aria-busy'); }
  });
  panel.footer.replaceChildren(register);
}

/** LinkedIn-style footer links at the bottom of the right rail (hides the page footer on wide screens). */
export function setupRailFooter() {
  // "Cẩm nang & Công cụ thi tuyển" (interview practice, verified skill badges) has no feature behind it yet.
  const careerPrep = discoveryBox(/Cẩm nang/);
  if (careerPrep) careerPrep.hidden = true;
  const rail = document.querySelector<HTMLElement>('aside.home-discovery');
  if (rail) renderRailFooter(rail);
}
