// Messaging dock: a LinkedIn-style panel pinned to the bottom-right of every signed-in page except
// /pages/messages/ itself. Collapsed it is one bar (own avatar, "Nhắn tin", unread count); expanded it
// lists conversations (Hộp thư / Lưu trữ) with a search box. A row opens the conversation in a small chat window
// left of the dock (chatWindow.ts), like LinkedIn; Ctrl/⌘-click or middle-click still opens the messages page.
// The open window (and whether it is minimized) is remembered across pages.
import './dock.css';
import { currentProfile, currentRole } from '../../core/session';
import { workspaceHref } from '../../core/workspace';
import { routes } from '../../core/navigation';
import { publicUrl } from '../../core/supabase';
import { el } from '../../core/render';
import { normal } from '../../core/ui/actions';
import { read, write } from '../../core/storage';
import { initialsAvatar } from '../../core/layout/siteHeader';
import { presence } from '../../core/format';
import { OPEN_CONVERSATION_EVENT, type OpenConversationDetail } from '../../core/chat';
import { lastSeen, listConversations, type ConversationItem } from './api';
import { openChatWindow } from './chatWindow';

const OPEN_KEY = 'messages:dock-open';
const CHAT_KEY = 'messages:dock-chat';

const icon = (name: string) => el('span', { className: 'material-symbols-outlined', 'aria-hidden': 'true' }, name);

function shortTime(value: string | null) {
  if (!value) return '';
  const d = new Date(value), now = new Date();
  return d.toDateString() === now.toDateString()
    ? d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('vi-VN', { day: 'numeric', month: 'short' });
}

function partner(c: ConversationItem) {
  const name = c.other_user?.full_name || c.company?.name || 'Hội thoại';
  const src = c.other_user?.avatar_path ? publicUrl('avatars', c.other_user.avatar_path)
    : c.company?.logo_path ? publicUrl('company-assets', c.company.logo_path) : initialsAvatar(name);
  return { name, src };
}

function row(c: ConversationItem, onOpen: (c: ConversationItem) => void) {
  const { name, src } = partner(c);
  const unread = c.unread_count > 0;
  const status = presence(c.other_user?.last_seen_at);
  const href = workspaceHref(`${routes.messages}?conversation=${encodeURIComponent(c.id)}`);
  const link = el('a', { className: `msg-dock__row${unread ? ' is-unread' : ''}`, href, 'aria-label': `${name}${status.online ? ', đang hoạt động' : ''}${unread ? `, ${c.unread_count} tin chưa đọc` : ''}` },
      el('span', { className: `ui-presence${status.online ? ' is-online' : ''}` }, el('img', { className: 'msg-dock__avatar', src, alt: '' })),
      el('span', { className: 'msg-dock__text' },
        el('span', { className: 'msg-dock__line' },
          el('strong', { className: 'msg-dock__name' }, name),
          el('time', { className: 'msg-dock__time', dateTime: c.last_message_at || '' }, shortTime(c.last_message_at))),
        el('span', { className: 'msg-dock__line' },
          el('span', { className: 'msg-dock__preview' }, c.last_message_preview || 'Bắt đầu cuộc trò chuyện'),
          unread ? el('span', { className: 'msg-dock__count', 'aria-hidden': 'true' }, String(c.unread_count)) : null)));
  link.addEventListener('click', e => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   // new tab / window: the full page
    e.preventDefault();
    onOpen(c);
  });
  return el('li', {}, link);
}

export async function setupMessagesDock() {
  const role = currentRole();
  const me = currentProfile();
  if (!me || (role !== 'student' && role !== 'employer') || document.getElementById('msg-dock')) return;

  let open = read<boolean>(OPEN_KEY, false);
  let tab: 'inbox' | 'archive' = 'inbox';
  let items: ConversationItem[] = [];
  let loaded: 'inbox' | 'archive' | null = null;
  let query = '';

  const count = el('span', { className: 'msg-dock__badge', role: 'status', 'aria-atomic': 'true' });
  const toggle = el('button', { type: 'button', className: 'msg-dock__icon-btn msg-dock__toggle', 'aria-controls': 'msg-dock-body' }, icon('expand_less'));
  const head = el('div', { className: 'msg-dock__head' },
    el('button', { type: 'button', className: 'msg-dock__title' },
      el('img', { className: 'msg-dock__me', src: me.avatar_path ? publicUrl('avatars', me.avatar_path) : initialsAvatar(me.full_name), alt: '' }),
      el('span', {}, 'Nhắn tin'), count),
    toggle);

  const search = el('input', { type: 'search', className: 'msg-dock__search', placeholder: 'Tìm tin nhắn', 'aria-label': 'Tìm tin nhắn' }) as HTMLInputElement;
  const tabs = (['inbox', 'archive'] as const).map(key => el('button', {
    type: 'button', role: 'tab', id: `msg-dock-tab-${key}`, className: 'msg-dock__tab', 'aria-controls': 'msg-dock-list',
  }, key === 'inbox' ? 'Hộp thư' : 'Lưu trữ'));
  const list = el('ul', { className: 'msg-dock__list', id: 'msg-dock-list', role: 'tabpanel' });
  const body = el('div', { className: 'msg-dock__body', id: 'msg-dock-body' },
    search,
    el('div', { className: 'msg-dock__tabs', role: 'tablist', 'aria-label': 'Hộp thư' }, ...tabs),
    list,
    el('a', { className: 'msg-dock__all', href: workspaceHref(routes.messages) }, 'Mở trang tin nhắn'));
  const dock = el('aside', { className: 'msg-dock', id: 'msg-dock', 'aria-label': 'Nhắn tin' }, head, body);

  function renderList() {
    const shown = items.filter(c => !query || normal([partner(c).name, c.company?.name, c.last_message_preview].join(' ')).includes(query));
    list.replaceChildren(...(shown.length ? shown.map(c => row(c, openChat))
      : [el('li', { className: 'msg-dock__empty' }, query ? 'Không có hội thoại phù hợp.' : tab === 'inbox' ? 'Chưa có cuộc trò chuyện nào.' : 'Chưa lưu trữ cuộc trò chuyện nào.')]));
  }

  function renderCount() {
    const unread = items.filter(c => c.unread_count > 0).length;   // called after an inbox load only
    count.textContent = unread ? String(unread) : '';
    count.hidden = !unread;
    count.setAttribute('aria-label', unread ? `${unread} cuộc trò chuyện chưa đọc` : '');
  }

  const chatHooks = {
    onRead(id: string) {
      const c = items.find(i => i.id === id);
      if (!c || !c.unread_count) return;
      c.unread_count = 0;
      if (loaded === 'inbox') renderCount();
      renderList();
    },
    onMessage(id: string, preview: string, at: string) {
      const c = items.find(i => i.id === id);
      if (!c) return;
      c.last_message_preview = preview; c.last_message_at = at;
      items = [c, ...items.filter(i => i !== c)];
      renderList();
    },
    onState(id: string | null, minimized: boolean) { write(CHAT_KEY, id ? { id, minimized } : null); },
  };
  function openChat(c: ConversationItem, minimized = false) { openChatWindow(c, chatHooks, minimized); }

  async function load() {
    if (loaded === tab) return;
    list.replaceChildren(el('li', { className: 'msg-dock__empty' }, 'Đang tải…'));
    try {
      items = await listConversations(0, undefined, tab === 'archive');
      loaded = tab;
    } catch {
      items = [];
      list.replaceChildren(el('li', { className: 'msg-dock__empty' }, 'Không tải được tin nhắn. Thử lại sau.'));
      return;
    }
    if (tab === 'inbox') renderCount();
    renderList();
  }

  function render() {
    dock.classList.toggle('is-open', open);
    body.hidden = !open;
    toggle.replaceChildren(icon(open ? 'expand_more' : 'expand_less'));
    const label = open ? 'Thu gọn tin nhắn' : 'Mở rộng tin nhắn';
    toggle.setAttribute('aria-label', label); toggle.title = label;
    toggle.setAttribute('aria-expanded', String(open));
    tabs.forEach((t, i) => t.setAttribute('aria-selected', String((i === 0) === (tab === 'inbox'))));
  }

  // Keep the green dots current while the list is open (people come and go).
  setInterval(async () => {
    if (!open || document.visibilityState !== 'visible' || !items.length) return;
    const seen = await lastSeen(items.flatMap(c => c.other_user ? [c.other_user.id] : [])).catch(() => null);
    if (!seen) return;
    items.forEach(c => { if (c.other_user && seen.has(c.other_user.id)) c.other_user.last_seen_at = seen.get(c.other_user.id) ?? null; });
    renderList();
  }, 60_000);

  const setOpen = (value: boolean) => { open = value; write(OPEN_KEY, open); render(); if (open) void load(); };
  head.querySelector('.msg-dock__title')!.addEventListener('click', () => setOpen(!open));
  toggle.addEventListener('click', () => setOpen(!open));
  tabs.forEach((t, i) => t.addEventListener('click', () => { tab = i === 0 ? 'inbox' : 'archive'; render(); void load(); }));
  search.addEventListener('input', () => { query = normal(search.value.trim()); renderList(); });
  dock.addEventListener('keydown', e => { if (e.key === 'Escape' && open) { setOpen(false); toggle.focus(); } });

  document.body.append(dock);
  // "Nhắn tin" buttons elsewhere (core/chat.ts openConversation) open the chat window here instead of leaving the page.
  // Hidden dock (small screens): leave the event alone so the caller falls back to the messages page.
  window.addEventListener(OPEN_CONVERSATION_EVENT, event => {
    if (getComputedStyle(dock).display === 'none') return;
    event.preventDefault();
    const { conversationId, fallbackHref } = (event as CustomEvent<OpenConversationDetail>).detail;
    void (async () => {
      let conv = items.find(c => c.id === conversationId);
      if (!conv) {
        conv = (await listConversations(0, conversationId).catch(() => []))[0];
        if (conv && loaded === 'inbox') { items = [conv, ...items]; renderList(); }   // a brand-new conversation
      }
      if (conv) openChat(conv);
      else location.assign(fallbackHref);
    })();
  });
  render();
  await load();   // also gives the collapsed bar its unread count

  // Re-open the chat window that was open on the previous page
  const saved = read<{ id: string; minimized: boolean } | null>(CHAT_KEY, null);
  const again = saved ? items.find(c => c.id === saved.id) : undefined;
  if (saved && again) openChat(again, saved.minimized);
  else if (saved) write(CHAT_KEY, null);
}
