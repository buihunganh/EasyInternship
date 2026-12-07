// Apply modal (Phase 6): CV picker (default preselected, "Tạo CV" shortcut), cover letter, screening
// questions by kind with required markers, then apply_to_job. Database errors (duplicate, deadline,
// exclusive) are shown inside the dialog.
import { dialog, toast } from '../../core/ui/feedback';
import { esc } from '../../core/ui/actions';
import { currentRole } from '../../core/session';
import { routes } from '../../core/navigation';
import { showError } from '../../core/errors';
import { formatDate } from '../../core/format';
import { previewIsCurrent } from '../../core/cvReview';
import { applyToJob, cachedReview, getJob, hasApplied, myCvs, reviewApplication } from './api';
import { reviewable } from './cvReviewCard';

type Question = { id: string; position: number; question: string; kind: string; options: unknown; is_required: boolean };

function questionField(q: Question, index: number) {
  const required = q.is_required ? ' required' : '';
  const title = `${index + 1}. ${esc(q.question)}${q.is_required ? ' <span class="apply-required" aria-hidden="true">*</span>' : ' <small class="app-muted">(không bắt buộc)</small>'}`;
  if (q.kind === 'yes_no') {
    return `<fieldset class="apply-question"><legend>${title}</legend><label class="apply-choice"><input type="radio" name="q-${q.id}" value="yes"${required}> Có</label><label class="apply-choice"><input type="radio" name="q-${q.id}" value="no"> Không</label></fieldset>`;
  }
  if (q.kind === 'single_choice') {
    const options = Array.isArray(q.options) ? q.options.map(String) : [];
    return `<fieldset class="apply-question"><legend>${title}</legend>${options.map((o, i) => `<label class="apply-choice"><input type="radio" name="q-${q.id}" value="${esc(o)}"${i === 0 ? required : ''}> ${esc(o)}</label>`).join('')}</fieldset>`;
  }
  // "Trả lời ngắn": at most SHORT_ANSWER_WORDS words (the database refuses longer answers too)
  return `<label class="apply-question">${title}<textarea name="q-${q.id}" rows="2" maxlength="600" data-short-answer${required}></textarea><small class="apply-word-count" aria-live="polite">0/${SHORT_ANSWER_WORDS} từ</small></label>`;
}

const SHORT_ANSWER_WORDS = 50;
const wordCount = (text: string) => text.trim() ? text.trim().split(/\s+/).length : 0;

/** Apply to a job with a CV, a cover letter and the screening answers (apply_to_job RPC). */
export async function openApplyDialog(jobId: string, onApplied?: () => void) {
  if (currentRole() !== 'student') { toast('Chỉ tài khoản sinh viên mới ứng tuyển được.'); return; }
  try {
    const [job, cvs, applied] = await Promise.all([getJob(jobId), myCvs(), hasApplied(jobId)]);
    if (!job) { toast('Tin tuyển dụng không còn nhận hồ sơ.'); return; }
    if (applied) {
      dialog('Bạn đã ứng tuyển vị trí này', '<p>Mỗi vị trí chỉ nộp một đơn. Theo dõi tiến độ trong "Đơn ứng tuyển".</p>', 'Xem đơn ứng tuyển', () => location.assign(routes.applications));
      return;
    }
    const back = encodeURIComponent(location.pathname + location.search);
    if (!cvs.length) {
      dialog('Bạn cần có CV trước khi ứng tuyển', '<p>Tạo CV trên Internship (hoặc đính kèm PDF có sẵn), sau đó quay lại để nộp đơn.</p>', 'Tạo CV ngay', () => location.assign(`${routes['cv-builder']}?id=new&return=${back}`));
      return;
    }
    const questions = ((job.questions ?? []) as Question[]).sort((a, b) => a.position - b.position);
    const cvOptions = cvs.map(cv => `<option value="${cv.id}"${cv.is_default ? ' selected' : ''}>${esc(cv.title)}${cv.is_default ? ' (mặc định)' : ''} · cập nhật ${formatDate(cv.updated_at)}</option>`).join('');
    const modal = dialog(`Ứng tuyển — ${job.title}`, `
      <p class="app-muted">${esc(job.company?.name ?? '')}${job.deadline ? ` · Hạn nộp ${formatDate(job.deadline)}` : ''}</p>
      <label>CV gửi kèm <span class="apply-required" aria-hidden="true">*</span><select name="cv" required>${cvOptions}<option value="__new">+ Tạo CV mới…</option></select></label>
      <p class="app-muted apply-cv-links"><a href="${routes['cv-builder']}" target="_blank" rel="noopener" data-cv-link>Xem / sửa CV đã chọn</a> · CV được lưu lại nguyên trạng tại thời điểm nộp.</p>
      <p class="apply-review" data-cv-review aria-live="polite"></p>
      <p class="apply-review-note">Khi nộp đơn, nhà tuyển dụng sẽ thấy điểm phù hợp và nhận xét do AI tạo cho CV này.</p>
      <label>Thư giới thiệu<textarea name="letter" maxlength="5000" placeholder="Giới thiệu ngắn về bạn và lý do phù hợp với vị trí..."></textarea></label>
      ${questions.length ? `<h3>Câu hỏi sàng lọc</h3>${questions.map(questionField).join('')}` : ''}`, 'Nộp đơn ứng tuyển', async form => {
      const tooLong = [...form.querySelectorAll<HTMLTextAreaElement>('textarea[data-short-answer]')].find(t => wordCount(t.value) > SHORT_ANSWER_WORDS);
      if (tooLong) { tooLong.focus(); throw new Error(`Câu trả lời ngắn tối đa ${SHORT_ANSWER_WORDS} từ.`); }
      const answers = questions.map(q => {
        const field = form.elements.namedItem(`q-${q.id}`) as RadioNodeList | HTMLTextAreaElement | null;
        return { question_id: q.id, answer: (field && 'value' in field ? field.value : '').trim() };
      }).filter(a => a.answer);
      const applicationId = await applyToJob(jobId, (form.elements.namedItem('cv') as HTMLSelectElement).value, (form.elements.namedItem('letter') as HTMLTextAreaElement).value.trim(), answers);
      // Score the submitted CV for the recruiter (reuses a matching preview; the DB trigger may do the same)
      if (applicationId) void reviewApplication(applicationId).catch(() => {});
      toast('Đã nộp đơn ứng tuyển. Theo dõi tiến độ trong "Đơn ứng tuyển".');
      onApplied?.();
    }, { keepOpen: true });
    modal.querySelectorAll<HTMLTextAreaElement>('textarea[data-short-answer]').forEach(area => {
      const counter = area.nextElementSibling as HTMLElement;
      area.addEventListener('input', () => {
        const n = wordCount(area.value);
        counter.textContent = `${n}/${SHORT_ANSWER_WORDS} từ`;
        counter.classList.toggle('is-over', n > SHORT_ANSWER_WORDS);
        area.setCustomValidity(n > SHORT_ANSWER_WORDS ? `Tối đa ${SHORT_ANSWER_WORDS} từ.` : '');
      });
    });
    const select = modal.querySelector<HTMLSelectElement>('select[name=cv]')!;
    const link = modal.querySelector<HTMLAnchorElement>('[data-cv-link]')!;
    const reviewLine = modal.querySelector<HTMLElement>('[data-cv-review]')!;
    let reviewRequest = 0;
    const syncReview = async () => {
      const current = ++reviewRequest;
      const cv = cvs.find(c => c.id === select.value);
      reviewLine.textContent = '';
      if (!cv || !reviewable(cv)) return;
      try {
        // Table read only (no function call): show the score when the stored preview is still current
        const review = await cachedReview(jobId, cv.id);
        if (current === reviewRequest && review && previewIsCurrent(review, cv.updated_at, job.content_updated_at)) {
          reviewLine.textContent = `Điểm phù hợp: ${review.score}% (${review.result.level})`;
        }
      } catch { /* the score line is optional */ }
    };
    const syncLink = () => { link.href = `${routes['cv-builder']}?id=${select.value}`; };
    select.addEventListener('change', () => {
      if (select.value === '__new') { location.assign(`${routes['cv-builder']}?id=new&return=${back}`); return; }
      syncLink();
      void syncReview();
    });
    syncLink();
    void syncReview();
  } catch (error) { showError(error); }
}
