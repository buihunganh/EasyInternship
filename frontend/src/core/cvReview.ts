// AI CV review (cv-review Edge Function, table cv_job_reviews): shared types, error messages and the
// result view used by the job page (students, modules/jobs) and the candidates board (recruiters, modules/recruiting).
import '../styles/cv-review.css';
import { AppError } from './errors';
import { formatDate } from './format';
import { el } from './render';
import { dialog } from './ui/feedback';

export type SkillStatus = 'strong' | 'partial' | 'missing';
export interface CvReviewResult {
  level: string;
  cv_kind: 'builder' | 'pdf';
  evidence_checked?: boolean;   // false: scanned PDF, the quoted evidence could not be checked against the CV text
  overall_comment: string;
  skills: { name: string; required: boolean; status: SkillStatus; evidence: string; feedback: string; adjusted?: boolean }[];
  requirements: { requirement: string; status: 'met' | 'partial' | 'unmet' | 'unknown'; feedback: string }[];
  sections: Record<'projects' | 'education' | 'activities' | 'presentation', { score: number; feedback: string }>;
  strengths: string[];
  improvements?: { section: string; action: string }[];   // student only
  recruiter_summary: string;
}
export interface CvReview {
  id: string; job_id: string; cv_id: string | null; application_id: string | null; cv_kind: 'builder' | 'pdf';
  score: number; skill_score: number | null; fit_score: number; result: CvReviewResult; created_at: string;
  /** previews: cvs.updated_at / jobs.content_updated_at the review was made (or last confirmed) from */
  cv_updated_at?: string | null; job_content_at?: string | null;
}
export interface CvReviewResponse { review: CvReview | null; stale?: CvReview | null; cached?: boolean; pending?: boolean }

const sameTime = (a?: string | null, b?: string | null) => !!a && !!b && new Date(a).getTime() === new Date(b).getTime();
/** A preview is current when neither the CV nor the reviewed job content changed since (no function call needed). */
export const previewIsCurrent = (review: CvReview, cvUpdatedAt: string, jobContentAt: string) =>
  sameTime(review.cv_updated_at, cvUpdatedAt) && sameTime(review.job_content_at, jobContentAt);

const messages: Record<string, string> = {
  invalid_request: 'Yêu cầu không hợp lệ.',
  unauthorized: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  forbidden: 'Bạn không có quyền đánh giá CV này.',
  not_found: 'Không tìm thấy CV hoặc tin tuyển dụng.',
  file_too_large: 'Chỉ hỗ trợ CV PDF (tối đa 5 MB) hoặc CV tạo bằng trình tạo CV.',
  unsupported_file: 'Chỉ hỗ trợ CV PDF (tối đa 5 MB) hoặc CV tạo bằng trình tạo CV.',
  cv_empty: 'CV còn quá ít thông tin để đánh giá. Hãy bổ sung kỹ năng, dự án hoặc học vấn.',
  rate_limited: 'Bạn vừa đánh giá, vui lòng thử lại sau ít phút.',
  busy: 'Hệ thống AI đang quá tải, vui lòng thử lại sau ít phút.',
  invalid_output: 'AI chưa trả về kết quả hợp lệ, vui lòng thử lại.',
  unavailable: 'Tính năng đánh giá CV tạm thời không khả dụng.',
};

/** Turn a functions.invoke error into an AppError whose `code` is the function's error code. */
export async function cvReviewError(error: unknown): Promise<AppError> {
  const context = (error as { context?: unknown })?.context;
  let code = 'unavailable';
  if (context instanceof Response) {
    try {
      const body = await context.clone().json() as { error?: unknown };
      if (typeof body?.error === 'string') code = body.error;
    } catch { /* not JSON (function not deployed, gateway error) */ }
    if (context.status === 401) code = 'unauthorized';
  }
  return new AppError(messages[code] ?? messages.unavailable, code, error);
}

const skillLabel: Record<SkillStatus, [string, string]> = {
  strong: ['Đã có', 'success'], partial: ['Có nhưng chưa rõ', 'warning'], missing: ['Chưa có', 'danger'],
};
const requirementIcon = {
  met: ['check_circle', 'Đạt'], partial: ['incomplete_circle', 'Đạt một phần'], unmet: ['cancel', 'Chưa đạt'], unknown: ['help', 'Chưa đủ dữ kiện'],
} as const;
const sectionLabel = { projects: 'Dự án', education: 'Học vấn', activities: 'Hoạt động & chứng chỉ', presentation: 'Trình bày CV' } as const;

/** Colour band of a score: high ≥ 80, good 60–79, fair 40–59, low < 40. */
export const scoreTone = (score: number) => score >= 80 ? 'high' : score >= 60 ? 'good' : score >= 40 ? 'fair' : 'low';

const icon = (name: string) => el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);
const bar = (score: number) => { const fill = el('span'); fill.style.width = `${score}%`; return fill; };
const block = (title: string, ...children: (Node | null)[]) => el('section', { className: 'cvr-block' }, el('h4', {}, title), ...children);

/** Ring with the percentage, the level and one comment. */
export function scoreSummary(review: CvReview, audience: 'student' | 'recruiter') {
  const comment = audience === 'recruiter' ? review.result.recruiter_summary || review.result.overall_comment : review.result.overall_comment;
  const ring = el('div', { className: 'cvr-ring', role: 'img', 'aria-label': `${review.score}% phù hợp` }, el('strong', {}, `${review.score}%`));
  ring.style.setProperty('--cvr-pct', String(review.score));
  return el('div', { className: `cvr-summary cvr-summary--${scoreTone(review.score)}` },
    ring,
    el('div', { className: 'cvr-summary__text' },
      el('p', { className: 'cvr-level' }, `${review.result.level} · ${review.score}% phù hợp`),
      comment ? el('p', { className: 'cvr-comment' }, comment) : null));
}

/** The full review: skills, requirements, section scores, strengths, and (students) improvements. */
export function reviewDetails(review: CvReview, audience: 'student' | 'recruiter') {
  const r = review.result;
  const skills = r.skills?.length ? block('Kỹ năng của tin', el('ul', { className: 'cvr-skills' }, ...r.skills.map(s => {
    const [text, tone] = skillLabel[s.status] ?? skillLabel.missing;
    return el('li', { className: `cvr-skill cvr-skill--${s.status}` },
      el('div', { className: 'cvr-skill__head' },
        el('span', { className: 'cvr-skill__name' }, s.name),
        s.required ? el('span', { className: 'ui-chip ui-chip--neutral' }, 'Bắt buộc') : null,
        el('span', { className: `ui-chip ui-chip--${tone}` }, text)),
      s.feedback ? el('p', {}, s.feedback) : null,
      s.evidence ? el('p', { className: 'cvr-evidence' }, `“${s.evidence}”`) : null);
  }))) : null;

  const requirements = r.requirements?.length ? block('Yêu cầu của tin', el('ul', { className: 'cvr-reqs' }, ...r.requirements.map(q => {
    const [name, text] = requirementIcon[q.status] ?? requirementIcon.unknown;
    return el('li', { className: `cvr-req cvr-req--${q.status}` },
      el('span', { className: 'material-symbols-outlined', role: 'img', 'aria-label': text, title: text }, name),
      el('div', {}, el('strong', {}, q.requirement), q.feedback ? el('p', {}, q.feedback) : null));
  }))) : null;

  const sections = block('Đánh giá từng phần', el('ul', { className: 'cvr-sections' }, ...(Object.keys(sectionLabel) as (keyof typeof sectionLabel)[])
    .filter(key => r.sections?.[key]).map(key => el('li', {},
      el('div', { className: 'cvr-bar__head' }, el('span', {}, sectionLabel[key]), el('span', {}, String(r.sections[key].score))),
      el('div', { className: `cvr-bar cvr-bar--${scoreTone(r.sections[key].score)}`, role: 'img', 'aria-label': `${sectionLabel[key]}: ${r.sections[key].score}/100` },
        bar(r.sections[key].score)),
      r.sections[key].feedback ? el('p', {}, r.sections[key].feedback) : null))));

  const strengths = r.strengths?.length ? block('Điểm mạnh', el('ul', { className: 'cvr-list' }, ...r.strengths.map(s => el('li', {}, icon('thumb_up'), s)))) : null;
  const improvements = audience === 'student' && r.improvements?.length
    ? block('Nên cải thiện', el('ul', { className: 'cvr-list' }, ...r.improvements.map(i => el('li', {}, icon('edit_note'), i.action)))) : null;

  const notes = [
    audience === 'recruiter' ? 'Điểm do AI tạo, chỉ để tham khảo — không thay thế đánh giá của bạn.' : 'Kết quả do AI tạo, chỉ mang tính tham khảo.',
    review.cv_kind !== 'pdf' ? ''
      : review.result.evidence_checked === false ? 'Đánh giá từ CV PDF dạng ảnh: trích dẫn kỹ năng chưa được đối chiếu với nội dung CV.'
      : 'Đánh giá từ CV PDF.',
    `Đánh giá ngày ${formatDate(review.created_at)}.`,
  ].filter(Boolean).join(' ');
  // Two columns in the modal: what the job asks (skills, requirements) | how the CV reads (sections, strengths, advice)
  return el('div', { className: 'cvr-details' },
    el('div', { className: 'cvr-col' }, skills, requirements),
    el('div', { className: 'cvr-col' }, sections, strengths, improvements),
    el('p', { className: 'cvr-note' }, notes));
}

/** Full review in a modal (wide, two columns; one column on phones) instead of a long inline list. */
export function openReviewModal(review: CvReview, audience: 'student' | 'recruiter', title: string) {
  const modal = dialog(title, '', 'Đóng');
  modal.classList.add('cvr-dialog');
  modal.querySelector('.app-dialog-content')!.append(scoreSummary(review, audience), reviewDetails(review, audience));
  return modal;
}
