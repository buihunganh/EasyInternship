// Open a conversation in the messaging dock's chat window (modules/messages/dock.ts listens for the event), so
// "Nhắn tin" buttons on other pages don't leave the page. Where there is no dock (small screens, the messages page
// itself) nobody cancels the event and we fall back to the messages page.
import { routes } from './navigation';
import { workspaceHref } from './workspace';

export const OPEN_CONVERSATION_EVENT = 'ei:open-conversation';
export interface OpenConversationDetail { conversationId: string; fallbackHref: string }

export function openConversation(conversationId: string) {
  const fallbackHref = workspaceHref(`${routes.messages}?conversation=${encodeURIComponent(conversationId)}`);
  const event = new CustomEvent<OpenConversationDetail>(OPEN_CONVERSATION_EVENT, { detail: { conversationId, fallbackHref }, cancelable: true });
  if (window.dispatchEvent(event)) location.assign(fallbackHref);
}
