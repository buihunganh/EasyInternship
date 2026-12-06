# messages

**Owner:** _(name)_ · **Pages:** `messages` (login-gated; student view, or recruiter view with `?workspace=employer`) · **Diagrams:** DFD Process 6, Sequence_Direct_Messaging

| File | What it does |
|---|---|
| `index.ts` | `setup` → `setupMessages` |
| `messages.css` | page styles (prefix `msg-`): one flush card = list / thread / context panel; scoped over the design's Tailwind classes; mobile list → thread switch via `.msg-show-thread` on `.msg-grid` |
| `dock.ts`, `dock.css` | messaging dock (prefix `msg-dock`): bottom-right panel on every signed-in student/employer page except `messages` (`messagesDock` module in `index.ts`); collapsed bar with unread count, expanded list (Hộp thư / Lưu trữ, search); a row opens the conversation in the chat window (Ctrl/⌘/middle-click still opens `messages?conversation=<id>`). Hidden under 1024px and in print. Storage: `messages:dock-open` |
| `chatWindow.ts` | LinkedIn-style chat window left of the dock (prefix `msg-chat`, styles in `dock.css`): one conversation at a time, latest messages + "Xem tin nhắn cũ hơn", realtime (`subscribeToMessages`), text replies (Enter sends, Shift+Enter new line), file downloads; interview cards link to the messages page. Header: avatar / name lead to the other side (student → the recruiter's company page; recruiter → `candidates?job=…&application=…`, resolved with `getConversationContext`), the company name to the company page; the empty part of the bar minimizes. Marks the conversation read and updates the dock row; minimize / close; the open window is remembered across pages (`messages:dock-chat`) |
| active status | Facebook-style: `startPresence()` (`core/session.ts`, started in `main.ts`) writes `profiles.last_seen_at` every minute while the tab is visible; `presence()` (`core/format.ts`) turns it into a green `.ui-presence` dot (< 5 min) and "Hoạt động … trước" (< 24 h). Shown in the dock and on the messages list and thread header, refreshed every minute via `lastSeen()`. Readable by whoever may see the profile (RLS `private.can_view_profile`); the DB clamps it to `now()` and a beat does not bump `updated_at` (migration `…13_security_hardening`). |
| `messages.ts` | conversation list, send messages and files, mute / archive / read state, conversation menu, report |

**Storage:** messages, files and per-conversation flags are in Supabase; conversation reports go to the `reports` table (read by admin). `localStorage` only keeps `messages:dock-open` and `messages:dock-chat`.

The employer's conversation context links to the recruiting drawer for that conversation's application, including the CV and AI review.

**Watch out**
- When the dock is visible, the workspace footer reserves room for it so the support link remains clickable.
- Core's "…" button handling skips this page on purpose (`prepareOptionButtons`). The conversation menu is yours.
- The design's `filter_list` icon in the conversation list is hidden: the tabs (Tất cả / Chưa đọc / Lưu trữ) are the filter.
- Header "Video Call": opens the meeting link of the coming online interview and is hidden when there is none (no link to a cancelled or past interview).
- Composer calendar button (one action per state, both sides; hidden after an offer, at the end of the application or without one): no interview yet → recruiter "Lên lịch phỏng vấn" (shared form `core/ui/interviewForm.ts`, `schedule_interview`, stays in the chat) / student "Gửi lịch rảnh"; an interview coming → recruiter "Cập nhật lịch phỏng vấn" (`update_interview`, a time the student proposed is pre-filled) / student "Đề xuất đổi lịch phỏng vấn" (`respond_interview`).
- "Lịch rảnh" card (migration `…130000_messages_availability`, message kind `availability`): the student sends 1–3 future slots through `propose_interview_times`. The recruiter's card has a "Lên lịch lúc …" button per future slot that opens the interview form in the chat with that time; once an invite follows, the card only lists the times. The chat window (dock) shows the card with links to `candidates?…&schedule=<iso>`, which opens the board's form with that time.
- The same page serves students and recruiters. Check both: sign in as `student`, then as `recruiter`.
- `messages.ts` still finds the design markup structurally (`aside:first-child`, `section.children[1]`, `rightAside.children[n]`, `.overflow-y-auto.space-y-md`, `input[placeholder^="Nhập tin nhắn"]`). Add classes to those elements, never move or reorder them. The composer stays an `<input>` (tests fill it) and its toolbar buttons are found by icon name.
- Conversation rows, message bubbles, the interview ticket and the context cards are generated in `messages.ts` with `msg-*` classes; the RSVP texts and `.app-rsvp-*`, `.app-file-download`, `.app-view-*-btn`, `.app-upload-doc-btn`, `#conversation-status` are used by e2e tests.
- The composer (`.msg-composer` and `.msg-field`) is hidden until a conversation is open (`showThreadChrome`). Students don't get the "<>" (`code`) button and see a link to `/pages/applications/` when the list is empty.
- Mobile: the list is shown first; opening a conversation adds `.msg-show-thread`, and the back button (`.msg-back`) removes it. The context panel shows only at >=1280px.
