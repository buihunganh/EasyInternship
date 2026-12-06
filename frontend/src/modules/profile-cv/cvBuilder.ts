// CV builder (Phase 6): the design's editor + live A4 preview, saved as typed CvContent in cvs.content.
// Several CVs per student (?id=), default CV, public link (/pages/cv/?slug=), PDF upload (cvs/<uid>/),
// browser print. Unsaved edits are kept as a local draft per CV and offered back on return.
import { dialog, toast } from '../../core/ui/feedback';
import { label, routes } from '../../core/navigation';
import { safeReturnPath } from '../../core/auth';
import { read, write } from '../../core/storage';
import { bind, button, esc, field, share, upload, value } from '../../core/ui/actions';
import { showError } from '../../core/errors';
import { formatDateTime } from '../../core/format';
import { publicUrl } from '../../core/supabase';
import { el } from '../../core/render';
import { initialsAvatar } from '../../core/layout/siteHeader';
import type { CvContent } from '../../core/models';
import {
  cvFileUrl, deleteCv, generateCvFields, generateCvSummary, getMyProfile, listUniversities, myCvs, saveCv, skillCatalog,
  setCvFlags, uploadAvatar, uploadCvFile, type CvRow,
} from './api';

/** An item added with "Thêm …". `data` keeps the form's fields (absent on items saved before the structured forms). */
type Extra = { id: string; kind: string; title: string; detail: string; data?: Record<string, string> };
const ACTIVITY_TYPES: Record<string, string> = { activity: 'Hoạt động', award: 'Giải thưởng', certificate: 'Chứng chỉ' };

/** Fields of an added item, with items saved as "Tên + Mô tả" read into the matching field. */
function extraData(kind: string, x?: Extra): Record<string, string> {
  if (x?.data) return x.data;
  if (!x) return {};
  if (kind === 'school') return { school: x.title, major: x.detail };
  if (kind === 'project') return { title: x.title, description: x.detail };
  return { name: x.title, description: x.detail };
}
const yearRange = (from?: string, to?: string) => [from, to].filter(Boolean).join(' – ');
const monthLabel = (value?: string) => { const m = /^(\d{4})-(\d{2})$/.exec(value || ''); return m ? `${m[2]}/${m[1]}` : ''; };
/** CvContent rows of an added item: the same shape as the builder's main fields, so the preview, the public CV, recruiters
 *  and the AI review read them like any other entry. */
function educationOf(x: Extra) {
  const d = extraData('school', x);
  return { school: d.school || x.title, major: d.major || '', period: yearRange(d.from, d.to) || d.period || '', gpa: d.gpa ? (d.scale ? `${d.gpa}/${d.scale}` : d.gpa) : '', courses: d.courses || '' };
}
function projectOf(x: Extra) {
  const d = extraData('project', x);
  const period = yearRange(monthLabel(d.from), d.to ? monthLabel(d.to) : d.from ? 'nay' : '');
  const head = [d.role && `Vai trò: ${d.role}`, period && `Thời gian: ${period}`].filter(Boolean).join(' · ');
  return { title: d.title || x.title, stack: d.stack || '', link: d.link || '', description: [head, d.description].filter(Boolean).join('\n') };
}
function activityOf(x: Extra) {
  const d = extraData('award', x);
  const meta = [d.type ? ACTIVITY_TYPES[d.type] : '', d.time].filter(Boolean).join(' · ');
  return { title: [d.name || x.title, d.org].filter(Boolean).join(' — '), detail: [meta, d.description].filter(Boolean).join('\n') };
}
const colors: Record<string, string> = { 'Modern Blue': '#3f5baa', Teal: '#087f76', 'Navy Emerald': '#193a51', Charcoal: '#30343b' };

export async function setupCvBuilder() {
  const sheet = document.getElementById('a4-cv-sheet')!;
  const main = document.querySelector('main')!;
  const inputEl = (name: string) => document.getElementById('input-' + name) as HTMLInputElement | HTMLTextAreaElement | null;
  const input = (name: string) => inputEl(name)?.value || '';
  const sections = [...document.querySelectorAll<HTMLElement>('main h2')].map(h => h.closest<HTMLElement>('div.p-6')).filter((x): x is HTMLElement => !!x);
  const projectSection = sections.find(s => /Dự án thực tế/.test(s.querySelector('h2')?.textContent || ''))!;
  const skillsSection = sections.find(s => /Kỹ năng kỹ thuật/.test(s.querySelector('h2')?.textContent || ''))!;
  const schoolSection = sections.find(s => s.querySelector('#input-school'))!;
  const awardSection = sections.find(s => /Hoạt động ngoại khóa/.test(s.querySelector('h2')?.textContent || ''))!;
  const project = projectSection.querySelector<HTMLElement>('.bg-surface-container-low.rounded-xl');
  if (project) project.dataset.demoProject = 'true';
  const editorFields = () => [...main.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([data-cv-toolbar]),textarea')].filter(e => e.type !== 'file' && e.type !== 'checkbox');
  const fieldKey = (e: Element, i: number) => e.id || `field-${i}`;

  // --- Load CVs and the profile ------------------------------------------------------------
  let cvs: CvRow[] = [];
  let me: Awaited<ReturnType<typeof getMyProfile>> | null = null;
  try { [cvs, me] = await Promise.all([myCvs(), getMyProfile()]); } catch (error) { showError(error); }
  const requested = new URLSearchParams(location.search).get('id');
  let current: CvRow | null = (requested === 'new' ? null : cvs.find(c => c.id === requested) ?? cvs[0]) ?? null;
  const stored = (current?.content ?? {}) as Partial<CvContent>;

  // --- Builder state (replaces the old demo:* localStorage keys) ------------------------------
  let extras: Extra[] = stored.editor?.extras ?? [];
  let removed: string[] = stored.editor?.removed ?? [];
  let theme: CvContent['theme'] = stored.theme ?? 'modern';
  let color = stored.color ?? '#3f5baa';
  // No photo yet → initials, never the design's sample portrait
  const DEFAULT_AVATAR = initialsAvatar(stored.personal?.name || me?.profile.full_name || 'CV');
  let avatar = stored.avatar || publicUrl('avatars', me?.profile.avatar_path) || DEFAULT_AVATAR;
  let zoom = 100;
  const swatches: HTMLButtonElement[] = [];   // accent colour buttons, painted with their real CV colour
  let dirty = false;

  // Fill the editor. A CV saved by this builder restores its exact editor state. Otherwise (a new CV, or one
  // created elsewhere with only structured content) the form starts from that content and the profile,
  // never from the design's sample person.
  const fields = editorFields();
  const fresh = !stored.editor?.fields;   // the sample tags / certificates in the markup get dropped below
  if (!fresh) {
    fields.forEach((e, i) => { const v = stored.editor!.fields[fieldKey(e, i)]; if (v !== undefined) e.value = v; });
  } else {
    fields.forEach(e => { e.value = ''; });
    const p = me?.profile, s = me?.student;
    const sp = stored.personal, edu = stored.education?.[0], pj = stored.projects?.[0];
    const links = (s?.links ?? {}) as Record<string, string>;
    const set = (name: string, v: string | null | undefined) => { const e = inputEl(name); if (e) e.value = v ?? ''; };
    set('fullname', sp?.name || p?.full_name); set('email', sp?.email || p?.email); set('phone', sp?.phone || p?.phone);
    set('title', sp?.title || s?.headline); set('location', sp?.location || s?.city);
    set('github', sp?.github || links.github); set('linkedin', sp?.linkedin || links.linkedin);
    set('summary', stored.summary || s?.bio);
    set('school', edu?.school || (s?.university as { name?: string } | null)?.name); set('major', edu?.major || s?.major);
    set('gpa', edu?.gpa || (s?.gpa ? `${s.gpa} / 4.0` : '')); set('courses', edu?.courses);
    const period = schoolSection.querySelectorAll('input')[2]; if (period) period.value = edu?.period ?? '';
    const pf = [...projectSection.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')];
    if (pj) { [pj.title, pj.stack, pj.link, pj.description].forEach((v, i) => { if (pf[i]) pf[i].value = v ?? ''; }); }
    removed = pj ? ['awards'] : ['project', 'awards'];
    const skills = stored.skills?.length ? stored.skills : (me?.skills ?? []).map(sk => sk.name);
    extras = [
      // Entries after the first keep every field (the "Thêm …" forms read them back from `data`)
      ...(stored.education ?? []).slice(1).map(e => ({ id: crypto.randomUUID(), kind: 'school', title: e.school, detail: [e.major, e.period].filter(Boolean).join(' · '),
        data: { school: e.school, major: e.major ?? '', period: e.period ?? '', gpa: e.gpa ?? '', courses: e.courses ?? '' } })),
      ...(stored.projects ?? []).slice(1).map(x => ({ id: crypto.randomUUID(), kind: 'project', title: x.title, detail: x.stack ?? '',
        data: { title: x.title, stack: x.stack ?? '', link: x.link ?? '', description: x.description ?? '' } })),
      ...skills.map(name => ({ id: crypto.randomUUID(), kind: 'skill', title: name, detail: '' })),
      ...(stored.activities ?? []).map(a => ({ id: crypto.randomUUID(), kind: 'award', title: a.title, detail: a.detail })),
    ];
  }

  // --- Preview (same markup and styles as the design export) ------------------------------------
  const extrasHTML = (kind: string) => extras.filter(x => x.kind === kind).map(x => {
    if (kind === 'skill') return `<div class="demo-cv-entry"><strong>${esc(x.title)}</strong></div>`;
    if (kind === 'school') {
      const e = educationOf(x);
      return `<div class="demo-cv-entry"><strong>${esc(e.school)}</strong>${e.period ? `<p>${esc(e.period)}</p>` : ''}<p>${esc(e.major)}${e.gpa ? ` · GPA: ${esc(e.gpa)}` : ''}</p>${e.courses ? `<p>${esc(e.courses)}</p>` : ''}</div>`;
    }
    if (kind === 'project') {
      const p = projectOf(x);
      return `<div class="demo-cv-entry"><strong>${esc(p.title)}</strong>${p.stack ? `<p>${esc(p.stack)}</p>` : ''}${p.link ? `<p>${esc(p.link)}</p>` : ''}${p.description ? `<p class="demo-prewrap">${esc(p.description)}</p>` : ''}</div>`;
    }
    const a = activityOf(x);
    return `<div class="demo-cv-entry"><strong>${esc(a.title)}</strong>${a.detail ? `<p class="demo-prewrap">${esc(a.detail)}</p>` : ''}</div>`;
  }).join('');
  const skillTags = () => [...skillsSection.querySelectorAll('span')].filter(s => s.isConnected && s.querySelector('button') && s.querySelector('.material-symbols-outlined')?.textContent === 'close').map(s => label(s));
  const certificates = () => [...skillsSection.querySelectorAll<HTMLElement>('.grid > div')].filter(e => e.isConnected).map(e => e.querySelector('h4,p,span')?.textContent?.trim() || '').filter(Boolean);
  const awards = () => removed.includes('awards') ? [] : [...awardSection.querySelectorAll(':scope>div:last-of-type>div')].filter(e => !e.classList.contains('demo-cv-extra-editor')).map(e => e.textContent?.replace(/\s+/g, ' ').trim() || '').filter(Boolean);
  const projectFields = () => [...projectSection.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')];

  // --- Design badges that must reflect the real CV, not the sample one ----------------------------
  const textSpan = (re: RegExp) => [...main.querySelectorAll<HTMLElement>('span')].find(sp => re.test(sp.textContent?.trim() || ''));
  textSpan(/^sync\s*Đã đồng bộ tự động/)?.remove();   // the toolbar status shows the real save state
  const meterValue = textSpan(/^Độ hoàn thiện CV:$/)?.nextElementSibling as HTMLElement | null | undefined;
  const meterBar = main.querySelector<HTMLElement>('.ui-meter__fill');
  const hintRow = textSpan(/Thông tin chuẩn xác/)?.parentElement;
  const [infoHint, projectHint, nextHint] = [...(hintRow?.children ?? [])] as HTMLElement[];
  const doneBadge = textSpan(/^check\s*Hoàn thành$/);
  const verifiedBadge = textSpan(/^school\s*ĐHBK đã duyệt$/);
  if (verifiedBadge) {
    const uni = me?.student?.university as { short_name?: string; name?: string } | null | undefined;
    const ok = me?.student?.verification_status === 'verified';
    verifiedBadge.hidden = !ok;
    if (ok) verifiedBadge.lastChild!.textContent = ` ${uni?.short_name || 'Trường'} đã xác thực`;
  }
  const summaryInput = inputEl('summary') as HTMLTextAreaElement | null;
  if (summaryInput) summaryInput.maxLength = 500;
  const summaryCounter = summaryInput?.nextElementSibling as HTMLElement | null | undefined;
  const setHint = (hint: HTMLElement | undefined, text: string) => { if (!hint) return; const last = [...hint.childNodes].reverse().find(n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()); if (last) last.textContent = ` ${text} `; };

  function renderMeter() {
    const pf = projectFields();
    const projects = (removed.includes('project') || !pf[0]?.value ? 0 : 1) + extras.filter(x => x.kind === 'project').length;
    const skills = skillTags().length + extras.filter(x => x.kind === 'skill').length;
    const personal = ['fullname', 'title', 'email', 'phone', 'location'].every(n => input(n).trim());
    const checks: [boolean, string][] = [
      [personal, 'Điền đủ thông tin liên hệ'], [!!(input('github') || input('linkedin')), 'Thêm GitHub/LinkedIn'],
      [input('summary').trim().length >= 50, 'Viết tóm tắt bản thân'], [!!input('school') && !!input('major'), 'Thêm học vấn'],
      [projects > 0, 'Thêm dự án'], [skills >= 3, 'Thêm ít nhất 3 kỹ năng'], [avatar !== DEFAULT_AVATAR, 'Thêm ảnh chân dung'],
    ];
    const percent = Math.round(100 * checks.filter(c => c[0]).length / checks.length);
    if (meterValue) meterValue.textContent = `${percent}%`;
    if (meterBar) { meterBar.style.width = `${percent}%`; meterBar.parentElement?.setAttribute('aria-valuenow', String(percent)); }
    setHint(infoHint, personal ? 'Thông tin liên hệ đầy đủ' : 'Thiếu thông tin liên hệ');
    setHint(projectHint, `${projects} dự án`);
    const next = checks.find(c => !c[0]);
    setHint(nextHint, next ? `Gợi ý: ${next[1]} (+${100 - percent}%)` : 'CV đã đầy đủ');
    if (doneBadge) doneBadge.hidden = !personal;
    if (summaryCounter && summaryInput) summaryCounter.textContent = `${summaryInput.value.length} / 500 ký tự`;
  }

  function sync() {
    renderMeter();
    const pf = projectFields();
    const projectHidden = removed.includes('project');
    if (project) project.hidden = projectHidden;
    sheet.style.setProperty('--cv-accent', color); sheet.dataset.template = theme;
    swatches.forEach(s => s.setAttribute('aria-pressed', String(colors[s.title] === color)));
    sheet.innerHTML = `<div class="demo-cv-header"><div><h3 id="preview-name">${esc(input('fullname').toUpperCase())}</h3><p id="preview-target">${esc(input('title'))}</p><p><span id="preview-email">${esc(input('email'))}</span> · <span id="preview-phone">${esc(input('phone'))}</span></p><p id="preview-location">${esc(input('location'))}</p><p id="preview-links">${esc([input('github'), input('linkedin')].filter(Boolean).join(' · '))}</p></div><img src="${esc(avatar)}" alt="Ảnh CV" width="64" height="64"></div>
    <section><h4>Mục tiêu nghề nghiệp</h4><p id="preview-summary">${esc(input('summary'))}</p></section>
    <section><h4>Học vấn</h4><strong>${esc(input('school'))}</strong><p>${esc(schoolSection.querySelectorAll('input')[2]?.value || '')}</p><p>${esc(input('major'))}${input('gpa') ? ` · GPA: ${esc(input('gpa'))}` : ''}</p><p>${esc(input('courses'))}</p>${extrasHTML('school')}</section>
    <section><h4>Dự án</h4>${projectHidden ? '' : `<strong>${esc(pf[0]?.value || '')}</strong><p>${esc(pf[1]?.value || '')}</p><p>${esc(pf[2]?.value || '')}</p><p class="demo-prewrap">${esc(pf[3]?.value || '')}</p>`}${extrasHTML('project')}</section>
    <section><h4>Kỹ năng & chứng chỉ</h4><p>${esc(skillTags().join(' · '))}</p>${extrasHTML('skill')}<p>${esc(certificates().join(' · '))}</p></section>
    <section><h4>Hoạt động & giải thưởng</h4>${awards().map(a => `<p>${esc(a)}</p>`).join('')}${extrasHTML('award')}</section>`;
  }

  /** Typed content saved to cvs.content (and frozen into applications.cv_snapshot on apply). */
  function collect(): CvContent {
    const pf = projectFields();
    const projectHidden = removed.includes('project');
    const values: Record<string, string> = {};
    editorFields().forEach((e, i) => { values[fieldKey(e, i)] = e.value; });
    return {
      version: 1,
      personal: { name: input('fullname'), title: input('title'), email: input('email'), phone: input('phone'), location: input('location'), github: input('github'), linkedin: input('linkedin') },
      summary: input('summary'),
      education: [
        ...(input('school') ? [{ school: input('school'), major: input('major'), period: schoolSection.querySelectorAll('input')[2]?.value || '', gpa: input('gpa'), courses: input('courses') }] : []),
        ...extras.filter(x => x.kind === 'school').map(educationOf),
      ],
      projects: [
        ...(!projectHidden && pf[0]?.value ? [{ title: pf[0].value, stack: pf[1]?.value || '', link: pf[2]?.value || '', description: pf[3]?.value || '' }] : []),
        ...extras.filter(x => x.kind === 'project').map(projectOf),
      ],
      skills: [...skillTags(), ...extras.filter(x => x.kind === 'skill').map(x => x.title), ...certificates()],
      activities: [...awards().map(a => ({ title: a, detail: '' })), ...extras.filter(x => x.kind === 'award').map(activityOf)],
      theme, color, avatar: avatar === DEFAULT_AVATAR ? undefined : avatar,
      editor: { fields: values, extras, removed },
    };
  }

  // --- Local draft for unsaved edits ---------------------------------------------------------------
  const draftKey = `cv-draft:${current?.id ?? 'new'}`;
  let draftTimer = 0;
  function changed() {
    dirty = true;
    sync();
    clearTimeout(draftTimer);
    draftTimer = window.setTimeout(() => { try { write(draftKey, { at: new Date().toISOString(), content: collect() }); } catch { /* storage full: drafts are best effort */ } }, 500);
  }
  window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  async function cvFillChoices(context: Parameters<typeof generateCvFields>[0], prompt: string) {
    const projectInputs = projectFields();
    const [projectTitle, projectStack, projectLink, projectDescription] = projectInputs;
    const targets = {
      fullname: ['Họ và tên', inputEl('fullname')],
      title: ['Vị trí ứng tuyển', inputEl('title')],
      email: ['Email', inputEl('email')],
      phone: ['Số điện thoại', inputEl('phone')],
      location: ['Địa điểm', inputEl('location')],
      github: ['GitHub', inputEl('github')],
      linkedin: ['LinkedIn', inputEl('linkedin')],
      summary: ['Mục tiêu nghề nghiệp', summaryInput],
      school: ['Tên trường', inputEl('school')],
      major: ['Chuyên ngành', inputEl('major')],
      period: ['Thời gian học', schoolSection.querySelectorAll('input')[2]],
      gpa: ['GPA', inputEl('gpa')],
      courses: ['Môn học liên quan', inputEl('courses')],
      projectTitle: ['Tên dự án', projectTitle],
      projectStack: ['Công nghệ dùng trong dự án', projectStack],
      projectLink: ['Liên kết dự án', projectLink],
      projectDescription: ['Đóng góp trong dự án', projectDescription],
    } as const;
    const hasRemovedProjectData = () => removed.includes('project') && projectInputs.some(field => field.value.trim());
    const available = Object.entries(targets).filter(([key, [, target]]) =>
      target && !target.value.trim() && (!key.startsWith('project') || (project && !hasRemovedProjectData())));
    const hasSkills = () => skillTags().length > 0 || extras.some(extra => extra.kind === 'skill');
    const addSkills = !hasSkills();
    const fields = available.map(([key]): string => key);
    if (addSkills) fields.push('skills');
    if (!fields.length) throw new Error('Các ô có thể điền bằng AI đã có nội dung.');

    const suggestions = await generateCvFields(context, prompt, fields);
    const hasProjectTitle = !!projectTitle?.value.trim() ||
      (fields.includes('projectTitle') && typeof suggestions.projectTitle === 'string' && !!suggestions.projectTitle.trim());
    const choices: { key: string; title: string; text: string; apply: () => boolean }[] = [];
    for (const [key, [title, target]] of available) {
      const suggestion = suggestions[key];
      if (!target || typeof suggestion !== 'string' || !suggestion.trim() ||
          (target.maxLength > 0 && suggestion.length > target.maxLength) ||
          (key.startsWith('project') && !hasProjectTitle)) continue;
      choices.push({ key, title, text: suggestion, apply() {
        if (target.value.trim()) return false;
        if (key.startsWith('project') && (hasRemovedProjectData() || (key !== 'projectTitle' && !projectTitle?.value.trim()))) return false;
        target.value = suggestion;
        if (key === 'projectTitle') removed = removed.filter(section => section !== 'project');
        return true;
      } });
    }
    if (addSkills && Array.isArray(suggestions.skills)) {
      const names = suggestions.skills.filter((skill): skill is string => typeof skill === 'string' && !!skill.trim());
      if (names.length) choices.push({ key: 'skills', title: 'Kỹ năng', text: names.join(', '), apply() {
        if (hasSkills()) return false;
        extras.push(...names.map(title => ({ id: crypto.randomUUID(), kind: 'skill', title, detail: '' })));
        return true;
      } });
    }
    return choices;
  }

  function openCvSuggestion() {
    if (!summaryInput) return;
    const target = summaryInput;
    const cv = collect();
    const context = {
      title: input('title').trim().slice(0, 500),
      major: input('major').trim().slice(0, 500),
      school: input('school').trim().slice(0, 500),
      skills: cv.skills.join(', ').trim().slice(0, 500),
      projects: cv.projects.map(project => project.title.trim()).filter(Boolean).join(', ').slice(0, 500),
    };
    let applySuggestion: (() => void) | undefined;
    dialog('Gợi ý viết bằng AI', `
      <label for="cvb-ai-prompt">Yêu cầu cho AI</label>
      <textarea id="cvb-ai-prompt" name="prompt" maxlength="3000"
        placeholder="Mình ứng tuyển Frontend Intern, học Công nghệ thông tin và đã làm ứng dụng quản lý chi tiêu bằng React."></textarea>
      <p>Nhập thông tin của bạn để điền các mục còn trống. Để trống yêu cầu nếu chỉ muốn gợi ý phần tóm tắt.</p>
      <p class="app-muted">Yêu cầu bạn nhập cùng vị trí ứng tuyển, ngành học, trường, kỹ năng và tên dự án sẽ được gửi tới Google Gemini.</p>
    `, 'Tạo gợi ý', async form => {
        if (applySuggestion) {
          applySuggestion();
          changed();
          toast('Đã áp dụng gợi ý. Bạn có thể chỉnh sửa trước khi lưu CV.');
          return;
        }
        const promptField = form.querySelector<HTMLTextAreaElement>('[name=prompt]')!;
        const prompt = promptField.value.trim();
        if (!prompt && !Object.values(context).some(Boolean)) {
          throw new Error('Nhập yêu cầu hoặc bổ sung vị trí, học vấn, kỹ năng hay dự án để tạo gợi ý.');
        }
        const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
        const content = form.querySelector<HTMLElement>('.app-dialog-content')!;
        promptField.disabled = true;
        submit.textContent = 'Đang tạo gợi ý…';
        try {
          if (prompt) {
            const choices = await cvFillChoices(context, prompt);
            if (!form.closest('dialog')?.open) return false;
            if (!choices.length) throw new Error('Chưa có gợi ý cho các mục trống. Hãy bổ sung thông tin cụ thể trong yêu cầu.');
            const rows = choices.map(choice => {
              const checkbox = el('input', { type: 'checkbox', checked: true });
              const row = el('label', { className: 'app-setting-row' },
                el('span', {}, el('strong', {}, choice.title), el('small', { className: 'demo-prewrap' }, choice.text)),
                checkbox);
              return { ...choice, checkbox, row };
            });
            content.replaceChildren(el('p', {}, 'Chọn các mục bạn muốn điền vào CV.'), ...rows.map(row => row.row));
            rows[0].checkbox.focus();
            applySuggestion = () => {
              const selected = rows.filter(row => row.checkbox.checked);
              const addsProjectDetails = selected.some(row => row.key.startsWith('project') && row.key !== 'projectTitle');
              if (addsProjectDetails && rows.some(row => row.key === 'projectTitle' && !row.checkbox.checked)) {
                throw new Error('Chọn tên dự án để điền các thông tin còn lại của dự án.');
              }
              let applied = false;
              for (const row of selected) {
                if (row.apply()) applied = true;
              }
              if (!applied) throw new Error('Chọn ít nhất một gợi ý cho mục còn trống.');
              renderExtras();
            };
          } else {
            const suggestion = await generateCvSummary(context);
            if (!form.closest('dialog')?.open) return false;
            content.replaceChildren(
              el('p', {}, suggestion),
              el('p', {}, 'Kiểm tra nội dung trước khi dùng đoạn này để thay phần tóm tắt hiện tại.'),
            );
            applySuggestion = () => { target.value = suggestion; };
          }
          return false;
        } finally {
          promptField.disabled = false;
          submit.textContent = applySuggestion ? 'Áp dụng gợi ý' : 'Tạo gợi ý';
        }
      }, { keepOpen: true });
  }

  // --- Existing editor controls ------------------------------------------------------------------
  function renderExtras() {
    document.querySelectorAll('.demo-cv-extra-editor').forEach(e => e.remove());
    const places: Record<string, HTMLElement | undefined> = { school: schoolSection, project: projectSection, skill: skillsSection, award: awardSection };
    extras.forEach(x => {
      const row = el('div', { className: `demo-card demo-cv-extra-editor cvb-extra cvb-extra--${x.kind}` }, el('strong', {}, x.title), x.detail ? el('p', {}, x.detail) : null);
      const remove = button('Xóa', () => { extras = extras.filter(e => e.id !== x.id); renderExtras(); changed(); });
      if (x.kind === 'skill') { remove.setAttribute('aria-label', `Xóa kỹ năng ${x.title}`); row.append(remove); }
      else row.append(button('Sửa', () => edit(x.kind, x)), remove);
      places[x.kind]?.append(row);
    });
  }

  /** Save an added item: one row per item, replacing the one being edited. */
  function saveExtra(item: Extra) {
    const at = extras.findIndex(x => x.id === item.id);
    if (at >= 0) extras[at] = item; else extras.push(item);
    renderExtras(); changed();
  }
  /** Fill a <datalist> once the dialog is open (suggestions are optional: a failed lookup leaves free typing). */
  function suggest(modal: HTMLElement, id: string, load: () => Promise<string[]>) {
    const list = modal.querySelector<HTMLDataListElement>(`#${id}`);
    if (list) void load().then(names => list.replaceChildren(...names.map(n => el('option', { value: n })))).catch(() => { /* free text */ });
  }
  const opt = (v: string, text: string, current?: string) => `<option value="${v}"${v === current ? ' selected' : ''}>${text}</option>`;
  const attr = (v?: string) => esc(v || '');

  function edit(kind: string, entry?: Extra) {
    if (kind === 'skill') return addSkills();
    const d = extraData(kind, entry);
    const id = entry?.id || crypto.randomUUID();
    const verb = entry ? 'Sửa' : 'Thêm';
    const year = new Date().getFullYear();

    if (kind === 'school') {
      const modal = dialog(`${verb} trường học`, `
        <label>Tên trường *<input name="school" required maxlength="160" list="cvb-school-list" autocomplete="off" value="${attr(d.school)}"></label>
        <datalist id="cvb-school-list"></datalist>
        <label>Ngành / chuyên ngành<input name="major" maxlength="160" placeholder="VD: Kỹ thuật phần mềm" value="${attr(d.major)}"></label>
        <div class="cvb-form-row">
          <label>Năm bắt đầu<input name="from" type="number" min="1990" max="${year + 1}" inputmode="numeric" value="${attr(d.from)}"></label>
          <label>Năm kết thúc (dự kiến)<input name="to" type="number" min="1990" max="${year + 8}" inputmode="numeric" value="${attr(d.to)}"></label>
        </div>
        <div class="cvb-form-row">
          <label>GPA<input name="gpa" inputmode="decimal" maxlength="5" placeholder="VD: 3.4" value="${attr(d.gpa)}"></label>
          <label>Thang điểm<select name="scale">${opt('4', 'Thang 4', d.scale || '4')}${opt('10', 'Thang 10', d.scale)}</select></label>
        </div>
        <label>Môn học liên quan<input name="courses" maxlength="300" placeholder="VD: Cấu trúc dữ liệu, Cơ sở dữ liệu" value="${attr(d.courses)}"></label>`,
        'Lưu', form => {
          const data = { school: value(form, 'school'), major: value(form, 'major'), from: value(form, 'from'), to: value(form, 'to'),
            gpa: value(form, 'gpa').replace(',', '.'), scale: value(form, 'scale') || '4', courses: value(form, 'courses') };
          if (data.from && data.to && Number(data.to) < Number(data.from)) throw new Error('Năm kết thúc phải sau năm bắt đầu.');
          if (data.gpa && !(Number(data.gpa) >= 0 && Number(data.gpa) <= Number(data.scale))) throw new Error(`GPA phải là số từ 0 đến ${data.scale}.`);
          const row = educationOf({ id, kind, title: data.school, detail: '', data });
          saveExtra({ id, kind, title: data.school, detail: [row.major, row.period, row.gpa && `GPA ${row.gpa}`].filter(Boolean).join(' · '), data });
        }, { keepOpen: true });
      suggest(modal, 'cvb-school-list', async () => (await listUniversities()).map(u => u.name));
      return;
    }

    if (kind === 'project') {
      dialog(`${verb} dự án`, `
        <label>Tên dự án *<input name="title" required maxlength="160" value="${attr(d.title)}"></label>
        <label>Vai trò<input name="role" maxlength="80" placeholder="VD: Frontend developer, nhóm 4 người" value="${attr(d.role)}"></label>
        <label>Công nghệ sử dụng<input name="stack" maxlength="300" placeholder="Cách nhau bằng dấu phẩy, VD: React, Node.js, PostgreSQL" value="${attr(d.stack)}"></label>
        <label>Link (GitHub, demo)<input name="link" type="url" maxlength="300" placeholder="https://github.com/…" value="${attr(d.link)}"></label>
        <div class="cvb-form-row">
          <label>Bắt đầu<input name="from" type="month" value="${attr(d.from)}"></label>
          <label>Kết thúc (để trống nếu đang làm)<input name="to" type="month" value="${attr(d.to)}"></label>
        </div>
        <label>Mô tả đóng góp<textarea name="description" maxlength="1000" rows="4" placeholder="Bạn làm phần nào, giải quyết vấn đề gì, kết quả ra sao (có số liệu càng tốt)">${esc(d.description || '')}</textarea></label>`,
        'Lưu', form => {
          const data = { title: value(form, 'title'), role: value(form, 'role'), link: value(form, 'link'), from: value(form, 'from'), to: value(form, 'to'),
            // Duplicates differing only in case keep the first spelling
            stack: value(form, 'stack').split(/[,;\n]/).map(t => t.trim()).filter((t, i, all) => t && all.findIndex(o => o.toLowerCase() === t.toLowerCase()) === i).join(', '), description: value(form, 'description') };
          if (data.from && data.to && data.to < data.from) throw new Error('Thời gian kết thúc phải sau thời gian bắt đầu.');
          saveExtra({ id, kind, title: data.title, detail: [data.role, data.stack, yearRange(monthLabel(data.from), monthLabel(data.to))].filter(Boolean).join(' · '), data });
        }, { keepOpen: true });
      return;
    }

    dialog(`${verb} hoạt động / giải thưởng`, `
      <label>Loại<select name="type">${Object.entries(ACTIVITY_TYPES).map(([v, t]) => opt(v, t, d.type || 'activity')).join('')}</select></label>
      <label>Tên *<input name="name" required maxlength="160" placeholder="VD: Giải Nhì Olympic Tin học sinh viên" value="${attr(d.name)}"></label>
      <label>Tổ chức / đơn vị cấp<input name="org" maxlength="160" placeholder="VD: Hội Tin học Việt Nam" value="${attr(d.org)}"></label>
      <label>Thời gian<input name="time" maxlength="40" placeholder="VD: 2025 hoặc 09/2024 – 06/2025" value="${attr(d.time)}"></label>
      <label>Mô tả<textarea name="description" maxlength="600" rows="3" placeholder="Vai trò, việc bạn làm hoặc thành tích đạt được">${esc(d.description || '')}</textarea></label>`,
      'Lưu', form => {
        const data = { type: value(form, 'type') || 'activity', name: value(form, 'name'), org: value(form, 'org'), time: value(form, 'time'), description: value(form, 'description') };
        saveExtra({ id, kind, title: [data.name, data.org].filter(Boolean).join(' — '), detail: [ACTIVITY_TYPES[data.type], data.time].filter(Boolean).join(' · '), data });
      }, { keepOpen: true });
  }

  /** Several skills at once as chips (Enter, comma or a suggestion adds one), from the platform's skill list. */
  function addSkills() {
    const picked: string[] = [];
    const modal = dialog('Thêm kỹ năng', `
      <label>Kỹ năng<input name="skill" maxlength="60" list="cvb-skill-list" autocomplete="off" placeholder="Gõ tên kỹ năng rồi nhấn Enter"></label>
      <datalist id="cvb-skill-list"></datalist>
      <div class="cvb-chip-input" aria-live="polite"></div>
      <p class="app-muted">Ghi đúng tên công nghệ (VD: React, SQL, Figma) để nhà tuyển dụng và AI đối chiếu được với yêu cầu công việc.</p>`,
      'Thêm vào CV', () => {
        take();
        const have = new Set([...skillTags(), ...extras.filter(x => x.kind === 'skill').map(x => x.title)].map(n => n.trim().toLowerCase()));
        const fresh = picked.filter(n => !have.has(n.toLowerCase()));
        if (!picked.length) throw new Error('Nhập ít nhất một kỹ năng.');
        if (!fresh.length) throw new Error('Các kỹ năng này đã có trong CV.');
        extras.push(...fresh.map(title => ({ id: crypto.randomUUID(), kind: 'skill', title, detail: '' })));
        renderExtras(); changed();
        if (fresh.length < picked.length) toast(`Đã thêm ${fresh.length} kỹ năng, bỏ qua ${picked.length - fresh.length} kỹ năng đã có.`);
      }, { keepOpen: true });
    const typed = modal.querySelector<HTMLInputElement>('input[name=skill]')!;
    const chips = modal.querySelector<HTMLElement>('.cvb-chip-input')!;
    const draw = () => chips.replaceChildren(...picked.map(name => {
      const remove = el('button', { type: 'button', 'aria-label': `Bỏ ${name}` }, el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'close'));
      remove.addEventListener('click', () => { picked.splice(picked.indexOf(name), 1); draw(); typed.focus(); });
      return el('span', { className: 'cvb-chip' }, name, remove);
    }));
    /** Move what is typed into chips (several at once when pasted with commas). */
    function take() {
      for (const name of typed.value.split(/[,;\n]/).map(n => n.trim().slice(0, 60)).filter(Boolean)) {
        if (!picked.some(p => p.toLowerCase() === name.toLowerCase())) picked.push(name);
      }
      typed.value = '';
      draw();
    }
    typed.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); take(); } });
    // A suggestion picked from the list arrives without an inputType (or as a replacement): add it right away
    typed.addEventListener('input', e => {
      const type = (e as InputEvent).inputType;
      if (!type || type === 'insertReplacementText' || typed.value.includes(',')) take();
    });
    suggest(modal, 'cvb-skill-list', skillCatalog);
  }
  if (removed.includes('awards')) awardSection.querySelectorAll(':scope>div:last-of-type>div').forEach(e => e.remove());
  main.addEventListener('input', e => { if (!(e.target as HTMLElement).closest('[data-cv-toolbar-box]')) changed(); });

  document.querySelectorAll<HTMLButtonElement>('main button').forEach((b, index) => {
    const text = label(b), icon = b.querySelector('.material-symbols-outlined')?.textContent?.trim();
    if (/Thêm trường/.test(text)) bind(b, () => edit('school'));
    else if (/Thêm dự án/.test(text)) bind(b, () => edit('project'));
    else if (/Thêm kỹ năng/.test(text)) bind(b, () => edit('skill'));
    else if (/Thêm mục/.test(text)) bind(b, () => edit('award'));
    else if (/Hiện đại|Tối giản|Kỹ thuật/.test(text)) {
      const value: CvContent['theme'] = /Tối giản/.test(text) ? 'minimal' : /Kỹ thuật/.test(text) ? 'tech' : 'modern';
      // The design styles the active theme with these classes; move them instead of adding a highlight class
      const pick = (chosen: HTMLButtonElement) => chosen.parentElement?.querySelectorAll('button').forEach(x => {
        const on = x === chosen;
        ['bg-primary', 'text-on-primary', 'shadow-sm'].forEach(c => x.classList.toggle(c, on));
        x.setAttribute('aria-pressed', String(on));
      });
      if (value === theme) pick(b);
      bind(b, () => { theme = value; pick(b); changed(); });
    }
    else if (colors[b.title]) {
      // The design's bg-primary/bg-tertiary… classes are remapped to app tokens, so paint the CV colour itself.
      b.className = 'cv-swatch'; b.style.backgroundColor = colors[b.title]; b.setAttribute('aria-label', `Màu ${b.title}`);
      swatches.push(b);
      bind(b, () => { color = colors[b.title]; changed(); });
    }
    else if (icon === 'zoom_in' || icon === 'zoom_out') bind(b, () => { zoom = Math.max(70, Math.min(130, zoom + (icon === 'zoom_in' ? 10 : -10))); sheet.style.fontSize = 14 * zoom / 100 + 'px'; const t = b.parentElement?.querySelector('span:not(.material-symbols-outlined)'); if (t) t.textContent = zoom + '%'; });
    else if (icon === 'close') {
      const key = 'tag-' + index;
      if (removed.includes(key) || fresh) { b.parentElement?.remove(); if (!removed.includes(key)) removed.push(key); }
      else bind(b, () => { b.parentElement?.remove(); removed.push(key); changed(); });
    }
    else if (icon === 'delete') {
      const isProject = !!project?.contains(b);
      const key = isProject ? 'project' : 'certificate-' + index;
      const card = b.closest<HTMLElement>('div.p-3');
      if (!isProject && (removed.includes(key) || fresh)) { card?.remove(); if (!removed.includes(key)) removed.push(key); }
      else bind(b, () => dialog('Xóa mục khỏi CV?', '<p>Bạn có thể thêm lại mục này bằng nút Thêm.</p>', 'Xóa', () => { if (!isProject) card?.remove(); removed.push(key); changed(); }));
    }
    else if (icon === 'edit') bind(b, () => { const target = projectFields()[0]; if (removed.includes('project')) { removed = removed.filter(r => r !== 'project'); changed(); } target?.focus(); target?.select(); });
    else if (icon === 'photo_camera') bind(b, () => upload('Đổi ảnh CV', 'image/png,image/jpeg,image/webp', async file => {
      if (file.size > 2 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)) { toast('Chọn ảnh PNG, JPG hoặc WebP dưới 2 MB.'); return; }
      try { avatar = publicUrl('avatars', await uploadAvatar(file)); (document.getElementById('cv-avatar-preview') as HTMLImageElement).src = avatar; changed(); toast('Đã cập nhật ảnh (dùng cho hồ sơ và CV).'); }
      catch (error) { showError(error); }
    }));
    else if (b.id === 'ai-summary-btn') bind(b, openCvSuggestion);
    else if (/Lưu &/.test(text)) bind(b, () => void save());
    else if (/Tải PDF/.test(text)) bind(b, () => window.print());
    else if (/Xuất liên kết/.test(text)) bind(b, () => void shareLink());
  });
  (document.getElementById('cv-avatar-preview') as HTMLImageElement | null)?.setAttribute('src', avatar);

  // --- Toolbar: CV picker, title, default, public link, PDF upload, delete -----------------------------
  const picker = el('select', { 'aria-label': 'Chọn CV', 'data-cv-toolbar': 'true' } as never);
  picker.append(...cvs.map(c => new Option(`${c.title}${c.is_default ? ' (mặc định)' : ''}`, c.id)), new Option('+ Tạo CV mới', 'new'));
  picker.value = current?.id ?? 'new';
  const titleInput = el('input', { 'aria-label': 'Tên CV', value: current?.title ?? (cvs.length ? `CV ${cvs.length + 1}` : 'CV của tôi'), maxLength: 120, 'data-cv-toolbar': 'true' } as never) as HTMLInputElement;
  const status = el('span', { className: 'ei-muted cvb-status', role: 'status' });
  const defaultBtn = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral ui-btn--sm' }, 'Đặt làm mặc định');
  const publicBox = el('input', { type: 'checkbox', 'data-cv-toolbar': 'true' } as never) as HTMLInputElement;
  const publicLabel = el('label', { className: 'ui-btn ui-btn--neutral ui-btn--sm' }, publicBox, ' Công khai');
  const copyBtn = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral ui-btn--sm' }, 'Sao chép liên kết');
  const fileInput = el('input', { type: 'file', accept: 'application/pdf', hidden: true, 'data-cv-toolbar': 'true' } as never) as HTMLInputElement;
  const fileLabel = el('label', { className: 'ui-btn ui-btn--neutral ui-btn--sm' }, fileInput, 'Tải PDF lên');
  const fileLink = el('button', { type: 'button', className: 'ui-btn ui-btn--neutral ui-btn--sm' }, 'Mở PDF đã tải');
  const deleteBtn = el('button', { type: 'button', className: 'ui-btn ui-btn--danger ui-btn--sm' }, 'Xóa CV');
  const toolbar = el('div', { className: 'ui-card cv-toolbar', 'data-cv-toolbar-box': 'true', 'aria-label': 'Quản lý CV' } as never,
    el('div', { className: 'cvb-row' }, picker, titleInput, defaultBtn, publicLabel, copyBtn, fileLabel, fileLink, deleteBtn, status));
  // Inside the page container, right under the title row (not above the workflow trail)
  const headerBand = main.querySelector('section.sticky');
  if (headerBand) headerBand.after(toolbar); else main.prepend(toolbar);

  function renderToolbar() {
    const exists = !!current;
    defaultBtn.textContent = current?.is_default ? '✓ CV mặc định' : 'Đặt làm mặc định';
    defaultBtn.disabled = !exists || !!current?.is_default;
    publicBox.checked = !!current?.is_public; publicBox.disabled = !exists;
    copyBtn.hidden = !current?.is_public;
    fileLabel.hidden = !exists; fileLink.hidden = !current?.file_path; deleteBtn.hidden = !exists;
    status.textContent = exists ? `Đã lưu ${formatDateTime(current!.updated_at)}` : 'CV mới — chưa lưu';
  }
  const replaceCurrent = (row: CvRow) => {
    if (row.is_default) cvs.forEach(c => { c.is_default = c.id === row.id; });
    cvs = [row, ...cvs.filter(c => c.id !== row.id)];
    current = row;
    picker.replaceChildren(...cvs.map(c => new Option(`${c.title}${c.is_default ? ' (mặc định)' : ''}`, c.id)), new Option('+ Tạo CV mới', 'new'));
    picker.value = row.id;
    renderToolbar();
  };

  async function save() {
    try {
      const row = await saveCv(current?.id ?? null, titleInput.value, collect(), cvs.length === 0);
      const wasNew = !current;
      replaceCurrent(row);
      dirty = false;
      localStorage.removeItem(`internships:${draftKey}`);
      if (wasNew) { localStorage.removeItem('internships:cv-draft:new'); const url = new URL(location.href); url.searchParams.set('id', row.id); history.replaceState(null, '', url); }
      toast(wasNew ? 'Đã tạo CV.' : 'Đã lưu CV.');
      // Came here from the apply dialog: offer to go back to the job
      const back = safeReturnPath(new URLSearchParams(location.search).get('return'));
      if (back) dialog('Đã lưu CV', '<p>Quay lại tin tuyển dụng để nộp đơn với CV này?</p>', 'Quay lại ứng tuyển', () => location.assign(back));
      return row;
    } catch (error) { showError(error); return null; }
  }
  async function shareLink() {
    if (!current || dirty) { const row = await save(); if (!row) return; }
    if (!current!.is_public) {
      dialog('Bật liên kết công khai?', '<p>Bất kỳ ai có liên kết đều xem được CV này (không cần đăng nhập). Bạn có thể tắt bất cứ lúc nào.</p>', 'Bật và chia sẻ', async () => {
        try { replaceCurrent(await setCvFlags(current!.id, { is_public: true })); share('Chia sẻ CV', `${location.origin}${routes.cv}?slug=${current!.public_slug}`); }
        catch (error) { showError(error); }
      });
      return;
    }
    share('Chia sẻ CV', `${location.origin}${routes.cv}?slug=${current!.public_slug}`);
  }

  picker.addEventListener('change', () => {
    const go = () => location.assign(`${location.pathname}?id=${picker.value}`);
    if (dirty) dialog('Bỏ thay đổi chưa lưu?', '<p>Bản nháp vẫn được giữ trên trình duyệt này.</p>', 'Chuyển CV', go);
    else go();
  });
  titleInput.addEventListener('change', async () => { if (current) { try { replaceCurrent(await setCvFlags(current.id, { title: titleInput.value.trim() || 'CV của tôi' })); toast('Đã đổi tên CV.'); } catch (error) { showError(error); } } });
  defaultBtn.addEventListener('click', async () => { if (current) { try { replaceCurrent(await setCvFlags(current.id, { is_default: true })); toast('Đã đặt làm CV mặc định khi ứng tuyển.'); } catch (error) { showError(error); } } });
  publicBox.addEventListener('change', async () => {
    if (!current) return;
    try { replaceCurrent(await setCvFlags(current.id, { is_public: publicBox.checked })); toast(publicBox.checked ? 'CV đã công khai qua liên kết.' : 'Đã tắt liên kết công khai.'); }
    catch (error) { showError(error); publicBox.checked = !publicBox.checked; }
  });
  copyBtn.addEventListener('click', () => void shareLink());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0]; if (!file || !current) return;
    if (file.type !== 'application/pdf' || file.size > 5 * 1024 * 1024) { toast('Chọn tệp PDF dưới 5 MB.'); return; }
    try { replaceCurrent(await uploadCvFile(current.id, file)); toast('Đã đính kèm tệp PDF vào CV.'); } catch (error) { showError(error); }
    fileInput.value = '';
  });
  fileLink.addEventListener('click', async () => { if (current?.file_path) { try { window.open(await cvFileUrl(current.file_path), '_blank', 'noopener'); } catch (error) { showError(error); } } });
  deleteBtn.addEventListener('click', () => dialog('Xóa CV?', `<p>Xóa <strong>${esc(current?.title ?? '')}</strong>? Các đơn đã nộp vẫn giữ bản CV lúc nộp.</p>`, 'Xóa CV', async () => {
    try { await deleteCv(current!.id); dirty = false; location.assign(location.pathname); } catch (error) { showError(error); }
  }));

  // --- Print ---------------------------------------------------------------------------------------------
  window.addEventListener('beforeprint', () => { document.getElementById('demo-print-region')?.remove(); const print = el('div', { id: 'demo-print-region' }); print.append(sheet.cloneNode(true)); document.body.append(print); });
  window.addEventListener('afterprint', () => document.getElementById('demo-print-region')?.remove());

  renderExtras(); sync(); renderToolbar();

  // Offer an unsaved local draft that is newer than the saved CV
  const draft = read<{ at: string; content: CvContent } | null>(draftKey, null);
  if (draft && (!current || draft.at > current.updated_at) && draft.content.editor) {
    dialog('Khôi phục bản nháp?', `<p>Có thay đổi chưa lưu từ ${esc(formatDateTime(draft.at))}.</p>`, 'Khôi phục', () => {
      const d = draft.content;
      editorFields().forEach((e, i) => { const v = d.editor!.fields[fieldKey(e, i)]; if (v !== undefined) e.value = v; });
      extras = d.editor!.extras; removed = d.editor!.removed; theme = d.theme; color = d.color; avatar = d.avatar || avatar;
      renderExtras(); changed();
    });
  }
  if (new URLSearchParams(location.search).has('print')) dialog('CV đã sẵn sàng', '<p>Chọn In / Lưu PDF để mở hộp thoại in của trình duyệt.</p>', 'In / Lưu PDF', () => window.print());
}
