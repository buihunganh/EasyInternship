import { pagedList } from '../../core/ui/pager';
// My Applications (Phase 6): status chips + "NTD đã xem CV" badge, timeline from application_status_history,
// interview RSVP (accept / propose new time / decline), offer accept / decline (reason required),
// withdraw while under review. Plus saved jobs and job alerts tabs. ?id=<application> opens one.
import { dialog, toast } from '../../core/ui/feedback';
import { bind } from '../../core/ui/actions';
import { companyHref, jobHref, routes } from '../../core/navigation';
import { listSavedJobs, setJobSaved } from '../../core/accountApi';
import { showError } from '../../core/errors';
import { formatDate, formatDateTime, formatVnd, relativeTime, workTypeLabel } from '../../core/format';
import { el, stateBlock } from '../../core/render';
import { publicUrl } from '../../core/supabase';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { bindLocationSelects } from '../../core/locations';
import {
  applicationCount, applicationPage, createAlert, deleteAlert, listAlerts, listApplications, listIndustries, offerLetterUrl, respondInterview, respondOffer,
  setAlertActive, statusHistory, withdraw, getInternshipReport, submitInternshipReport, type MyApplication,
} from './api';

export const applicationStatusLabel: Record<string, string> = {
  applied: 'Đã nộp đơn', cv_viewed: 'NTD đã xem CV', shortlisted: 'Qua vòng hồ sơ', interviewing: 'Đang phỏng vấn',
  offered: 'Có thư mời nhận việc', hired: 'Đã nhận việc', rejected: 'Không phù hợp', withdrawn: 'Đã rút đơn', offer_declined: 'Đã từ chối offer',
};
const underReview = ['applied', 'cv_viewed', 'shortlisted', 'interviewing'];
const closed = ['hired', 'rejected', 'withdrawn', 'offer_declined'];
const rsvpLabel: Record<string, string> = { pending: 'Chờ bạn xác nhận', accepted: 'Bạn đã xác nhận', reschedule_requested: 'Bạn đã đề xuất đổi lịch', declined: 'Bạn đã từ chối' };
const modeLabel: Record<string, string> = { online: 'Trực tuyến', onsite: 'Tại văn phòng', phone: 'Qua điện thoại' };
const chipKind: Record<string, string> = { applied: 'muted', cv_viewed: 'accent', shortlisted: 'accent', interviewing: 'accent', offered: 'success', hired: 'success', rejected: 'danger', withdrawn: 'muted', offer_declined: 'muted', active: 'success', paused: 'neutral' };
const chip = (status: string, text: string) => el('span', { className: `ui-chip ui-chip--${chipKind[status] ?? 'muted'}` }, text);
/** initialsAvatar takes the last two words: feed it the first two words that start with a letter, punctuation stripped */
const companyInitialsName = (name = '') => name.split(/\s+/).map(w => w.replace(/^[^\p{L}\p{N}]+/u, '')).filter(w => /^\p{L}/u.test(w)).slice(0, 2).join(' ') || '?';
const icon = (name: string) => el('span', { className: 'material-symbols-outlined' }, name);
const emptyState = (iconName: string, title: string, cta?: HTMLElement) =>
  el('li', { className: 'ui-empty', role: 'status' }, el('span', { className: 'ui-empty__icon' }, icon(iconName)), el('h3', {}, title), ...(cta ? [cta] : []));
const skeletonRows = (n = 3) => Array.from({ length: n }, () => el('li', { className: 'apps-skeleton', 'aria-hidden': 'true' },
  el('span', { className: 'ui-skeleton ui-skeleton--logo' }), el('span', { className: 'apps-skeleton__text' }, el('span', { className: 'ui-skeleton ui-skeleton--title' }), el('span', { className: 'ui-skeleton ui-skeleton--text' }))));
const localInputValue = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

export async function setupApplicationsPage() {
  const list = document.getElementById('application-list')!;
  const filter = document.getElementById('app-filter') as HTMLSelectElement;
  const openId = new URLSearchParams(location.search).get('id');
  const opened = new Set<string>(openId ? [openId] : []);

  // --- Tabs -------------------------------------------------------------------------------
  const tabs = ['applications', 'saved', 'alerts'];
  function selectTab(name: string) {
    for (const t of tabs) {
      document.getElementById(`tab-${t}`)!.setAttribute('aria-selected', String(t === name));
      document.getElementById(`panel-${t}`)!.hidden = t !== name;
    }
    const url = new URL(location.href);
    name === 'applications' ? url.searchParams.delete('tab') : url.searchParams.set('tab', name);
    history.replaceState(null, '', url);
  }
  tabs.forEach(t => bind(document.getElementById(`tab-${t}`), () => selectTab(t)));

  // --- Applications ---------------------------------------------------------------------------
  const statuses = (f: string): MyApplication['status'][] => (f === 'active' ? underReview : f === 'closed' ? closed : f ? [f] : []) as MyApplication['status'][];
  const pills = [...document.querySelectorAll<HTMLButtonElement>('#app-pills [data-filter]')];

  const loadRows = pagedList(list, 'đơn ứng tuyển', page => listApplications(page, statuses(filter.value)), ({ rows }) => {
    pills.forEach(p => p.setAttribute('aria-pressed', String((p.dataset.filter ?? '') === filter.value)));
    if (rows.length) list.replaceChildren(...rows.map(item));
    else list.replaceChildren(emptyState('assignment', filter.value ? 'Không có đơn ở trạng thái này.' : 'Bạn chưa ứng tuyển việc làm nào.',
      filter.value ? undefined : el('a', { className: 'ui-btn ui-btn--primary ui-btn--md', href: routes.jobs }, 'Khám phá việc làm')));
  }, error => showError(error, list));
  async function load(page?: number) {
    await Promise.all([loadRows(page), ...pills.map(async p => {
      const n = await applicationCount(statuses(p.dataset.filter ?? ''));
      p.querySelector('.apps-pill__n')!.textContent = String(n);
      if (!p.dataset.filter) document.getElementById('count-applications')!.textContent = String(n);
    })]);
  }
  pills.forEach(p => bind(p, () => { filter.value = p.dataset.filter ?? ''; void loadRows(1); }));

  function item(app: MyApplication) {
    const job = app.job as { id: string; title: string; city: string | null; status: string; company: { id: string; name: string; logo_path: string | null } | null } | null;
    const interviews = [...(app.interviews ?? [])].sort((a, b) => b.round - a.round);
    const offers = [...(app.offers ?? [])].sort((a, b) => b.sent_at.localeCompare(a.sent_at));
    const next = el('p', { className: 'apps-next' });
    if (app.viewed_at && app.status !== 'cv_viewed') next.append(el('span', {}, icon('visibility'), 'NTD đã xem CV'));
    const pendingInterview = interviews.find(i => i.status === 'scheduled' && i.rsvp === 'pending' && new Date(i.scheduled_at) > new Date());
    if (pendingInterview) next.append(el('span', { className: 'is-action' }, icon('event'), 'Cần xác nhận lịch phỏng vấn'));
    if (offers.some(o => o.status === 'sent')) next.append(el('span', { className: 'is-action' }, icon('mail'), 'Thư mời chờ phản hồi'));

    const toggle = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm', 'aria-expanded': String(opened.has(app.id)) }, opened.has(app.id) ? 'Thu gọn' : 'Xem chi tiết');
    const company = job?.company;
    const logo = el('img', { className: 'ui-logo', src: publicUrl('company-assets', company?.logo_path) || initialsAvatar(companyInitialsName(company?.name)), alt: '', width: 48, height: 48 });
    const head = el('div', { className: 'apps-item-head' }, logo,
      el('div', { className: 'apps-item-body' },
        el('h3', { className: 'ui-row__title' }, job ? el('a', { href: jobHref(job.id) }, job.title) : 'Tin tuyển dụng đã gỡ'),
        company ? el('p', { className: 'ui-row__subtitle' }, el('a', { href: companyHref(company.id) }, company.name)) : null,
        el('p', { className: 'ui-meta' }, el('span', {}, `Nộp ${formatDate(app.applied_at)}`), el('span', {}, `cập nhật ${relativeTime(app.status_changed_at)}`)),
        next.childElementCount ? next : null),
      el('div', { className: 'apps-item-side' }, chip(app.status, applicationStatusLabel[app.status] ?? app.status), toggle));
    const detail = el('div', { className: 'apps-detail', hidden: !opened.has(app.id) });
    const li = el('li', { className: 'apps-item', id: `application-${app.id}`, 'data-application-id': app.id } as never, head, detail);
    bind(toggle, () => {
      const open = detail.hidden;
      detail.hidden = !open; toggle.textContent = open ? 'Thu gọn' : 'Xem chi tiết'; toggle.setAttribute('aria-expanded', String(open));
      if (open) { opened.add(app.id); void fillDetail(app, detail); } else opened.delete(app.id);
    });
    if (opened.has(app.id)) void fillDetail(app, detail);
    return li;
  }

  async function fillDetail(app: MyApplication, box: HTMLElement) {
    box.replaceChildren(stateBlock('loading'));
    const parts: HTMLElement[] = [];
    if (app.status === 'rejected' && app.rejection_reason) parts.push(el('div', { className: 'ei-banner ei-banner-danger' }, `Phản hồi từ nhà tuyển dụng: ${app.rejection_reason}`));
    if (app.status === 'withdrawn' && app.withdrawal_reason) parts.push(el('p', { className: 'ei-muted' }, `Lý do rút đơn: ${app.withdrawal_reason}`));

    // Offers
    for (const offer of (app.offers ?? []).filter(o => o.status === 'sent' || o.status === 'accepted' || o.status === 'declined')) {
      const offerBox = el('div', { className: 'apps-box apps-box-offer' }, el('h4', {}, 'Thư mời nhận việc'),
        el('p', {}, [offer.stipend_amount ? `Phụ cấp ${formatVnd(offer.stipend_amount)}/tháng` : 'Phụ cấp theo thỏa thuận', `Bắt đầu ${formatDate(offer.start_date)}`, offer.end_date ? `đến ${formatDate(offer.end_date)}` : ''].filter(Boolean).join(' · ')),
        offer.terms ? el('p', { className: 'demo-prewrap' }, offer.terms) : '',
        el('p', { className: 'ei-muted' }, offer.status === 'sent' ? `Hạn phản hồi: ${formatDateTime(offer.expires_at)}` : offer.status === 'accepted' ? 'Bạn đã chấp nhận thư mời.' : `Bạn đã từ chối${offer.response_note ? `: ${offer.response_note}` : ''}.`));
      const actions = el('div', { className: 'ei-actions' });
      if (offer.letter_path) {
        const letter = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral ui-btn--sm' }, 'Xem thư mời (PDF)');
        bind(letter, async () => { try { window.open(await offerLetterUrl(offer.letter_path!), '_blank', 'noopener'); } catch (error) { showError(error); } });
        actions.append(letter);
      }
      if (offer.status === 'sent' && new Date(offer.expires_at) > new Date()) {
        const accept = el('button', { type: 'button', className: 'ui-btn ui-btn--primary ui-btn--sm' }, 'Chấp nhận offer');
        const decline = el('button', { type: 'button', className: 'ui-btn ui-btn--danger ui-btn--sm' }, 'Từ chối');
        bind(accept, () => dialog('Chấp nhận thư mời?', '<p>Đơn ứng tuyển sẽ chuyển sang "Đã nhận việc". Các nhà tuyển dụng khác không bị ảnh hưởng.</p>', 'Chấp nhận', async () => {
          await respondOffer(offer.id, true, null); toast('Chúc mừng! Bạn đã nhận việc.'); await load();
        }, { keepOpen: true }));
        bind(decline, () => dialog('Từ chối thư mời', '<label>Lý do (bắt buộc)<textarea name="reason" required maxlength="1000"></textarea></label>', 'Từ chối offer', async form => {
          await respondOffer(offer.id, false, (form.elements.namedItem('reason') as HTMLTextAreaElement).value.trim()); toast('Đã gửi phản hồi từ chối.'); await load();
        }, { keepOpen: true }));
        actions.append(accept, decline);
      }
      if (actions.childElementCount) offerBox.append(actions);
      parts.push(offerBox);
    }

    // Interviews
    for (const iv of [...(app.interviews ?? [])].sort((a, b) => b.round - a.round)) {
      const upcoming = iv.status === 'scheduled' && new Date(iv.scheduled_at) > new Date();
      const ivBox = el('div', { className: 'apps-box' }, el('h4', {}, `Phỏng vấn vòng ${iv.round}`),
        el('p', {}, `${formatDateTime(iv.scheduled_at)} · ${iv.duration_minutes} phút · ${modeLabel[iv.mode] ?? iv.mode}`),
        iv.mode === 'online' && iv.meeting_url ? el('p', {}, el('a', { href: iv.meeting_url, target: '_blank', rel: 'noopener noreferrer' }, 'Link phòng họp')) : iv.location ? el('p', {}, `Địa điểm: ${iv.location}`) : '',
        el('p', { className: 'ei-muted' }, iv.status !== 'scheduled' ? ({ completed: 'Đã phỏng vấn', cancelled: 'Đã hủy', no_show: 'Vắng mặt' } as Record<string, string>)[iv.status] ?? iv.status
          : `${rsvpLabel[iv.rsvp] ?? iv.rsvp}${iv.proposed_at ? ` · đề xuất ${formatDateTime(iv.proposed_at)}` : ''}${iv.rsvp_note ? ` · "${iv.rsvp_note}"` : ''}`));
      if (upcoming && iv.rsvp !== 'declined') {
        const accept = el('button', { type: 'button', className: 'ui-btn ui-btn--primary ui-btn--sm' }, 'Xác nhận tham gia');
        const propose = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral ui-btn--sm' }, 'Đề xuất giờ khác');
        const decline = el('button', { type: 'button', className: 'ui-btn ui-btn--danger ui-btn--sm' }, 'Từ chối');
        bind(accept, async () => { try { await respondInterview(iv.id, 'accepted', null, null); toast('Đã xác nhận lịch phỏng vấn.'); await load(); } catch (error) { showError(error); } });
        bind(propose, () => dialog('Đề xuất thời gian khác', `<label>Thời gian đề xuất<input type="datetime-local" name="when" required min="${localInputValue(new Date(Date.now() + 3600000))}"></label><label>Ghi chú<textarea name="note" maxlength="500" placeholder="VD: Em có lịch thi buổi sáng"></textarea></label>`, 'Gửi đề xuất', async form => {
          const when = (form.elements.namedItem('when') as HTMLInputElement).value;
          await respondInterview(iv.id, 'reschedule_requested', (form.elements.namedItem('note') as HTMLTextAreaElement).value.trim() || null, when ? new Date(when).toISOString() : null);
          toast('Đã gửi đề xuất đổi lịch.'); await load();
        }, { keepOpen: true }));
        bind(decline, () => dialog('Từ chối lịch phỏng vấn', '<label>Lý do<textarea name="note" maxlength="500"></textarea></label>', 'Từ chối', async form => {
          await respondInterview(iv.id, 'declined', (form.elements.namedItem('note') as HTMLTextAreaElement).value.trim() || null, null); toast('Đã từ chối lịch phỏng vấn.'); await load();
        }, { keepOpen: true }));
        ivBox.append(el('div', { className: 'ei-actions' }, ...(iv.rsvp === 'accepted' ? [propose, decline] : [accept, propose, decline])));
      }
      parts.push(ivBox);
    }

    // Internship report for hired roles (submit → employer rates → university certifies)
    if (app.status === 'hired') {
      try { parts.push(reportBox(app, await getInternshipReport(app.id))); } catch (error) { showError(error); }
    }

    // Timeline
    try {
      const history = await statusHistory(app.id);
      parts.push(el('div', {}, el('h4', {}, 'Tiến trình'), el('ol', { className: 'apps-timeline' }, ...history.map(h =>
        el('li', {}, applicationStatusLabel[h.to_status] ?? h.to_status, h.note ? ` — ${h.note}` : '', el('small', {}, formatDateTime(h.changed_at)))))));
    } catch (error) { showError(error); }

    // Submitted answers
    const answers = [...((app.answers ?? []) as { answer: string; question: { question: string; position: number } | null }[])].sort((a, b) => (a.question?.position ?? 0) - (b.question?.position ?? 0));
    if (answers.length) parts.push(el('div', {}, el('h4', {}, 'Câu trả lời sàng lọc'), ...answers.map(a => el('p', {}, el('strong', {}, `${a.question?.question ?? ''}: `), a.answer === 'yes' ? 'Có' : a.answer === 'no' ? 'Không' : a.answer))));
    if (app.cover_letter) parts.push(el('div', {}, el('h4', {}, 'Thư giới thiệu'), el('p', { className: 'demo-prewrap' }, app.cover_letter)));

    // Withdraw (only while under review, BR-27)
    if (underReview.includes(app.status)) {
      const button = el('button', { type: 'button', className: 'ui-btn ui-btn--danger ui-btn--sm' }, 'Rút đơn ứng tuyển');
      bind(button, () => dialog('Rút đơn ứng tuyển?', '<p>Nhà tuyển dụng sẽ được thông báo. Bạn không thể nộp lại cho vị trí này.</p><label>Lý do (không bắt buộc)<textarea name="reason" maxlength="1000"></textarea></label>', 'Rút đơn', async form => {
        await withdraw(app.id, (form.elements.namedItem('reason') as HTMLTextAreaElement).value.trim()); toast('Đã rút đơn ứng tuyển.'); await load();
      }, { keepOpen: true }));
      parts.push(el('div', { className: 'ei-actions' }, button));
    }
    box.replaceChildren(...parts);
  }

  function reportBox(app: MyApplication, report: Awaited<ReturnType<typeof getInternshipReport>>) {
    const statusText: Record<string, string> = { draft: 'Chưa nộp', submitted: 'Đã nộp, chờ nhà trường chứng thực', certified: 'Đã được nhà trường chứng thực', rejected: 'Nhà trường yêu cầu chỉnh sửa' };
    const box = el('div', { className: 'apps-box' }, el('h4', {}, 'Báo cáo thực tập'),
      el('p', { className: 'ei-muted' }, report ? statusText[report.status] ?? report.status : 'Sau kỳ thực tập, nộp báo cáo để nhà trường chứng thực và cấp mã chứng nhận.'));
    if (report?.employer_rating) box.append(el('p', {}, `Doanh nghiệp đánh giá: ${'★'.repeat(report.employer_rating)}${'☆'.repeat(5 - report.employer_rating)}${report.employer_comment ? ` – “${report.employer_comment}”` : ''}`));
    if (report?.review_note) box.append(el('div', { className: `ei-banner ${report.status === 'rejected' ? 'ei-banner-warning' : ''}` }, `Nhà trường: ${report.review_note}`));
    if (report?.student_summary && report.status !== 'draft') box.append(el('p', { className: 'demo-prewrap' }, report.student_summary));
    if (report?.status === 'certified' && report.verification_code) {
      box.append(el('p', {}, 'Mã chứng nhận: ', el('strong', {}, report.verification_code), ' · ',
        el('a', { href: `/pages/verify/?code=${encodeURIComponent(report.verification_code)}`, target: '_blank', rel: 'noopener' }, 'Xem & in chứng nhận')));
    } else if (!report || report.status === 'draft' || report.status === 'rejected') {
      const submit = el('button', { type: 'button', className: 'ui-btn ui-btn--primary ui-btn--sm' }, report?.status === 'rejected' ? 'Chỉnh sửa & nộp lại' : 'Nộp báo cáo thực tập');
      bind(submit, () => dialog('Báo cáo thực tập', `<p class="app-muted">Tóm tắt công việc đã làm, kỹ năng học được và kết quả. Tài khoản cần được nhà trường xác thực (MSSV) trước khi nộp.</p>
        <label>Nội dung báo cáo<textarea name="summary" rows="8" required maxlength="10000">${(report?.student_summary || '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)}</textarea></label>`, 'Nộp báo cáo', async form => {
        const summary = (form.elements.namedItem('summary') as HTMLTextAreaElement).value.trim();
        if (!summary) throw new Error('Vui lòng nhập nội dung báo cáo.');
        await submitInternshipReport(app.id, summary);
        toast('Đã nộp báo cáo. Nhà trường sẽ xem xét và chứng thực.');
        const detail = document.querySelector<HTMLElement>(`#application-${app.id} .apps-detail`);
        if (detail) await fillDetail(app, detail);
      }, { keepOpen: true }));
      box.append(el('div', { className: 'ei-actions' }, submit));
    }
    return box;
  }

  filter.addEventListener('change', () => loadRows(1));

  // --- Saved jobs -----------------------------------------------------------------------------
  const savedBox = document.getElementById('saved-list')!;
  const loadSaved = pagedList(savedBox, 'việc làm', listSavedJobs, ({ rows: saved, total }) => {
      document.getElementById('count-saved')!.textContent = String(total);
      if (!saved.length) { savedBox.replaceChildren(emptyState('bookmark', 'Chưa có việc làm đã lưu.', el('a', { className: 'ui-btn ui-btn--secondary ui-btn--md', href: routes.jobs }, 'Khám phá việc làm'))); return; }
      savedBox.replaceChildren(...saved.map(s => {
        const remove = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm' }, 'Bỏ lưu');
        bind(remove, async () => { try { await setJobSaved(s.job_id, false); await loadSaved(); } catch (error) { showError(error); } });
        const active = s.job?.status === 'active';
        return el('li', { className: 'ui-row apps-row' },
          el('div', { className: 'ui-row__body' },
            el('h3', { className: 'ui-row__title' }, el('a', { href: jobHref(s.job_id) }, s.job?.title ?? 'Tin đã gỡ')),
            el('p', { className: 'ui-row__subtitle' }, s.job?.company?.name ?? ''),
            el('p', { className: 'ui-meta' }, el('span', {}, `Lưu ${relativeTime(s.created_at)}`), ...(active ? [] : [el('span', {}, 'không còn nhận hồ sơ')]))),
          el('div', { className: 'ui-row__actions' }, remove));
      }));
  }, error => showError(error, savedBox));

  // --- Job alerts -----------------------------------------------------------------------------
  const industries = await listIndustries().catch(() => []);
  (document.getElementById('alert-industry') as HTMLSelectElement).append(...industries.map(i => new Option(i.name, String(i.id))));
  const alertsBox = document.getElementById('alert-list')!;
  const loadAlerts = pagedList(alertsBox, 'thông báo', listAlerts, ({ rows: alerts, total }) => {
      document.getElementById('count-alerts')!.textContent = String(total);
      if (!alerts.length) { alertsBox.replaceChildren(emptyState('notifications_active', 'Chưa có thông báo việc làm.')); return; }
      alertsBox.replaceChildren(...alerts.map(a => {
        const toggle = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral ui-btn--sm' }, a.is_active ? 'Tạm dừng' : 'Bật lại');
        const remove = el('button', { type: 'button', className: 'ui-btn ui-btn--danger ui-btn--sm' }, 'Xóa');
        bind(toggle, async () => { try { await setAlertActive(a.id, !a.is_active); await loadAlerts(); } catch (error) { showError(error); } });
        bind(remove, async () => { try { await deleteAlert(a.id); await loadAlerts(); } catch (error) { showError(error); } });
        const criteria = [a.keywords, a.city, industries.find(i => i.id === a.industry_id)?.name, a.work_type ? workTypeLabel[a.work_type] : '', a.min_stipend ? `từ ${a.min_stipend / 1e6} triệu` : ''].filter(Boolean).join(' · ') || 'Mọi tin mới';
        return el('li', { className: 'ui-row apps-row' },
          el('div', { className: 'ui-row__body' },
            el('h3', { className: 'ui-row__title' }, a.name, ' ', chip(a.is_active ? 'active' : 'paused', a.is_active ? 'Đang bật' : 'Tạm dừng')),
            el('p', { className: 'ui-row__subtitle' }, `${criteria} · ${({ daily: 'hằng ngày', weekly: 'hằng tuần', instant: 'ngay khi có tin' } as Record<string, string>)[a.frequency]}`)),
          el('div', { className: 'ui-row__actions' }, toggle, remove));
      }));
  }, error => showError(error, alertsBox));
  const alertForm = document.getElementById('alert-form') as HTMLFormElement;
  void bindLocationSelects(alertForm.querySelector<HTMLSelectElement>('#alert-city')!, null, { anyProvince: 'Tất cả tỉnh/thành' });
  alertForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (!alertForm.reportValidity()) return;
    const v = (name: string) => ((alertForm.elements.namedItem(name) as HTMLInputElement).value || '').trim();
    try {
      await createAlert({
        name: v('name'), keywords: v('keywords') || null, city: v('city') || null, industry_id: v('industry_id') ? Number(v('industry_id')) : null,
        work_type: (v('work_type') || null) as never, min_stipend: v('min_stipend') ? Math.round(Number(v('min_stipend')) * 1e6) : null, frequency: v('frequency') as never,
      });
      alertForm.reset(); toast('Đã tạo thông báo việc làm.'); await loadAlerts();
    } catch (error) { showError(error); }
  });

  selectTab(new URLSearchParams(location.search).get('tab') ?? 'applications');
  await Promise.all([load(openId ? await applicationPage(openId).catch(() => 1) : 1), loadSaved(), loadAlerts()]);
  if (openId) document.getElementById(`application-${openId}`)?.scrollIntoView({ block: 'center' });

}
