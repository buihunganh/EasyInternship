// Company page (?id=<uuid>; employers without an id see their own company), LinkedIn pattern:
// top card (cover, logo, name, tagline, "ngành · trụ sở · người theo dõi · quy mô", follow / jobs / share / report),
// then tabs that each show one panel, kept in the URL hash so they can be linked and use the browser's back button:
//   #home   Trang chủ   overview excerpt, hiring numbers, latest jobs, latest posts, intern reviews
//   #about  Giới thiệu  description, facts (website, industry, size, HQ, founded), mission/vision, programme, map
//   #posts  Bài đăng    community posts about the company + its team's posts (company_posts), filtered by type
//   #jobs   Việc làm    every open job, paged (search_jobs)
//   #people Mọi người   the recruiting team (company_people) and the mentors listed in the company profile
import { pagedList } from '../../core/ui/pager';
import { TABLE_SIZE } from '../../core/pagination';
import { requireSignIn } from '../../core/auth';
import { companyHref, jobHref, routes } from '../../core/navigation';
import { toast } from '../../core/ui/feedback';
import { bind, share } from '../../core/ui/actions';
import { reportContent } from '../../core/report';
import { currentRole } from '../../core/session';
import { publicUrl } from '../../core/supabase';
import { myCompanies, savedJobIds, setJobSaved } from '../../core/accountApi';
import { showError } from '../../core/errors';
import { formatDate, formatStipend, relativeTime, workTypeLabel } from '../../core/format';
import { el, showState, stateBlock, verifiedBadge } from '../../core/render';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { renderRailFooter } from '../../core/layout/siteFooter';
import type { CompanyProfile } from '../../core/models';
import {
  companyPeople, companyPosts, companyRating, companyReviews, companyStipends, getCompany, isFollowing, searchJobs,
  setFollowing, similarCompanies, type CompanyDetail, type CompanyPerson, type CompanyPost, type JobHit, type PostType,
} from './api';
import { deadlineClock } from './jobSearch';

type Tab = 'home' | 'about' | 'posts' | 'jobs' | 'people';
const TABS: Tab[] = ['home', 'about', 'posts', 'jobs', 'people'];
type Rating = { review_count: number | null; avg_rating: number | null } | null;
type Reviews = Awaited<ReturnType<typeof companyReviews>>;

const postTypeLabel: Record<PostType, string> = { experience: 'Chia sẻ kinh nghiệm', question: 'Hỏi đáp', review: 'Review công ty', document: 'Tài liệu' };
const memberRoleLabel: Record<string, string> = { owner: 'Quản lý doanh nghiệp', admin: 'Quản lý tuyển dụng', recruiter: 'Nhà tuyển dụng' };
const POSTS_PAGE = 5;

const icon = (name: string) => el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);
const card = (title: string, ...children: (Node | string | null | false)[]) =>
  el('section', { className: 'ui-card ui-card--form jobs-co-section' }, el('h2', { className: 'jobs-co-section__title' }, title), ...children);
/** Footer link of a home card that opens another tab ("Xem tất cả việc làm →"). */
const moreLink = (tab: Tab, text: string) => el('a', { className: 'jobs-co-more', href: `#${tab}` }, text, icon('arrow_forward'));
const siteLabel = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');
const stars = (rating: number) => el('span', { className: 'jobs-co-stars', 'aria-label': `${rating}/5` },
  ...[1, 2, 3, 4, 5].map(i => el('span', { className: `material-symbols-outlined${i > rating ? ' is-off' : ''}`, 'aria-hidden': 'true' }, 'star')));

function notFound() {
  const main = document.querySelector<HTMLElement>('main')!;
  main.replaceChildren(el('div', { className: 'ei-page ei-page-narrow' },
    stateBlock('empty', 'Không tìm thấy doanh nghiệp.'), el('a', { className: 'ei-button ei-button-primary', href: routes.jobs }, 'Xem việc làm')));
}

// --- Top card ------------------------------------------------------------------------------------
function fillHero(company: CompanyDetail, profile: CompanyProfile) {
  document.title = `${company.name} | Internship`;
  const h1 = document.getElementById('co-name')!;
  h1.textContent = company.name;
  if (company.verification_status === 'verified') h1.append(verifiedBadge());
  const cover = document.getElementById('co-cover');
  if (cover && company.cover_path) cover.style.backgroundImage = `url('${publicUrl('company-assets', company.cover_path)}')`;
  const logo = document.getElementById('co-logo');
  if (logo) { logo.style.backgroundImage = `url("${publicUrl('company-assets', company.logo_path) || initialsAvatar(company.name)}")`; logo.setAttribute('aria-label', `Logo ${company.name}`); }
  const tagline = document.getElementById('co-tagline')!;
  tagline.textContent = profile.tagline || (company.description ?? '').split(/(?<=\.)\s/)[0] || '';
  tagline.hidden = !tagline.textContent;
  // LinkedIn's meta line: industry · headquarters · followers · company size
  const industry = (company.industry as { name: string } | null)?.name;
  const parts = [industry, company.city, `${company.follower_count.toLocaleString('vi-VN')} người theo dõi`, company.company_size ? `${company.company_size} nhân viên` : null].filter(Boolean) as string[];
  document.getElementById('co-meta')!.replaceChildren(...parts.map(p => el('span', {}, p)));   // jobs.css draws the dots
}

function setJobTotal(total: number) {
  document.getElementById('co-jobs-count')!.textContent = String(total);
  document.getElementById('co-jobs-chip')!.textContent = `${total} vị trí đang mở`;
}

// --- Job rows (home + jobs tab) ------------------------------------------------------------------
function jobRow(job: JobHit, saved: Set<string>, companyLogo: string) {
  const save = el('button', { className: 'ui-btn ui-btn--icon', type: 'button', title: 'Lưu tin' }, icon('bookmark_border'));
  const clock = deadlineClock(job.deadline);
  const skills = job.skills.length ? el('span', { className: 'jobs-row__skills' }, job.skills.slice(0, 3).join(' · ')) : null;
  const logo = el('div', { className: 'ui-logo jobs-row__logo jobs-co-rowlogo', 'aria-hidden': 'true' });
  logo.style.backgroundImage = `url("${companyLogo}")`;
  const row = el('article', { className: 'ui-row jobs-row' },
    logo,
    el('div', { className: 'ui-row__body' },
      el('h3', { className: 'ui-row__title jobs-row__title' }, el('a', { href: jobHref(job.id) }, job.title)),
      el('p', { className: 'ui-row__subtitle jobs-row__place' }, `${job.city ?? 'Toàn quốc'} · ${workTypeLabel[job.work_type] ?? job.work_type}`),
      el('p', { className: 'ui-meta jobs-row__meta' }, el('span', { className: 'jobs-row__stipend' }, formatStipend(job.stipend_min, job.stipend_max)),
        el('span', {}, job.deadline ? `Hạn nộp: ${formatDate(job.deadline)}` : `Đăng ${relativeTime(job.published_at)}`)),
      clock || skills ? el('div', { className: 'jobs-row__foot' }, clock, skills) : null),
    el('div', { className: 'ui-row__actions' }, save));
  row.dataset.jobId = job.id;
  const render = () => {
    const on = saved.has(job.id);
    save.setAttribute('aria-pressed', String(on)); save.setAttribute('aria-label', on ? 'Bỏ lưu tin' : 'Lưu tin');
    save.querySelector('span')!.textContent = on ? 'bookmark' : 'bookmark_border';
  };
  bind(save, async () => {
    if (!requireSignIn() || currentRole() !== 'student') return;
    const next = !saved.has(job.id);
    try { await setJobSaved(job.id, next); next ? saved.add(job.id) : saved.delete(job.id); render(); toast(next ? 'Đã lưu tin.' : 'Đã bỏ lưu tin.'); }
    catch (error) { showError(error); }
  });
  render();
  bind(row, () => location.assign(jobHref(job.id)));
  return row;
}

// --- Posts (home + posts tab) --------------------------------------------------------------------
function postCard(post: CompanyPost, companyId: string) {
  const name = post.author_name || 'Ẩn danh';
  const avatar = (post.author_avatar_path && publicUrl('avatars', post.author_avatar_path)) || initialsAvatar(post.is_anonymous ? '?' : name);
  const note = post.from_team ? el('span', { className: 'ui-chip ui-chip--neutral' }, 'Thành viên công ty')
    : post.company_id === companyId && post.type !== 'review' ? el('span', {}, 'Nhắc đến công ty') : null;
  return el('article', { className: 'jobs-co-post' },
    el('header', { className: 'jobs-co-post__head' },
      el('img', { className: 'ui-avatar', src: avatar, alt: '' }),
      el('div', { className: 'jobs-co-post__who' },
        el('strong', {}, name),
        el('span', { className: 'ui-meta' }, el('span', {}, relativeTime(post.created_at)), el('span', {}, postTypeLabel[post.type]), note)),
      post.type === 'review' && post.rating ? stars(post.rating) : null),
    post.title ? el('h3', { className: 'jobs-co-post__title' }, post.title) : null,
    el('p', { className: 'jobs-co-post__body' }, post.body),
    post.tags.length ? el('div', { className: 'ui-pills' }, ...post.tags.slice(0, 4).map(t => el('span', { className: 'ui-chip ui-chip--neutral' }, `#${t}`))) : null,
    el('footer', { className: 'jobs-co-post__foot' },
      el('span', { className: 'ui-meta' }, `${post.like_count} lượt thích · ${post.comment_count} bình luận`),
      el('a', { className: 'ui-link', href: `/pages/community/?post=${encodeURIComponent(post.id)}` }, 'Xem bài viết')));
}

// --- Reviews (home) --------------------------------------------------------------------------------
function reviewsCard(reviews: Reviews, rating: Rating) {
  const score = rating?.review_count && rating.avg_rating != null
    ? el('div', { className: 'jobs-co-score' }, el('span', { className: 'jobs-co-score__value' }, String(rating.avg_rating)), icon('star'))
    : null;
  const list = el('div', { className: 'ui-list jobs-co-review-list' });
  if (!reviews.length) list.append(stateBlock('empty', 'Chưa có đánh giá. Chỉ thực tập sinh đã nhận việc tại công ty mới có thể viết đánh giá.'));
  else list.append(...reviews.map(r => {
    const name = r.author_name ?? 'Ẩn danh';
    return el('div', { className: 'jobs-co-review' },
      el('div', { className: 'jobs-co-review__head' },
        el('div', { className: 'jobs-co-review__who' },
          el('div', { className: 'ui-avatar' }, name.split(/\s+/).slice(-2).map(w => w[0]).join('').toUpperCase()),
          el('div', {}, el('div', { className: 'jobs-co-review__name' }, name), el('div', { className: 'jobs-co-review__meta' }, r.title || relativeTime(r.created_at)))),
        stars(r.rating ?? 0)),
      el('p', { className: 'jobs-co-review__body' }, `"${r.body}"`));
  }));
  return el('section', { className: 'ui-card ui-card--form jobs-co-section jobs-co-reviews' },
    el('div', { className: 'jobs-co-section__head' }, el('h2', { className: 'jobs-co-section__title' }, 'Đánh giá từ thực tập sinh'), score), list);
}

// --- About -------------------------------------------------------------------------------------------
function aboutPanel(company: CompanyDetail, profile: CompanyProfile) {
  const industry = (company.industry as { name: string } | null)?.name;
  const facts: [string, Node | string | null | undefined][] = [
    ['Trang web', company.website ? el('a', { className: 'ui-link', href: company.website, target: '_blank', rel: 'noopener noreferrer' }, siteLabel(company.website)) : null],
    ['Ngành', industry],
    ['Quy mô công ty', company.company_size ? `${company.company_size} nhân viên` : null],
    ['Trụ sở chính', company.address || company.city],
    ['Năm thành lập', company.founded_year ? String(company.founded_year) : null],
    ['Xác thực', company.verification_status === 'verified' ? 'Đã xác thực giấy phép kinh doanh' : null],
  ];
  const overview = card('Tổng quan',
    el('p', { className: 'jobs-co-prose' }, company.description || 'Doanh nghiệp chưa cập nhật giới thiệu.'),
    el('dl', { className: 'jobs-co-facts' }, ...facts.filter(([, v]) => v).map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v!)))));
  const pair = [profile.mission && ['Sứ mệnh', profile.mission], profile.vision && ['Tầm nhìn', profile.vision]].filter(Boolean) as [string, string][];
  if (pair.length) overview.append(el('div', { className: 'jobs-co-pair' }, ...pair.map(([t, v]) =>
    el('div', { className: 'jobs-co-pair__item' }, el('h3', { className: 'jobs-co-pair__title' }, t), el('p', {}, v)))));

  const sections: HTMLElement[] = [overview];
  const highlights = profile.culture ?? [];
  if (profile.program?.title || profile.program?.description || highlights.length) {
    sections.push(card(profile.program?.title || 'Chương trình thực tập',
      profile.program?.description ? el('p', { className: 'jobs-co-prose' }, profile.program.description) : null,
      highlights.length ? el('div', { className: 'jobs-co-highlights' }, ...highlights.map(text =>
        el('div', { className: 'jobs-co-highlight' }, icon('check'), el('div', {}, el('h4', { className: 'jobs-co-highlight__title' }, text))))) : null));
  }
  const address = company.address || company.city;
  if (address) {
    const query = encodeURIComponent(address);
    sections.push(card('Địa điểm',
      el('p', { className: 'jobs-co-prose' }, profile.office ? `${profile.office} — ${address}` : address),
      el('iframe', { className: 'jobs-co-map', title: `Bản đồ ${company.name}`, loading: 'lazy', referrerPolicy: 'no-referrer-when-downgrade', src: `https://www.google.com/maps?q=${query}&output=embed` }),
      el('a', { className: 'ui-link', href: `https://www.google.com/maps/search/?api=1&query=${query}`, target: '_blank', rel: 'noopener noreferrer' }, 'Chỉ đường')));
  }
  return sections;
}

// --- People ------------------------------------------------------------------------------------------
function personCard(name: string, title: string, sub: string | null, avatar: string, badge?: string) {
  return el('div', { className: 'jobs-co-person' },
    el('img', { className: 'ui-avatar jobs-co-person__avatar', src: avatar, alt: '' }),
    el('strong', { className: 'jobs-co-person__name' }, name),
    el('span', { className: 'jobs-co-person__title' }, title),
    sub ? el('span', { className: 'ui-meta' }, sub) : null,
    badge ? el('span', { className: 'ui-chip ui-chip--neutral' }, badge) : null);
}

function peoplePanel(company: CompanyDetail, profile: CompanyProfile, people: CompanyPerson[]) {
  const team = card(`Đội ngũ tuyển dụng của ${company.name}`,
    people.length
      ? el('div', { className: 'jobs-co-people' }, ...people.map(p => personCard(p.contact_name || p.full_name || 'Thành viên', p.position_title || memberRoleLabel[p.member_role] || 'Thành viên',
          p.department, publicUrl('avatars', p.avatar_path) || initialsAvatar(p.full_name || 'TV'))))
      : stateBlock('empty', 'Doanh nghiệp chưa giới thiệu thành viên nào.'));
  const mentors = profile.mentors ?? [];
  const sections = [team];
  if (mentors.length) sections.push(card('Mentor đồng hành cùng thực tập sinh',
    el('div', { className: 'jobs-co-people' }, ...mentors.map(m => personCard(m.name, m.title || 'Mentor', null, initialsAvatar(m.name), m.expertise)))));
  return sections;
}

// --- Right rail ---------------------------------------------------------------------------------------
async function fillRail(company: CompanyDetail, profile: CompanyProfile) {
  const contact = document.getElementById('co-contact')!;
  const row = (name: string, title: string, value: Node | string) => el('div', { className: 'jobs-co-contact__row' }, icon(name), el('div', {}, el('strong', {}, `${title} `), value));
  const rows = [
    company.address || company.city ? row('location_on', 'Địa chỉ:', company.address || company.city!) : null,
    company.website ? row('language', 'Website:', el('a', { className: 'ui-link', href: company.website, target: '_blank', rel: 'noopener noreferrer' }, siteLabel(company.website))) : null,
    profile.hr_email ? row('mail', 'Phụ trách tuyển sinh viên:', el('a', { className: 'ui-link', href: `mailto:${profile.hr_email}` }, profile.hr_email)) : null,
    profile.hotline ? row('call', 'Hotline nhân sự:', profile.hotline) : null,
  ].filter((n): n is HTMLDivElement => !!n);
  contact.replaceChildren(...(rows.length ? rows : [el('p', { className: 'ui-meta' }, 'Doanh nghiệp chưa cập nhật thông tin liên hệ.')]));
  if (profile.hr_email) contact.after(el('a', { className: 'ui-btn ui-btn--neutral ui-btn--sm ui-btn--block', href: `mailto:${profile.hr_email}?subject=[Internship] Liên hệ tư vấn thực tập` }, 'Gửi email kết nối HR'));

  const peersBox = document.getElementById('co-peers')!;
  try {
    const peers = await similarCompanies(company);
    if (!peers.length) return;
    peersBox.querySelector('.jobs-peer-list')!.replaceChildren(...peers.map(peer => {
      const peerLogo = publicUrl('company-assets', peer.logo_path);
      const badge = el('div', { className: 'ui-logo ui-logo--sm jobs-peer__badge' }, peerLogo ? '' : peer.name.split(/\s+/)[0].slice(0, 4).toUpperCase());
      if (peerLogo) badge.style.backgroundImage = `url("${peerLogo}")`;
      const a = el('a', { className: 'jobs-peer', href: companyHref(peer.id) },
        el('div', { className: 'jobs-peer__main' }, badge, el('div', {}, el('div', { className: 'jobs-peer__name' }, peer.name), el('div', { className: 'jobs-peer__meta' }, `${peer.open_jobs} vị trí thực tập mở`))),
        icon('chevron_right'));
      a.dataset.appControl = 'peer-company';
      return a;
    }));
    peersBox.hidden = false;
  } catch { /* the rail works without peers */ }
}

// --- Actions ------------------------------------------------------------------------------------------
function wireActions(company: CompanyDetail) {
  const follow = document.getElementById('btn-follow') as HTMLButtonElement;
  const followText = document.getElementById('txt-follow')!;
  let following = false;
  const render = () => {
    followText.textContent = following ? 'Đang theo dõi' : 'Theo dõi';
    follow.querySelector('.material-symbols-outlined')!.textContent = following ? 'check' : 'add';
    follow.setAttribute('aria-pressed', String(following));
    follow.className = `ui-btn ${following ? 'ui-btn--secondary' : 'ui-btn--primary'}`;
  };
  if (currentRole() === 'employer' || currentRole() === 'admin') follow.hidden = true;
  isFollowing(company.id).then(v => { following = v; render(); }).catch(() => {});
  bind(follow, async () => {
    if (!requireSignIn()) return;
    try { await setFollowing(company.id, !following); following = !following; render(); toast(following ? `Đã theo dõi ${company.name}.` : 'Đã bỏ theo dõi.'); }
    catch (error) { showError(error); }
  });
  bind(document.getElementById('btn-share'), () => share('Chia sẻ trang công ty', location.origin + companyHref(company.id)));
  bind(document.getElementById('btn-report'), () => reportContent(company.name, { type: 'company', id: company.id }));
}

// --- Tabs ---------------------------------------------------------------------------------------------
function setupTabs(onShow: (tab: Tab) => void) {
  const tabs = TABS.map(t => document.getElementById(`tab-${t}`) as HTMLAnchorElement);
  const current = (): Tab => { const h = location.hash.slice(1) as Tab; return TABS.includes(h) ? h : 'home'; };
  const show = () => {
    const tab = current();
    tabs.forEach((a, i) => { const on = TABS[i] === tab; a.setAttribute('aria-selected', String(on)); a.tabIndex = on ? 0 : -1; });
    TABS.forEach(t => { document.getElementById(`panel-${t}`)!.hidden = t !== tab; });
    onShow(tab);
  };
  // Arrow keys move between tabs (WAI-ARIA tabs pattern)
  document.querySelector('.jobs-co-tabs')?.addEventListener('keydown', e => {
    const key = (e as KeyboardEvent).key;
    if (key !== 'ArrowRight' && key !== 'ArrowLeft') return;
    const i = TABS.indexOf(current());
    const next = TABS[(i + (key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    location.hash = next;
    document.getElementById(`tab-${next}`)?.focus();
  });
  window.addEventListener('hashchange', () => {
    show();
    document.querySelector('.jobs-co-top')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  show();
}

export async function setupCompanyPage() {
  let id = new URLSearchParams(location.search).get('id');
  if (!id && currentRole() === 'employer') id = (await myCompanies().catch(() => []))[0]?.company.id ?? null;
  if (!id) { notFound(); return; }
  let found: CompanyDetail | null = null;
  try { found = await getCompany(id); } catch (error) { showError(error); }
  if (!found) { notFound(); return; }
  const company = found;
  const profile = (company.profile ?? {}) as CompanyProfile;
  fillHero(company, profile);
  wireActions(company);
  const rail = document.querySelector<HTMLElement>('.jobs-company-rail');
  if (rail) renderRailFooter(rail);

  const logo = publicUrl('company-assets', company.logo_path) || initialsAvatar(company.name);
  const panel = (tab: Tab) => document.getElementById(`panel-${tab}`)!;

  // Jobs tab: every open job, paged. Its first page also feeds the home tab.
  const jobList = document.getElementById('co-job-list')!;
  const fetchJobs = async (page: number) => {
    const rows = await searchJobs({ p_company_id: company.id, p_limit: TABLE_SIZE, p_offset: (page - 1) * TABLE_SIZE, p_sort: 'newest' });
    const saved = currentRole() === 'student' ? await savedJobIds(rows.map(j => j.id)) : new Set<string>();
    return { rows, total: Number(rows[0]?.total_count ?? 0), saved };
  };
  const firstJobs = fetchJobs(1);
  const loadJobs = pagedList(jobList, 'vị trí', async page => {
    const result = page === 1 ? await firstJobs : await fetchJobs(page);
    return { rows: result.rows.map(job => ({ job, saved: result.saved })), total: result.total, page };
  }, ({ rows, total }) => {
    setJobTotal(total);
    if (!rows.length) jobList.replaceChildren(stateBlock('empty', 'Doanh nghiệp chưa có vị trí nào đang tuyển.'));
    else jobList.replaceChildren(...rows.map(({ job, saved }) => jobRow(job, saved, logo)));
  }, error => showError(error, jobList));

  // Posts tab: type filter chips + paged list, built on first visit
  let postType: PostType | null = null;
  let postsReady = false;
  function setupPosts() {
    if (postsReady) return;
    postsReady = true;
    const list = el('div', { className: 'jobs-co-post-list', 'aria-live': 'polite' });
    const chips = el('div', { className: 'ui-pills', role: 'group', 'aria-label': 'Lọc bài đăng' });
    const options: [PostType | null, string][] = [[null, 'Tất cả'], ['experience', 'Chia sẻ kinh nghiệm'], ['question', 'Hỏi đáp'], ['review', 'Review công ty'], ['document', 'Tài liệu']];
    const load = pagedList(list, 'bài đăng', page => companyPosts(company.id, postType, page, POSTS_PAGE),
      ({ rows }) => {
        if (rows.length) list.replaceChildren(...rows.map(p => postCard(p, company.id)));
        else showState(list, 'empty', postType ? 'Chưa có bài đăng nào thuộc loại này.' : `Chưa có bài đăng nào về ${company.name}. Bài viết của đội ngũ tuyển dụng và review từ thực tập sinh sẽ hiện ở đây.`);
      }, error => showError(error, list));
    for (const [value, text] of options) {
      const chip = el('button', { type: 'button', className: 'ui-pill', 'aria-pressed': String(value === postType) }, text);
      bind(chip, () => {
        postType = value;
        chips.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === chip)));
        void load(1);
      });
      chips.append(chip);
    }
    panel('posts').replaceChildren(el('section', { className: 'ui-card ui-card--form jobs-co-section' },
      el('div', { className: 'jobs-co-section__head' }, el('h2', { className: 'jobs-co-section__title' }, 'Bài đăng'),
        el('a', { className: 'ui-link', href: routes.community }, 'Mở Cộng đồng')),
      chips, list));
    showState(list, 'loading');
    void load(1);
  }

  // People tab: loaded on first visit
  let peopleReady = false;
  async function setupPeople() {
    if (peopleReady) return;
    peopleReady = true;
    const host = panel('people');
    showState(host, 'loading');
    try { host.replaceChildren(...peoplePanel(company, profile, await companyPeople(company.id))); }
    catch (error) { peopleReady = false; showError(error, host); }
  }

  // Home tab: overview excerpt + numbers, latest jobs, latest posts, reviews
  async function setupHome() {
    const host = panel('home');
    showState(host, 'loading');
    const [stipends, rating, reviews, jobs, posts] = await Promise.all([
      companyStipends(company.id).catch(() => [] as number[]),
      companyRating(company.id).catch(() => null),
      companyReviews(company.id).catch(() => [] as Reviews),
      firstJobs.catch(() => ({ rows: [] as JobHit[], total: 0, saved: new Set<string>() })),
      companyPosts(company.id, null, 1, 2).catch(() => ({ rows: [] as CompanyPost[], total: 0, page: 1 })),
    ]);
    setJobTotal(jobs.total);
    const stats: [string, string][] = [
      [String(jobs.total), 'Vị trí thực tập đang mở'],
      [company.follower_count.toLocaleString('vi-VN'), 'Người theo dõi'],
      [stipends.length ? `${Math.min(...stipends) / 1e6} - ${Math.max(...stipends) / 1e6} tr` : '—', 'Trợ cấp thực tập hàng tháng'],
      [rating?.review_count ? `${rating.avg_rating} / 5.0` : '—', `Đánh giá từ thực tập sinh (${rating?.review_count ?? 0} lượt)`],
    ];
    const overview = card('Tổng quan',
      el('p', { className: 'jobs-co-prose jobs-co-clamp' }, company.description || 'Doanh nghiệp chưa cập nhật giới thiệu.'),
      el('dl', { className: 'jobs-co-stats' }, ...stats.map(([v, k]) => el('div', {}, el('dt', {}, k), el('dd', {}, v)))),
      moreLink('about', 'Xem tất cả thông tin'));
    const latestJobs = el('section', { className: 'ui-card ui-card--flush jobs-co-jobs' },
      el('div', { className: 'jobs-co-jobs__head' }, el('h2', { className: 'jobs-co-section__title' }, 'Việc làm mới nhất')),
      el('div', { className: 'ui-list jobs-co-jobs__list' }, ...(jobs.rows.length ? jobs.rows.slice(0, 3).map(job => jobRow(job, jobs.saved, logo))
        : [stateBlock('empty', 'Doanh nghiệp chưa có vị trí nào đang tuyển.')])),
      jobs.total ? el('div', { className: 'jobs-co-card-foot' }, moreLink('jobs', `Xem tất cả ${jobs.total} việc làm`)) : null);
    const sections: HTMLElement[] = [overview, latestJobs];
    if (posts.rows.length) sections.push(el('section', { className: 'ui-card ui-card--form jobs-co-section' },
      el('h2', { className: 'jobs-co-section__title' }, 'Bài đăng gần đây'),
      el('div', { className: 'jobs-co-post-list' }, ...posts.rows.map(p => postCard(p, company.id))),
      moreLink('posts', 'Xem tất cả bài đăng')));
    sections.push(reviewsCard(reviews, rating));
    host.replaceChildren(...sections);
  }

  panel('about').replaceChildren(...aboutPanel(company, profile));
  setupTabs(tab => {
    if (tab === 'posts') setupPosts();
    if (tab === 'people') void setupPeople();
  });
  // The jobs list is filled up front (it shares the first page with the home tab), so links and tests find it
  await Promise.all([setupHome(), loadJobs(), fillRail(company, profile)]);
}
