// /pages/cv/?slug=<public_slug>: a CV the student made public, readable by anyone (RLS: is_public).
import { routes } from '../../core/navigation';
import { bind } from '../../core/ui/actions';
import { formatDate } from '../../core/format';
import { el, stateBlock } from '../../core/render';
import { showError } from '../../core/errors';
import type { CvContent } from '../../core/models';
import { cvFileUrl, publicCv } from './api';

import { renderCvSheet } from '../../core/cvSheet';

export async function setupPublicCv() {
  const main = document.querySelector<HTMLElement>('main')!;
  const sheet = document.getElementById('a4-cv-sheet')!;
  const slug = new URLSearchParams(location.search).get('slug');
  const notFound = () => main.replaceChildren(el('div', { className: 'ei-page ei-page-narrow' },
    stateBlock('empty', 'CV không tồn tại hoặc chủ sở hữu đã tắt liên kết công khai.'), el('a', { className: 'ui-btn ui-btn--primary ui-btn--md', href: routes.jobs }, 'Về trang chủ')));
  if (!slug) { notFound(); return; }
  let cv: Awaited<ReturnType<typeof publicCv>> = null;
  try { cv = await publicCv(slug); } catch (error) { showError(error); }
  if (!cv) { notFound(); return; }
  const content = cv.content as unknown as CvContent;
  document.title = `${content.personal?.name || cv.title} — CV | Internships.io`;
  document.getElementById('cv-title')!.textContent = content.personal?.name || cv.title;
  document.getElementById('cv-updated')!.textContent = `Cập nhật ${formatDate(cv.updated_at)}`;
  renderCvSheet(sheet, content);
  bind(document.getElementById('cv-print'), () => window.print());
  const file = document.getElementById('cv-file') as HTMLButtonElement;
  if (cv.file_path) {
    file.hidden = false;
    bind(file, async () => { try { window.open(await cvFileUrl(cv!.file_path!), '_blank', 'noopener'); } catch (error) { showError(error); } });
  }
  window.addEventListener('beforeprint', () => { document.getElementById('demo-print-region')?.remove(); const region = el('div', { id: 'demo-print-region' }); region.append(sheet.cloneNode(true)); document.body.append(region); });
  window.addEventListener('afterprint', () => document.getElementById('demo-print-region')?.remove());
}
