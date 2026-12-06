// The interview scheduling form, shared by the candidates board (recruiting) and the chat (messages). Each module
// sends the values through its own api.ts (schedule_interview); this file only builds and reads the form.
import { dialog } from './feedback';
import { esc, value } from './actions';
import { localDateTimeInput } from '../format';

export interface InterviewFormValues {
  mode: 'online' | 'onsite' | 'phone';
  scheduled_at: string;   // ISO
  meeting_url: string;
  location: string;
  notes: string;
}

/**
 * Open "Lên lịch phỏng vấn". `at` pre-fills the time (e.g. a slot from the student's "Lịch rảnh" card); without it
 * the default is two days ahead at 09:30. Errors thrown by `submit` show inside the dialog.
 */
export function openInterviewForm(title: string, submit: (values: InterviewFormValues) => Promise<unknown>, at?: Date) {
  const time = at && at.getTime() > Date.now() ? new Date(at) : new Date(Date.now() + 86400000 * 2);
  if (!at) time.setHours(9, 30, 0, 0);
  const modal = dialog(title, `
    <label>Hình thức phỏng vấn
      <select name="mode">
        <option value="online">Trực tuyến (Google Meet / Zoom)</option>
        <option value="onsite">Tại văn phòng công ty</option>
        <option value="phone">Qua điện thoại</option>
      </select>
    </label>
    <label>Thời gian phỏng vấn
      <input type="datetime-local" name="scheduled_at" required min="${esc(localDateTimeInput(new Date()))}" value="${esc(localDateTimeInput(time))}">
    </label>
    <label>Link phòng họp (nếu trực tuyến)
      <input type="url" name="meeting_url" placeholder="https://meet.google.com/...">
    </label>
    <label>Địa điểm (nếu tại văn phòng)
      <input type="text" name="location">
    </label>
    <label>Ghi chú cho ứng viên
      <textarea name="notes" placeholder="Nội dung phỏng vấn, hồ sơ cần chuẩn bị..."></textarea>
    </label>
  `, 'Gửi lời mời phỏng vấn', async form => {
    const when = new Date(value(form, 'scheduled_at'));
    if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) throw new Error('Thời gian phỏng vấn phải ở tương lai.');
    await submit({
      mode: (value(form, 'mode') || 'online') as InterviewFormValues['mode'],
      scheduled_at: when.toISOString(),
      meeting_url: value(form, 'meeting_url'),
      location: value(form, 'location'),
      notes: value(form, 'notes'),
    });
  }, { keepOpen: true });
  const mode = modal.querySelector<HTMLSelectElement>('[name="mode"]')!;
  const meeting = modal.querySelector<HTMLInputElement>('[name="meeting_url"]')!;
  const place = modal.querySelector<HTMLInputElement>('[name="location"]')!;
  const sync = () => { meeting.required = mode.value === 'online'; place.required = mode.value === 'onsite'; };
  mode.addEventListener('change', sync);
  sync();
  return modal;
}
