// Post job (Phase 5): the design's form saves real drafts (+ department, target students, perks,
// skills via ensure_skill, screening questions + answer keys), "Lưu nháp" vs "Gửi duyệt" (submit_job),
// edit an existing job with ?id=, rejection reason, warning that live edits go back to review.
import { flash } from '../../core/auth';
import { label, routes, jobHref } from '../../core/navigation';
import { dialog, toast } from '../../core/ui/feedback';
import { bind, button, esc, field, value } from '../../core/ui/actions';
import { showError, toAppError } from '../../core/errors';
import { formatStipend, jobStatusLabel, workTypeLabel } from '../../core/format';
import { el } from '../../core/render';
import { publicUrl } from '../../core/supabase';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { showPostingQuotaError } from './billing';
import { bindLocationSelects, composeAddress, splitAddress } from '../../core/locations';
import {
  generateJobDescription, getJobForEdit, listIndustries, myCompany, partnerUniversities,
  replaceQuestions, saveJob, submitJob, syncSkills,
  type EditableJob, type JobFields, type QuestionInput,
} from './api';

/** Work-mode radio → (work_type, schedule). */
const workModes: Record<string, Pick<JobFields, 'work_type' | 'schedule'>> = {
  hybrid: { work_type: 'hybrid', schedule: 'flexible' }, fulltime: { work_type: 'onsite', schedule: 'full_time' },
  parttime: { work_type: 'onsite', schedule: 'part_time' }, remote: { work_type: 'remote', schedule: 'flexible' },
};
/** Department option → industry slug (drives the home page industry filter and "similar jobs"). */
const departmentIndustry: Record<string, string> = {
  software: 'cong-nghe-thong-tin', uiux: 'thiet-ke', data: 'du-lieu', marketing: 'marketing', business: 'kinh-doanh', hr: 'nhan-su',
};
/** Student year checkboxes → target_study_years (5 = graduated less than a year ago). */
const yearValues: [RegExp, number][] = [[/Năm 3/, 3], [/Năm 4/, 4], [/Mới tốt nghiệp/, 5]];

const money = (text: string) => { const n = Number(text.replace(/\D/g, '')); return n > 0 ? n : null; };
const formatMoney = (n: number | null) => (n ? n.toLocaleString('vi-VN') : '');

export async function setupPosting() {
  const company = await myCompany().catch(error => { showError(error); return null; });
  if (!company) { flash('Hãy tạo hồ sơ doanh nghiệp trước khi đăng tin.'); location.replace(routes['company-settings']); return; }
  const industries = await listIndustries().catch(() => []);

  const form = document.querySelector<HTMLFormElement>('#jobForm')!;
  form.noValidate = true;
  const title = document.querySelector<HTMLInputElement>('#job-title')!;
  title.required = true; title.maxLength = 200; title.minLength = 3;
  const department = document.querySelector<HTMLSelectElement>('#department')!;
  const headcount = document.querySelector<HTMLInputElement>('#headcount')!;
  // Workplace: province → ward selects + street input; saved as city = province, address = "street, ward, province"
  const address = document.querySelector<HTMLInputElement>('#location')!;
  const citySelect = document.querySelector<HTMLSelectElement>('#job-city')!;
  const wardSelect = document.querySelector<HTMLSelectElement>('#job-ward')!;
  const provinces = await bindLocationSelects(citySelect, wardSelect);
  function setPlace(addressText: string | null | undefined, city: string | null | undefined) {
    const place = splitAddress(provinces, addressText, city);
    citySelect.value = place.province?.name ?? '';
    citySelect.dispatchEvent(new Event('change', { bubbles: true }));   // fills the ward list
    wardSelect.value = place.ward ?? '';
    address.value = place.street;
  }
  const salaryMin = document.querySelector<HTMLInputElement>('#salary-min')!;
  const salaryMax = document.querySelector<HTMLInputElement>('#salary-max')!;
  const editor = document.querySelector<HTMLElement>('div.min-h-\\[220px\\]')!;
  const stepButtons = [...document.querySelectorAll<HTMLButtonElement>('.rc-steps button')];
  const panels = [...form.querySelectorAll<HTMLElement>('[data-panel]')];
  const next = document.getElementById('posting-next')!;
  const back = document.getElementById('posting-back')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  let step = 1;
  let description = '';
  function showStep(selected: number) {
    if (step === 2) description = editor.innerText;
    step = selected;
    stepButtons.forEach(b => {
      if (Number(b.dataset.step) === step) b.setAttribute('aria-current', 'step');
      else b.removeAttribute('aria-current');
    });
    panels.forEach(panel => { panel.hidden = Number(panel.dataset.panel) !== step; });
    back.hidden = step === 1;
    next.hidden = step === stepButtons.length;
    submit.hidden = !next.hidden;
    const heading = panels.find(panel => !panel.hidden)?.querySelector('h2');
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  }
  /** "Tiếp tục" checks the current step first (the step tabs stay free, so a draft can be filled in any order). */
  function goNext() {
    const panel = panels.find(p => Number(p.dataset.panel) === step);
    const invalid = panel && [...panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')]
      .find(f => !f.disabled && f.offsetParent !== null && !f.checkValidity());
    if (invalid) { invalid.reportValidity(); return; }
    if (step === 1 && title.value.trim().length < 3) { title.focus(); toast('Vui lòng nhập chức danh tuyển dụng (tối thiểu 3 ký tự).'); return; }
    showStep(step + 1);
  }
  stepButtons.forEach(b => bind(b, () => showStep(Number(b.dataset.step))));
  bind(next, goNext);
  bind(back, () => showStep(step - 1));
  editor.contentEditable = 'true'; editor.setAttribute('role', 'textbox'); editor.setAttribute('aria-label', 'Mô tả công việc'); editor.setAttribute('aria-multiline', 'true');
  const preview = document.querySelector<HTMLElement>('.post-job-preview');
  const status = [...document.querySelectorAll<HTMLElement>('main span')].find(s => /Bản nháp tự lưu/.test(s.textContent || ''));
  const byLabel = (re: RegExp) => [...form.querySelectorAll('label')].find(l => re.test(l.textContent || ''));
  const yearBoxes = [...(byLabel(/Trình độ sinh viên/)?.nextElementSibling?.querySelectorAll<HTMLInputElement>('input[type=checkbox]') ?? [])];
  const majorsHost = byLabel(/Chuyên ngành đào tạo/)?.nextElementSibling as HTMLElement;
  const addMajorButton = [...majorsHost.querySelectorAll('button')].find(b => /Thêm chuyên ngành/.test(label(b)))!;
  const tagTemplate = majorsHost.querySelector('span')!.cloneNode(true) as HTMLElement;
  const perkBoxes = [...(byLabel(/Các đặc quyền/)?.nextElementSibling?.querySelectorAll<HTMLInputElement>('input[type=checkbox]') ?? [])];
  const paid = [...form.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find(c => /có lương/i.test(c.closest('div')?.parentElement?.textContent || ''))!;
  const skillInput = form.querySelector<HTMLInputElement>('input[placeholder^="+ Thêm"]')!;
  const skillsHost = skillInput.parentElement!;
  const questionList = document.getElementById('question-builder')!;

  // Exclusive posting for a partner university (Phase 10): only universities with an active MoU; the
  // jobs_before_write trigger sets university_approval = 'pending' and the officer approves in their portal.
  const universityBlock = [...form.querySelectorAll('label')].find(l => /Cổng thông tin trường/.test(l.textContent || ''))?.closest('div')?.parentElement as HTMLElement | undefined;
  const partners = await partnerUniversities(company.id).catch(() => []);
  const universitySelect = el('select', { id: 'exclusive-university', className: 'ei-select' },
    el('option', { value: '' }, 'Không – tin công khai cho mọi sinh viên'),
    ...partners.map(u => el('option', { value: u.id }, `Chỉ sinh viên ${u.short_name || u.name}`)));
  const universityStatus = el('p', { className: 'font-body-sm text-body-sm text-on-surface-variant', id: 'exclusive-status' });
  if (universityBlock) {
    const heading = universityBlock.querySelector('label');
    if (heading) { heading.lastChild!.textContent = ' Đăng tin độc quyền cho trường đại học đối tác'; heading.htmlFor = 'exclusive-university'; }
    universityBlock.querySelector('span.rounded-full')?.remove();
    universityBlock.querySelector('div.flex-wrap')?.remove();
    const note = universityBlock.querySelector('p');
    if (note) note.textContent = partners.length
      ? 'Tin độc quyền chỉ hiển thị với sinh viên đã xác thực của trường được chọn, sau khi cả quản trị viên và nhà trường duyệt.'
      : 'Doanh nghiệp chưa có thỏa thuận hợp tác (MoU) đang hiệu lực với trường nào. Liên hệ trường qua trang trường đại học để được thêm vào danh sách đối tác.';
    universitySelect.disabled = !partners.length;
    universityBlock.append(universitySelect, universityStatus);
  }

  // Deadline (optional; empty = 30 days after approval, BR-15)
  const deadlineField = el('label', { className: 'ei-field', htmlFor: 'deadline' }, 'Hạn nhận hồ sơ',
    el('input', { id: 'deadline', type: 'date', min: new Date(Date.now() + 86400000).toISOString().slice(0, 10) }),
    el('small', {}, 'Để trống: tin mở 30 ngày kể từ khi được duyệt.'));
  address.closest('div')!.parentElement!.after(deadlineField);
  const deadline = deadlineField.querySelector('input')!;

  // --- Tags (majors, skills) -------------------------------------------------------
  const tagTexts = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(':scope > span')].map(s => s.firstChild?.textContent?.trim() || '').filter(Boolean);
  function addTag(host: HTMLElement, text: string, before: Element | null) {
    if (!text || tagTexts(host).some(t => t.toLowerCase() === text.toLowerCase())) return;
    const tag = tagTemplate.cloneNode(true) as HTMLElement;
    tag.firstChild!.textContent = ` ${text} `;
    const close = tag.querySelector('button')!;
    close.setAttribute('aria-label', `Xóa ${text}`);
    bind(close, () => { tag.remove(); refresh(); });
    host.insertBefore(tag, before);
    refresh();
  }
  const setTags = (host: HTMLElement, texts: string[], before: Element | null) => { host.querySelectorAll(':scope > span').forEach(s => s.remove()); texts.forEach(t => addTag(host, t, before)); };
  bind(addMajorButton, () => dialog('Thêm chuyên ngành', field('tag', 'Tên chuyên ngành'), 'Thêm', f => addTag(majorsHost, value(f, 'tag'), addMajorButton)));
  skillInput.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addTag(skillsHost, skillInput.value.trim(), skillInput);
    skillInput.value = '';
  });

  // --- Screening form (Google Forms style) -------------------------------------------------
  // Two types: "Trắc nghiệm" (single_choice: 2–10 options, optional correct answer → optional knockout) and
  // "Trả lời ngắn" (short_text: at most 50 words, checked again by the database). Cards are edited in place.
  let questions: QuestionInput[] = [];
  let questionsLocked = false;
  const MAX_QUESTIONS = 10, MAX_OPTIONS = 10;
  const LOCKED = 'Tin đã có hồ sơ ứng tuyển nên không thể thay đổi câu hỏi sàng lọc.';
  const blankQuestion = (): QuestionInput => ({ question: '', kind: 'single_choice', options: ['', ''], ideal_answer: '', is_required: true, is_knockout: false });
  const icon = (name: string) => el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);
  const iconButton = (name: string, label: string, onClick: () => void) => {
    const b = el('button', { type: 'button', className: 'rc-qb__icon', title: label, 'aria-label': label }, icon(name));
    b.addEventListener('click', onClick);
    return b;
  };
  const changed = () => { renderQuestions(); refresh(); };
  function addQuestion(copy?: QuestionInput) {
    if (questionsLocked) { toast(LOCKED); return; }
    if (questions.length >= MAX_QUESTIONS) { toast(`Tối đa ${MAX_QUESTIONS} câu hỏi sàng lọc.`); return; }
    questions.push(copy ? { ...copy, options: [...copy.options] } : blankQuestion());
    changed();
    questionList.querySelectorAll<HTMLInputElement>('.rc-qb__title')[questions.length - 1]?.focus();
  }
  function questionCard(q: QuestionInput, i: number) {
    const disabled = questionsLocked;
    const title = el('input', { className: 'rc-qb__title', value: q.question, placeholder: `Câu hỏi ${i + 1}`, maxLength: 500, disabled, 'aria-label': `Nội dung câu hỏi ${i + 1}` });
    title.addEventListener('input', () => { q.question = title.value; refresh(); });
    const type = el('select', { className: 'rc-qb__type', disabled, 'aria-label': `Loại câu hỏi ${i + 1}` },
      new Option('Trắc nghiệm', 'single_choice'), new Option('Trả lời ngắn', 'short_text'));
    type.value = q.kind === 'short_text' ? 'short_text' : 'single_choice';
    type.addEventListener('change', () => {
      q.kind = type.value as QuestionInput['kind'];
      if (q.kind === 'short_text') { q.ideal_answer = ''; q.is_knockout = false; }
      else while (q.options.length < 2) q.options.push('');
      changed();
    });

    let body: HTMLElement;
    if (q.kind === 'short_text') {
      body = el('div', { className: 'rc-qb__short' }, 'Câu trả lời ngắn (tối đa 50 từ)');
    } else {
      const rows = q.options.map((option, k) => {
        const correct = el('input', { type: 'radio', name: `qb-correct-${i}`, checked: !!option.trim() && q.ideal_answer === option, disabled,
          title: 'Đánh dấu là đáp án đúng', 'aria-label': `Lựa chọn ${k + 1} là đáp án đúng` });
        correct.addEventListener('click', () => {
          const value = q.options[k];
          if (!value.trim()) { toast('Nhập nội dung lựa chọn trước khi đánh dấu đáp án đúng.'); changed(); return; }
          if (q.ideal_answer === value) { q.ideal_answer = ''; q.is_knockout = false; } else q.ideal_answer = value;   // click again to clear
          changed();
        });
        const text = el('input', { className: 'rc-qb__option', value: option, placeholder: `Lựa chọn ${k + 1}`, maxLength: 200, disabled, 'aria-label': `Lựa chọn ${k + 1}` });
        text.addEventListener('input', () => {
          if (q.ideal_answer && q.ideal_answer === q.options[k]) q.ideal_answer = text.value;
          q.options[k] = text.value;
        });
        text.addEventListener('keydown', e => {   // Enter adds the next option, like Google Forms
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (q.options.length < MAX_OPTIONS) { q.options.splice(k + 1, 0, ''); changed(); questionList.querySelectorAll<HTMLElement>(`[data-q="${i}"] .rc-qb__option`)[k + 1]?.focus(); }
        });
        const remove = !disabled && q.options.length > 2 ? iconButton('close', `Xóa lựa chọn ${k + 1}`, () => {
          if (q.ideal_answer === q.options[k]) { q.ideal_answer = ''; q.is_knockout = false; }
          q.options.splice(k, 1); changed();
        }) : null;
        return el('div', { className: 'rc-qb__choice' }, correct, text, remove);
      });
      const addOption = !disabled && q.options.length < MAX_OPTIONS ? el('button', { type: 'button', className: 'rc-qb__add-option' }, icon('add'), 'Thêm lựa chọn') : null;
      addOption?.addEventListener('click', () => {
        q.options.push(''); changed();
        const inputs = questionList.querySelectorAll<HTMLInputElement>(`[data-q="${i}"] .rc-qb__option`);
        inputs[inputs.length - 1]?.focus();
      });
      body = el('div', { className: 'rc-qb__choices' }, ...rows, addOption,
        el('p', { className: 'rc-qb__hint' }, q.ideal_answer ? `Đáp án đúng: ${q.ideal_answer}` : 'Chọn ô tròn cạnh một lựa chọn để đặt làm đáp án đúng (không bắt buộc).'));
    }

    const knockout = el('label', { className: 'rc-qb__check', title: 'Hồ sơ chọn sai đáp án được đánh dấu "không đạt" để lọc nhanh' },
      el('input', { type: 'checkbox', checked: q.is_knockout, disabled: disabled || q.kind !== 'single_choice' || !q.ideal_answer }), 'Loại nếu chọn sai');
    knockout.querySelector('input')!.addEventListener('change', e => { q.is_knockout = (e.target as HTMLInputElement).checked; changed(); });
    knockout.hidden = q.kind !== 'single_choice';
    const required = el('label', { className: 'rc-qb__switch' }, 'Bắt buộc',
      el('input', { type: 'checkbox', role: 'switch', checked: q.is_required, disabled }));
    required.querySelector('input')!.addEventListener('change', e => { q.is_required = (e.target as HTMLInputElement).checked; refresh(); });
    const tools = disabled ? [] : [
      iconButton('content_copy', 'Nhân bản câu hỏi', () => { if (questions.length >= MAX_QUESTIONS) { toast(`Tối đa ${MAX_QUESTIONS} câu hỏi sàng lọc.`); return; } questions.splice(i + 1, 0, { ...q, options: [...q.options] }); changed(); }),
      iconButton('delete', 'Xóa câu hỏi', () => { questions.splice(i, 1); changed(); }),
    ];
    const card = el('section', { className: 'rc-qb__card', 'aria-label': `Câu hỏi ${i + 1}` },
      el('div', { className: 'rc-qb__head' }, title, type),
      body,
      el('div', { className: 'rc-qb__foot' }, knockout, el('span', { className: 'rc-qb__spacer' }), ...tools, tools.length ? el('span', { className: 'rc-qb__divider', 'aria-hidden': 'true' }) : null, required));
    card.dataset.q = String(i);
    return card;
  }
  function renderQuestions() {
    const cards = questions.map(questionCard);
    const empty = !questions.length ? el('p', { className: 'ei-muted' }, questionsLocked ? LOCKED : 'Chưa có câu hỏi sàng lọc. Thêm câu hỏi trắc nghiệm hoặc trả lời ngắn để lọc nhanh ứng viên.') : null;
    const locked = questionsLocked && questions.length ? el('p', { className: 'ei-muted' }, LOCKED) : null;
    const add = !questionsLocked && questions.length < MAX_QUESTIONS ? el('button', { type: 'button', className: 'rc-qb__add' }, icon('add_circle'), 'Thêm câu hỏi') : null;
    add?.addEventListener('click', () => addQuestion());
    questionList.replaceChildren(...[locked, ...cards, empty, add].filter((n): n is HTMLElement => !!n));
  }
  /** Questions ready to save: blank cards dropped, options trimmed; throws with the question number when incomplete. */
  function screeningForm(): QuestionInput[] {
    const filled = questions.filter(q => q.question.trim() || (q.kind === 'single_choice' && q.options.some(o => o.trim())));
    return filled.map((q, n) => {
      const label = `Câu hỏi sàng lọc ${n + 1}`;
      const fail = (message: string) => { showStep(4); throw toAppError({ code: 'P0001', message: `${label}: ${message}` }); };
      if (q.question.trim().length < 3) fail('nhập nội dung câu hỏi (tối thiểu 3 ký tự).');
      if (q.kind === 'short_text') return { ...q, question: q.question.trim(), options: [], ideal_answer: '', is_knockout: false };
      const options = q.options.map(o => o.trim()).filter(Boolean);
      if (options.length < 2) fail('câu trắc nghiệm cần ít nhất 2 lựa chọn.');
      if (new Set(options.map(o => o.toLocaleLowerCase('vi'))).size !== options.length) fail('các lựa chọn không được trùng nhau.');
      const ideal = q.ideal_answer.trim();
      return { ...q, question: q.question.trim(), options, ideal_answer: options.includes(ideal) ? ideal : '', is_knockout: q.is_knockout && options.includes(ideal) };
    });
  }

  // --- Load / collect -----------------------------------------------------------------
  let jobId = new URLSearchParams(location.search).get('id');
  let job: EditableJob | null = null;

  function fill(j: EditableJob) {
    title.value = j.title;
    const deptOption = [...department.options].find(o => o.text === j.department || o.value === j.department);
    if (deptOption) department.value = deptOption.value;
    headcount.value = String(j.openings);
    const mode = Object.entries(workModes).find(([, m]) => m.work_type === j.work_type && m.schedule === j.schedule)?.[0]
      ?? (j.work_type === 'remote' ? 'remote' : j.work_type === 'hybrid' ? 'hybrid' : j.schedule === 'part_time' ? 'parttime' : 'fulltime');
    form.querySelectorAll<HTMLInputElement>('input[name=work_mode]').forEach(r => { r.checked = r.value === mode; });
    setPlace(j.address, j.city);
    deadline.value = j.deadline ? j.deadline.slice(0, 10) : '';
    yearBoxes.forEach(box => { const year = yearValues.find(([re]) => re.test(box.closest('label')?.textContent || ''))?.[1]; box.checked = !!year && j.target_study_years.includes(year); });
    setTags(majorsHost, j.target_majors, addMajorButton);
    paid.checked = !!(j.stipend_min || j.stipend_max);
    salaryMin.value = formatMoney(j.stipend_min); salaryMax.value = formatMoney(j.stipend_max);
    perkBoxes.forEach(box => { box.checked = j.perks.includes(box.closest('label')?.querySelector('span:last-child')?.textContent?.trim() || ''); });
    description = j.description;
    editor.innerText = description;
    if (j.university_id && ![...universitySelect.options].some(o => o.value === j.university_id)) {
      universitySelect.append(el('option', { value: j.university_id }, 'Trường đối tác (MoU không còn hiệu lực)'));
      universitySelect.disabled = false;
    }
    universitySelect.value = j.university_id ?? '';
    const approval: Record<string, string> = { pending: 'Nhà trường: chờ duyệt', approved: 'Nhà trường: đã duyệt', rejected: 'Nhà trường: từ chối' };
    universityStatus.textContent = j.university_id && j.university_approval ? `${approval[j.university_approval] ?? ''}${j.university_note ? ` – ${j.university_note}` : ''}` : '';
    setTags(skillsHost, (j.skills ?? []).map(s => s.skill?.name ?? '').filter(Boolean), skillInput);
    questions = [...(j.questions ?? [])].sort((a, b) => a.position - b.position).map(q => {
      const ideal = (Array.isArray(q.key) ? q.key[0]?.ideal_answer : (q.key as { ideal_answer?: string } | null)?.ideal_answer) ?? '';
      // Old "Có / Không" questions open as multiple choice with those two options
      if (q.kind === 'yes_no') return { question: q.question, kind: 'single_choice' as const, options: ['Có', 'Không'], is_required: q.is_required, is_knockout: q.is_knockout,
        ideal_answer: ideal === 'yes' ? 'Có' : ideal === 'no' ? 'Không' : '' };
      return { question: q.question, kind: q.kind, options: Array.isArray(q.options) ? q.options.map(String) : [], is_required: q.is_required, is_knockout: q.is_knockout, ideal_answer: ideal };
    });
    questionsLocked = j.application_count > 0;
  }

  function collect(): JobFields {
    const mode = form.querySelector<HTMLInputElement>('input[name=work_mode]:checked')?.value ?? 'hybrid';
    const addr = composeAddress(address.value, wardSelect.value, citySelect.value);
    const deptText = department.selectedOptions[0]?.text.trim() || null;
    const industrySlug = departmentIndustry[department.value];
    return {
      title: title.value.trim(), description: (step === 2 ? editor.innerText : description).trim(), department: deptText,
      openings: Math.max(1, Math.min(50, Number(headcount.value) || 1)), ...workModes[mode],
      address: addr || null, city: citySelect.value || null,
      target_study_years: yearBoxes.filter(b => b.checked).map(b => yearValues.find(([re]) => re.test(b.closest('label')?.textContent || ''))?.[1]).filter((y): y is number => !!y),
      target_majors: tagTexts(majorsHost), perks: perkBoxes.filter(b => b.checked).map(b => b.closest('label')?.querySelector('span:last-child')?.textContent?.trim() || '').filter(Boolean),
      stipend_min: paid.checked ? money(salaryMin.value) : null, stipend_max: paid.checked ? money(salaryMax.value) : null,
      stipend_negotiable: !paid.checked, deadline: deadline.value ? new Date(`${deadline.value}T23:59:00+07:00`).toISOString() : null,
      industry_id: industries.find(i => i.slug === industrySlug)?.id ?? null,
      university_id: universitySelect.value || null,
    };
  }

  // --- Live preview & quality score ---------------------------------------------------------
  function refresh() {
    const f = collect();
    const counter = document.getElementById('title-counter');
    if (counter) counter.textContent = `${f.title.length} / 200 ký tự`;
    if (preview) {
      // aside > widget 1 > [header row, simulated job card]
      const card = preview.firstElementChild?.children[1] as HTMLElement | undefined;
      if (card) {
        const logo = card.querySelector('img');
        if (logo) { logo.src = publicUrl('company-assets', company!.logo_path) || initialsAvatar(company!.name); logo.alt = company!.name; }
        const companyName = card.querySelector('img + div p');
        if (companyName) companyName.textContent = company!.name;
        const companyNote = companyName?.nextElementSibling as HTMLElement | null;   // "Doanh nghiệp đối tác trường học"
        if (companyNote) { const icon = companyNote.firstElementChild; companyNote.replaceChildren(...(icon ? [icon] : []), ` ${company!.verification_status === 'verified' ? 'Doanh nghiệp đã xác thực' : 'Doanh nghiệp chưa xác thực'}`); }
        const urgent = card.firstElementChild?.lastElementChild as HTMLElement | null;   // "Tuyển gấp" badge: no such field
        if (urgent && urgent.tagName === 'SPAN') urgent.hidden = true;
        const h3 = card.querySelector('h3'); if (h3) h3.textContent = f.title || 'Tên vị trí tuyển dụng';
        const salary = h3?.nextElementSibling?.children;
        if (salary?.length) { salary[0].textContent = f.stipend_min || f.stipend_max ? `${formatStipend(f.stipend_min, f.stipend_max)} / tháng` : 'Thỏa thuận'; if (salary[1]) salary[1].textContent = workTypeLabel[f.work_type ?? 'onsite']; }
        const badges = h3?.nextElementSibling?.nextElementSibling as HTMLElement | null;
        const badge = badges?.firstElementChild;
        if (badges && badge) badges.replaceChildren(...(f.perks ?? []).slice(0, 3).map(p => { const b = badge.cloneNode(true) as HTMLElement; b.textContent = p; return b; }));
        const locSpan = [...card.querySelectorAll('span')].find(s => s.querySelector('.material-symbols-outlined')?.textContent?.trim() === 'location_on');
        if (locSpan) { const icon = locSpan.firstElementChild!; locSpan.replaceChildren(icon, ` ${f.city ?? 'Chưa có địa chỉ'}`); }
      }
    }
    // Quality score (client-side guidance only)
    const checks: [boolean, string][] = [
      [f.title.length >= 10, 'Chức danh rõ ràng (từ 10 ký tự)'],
      [(f.description ?? '').length >= 50, 'Mô tả công việc đủ chi tiết (từ 50 ký tự)'],
      [!!(f.stipend_min || f.stipend_max), 'Có khoảng phụ cấp thực tập rõ ràng'],
      [tagTexts(skillsHost).length > 0, 'Đã thêm kỹ năng chuyên môn yêu cầu'],
      [(f.perks ?? []).length > 0, 'Đã chọn đặc quyền cho thực tập sinh'],
      [questions.some(q => q.question.trim()), 'Có câu hỏi sàng lọc ứng viên'],
      [!!f.address, 'Có địa chỉ làm việc thực tế'],
    ];
    const done = checks.filter(c => c[0]).length;
    const score = Math.round(100 * done / checks.length);
    const gauge = [...document.querySelectorAll('aside svg + span')].find(Boolean) as HTMLElement | undefined;
    if (gauge) gauge.firstChild!.textContent = String(score);
    document.querySelectorAll<SVGPathElement>('aside svg path[stroke-dasharray]').forEach(p => p.setAttribute('stroke-dasharray', `${score}, 100`));
    const scoreWidget = preview?.children[1] as HTMLElement | undefined;
    if (scoreWidget) {
      const rank = scoreWidget.firstElementChild?.lastElementChild as HTMLElement | null;
      if (rank) rank.textContent = score >= 85 ? 'Hạng Tốt' : score >= 55 ? 'Hạng Khá' : 'Cần bổ sung';
      const summary = scoreWidget.children[1]?.lastElementChild?.children;
      if (summary?.length === 2) {
        summary[0].textContent = done === checks.length ? 'Đã điền đủ các mục gợi ý' : `Còn ${checks.length - done} mục nên bổ sung`;
        summary[1].textContent = 'Gợi ý tham khảo, không ảnh hưởng đến kiểm duyệt';
      }
      const tips = scoreWidget.children[2] as HTMLElement | undefined;
      const tipTemplate = tips?.firstElementChild as HTMLElement | null;
      if (tips && tipTemplate) tips.replaceChildren(...checks.map(([ok, text]) => {
        const row = tipTemplate.cloneNode(true) as HTMLElement;
        const [icon, label] = [...row.children] as HTMLElement[];
        icon.textContent = ok ? 'check_circle' : 'radio_button_unchecked';
        icon.classList.toggle('text-tertiary', ok); icon.classList.toggle('text-on-surface-variant', !ok);
        row.classList.toggle('text-on-surface', ok); row.classList.toggle('text-on-surface-variant', !ok);
        label.textContent = text;
        return row;
      }));
    }
  }

  function openJobWriting() {
    const jobTitle = title.value.trim().slice(0, 200);
    dialog('Hỗ trợ viết bằng AI', `
      <label for="recruiting-job-ai-prompt">Yêu cầu cho AI</label>
      <textarea id="recruiting-job-ai-prompt" name="prompt" maxlength="2000" required
        placeholder="Viết mô tả cho thực tập sinh Frontend, nêu 3 nhiệm vụ với React và yêu cầu kiến thức HTML, CSS."></textarea>
      <p class="app-muted">Chức danh và yêu cầu này sẽ được gửi đến Google Gemini.</p>
    `, 'Tạo mô tả', async dialogForm => {
      const draft = dialogForm.querySelector<HTMLTextAreaElement>('[name=description]');
      if (draft) {
        const description = draft.value.trim();
        if (!description) throw new Error('Vui lòng nhập mô tả trước khi áp dụng.');
        editor.innerText = description;
        refresh();
        toast('Đã áp dụng mô tả. Bạn có thể chỉnh sửa trước khi lưu tin.');
        return;
      }

      const promptField = dialogForm.querySelector<HTMLTextAreaElement>('[name=prompt]')!;
      const prompt = promptField.value.trim();
      if (!prompt) throw new Error('Vui lòng nhập yêu cầu cho AI.');
      const submit = dialogForm.querySelector<HTMLButtonElement>('button[type=submit]')!;
      promptField.disabled = true;
      submit.textContent = 'Đang tạo mô tả…';
      try {
        const description = await generateJobDescription(jobTitle, prompt);
        if (!dialogForm.closest('dialog')?.open) return false;
        const output = el('textarea', {
          id: 'recruiting-job-ai-description', name: 'description', rows: 9,
          maxLength: 4000, required: true, value: description,
        });
        dialogForm.querySelector('.app-dialog-content')!.replaceChildren(
          el('label', { htmlFor: output.id }, 'Mô tả đề xuất'),
          output,
          el('p', { className: 'app-muted' }, 'Bạn có thể chỉnh sửa tại đây. Áp dụng sẽ thay phần mô tả hiện tại.'),
        );
        output.focus();
        submit.textContent = 'Áp dụng mô tả';
        return false;
      } finally {
        if (promptField.isConnected) {
          promptField.disabled = false;
          submit.textContent = 'Tạo mô tả';
        }
      }
    }, { keepOpen: true });
  }

  // --- Save / submit ------------------------------------------------------------------------
  function validate(f: JobFields, forSubmit: boolean) {
    if (f.title.length < 3) { showStep(1); title.focus(); throw toAppError({ code: 'P0001', message: 'Vui lòng nhập chức danh tuyển dụng (tối thiểu 3 ký tự).' }); }
    if (f.stipend_min && f.stipend_max && f.stipend_max < f.stipend_min) { showStep(3); salaryMax.focus(); throw toAppError({ code: 'P0001', message: 'Mức phụ cấp tối đa phải lớn hơn hoặc bằng mức tối thiểu.' }); }
    if (forSubmit && !f.city && f.work_type !== 'remote') { showStep(1); citySelect.focus(); throw toAppError({ code: 'P0001', message: 'Vui lòng chọn tỉnh/thành phố nơi làm việc.' }); }
    if (forSubmit && (f.description ?? '').length < 50) { showStep(2); editor.focus(); throw toAppError({ code: 'P0001', message: 'Mô tả công việc quá ngắn (tối thiểu 50 ký tự).' }); }
  }

  let saving = false;
  async function save(submit: boolean) {
    if (saving) return;
    saving = true;
    try {
      const f = collect();
      validate(f, submit);
      const screening = questionsLocked ? [] : screeningForm();   // checked before anything is saved
      const wasActive = job?.status === 'active';
      const submitting = submit && (!job || ['draft', 'rejected'].includes(job.status));
      jobId = await saveJob(company!.id, jobId, f);
      await syncSkills(jobId, tagTexts(skillsHost));
      if (!questionsLocked) { await replaceQuestions(jobId, screening); questions = screening.map(q => ({ ...q, options: [...q.options] })); renderQuestions(); }
      history.replaceState(null, '', `${location.pathname}?id=${jobId}`);
      if (submitting) await submitJob(jobId);
      job = await getJobForEdit(jobId);
      if (job) { renderBanner(job); fill(job); renderQuestions(); refresh(); }
      if (status) status.textContent = `Đã lưu lúc ${new Date().toLocaleTimeString('vi-VN')} · ${jobStatusLabel[job?.status ?? 'draft']}`;
      if (submitting) {
        dialog('Đã gửi tin để duyệt', `<p><strong>${esc(f.title)}</strong> đang chờ quản trị viên kiểm duyệt. Bạn sẽ nhận được thông báo khi tin được xuất bản.</p>`, 'Về trang quản lý tin', () => location.assign(routes.employer));
      } else if (wasActive && job?.status === 'pending_approval') {
        toast('Đã lưu. Tin được gửi duyệt lại do có thay đổi nội dung quan trọng.');
      } else toast(submit || !['draft', 'rejected'].includes(job?.status ?? 'draft') ? 'Đã cập nhật tin tuyển dụng.' : 'Đã lưu bản nháp.');
    } catch (error) {
      if (!showPostingQuotaError(error, company!)) showError(error);
    } finally { saving = false; }
  }

  // --- Status banner (rejected reason, live-edit warning) -------------------------------------
  function renderBanner(j: EditableJob) {
    document.getElementById('post-job-banner')?.remove();
    const messages: Record<string, [string, string]> = {
      rejected: ['ei-banner-danger', `Tin bị từ chối: ${(j.rejection_reason ?? 'không có lý do').trim().replace(/[.!]+$/, '')}. Chỉnh sửa rồi bấm "Gửi duyệt" để gửi duyệt lại.`],
      active: ['ei-banner-warning', 'Tin đang hiển thị. Thay đổi tiêu đề, mô tả, quyền lợi hoặc mức phụ cấp sẽ đưa tin về trạng thái chờ duyệt.'],
      pending_approval: ['ei-banner', 'Tin đang chờ quản trị viên duyệt. Bạn vẫn có thể chỉnh sửa nội dung.'],
      paused: ['ei-banner', 'Tin đang tạm dừng nhận đơn. Mở lại từ trang quản lý tin.'],
      closed: ['ei-banner-danger', 'Tin đã đóng và không thể mở lại. Hãy sao chép tin để đăng vị trí mới.'],
      expired: ['ei-banner-danger', 'Tin đã hết hạn. Hãy sao chép tin để đăng lại.'],
    };
    const message = messages[j.status];
    const h1 = document.querySelector('main h1');
    if (h1) h1.textContent = j.status === 'draft' ? 'Chỉnh sửa bản nháp tin tuyển dụng' : `Chỉnh sửa tin: ${j.title}`;
    if (!message) return;
    const banner = el('div', { id: 'post-job-banner', className: `ei-banner ${message[0]}`, role: 'status', style: 'margin:12px 0' } as never, message[1]);
    if (j.status === 'active') banner.append(' ', el('a', { href: jobHref(j.id) }, 'Xem tin'));
    document.querySelector('main section')?.append(banner);
    const submitButton = form.querySelector<HTMLButtonElement>('button[type=submit] span');
    const editable = ['draft', 'rejected'].includes(j.status);
    if (submitButton) submitButton.textContent = editable ? 'Gửi duyệt' : 'Lưu thay đổi';
    // A published / pending job has no draft: "Lưu thay đổi" saves it, so the header's "Lưu bản nháp" would only mislead
    const draftButton = [...document.querySelectorAll<HTMLButtonElement>('main button')].find(b => /Lưu.*nháp/.test(b.textContent || ''));
    if (draftButton) draftButton.hidden = !editable;
  }

  if (jobId) {
    try { job = await getJobForEdit(jobId); } catch (error) { showError(error); }
    if (!job) { flash('Không tìm thấy tin tuyển dụng.'); location.replace(routes.employer); return; }
    fill(job); renderBanner(job);
  } else {
    // A fresh form instead of the design's sample content
    title.value = ''; setPlace(company.address, company.city); headcount.value = '1'; editor.innerText = '';
    salaryMin.value = ''; salaryMax.value = ''; perkBoxes.forEach(b => { b.checked = false; }); yearBoxes.forEach(b => { b.checked = false; });
    setTags(majorsHost, [], addMajorButton); setTags(skillsHost, [], skillInput);
    if (status) status.textContent = 'Chưa lưu';
    if (company.verification_status !== 'verified') {
      document.querySelector('main section')?.append(el('div', { className: 'ei-banner ei-banner-warning', role: 'status', style: 'margin:12px 0' } as never,
        'Doanh nghiệp chưa được xác thực: bạn có thể lưu bản nháp, nhưng chỉ gửi duyệt được sau khi được cấp tích xanh. ', el('a', { href: routes['company-settings'] }, 'Hoàn thiện hồ sơ')));
    }
  }
  renderQuestions();
  refresh();
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  editor.addEventListener('input', refresh);
  salaryMin.addEventListener('blur', () => { salaryMin.value = formatMoney(money(salaryMin.value)); });
  salaryMax.addEventListener('blur', () => { salaryMax.value = formatMoney(money(salaryMax.value)); });
  form.addEventListener('submit', e => { e.preventDefault(); if (step === stepButtons.length) void save(true); else goNext(); });

  document.querySelectorAll<HTMLButtonElement>('main button').forEach(b => {
    const text = label(b), icon = b.querySelector('.material-symbols-outlined')?.textContent?.trim() || b.textContent?.trim() || '';
    if (b.type === 'submit') return;
    if (b.id === 'recruiting-job-ai') bind(b, openJobWriting);
    else if (/Lưu.*nháp/.test(text)) bind(b, () => void save(false));
    else if (/Xem trước/.test(text)) bind(b, () => dialog('Xem trước tin tuyển dụng', `<h3>${esc(title.value || 'Tên vị trí')}</h3><p class="app-muted">${esc(company!.name)} · ${esc(collect().city ?? '')}</p><p class="demo-prewrap">${esc(collect().description ?? '')}</p>`, 'Đóng'));
    else if (/Hủy bỏ/.test(text)) bind(b, () => dialog('Hủy thay đổi?', '<p>Các thay đổi chưa lưu sẽ bị bỏ.</p>', 'Hủy thay đổi', () => location.assign(jobId ? `${location.pathname}?id=${jobId}` : routes.employer)));
    else if (/Thêm câu hỏi/.test(text)) bind(b, () => addQuestion());
    else if (/Khung chuẩn|Đồ án tốt nghiệp|Chuyển đổi ngành/.test(text)) bind(b, () => {
      editor.innerText = `Trách nhiệm công việc chính:\n- Tham gia phát triển sản phẩm cùng mentor\n- Thực hành dự án thực tế và báo cáo tiến độ hằng tuần\n\nYêu cầu năng lực ứng viên:\n- Nền tảng kiến thức chuyên ngành vững\n- Tinh thần ham học hỏi, chủ động\n\n(${text})`;
      refresh();
    });
    else if (icon && (/format_/.test(icon) || ['link', 'code'].includes(icon))) {
      b.addEventListener('mousedown', e => e.preventDefault());
      const commands: Record<string, string> = { format_bold: 'bold', format_italic: 'italic', format_underlined: 'underline', format_list_bulleted: 'insertUnorderedList', format_list_numbered: 'insertOrderedList' };
      bind(b, () => { editor.focus(); if (commands[icon]) document.execCommand(commands[icon]); });
    }
  });
}
