// Table view of the candidates board (/pages/candidates/): the default once a job has more applicants than fit on
// the kanban. Works like the common ATS list view: "Đang xét" / per-stage / "Đã loại" tabs with counts, sortable
// columns, row selection with bulk actions (move, message, export, reject), 25 rows a page. A row opens the same drawer
// as a kanban card, and order() gives the drawer its Trước / Sau sequence. State (tab, sort, page, selection)
// survives re-renders after load().
import { el } from '../../core/render';
import { applicationStatusLabel, formatDate, relativeTime } from '../../core/format';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { publicUrl } from '../../core/supabase';
import type { CvContent } from '../../core/models';
import type { JobApplication, PipelineStage } from './api';

const PAGE_SIZE = 25;
type SortKey = 'name' | 'match' | 'gpa' | 'score' | 'applied';

export interface CandidateTableActions {
  open: (applicationId: string) => void;
  move: (application: JobApplication) => void;
  bulkMove: (applications: JobApplication[]) => void;
  bulkMessage: (applications: JobApplication[]) => void;
  bulkExport: (applications: JobApplication[]) => void;
  bulkReject: (applications: JobApplication[]) => void;
}

/** Applications out of the running: listed under "Đã loại" instead of their stage. */
export const isClosed = (app: JobApplication) => ['rejected', 'withdrawn', 'offer_declined'].includes(app.status);
/** Hired applications: done, so not "Đang xét" (they stay listed under the "Đã tuyển" round). */
export const isHired = (app: JobApplication) => app.status === 'hired';
/** Statuses shown as a chip instead of the stage name. */
const statusChip: Record<string, string> = { rejected: 'ui-chip--danger', withdrawn: 'ui-chip--muted', offer_declined: 'ui-chip--muted', hired: 'ui-chip--success' };

export function createCandidateTable(host: HTMLElement, actions: CandidateTableActions) {
  let stageFilter = 'active';   // 'active' | 'closed' | <stage id>
  let sort: { key: SortKey; dir: 1 | -1 } = { key: 'applied', dir: -1 };
  let page = 0;
  const selected = new Set<string>();
  let stages: PipelineStage[] = [];
  let all: JobApplication[] = [];

  const stageOf = (app: JobApplication) => app.stage_id ?? stages[0]?.id ?? '';
  const nameOf = (app: JobApplication) => app.student?.full_name || app.student?.email || 'Ứng viên';

  function inTab(app: JobApplication) {
    if (stageFilter === 'closed') return isClosed(app);
    if (isClosed(app)) return false;
    if (stageFilter === 'active') return !isHired(app);   // "Đang xét" = still in the process
    return stageOf(app) === stageFilter;
  }

  function sorted(list: JobApplication[]) {
    const value = (app: JobApplication): string | number => {
      switch (sort.key) {
        case 'name': return nameOf(app).toLocaleLowerCase('vi');
        case 'match': return app.match_score ?? -1;
        case 'gpa': return app.student?.student_profile?.gpa ?? -1;
        case 'score': return app.score ?? -1;
        default: return new Date(app.applied_at).getTime();
      }
    };
    return [...list].sort((a, b) => {
      const x = value(a), y = value(b);
      return (typeof x === 'string' ? x.localeCompare(String(y), 'vi') : x - Number(y)) * sort.dir;
    });
  }

  function stageTabs(counts: Map<string, number>) {
    const tab = (id: string, text: string, count: number) => {
      const button = el('button', { type: 'button', role: 'tab', 'aria-selected': String(stageFilter === id), className: 'cand-tab' },
        text, el('span', { className: 'ui-chip ui-chip--neutral' }, String(count)));
      button.addEventListener('click', () => { stageFilter = id; page = 0; render(); });
      return button;
    };
    return el('div', { className: 'ui-tabs cand-tabs', role: 'tablist', 'aria-label': 'Lọc theo vòng tuyển dụng' },
      tab('active', 'Đang xét', all.filter(app => !isClosed(app) && !isHired(app)).length),
      ...stages.map(s => tab(s.id, s.name, counts.get(s.id) ?? 0)),
      tab('closed', 'Đã loại', all.filter(isClosed).length));
  }

  function header(text: string, key?: SortKey, className = '') {
    if (!key) return el('th', { scope: 'col', className }, text);
    const active = sort.key === key;
    const button = el('button', { type: 'button', className: 'cand-sort' }, text,
      el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, active ? (sort.dir === 1 ? 'arrow_upward' : 'arrow_downward') : 'unfold_more'));
    button.addEventListener('click', () => {
      sort = active ? { key, dir: sort.dir === 1 ? -1 : 1 } : { key, dir: key === 'name' ? 1 : -1 };
      page = 0; render();
    });
    return el('th', { scope: 'col', className, 'aria-sort': active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none' }, button);
  }

  function row(app: JobApplication) {
    const name = nameOf(app);
    const profile = app.student?.student_profile;
    const school = profile?.university?.short_name || profile?.university?.name || 'Chưa cập nhật trường';
    const year = profile?.graduation_year ? `Khóa ${profile.graduation_year}` : '';
    const stageName = stages.find(s => s.id === stageOf(app))?.name ?? '';
    const isNew = !app.viewed_at;
    const skills = ((app.cv_snapshot as unknown as Partial<CvContent> | null)?.skills ?? []).filter(Boolean);
    const chip = statusChip[app.status];

    const check = el('input', { type: 'checkbox', checked: selected.has(app.id), 'aria-label': `Chọn ${name}` });
    check.addEventListener('change', () => { check.checked ? selected.add(app.id) : selected.delete(app.id); render(); });

    const stageCell = chip
      ? el('span', { className: `ui-chip ${chip}` }, applicationStatusLabel[app.status] ?? app.status)
      : el('span', { className: 'cand-stage' }, stageName);

    const view = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm' }, 'Xem chi tiết');
    view.addEventListener('click', () => actions.open(app.id));
    const move = el('button', { type: 'button', className: 'ui-btn ui-btn--sm cand-outline', hidden: isClosed(app) || isHired(app) }, 'Chuyển vòng');
    move.addEventListener('click', () => actions.move(app));

    const tr = el('tr', { tabIndex: 0, className: isNew ? 'is-new' : '', 'data-cand-row': app.id, 'aria-selected': String(selected.has(app.id)) },
      el('td', { className: 'cand-col-check' }, check),
      el('td', { className: 'cand-col-person' },
        el('div', { className: 'cand-person' },
          el('img', { className: 'ui-avatar ui-avatar--sm', src: publicUrl('avatars', app.student?.avatar_path) || initialsAvatar(name), alt: '' }),
          el('div', { className: 'cand-person__text' },
            el('span', { className: 'cand-person__name' }, name, isNew ? el('span', { className: 'cand-new' }, 'Mới') : null),
            el('span', { className: 'cand-person__sub' }, [school, year].filter(Boolean).join(' · ')),
            el('span', { className: 'cand-person__stage' }, chip ? (applicationStatusLabel[app.status] ?? '') : stageName),
            app.knockout_passed === false ? el('span', { className: 'ui-chip ui-chip--danger cand-ko' }, 'Không đạt câu hỏi sàng lọc') : null))),
      el('td', { className: 'cand-col-stage' }, stageCell),
      el('td', { className: 'cand-col-num', title: app.match_source === 'ai' ? 'Điểm phù hợp do AI đánh giá CV đã nộp' : app.match_source === 'skills' ? 'Tỉ lệ kỹ năng trùng khớp (chưa có đánh giá AI)' : 'Chưa có % phù hợp' },
        app.match_score != null ? `${app.match_score}%` : '—', app.match_source === 'ai' ? el('span', { className: 'cvr-ai' }, 'AI') : null),
      el('td', { className: 'cand-col-num cand-col-gpa' }, profile?.gpa != null ? profile.gpa.toFixed(1) : '—'),
      el('td', { className: 'cand-col-num cand-col-score', title: app.score != null ? 'Điểm phiếu đánh giá (0–100)' : 'Chưa có phiếu đánh giá' }, app.score != null ? String(app.score) : '—'),
      el('td', { className: 'cand-col-skills' }, el('div', { className: 'cand-skills' },
        ...skills.slice(0, 2).map(s => el('span', { className: 'ui-chip ui-chip--neutral' }, s)),
        skills.length > 2 ? el('span', { className: 'cand-more' }, `+${skills.length - 2}`) : null)),
      el('td', { className: 'cand-col-date', title: formatDate(app.applied_at) }, relativeTime(app.applied_at)),
      el('td', { className: 'cand-col-actions' }, el('div', { className: 'cand-row-actions' }, view, move)));

    tr.addEventListener('click', event => { if (!(event.target as Element).closest('button, a, input, label')) actions.open(app.id); });
    tr.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target === tr) actions.open(app.id); });
    return tr;
  }

  function render() {
    const counts = new Map<string, number>();
    for (const app of all) if (!isClosed(app)) counts.set(stageOf(app), (counts.get(stageOf(app)) ?? 0) + 1);
    const list = sorted(all.filter(inTab));
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    const shown = list.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    for (const id of selected) if (!all.some(app => app.id === id)) selected.delete(id);

    // Bulk bar (only while something is selected)
    const chosen = all.filter(app => selected.has(app.id));
    const bulkButton = (text: string, icon: string, run: (apps: JobApplication[]) => void, variant = 'ui-btn--tertiary') => {
      const button = el('button', { type: 'button', className: `ui-btn ui-btn--sm ${variant}` },
        el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, icon), text);
      button.addEventListener('click', () => run(chosen));
      return button;
    };
    const clear = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm' }, 'Bỏ chọn');
    clear.addEventListener('click', () => { selected.clear(); render(); });
    const bulk = el('div', { className: 'cand-bulk', hidden: !chosen.length, role: 'status' },
      el('span', {}, `Đã chọn ${chosen.length} ứng viên`),
      bulkButton('Chuyển vòng', 'move_item', actions.bulkMove, 'cand-outline'),
      bulkButton('Nhắn tin', 'chat', actions.bulkMessage),
      bulkButton('Xuất Excel', 'download', actions.bulkExport),
      bulkButton('Từ chối', 'block', actions.bulkReject, 'cand-danger'),
      clear);

    // Select all on this page
    const pageAll = el('input', { type: 'checkbox', 'aria-label': 'Chọn tất cả ứng viên trên trang này' });
    pageAll.checked = shown.length > 0 && shown.every(app => selected.has(app.id));
    pageAll.indeterminate = !pageAll.checked && shown.some(app => selected.has(app.id));
    pageAll.addEventListener('change', () => { shown.forEach(app => pageAll.checked ? selected.add(app.id) : selected.delete(app.id)); render(); });

    const emptyTitle = !all.length ? 'Không có ứng viên phù hợp' : stageFilter === 'closed' ? 'Chưa có hồ sơ bị loại' : 'Không có ứng viên trong vòng này';
    const body = shown.length
      ? el('tbody', {}, ...shown.map(row))
      : el('tbody', {}, el('tr', {}, el('td', { colSpan: 10 },
          el('div', { className: 'ui-empty' },
            el('span', { className: 'ui-empty__icon' }, el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, 'person_search')),
            el('h3', {}, emptyTitle),
            el('p', {}, all.length ? 'Chọn tab khác để xem ứng viên.' : 'Thử đổi từ khóa tìm kiếm hoặc bộ lọc.')))));

    const table = el('table', { className: 'cand-table' },
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col', className: 'cand-col-check' }, pageAll),
        header('Ứng viên', 'name', 'cand-col-person'),
        header('Vòng', undefined, 'cand-col-stage'),
        header('Phù hợp', 'match', 'cand-col-num'),
        header('GPA', 'gpa', 'cand-col-num cand-col-gpa'),
        header('Đánh giá', 'score', 'cand-col-num cand-col-score'),
        header('Kỹ năng', undefined, 'cand-col-skills'),
        header('Ngày nộp', 'applied', 'cand-col-date'),
        el('th', { scope: 'col', className: 'cand-col-actions' }, el('span', { className: 'cand-sr' }, 'Thao tác')))),
      body);

    // Pager
    const prev = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm', disabled: page === 0 }, 'Trước');
    prev.addEventListener('click', () => { page -= 1; render(); });
    const next = el('button', { type: 'button', className: 'ui-btn ui-btn--tertiary ui-btn--sm', disabled: page >= pages - 1 }, 'Sau');
    next.addEventListener('click', () => { page += 1; render(); });
    const from = list.length ? page * PAGE_SIZE + 1 : 0;
    const pager = el('div', { className: 'cand-pager', hidden: list.length <= PAGE_SIZE },
      el('span', {}, `${from}–${page * PAGE_SIZE + shown.length} trong ${list.length} ứng viên`), prev, next);

    // Keep keyboard focus on the same row (or its checkbox) across the re-render
    const active = host.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const focusRow = active?.closest<HTMLElement>('[data-cand-row]')?.dataset.candRow;
    const focusCheckbox = active?.matches('input[type=checkbox]') ?? false;
    host.replaceChildren(el('div', { className: 'ui-card ui-card--flush cand-table-card' },
      stageTabs(counts), bulk, el('div', { className: 'cand-table-wrap' }, table), pager));
    if (focusRow) host.querySelector<HTMLElement>(`[data-cand-row="${focusRow}"]${focusCheckbox ? ' input' : ''}`)?.focus();
  }

  return {
    /** Re-render with fresh data; keeps the tab, sort, page and still-present selection. */
    update(nextStages: PipelineStage[], applications: JobApplication[]) {
      stages = nextStages; all = applications;
      if (!['active', 'closed'].includes(stageFilter) && !stages.some(s => s.id === stageFilter)) stageFilter = 'active';
      render();
    },
    /** Switches to a tab ('active' | 'closed' | stage id), e.g. "Đã loại" from the kanban's closed-cards note. */
    showTab(id: string) { stageFilter = id; page = 0; render(); },
    /** Ids in the order the table shows them (current tab and sort, every page): the drawer's Trước / Sau. */
    order: () => sorted(all.filter(inTab)).map(app => app.id),
    /** Shows the page that holds this row and marks it, when the drawer moves to another candidate. */
    reveal(id: string) {
      const index = sorted(all.filter(inTab)).findIndex(app => app.id === id);
      if (index >= 0 && Math.floor(index / PAGE_SIZE) !== page) { page = Math.floor(index / PAGE_SIZE); render(); }
      host.querySelectorAll('[data-cand-row].is-current').forEach(r => r.classList.remove('is-current'));
      host.querySelector(`[data-cand-row="${id}"]`)?.classList.add('is-current');
    },
    clearSelection() { selected.clear(); },
  };
}
