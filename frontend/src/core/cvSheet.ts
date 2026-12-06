import { initialsAvatar } from './layout/siteHeader';
import type { CvContent } from './models';
import { esc } from './ui/actions';

/** Render the same read-only document in the editor, on a public link and from an application snapshot. */
export function renderCvSheet(sheet: HTMLElement, cv: Partial<CvContent>) {
  const person = cv.personal;
  const name = person?.name || '';
  const entry = (title: string, lines: string[], index: number) =>
    `<div${index ? ' class="demo-cv-entry"' : ''}><strong>${esc(title)}</strong>${lines.filter(Boolean).map(line => `<p class="demo-prewrap">${esc(line)}</p>`).join('')}</div>`;
  sheet.dataset.template = cv.theme || 'modern';
  sheet.style.setProperty('--cv-accent', /^#[a-f\d]{6}$/i.test(cv.color || '') ? cv.color! : '#3f5baa');
  sheet.innerHTML = `<div class="demo-cv-header"><div><h3 id="preview-name">${esc(name.toUpperCase())}</h3>
    <p id="preview-target">${esc(person?.title || '')}</p><p><span id="preview-email">${esc(person?.email || '')}</span>${person?.email && person.phone ? ' · ' : ''}<span id="preview-phone">${esc(person?.phone || '')}</span></p>
    <p id="preview-location">${esc(person?.location || '')}</p><p id="preview-links">${esc([person?.github, person?.linkedin].filter(Boolean).join(' · '))}</p></div>
    <img src="${esc(cv.avatar || initialsAvatar(name || 'CV'))}" alt="Ảnh CV" width="64" height="64"></div>
    <section><h4>Mục tiêu nghề nghiệp</h4><p class="demo-prewrap" id="preview-summary">${esc(cv.summary || '')}</p></section>
    <section><h4>Học vấn</h4>${(cv.education || []).map((e, i) => entry(e.school, [e.period, [e.major, e.gpa && `GPA: ${e.gpa}`].filter(Boolean).join(' · '), e.courses], i)).join('')}</section>
    <section><h4>Dự án</h4>${(cv.projects || []).map((p, i) => entry(p.title, [p.stack, p.link, p.description], i)).join('')}</section>
    <section><h4>Kỹ năng &amp; chứng chỉ</h4>${(cv.skills || []).map(skill => entry(skill, [cv.editor?.extras?.find(item => item.kind === 'skill' && item.title === skill)?.detail || ''], 1)).join('')}</section>
    <section><h4>Hoạt động &amp; giải thưởng</h4>${(cv.activities || []).map((a, i) => entry(a.title, [a.detail], i)).join('')}</section>`;
}
