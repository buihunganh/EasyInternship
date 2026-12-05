// "Mức độ phù hợp của CV" card on job-detail (students): pick a CV, see the cached AI review or ask for one,
// then the % match, per-skill feedback ("Đã có kỹ năng X, tuy nhiên …"), requirements and what to improve.
import { routes } from '../../core/navigation';
import { bind } from '../../core/ui/actions';
import { el } from '../../core/render';
import { openReviewModal, previewIsCurrent, scoreSummary, type CvReview } from '../../core/cvReview';
import { AppError } from '../../core/errors';
import { cachedReview, myCvs, reviewCv, type JobDetail } from './api';

type Cv = Awaited<ReturnType<typeof myCvs>>[number];

/** Upload CVs other than PDF can't be read by the reviewer. */
export const reviewable = (cv: Pick<Cv, 'source' | 'file_path'>) => cv.source !== 'upload' || /\.pdf$/i.test(cv.file_path ?? '');

const icon = (name: string) => el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);

export async function setupCvReviewCard(job: JobDetail, onScore: (score: number | null) => void) {
  const rail = document.querySelector<HTMLElement>('.jobs-detail-rail');
  if (!rail || rail.querySelector('.job-review')) return;
  const back = encodeURIComponent(location.pathname + location.search);

  const body = el('div', { className: 'job-review__body', 'aria-live': 'polite' });
  const card = el('section', { className: 'ui-card job-review', id: 'job-review', 'aria-label': 'Mức độ phù hợp của CV' },
    el('div', { className: 'ui-card__header' }, el('h3', { className: 'ui-card__title' }, icon('auto_awesome'), 'Mức độ phù hợp của CV')),
    body);
  rail.prepend(card);

  let cvs: Cv[] = [];
  try { cvs = await myCvs(); } catch { body.replaceChildren(el('p', { className: 'job-review__muted' }, 'Không tải được danh sách CV.')); return; }
  if (!cvs.length) {
    body.replaceChildren(
      el('p', { className: 'job-review__muted' }, 'Tạo CV để xem CV của bạn phù hợp bao nhiêu % với tin này và cần bổ sung gì trước khi nộp.'),
      el('a', { className: 'ui-btn ui-btn--secondary ui-btn--sm job-review__cta', href: `${routes['cv-builder']}?id=new&return=${back}` }, 'Tạo CV'));
    return;
  }

  const select = el('select', { className: 'job-review__select', name: 'review-cv', 'aria-label': 'CV đánh giá' },
    ...cvs.map(cv => el('option', { value: cv.id, disabled: !reviewable(cv), selected: cv.is_default },
      `${cv.title}${cv.is_default ? ' (mặc định)' : ''}${reviewable(cv) ? '' : ' (chỉ hỗ trợ PDF)'}`)));
  if (select.selectedOptions[0]?.disabled) {
    const first = [...select.options].find(o => !o.disabled);
    if (first) first.selected = true;
  }
  const picker = el('label', { className: 'job-review__pick' }, 'CV đánh giá', select);
  const result = el('div', { className: 'job-review__result' });
  const action = el('button', { type: 'button', className: 'ui-btn ui-btn--secondary ui-btn--sm job-review__cta' }, icon('auto_awesome'), 'Đánh giá CV với tin này');
  const disclaimer = el('p', { className: 'job-review__disclaimer' },
    'CV bạn chọn và nội dung tin tuyển dụng sẽ được gửi tới Google Gemini để chấm điểm. Kết quả chỉ mang tính tham khảo.');
  body.replaceChildren(picker, result, action, disclaimer);

  const editLink = (cvId: string) => {
    const cv = cvs.find(c => c.id === cvId);
    return el('a', { className: 'ui-link job-review__edit', href: cv?.source === 'upload' ? routes.profile : `${routes['cv-builder']}?id=${cvId}&return=${back}` },
      cv?.source === 'upload' ? 'Cập nhật CV trong hồ sơ' : 'Sửa CV');
  };

  const setAction = (text: string | null) => {
    action.hidden = !text;
    action.disabled = false;
    if (text) action.replaceChildren(icon('auto_awesome'), text);
  };

  function show(review: CvReview, stale: boolean) {
    const open = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm job-review__toggle', 'aria-haspopup': 'dialog' }, 'Xem nhận xét chi tiết');
    bind(open, () => openReviewModal(review, 'student', `Nhận xét CV — ${job.title}`));
    const banner = stale ? el('p', { className: 'ei-banner ei-banner-warning job-review__stale' }, 'CV hoặc tin tuyển dụng đã thay đổi sau lần đánh giá trước.') : null;
    const nodes: (HTMLElement | null)[] = [banner,
      el('div', { className: stale ? 'job-review__summary is-stale' : 'job-review__summary' }, scoreSummary(review, 'student')),
      open, editLink(review.cv_id ?? select.value)];
    result.replaceChildren(...nodes.filter((n): n is HTMLElement => n !== null));
    onScore(stale ? null : review.score);
  }

  function showError(error: unknown) {
    const code = error instanceof AppError ? error.code : '';
    const message = error instanceof Error ? error.message : 'Tính năng đánh giá CV tạm thời không khả dụng.';
    result.replaceChildren(el('p', { className: 'job-review__error', role: 'alert' }, message));
    if (code === 'cv_empty' || code === 'unsupported_file') result.append(editLink(select.value));
    return code;
  }

  let request = 0;
  async function load() {
    const current = ++request;
    onScore(null);
    result.replaceChildren(el('div', { className: 'ui-skeleton ui-skeleton--text' }), el('div', { className: 'ui-skeleton ui-skeleton--text' }));
    setAction(null);
    try {
      // Fast path: read the stored preview from the table. The function (which downloads PDFs and fingerprints the
      // content) is only asked when a preview exists but the CV or the job changed since.
      const cv = cvs.find(c => c.id === select.value)!;
      const stored = await cachedReview(job.id, cv.id);
      if (current !== request) return;
      if (stored && previewIsCurrent(stored, cv.updated_at, job.content_updated_at)) { show(stored, false); setAction(null); return; }
      const response = stored ? await reviewCv(job.id, cv.id, true) : { review: null, stale: null };
      if (current !== request) return;
      if (response.review) { show(response.review, false); setAction(null); return; }
      if (response.stale) { show(response.stale, true); setAction('Đánh giá lại'); return; }
      result.replaceChildren(el('p', { className: 'job-review__muted' }, 'Xem CV của bạn phù hợp bao nhiêu % với tin này, kỹ năng nào đã có và cần bổ sung gì trước khi nộp.'));
      setAction('Đánh giá CV với tin này');
    } catch (error) {
      if (current !== request) return;
      const code = showError(error);
      setAction(code === 'cv_empty' || code === 'unsupported_file' || code === 'not_found' ? null : 'Thử lại');
    }
  }

  bind(action, async () => {
    const current = ++request;
    action.disabled = true;
    action.replaceChildren(icon('progress_activity'), 'Đang đánh giá…');
    result.replaceChildren(el('p', { className: 'job-review__muted' }, 'AI đang đọc CV và tin tuyển dụng, thường mất 5–20 giây.'),
      el('div', { className: 'ui-skeleton ui-skeleton--block' }));
    try {
      const response = await reviewCv(job.id, select.value);
      if (current !== request) return;
      if (response.review) { show(response.review, false); setAction(null); }
    } catch (error) {
      if (current !== request) return;
      const code = showError(error);
      setAction(['rate_limited', 'busy', 'unavailable', 'invalid_output'].includes(code ?? '') ? 'Thử lại' : null);
    }
  });
  select.addEventListener('change', () => void load());
  await load();
}
