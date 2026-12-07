// LinkedIn-style chat window opened from the messaging dock (dock.ts): one conversation in a small panel left of the
// dock, with realtime messages, text replies and file downloads. Interview cards and conversation settings stay on
// the messages page ("Mở trong trang Tin nhắn"). One window at a time; opening another conversation replaces it.
import { currentProfile, currentRole } from '../../core/session';
import { workspaceHref } from '../../core/workspace';
import { companyHref, routes } from '../../core/navigation';
import { publicUrl } from '../../core/supabase';
import { el } from '../../core/render';
import { showError } from '../../core/errors';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { formatDateTime, presence } from '../../core/format';
import { getConversationContext, listMessages, markConversationRead, messageAttachmentUrl, sendMessage, subscribeToMessages, type ConversationItem, type MessageItem } from './api';

export interface ChatHooks {
  /** the conversation was marked read */
  onRead(conversationId: string): void;
  /** a message was sent or received (for the dock's preview / ordering) */
  onMessage(conversationId: string, preview: string, at: string): void;
  /** the window was closed or minimized/restored (to remember it across pages) */
  onState(conversationId: string | null, minimized: boolean): void;
}

const icon = (name: string) => el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);
const iconButton = (name: string, label: string) => el('button', { type: 'button', className: 'msg-chat__icon-btn', 'aria-label': label, title: label }, icon(name));

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
const dayOf = (iso: string) => {
  const d = new Date(iso), today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Hôm nay';
  if (d.toDateString() === yesterday.toDateString()) return 'Hôm qua';
  return d.toLocaleDateString('vi-VN', { day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
};

let current: { id: string; close: () => void } | null = null;

export function closeChatWindow() { current?.close(); }

export function openChatWindow(conv: ConversationItem, hooks: ChatHooks, startMinimized = false) {
  if (current?.id === conv.id) { current.close(); }   // re-open fresh (e.g. clicked again)
  else current?.close();

  const me = currentProfile();
  const name = conv.other_user?.full_name || conv.company?.name || 'Hội thoại';
  const avatarSrc = conv.other_user?.avatar_path ? publicUrl('avatars', conv.other_user.avatar_path)
    : conv.company?.logo_path ? publicUrl('company-assets', conv.company.logo_path) : initialsAvatar(name);
  const status = presence(conv.other_user?.last_seen_at);
  const pageHref = workspaceHref(`${routes.messages}?conversation=${encodeURIComponent(conv.id)}`);
  let minimized = startMinimized;

  // --- Header -----------------------------------------------------------------------------------
  const minimize = iconButton('remove', 'Thu nhỏ');
  const close = iconButton('close', 'Đóng cuộc trò chuyện');
  const expand = el('a', { className: 'msg-chat__icon-btn', href: pageHref, 'aria-label': 'Mở trong trang Tin nhắn', title: 'Mở trong trang Tin nhắn' }, icon('open_in_full'));
  // Avatar and name lead to the other person: a student sees the recruiter's company page (recruiters have no public
  // profile); a recruiter sees the applicant in the candidates board (drawer opened), once the application is known.
  // The company name always leads to the company page. Clicking the empty part of the bar still minimizes.
  const companyLink = conv.company ? companyHref(conv.company.id) : null;
  const avatarEl = el('a', { className: `msg-chat__person ui-presence${status.online ? ' is-online' : ''}`, 'aria-label': `Xem trang của ${name}`, title: `Xem trang của ${name}` },
    el('img', { className: 'msg-chat__avatar', src: avatarSrc, alt: '' }));
  const nameEl = el('a', { className: 'msg-chat__name' }, name);
  const setPersonLink = (href: string | null) => [avatarEl, nameEl].forEach(a => { if (href) a.href = href; else a.removeAttribute('href'); });
  setPersonLink(currentRole() === 'student' ? companyLink : null);
  if (currentRole() === 'employer') {
    void getConversationContext(conv).then(ctx => {
      if (ctx.application) setPersonLink(`${routes.candidates}?job=${encodeURIComponent(ctx.application.job_id)}&application=${encodeURIComponent(ctx.application.id)}`);
    }).catch(() => { /* the name stays plain text */ });
  }
  // The company line only when the name above is a person (a contact name), not the company again
  const companyEl = conv.company && conv.other_user?.full_name && conv.other_user.full_name !== conv.company.name
    ? el('a', { className: 'msg-chat__company', href: companyLink! }, conv.company.name) : null;
  const statusText = status.label && (status.online || !companyEl) ? el('span', {}, companyEl ? ` · ${status.label}` : status.label) : null;
  const titleBar = el('div', { className: 'msg-chat__title' },
    avatarEl,
    el('span', { className: 'msg-chat__who' }, nameEl, companyEl || statusText ? el('small', {}, companyEl, statusText) : null),
    el('span', { className: 'msg-chat__badge', hidden: true }));
  const head = el('div', { className: 'msg-chat__head' }, titleBar, expand, minimize, close);

  // --- Stream -----------------------------------------------------------------------------------
  const older = el('button', { type: 'button', className: 'msg-chat__older', hidden: true }, 'Xem tin nhắn cũ hơn');
  const stream = el('div', { className: 'msg-chat__stream', role: 'log', 'aria-live': 'polite', 'aria-label': `Tin nhắn với ${name}` });
  const scroller = el('div', { className: 'msg-chat__scroll' }, older, stream);

  // --- Composer ---------------------------------------------------------------------------------
  const input = el('textarea', { className: 'msg-chat__input', rows: 1, placeholder: 'Viết tin nhắn…', 'aria-label': 'Viết tin nhắn', maxLength: 4000 }) as HTMLTextAreaElement;
  const send = el('button', { type: 'submit', className: 'msg-chat__send', 'aria-label': 'Gửi', title: 'Gửi', disabled: true }, icon('send'));
  const composer = el('form', { className: 'msg-chat__composer' }, input, send);
  const body = el('div', { className: 'msg-chat__body' }, scroller, composer);

  const win = el('section', { className: 'msg-chat', 'aria-label': `Trò chuyện với ${name}`, 'data-conversation-id': conv.id }, head, body);

  // --- Rendering --------------------------------------------------------------------------------
  const shown = new Set<string>();
  let oldest: MessageItem | null = null;
  let lastDay = '', lastSender = '', lastAt = 0;

  function bubble(msg: MessageItem) {
    const out = !!me && msg.sender_id === me.id;
    if (msg.kind === 'system') return el('p', { className: 'msg-chat__system' }, msg.body || '');
    if (msg.kind === 'interview_invite') {
      return el('div', { className: 'msg-chat__card' }, icon('event'),
        el('span', {}, el('strong', {}, 'Lời mời phỏng vấn'), el('a', { href: pageHref }, 'Xem và phản hồi trong trang Tin nhắn')));
    }
    if (msg.kind === 'availability') {
      // Student's free slots: a recruiter gets one link per future slot to the interview form (time filled in)
      const meta = msg.metadata || {};
      const slots: string[] = Array.isArray(meta.slots) ? meta.slots : [];
      const recruiterLinks = currentRole() === 'employer' && meta.job_id && meta.application_id;
      const items = slots.map(iso => {
        const when = formatDateTime(iso);
        if (!recruiterLinks || new Date(iso).getTime() <= Date.now()) return el('li', {}, when);
        const params = new URLSearchParams({ job: meta.job_id, application: meta.application_id, schedule: iso });
        return el('li', {}, el('a', { href: `${routes.candidates}?${params}` }, `Lên lịch lúc ${when}`));
      });
      return el('div', { className: 'msg-chat__card' }, icon('event_available'),
        el('span', {}, el('strong', {}, 'Lịch rảnh để phỏng vấn'), el('ul', { className: 'msg-chat__slots' }, ...items),
          meta.note ? el('small', {}, `Ghi chú: ${meta.note}`) : null));
    }
    if (msg.kind === 'file') {
      const file = el('button', { type: 'button', className: `msg-chat__bubble msg-chat__file${out ? ' is-out' : ''}` }, icon('description'),
        el('span', {}, msg.attachment_name || msg.body || 'Tệp đính kèm'));
      file.addEventListener('click', async () => {
        try { if (msg.attachment_path) window.open(await messageAttachmentUrl(msg.attachment_path), '_blank', 'noopener'); }
        catch (error) { showError(error); }
      });
      return file;
    }
    return el('p', { className: `msg-chat__bubble${out ? ' is-out' : ''}` }, msg.body || '');
  }

  /** Build rows for messages in chronological order (date separators, sender grouping within 5 minutes). */
  function rows(messages: MessageItem[]) {
    const nodes: HTMLElement[] = [];
    for (const msg of messages) {
      if (shown.has(msg.id)) continue;
      shown.add(msg.id);
      const day = dayOf(msg.created_at);
      if (day !== lastDay) { nodes.push(el('p', { className: 'msg-chat__day' }, day)); lastDay = day; lastSender = ''; }
      const out = !!me && msg.sender_id === me.id;
      const at = new Date(msg.created_at).getTime();
      const grouped = lastSender === (msg.sender_id ?? '') && at - lastAt < 5 * 60000;
      lastSender = msg.sender_id ?? ''; lastAt = at;
      nodes.push(el('div', { className: `msg-chat__row${out ? ' is-out' : ''}${grouped ? ' is-grouped' : ''}` },
        !out && !grouped && msg.kind !== 'system' ? el('img', { className: 'msg-chat__row-avatar', src: avatarSrc, alt: '' }) : null,
        el('div', { className: 'msg-chat__col' },
          bubble(msg),
          grouped ? null : el('time', { className: 'msg-chat__time', dateTime: msg.created_at }, timeOf(msg.created_at)))));
    }
    return nodes;
  }

  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
  const toBottom = () => { scroller.scrollTop = scroller.scrollHeight; };

  function append(messages: MessageItem[]) {
    const stick = atBottom();
    stream.append(...rows(messages));
    if (stick || messages.some(m => me && m.sender_id === me.id)) toBottom();
  }

  async function loadLatest() {
    stream.replaceChildren(el('p', { className: 'msg-chat__day' }, 'Đang tải…'));
    try {
      const { messages, hasOlder } = await listMessages(conv.id);
      stream.replaceChildren();
      oldest = messages[0] ?? null;
      older.hidden = !hasOlder;
      if (!messages.length) stream.append(el('p', { className: 'msg-chat__empty' }, `Bắt đầu cuộc trò chuyện với ${name}.`));
      append(messages);
      toBottom();
      void markRead();
    } catch (error) {
      stream.replaceChildren(el('p', { className: 'msg-chat__empty' }, 'Không tải được tin nhắn. Thử lại sau.'));
      showError(error);
    }
  }

  older.addEventListener('click', async () => {
    if (!oldest) return;
    older.disabled = true;
    try {
      const { messages, hasOlder } = await listMessages(conv.id, oldest);
      oldest = messages[0] ?? oldest;
      older.hidden = !hasOlder;
      // Re-render with the older batch in front so date separators and grouping stay right
      const before = scroller.scrollHeight;
      const existing = [...shown];
      const tail = { lastDay, lastSender, lastAt };   // grouping state of the newest message, for later appends
      shown.clear(); lastDay = ''; lastSender = ''; lastAt = 0;
      const olderRows = rows(messages);
      existing.forEach(id => shown.add(id));
      const seam = stream.firstElementChild;   // the newer batch's first date separator
      stream.prepend(...olderRows);
      if (seam?.classList.contains('msg-chat__day') && seam.textContent === lastDay) seam.remove();
      ({ lastDay, lastSender, lastAt } = tail);
      scroller.scrollTop += scroller.scrollHeight - before;
    } catch (error) { showError(error); }
    finally { older.disabled = false; }
  });

  let unseen = 0;
  const badge = titleBar.querySelector<HTMLElement>('.msg-chat__badge')!;
  async function markRead() {
    unseen = 0; badge.hidden = true;
    try { await markConversationRead(conv.id); hooks.onRead(conv.id); } catch { /* best effort */ }
  }

  // --- Realtime ---------------------------------------------------------------------------------
  const unsubscribe = subscribeToMessages(conv.id, row => {
    const msg = { ...row, metadata: (row.metadata ?? {}) as Record<string, unknown>, sender: null } as MessageItem;
    if (shown.has(msg.id)) return;
    stream.querySelector('.msg-chat__empty')?.remove();
    append([msg]);
    hooks.onMessage(conv.id, msg.body || msg.attachment_name || '', msg.created_at);
    if (me && msg.sender_id === me.id) return;
    if (minimized || document.visibilityState !== 'visible') { unseen++; badge.textContent = String(unseen); badge.hidden = false; }
    else void markRead();
  });

  // --- Behaviour --------------------------------------------------------------------------------
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 120)}px`; };
  input.addEventListener('input', () => { send.disabled = !input.value.trim(); autosize(); });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); composer.requestSubmit(); }
  });
  composer.addEventListener('submit', async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || send.disabled) return;
    send.disabled = true; input.disabled = true;
    try {
      const row = await sendMessage(conv.id, text);
      stream.querySelector('.msg-chat__empty')?.remove();
      append([{ ...row, metadata: (row.metadata ?? {}) as Record<string, unknown>, sender: null } as MessageItem]);
      hooks.onMessage(conv.id, text, row.created_at);
      input.value = ''; autosize();
    } catch (error) { showError(error); }
    finally { input.disabled = false; send.disabled = !input.value.trim(); input.focus(); }
  });

  function setMinimized(value: boolean) {
    minimized = value;
    win.classList.toggle('is-min', minimized);
    body.hidden = minimized;
    minimize.setAttribute('aria-expanded', String(!minimized));
    minimize.replaceChildren(icon(minimized ? 'expand_less' : 'remove'));
    minimize.setAttribute('aria-label', minimized ? 'Mở rộng' : 'Thu nhỏ'); minimize.title = minimized ? 'Mở rộng' : 'Thu nhỏ';
    hooks.onState(conv.id, minimized);
    if (!minimized) { toBottom(); if (unseen) void markRead(); input.focus(); }
  }
  head.addEventListener('click', e => { if (!(e.target as Element).closest('a, button')) setMinimized(!minimized); });
  minimize.addEventListener('click', () => setMinimized(!minimized));
  close.addEventListener('click', () => { current?.close(); hooks.onState(null, false); });
  win.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); setMinimized(true); } });

  current = {
    id: conv.id,
    close: () => { unsubscribe(); win.remove(); if (current?.id === conv.id) current = null; },
  };
  document.body.append(win);
  setMinimized(minimized);
  void loadLatest();
  return win;
}
