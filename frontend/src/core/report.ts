import { dialog, toast } from './ui/feedback';
import { supabase, type Enums } from './supabase';
import { showError, unwrap } from './errors';

const reasons: [Enums<'report_reason'>, string][] = [
  ['scam_fee', 'Yêu cầu đóng phí / lừa đảo'], ['fake_job', 'Tin tuyển dụng giả'], ['misinformation', 'Thông tin sai lệch'],
  ['harassment', 'Quấy rối'], ['spam', 'Spam'], ['inappropriate', 'Nội dung không phù hợp'], ['other', 'Khác'],
];

export interface ReportTarget { type: Enums<'report_target'>; id: string }

/** Report a database row (job, company, post, user…) to the admin queue. Guests may report too (BR-37). */
export function reportContent(_context: string, target: ReportTarget) {
  const reasonField = `<label>Lý do<select name="kind" required>${reasons.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>`;
  dialog('Báo cáo nội dung', `<p class="app-muted">Mô tả vấn đề bạn gặp với nội dung này. Ban quản trị sẽ xem xét trong thời gian sớm nhất.</p>${reasonField}<label>Chi tiết<textarea name="reason" maxlength="2000" placeholder="Thông tin sai lệch, nội dung không phù hợp..."></textarea></label>`, 'Gửi báo cáo', async form => {
    const details = (form.elements.namedItem('reason') as HTMLTextAreaElement).value.trim();
    try {
      const reason = (form.elements.namedItem('kind') as HTMLSelectElement).value as Enums<'report_reason'>;
      // reporter_id comes from its column default (auth.uid(), null for guests)
      unwrap(await supabase.from('reports').insert({ target_type: target.type, target_id: target.id, reason, details: details || null }));
      toast('Đã gửi báo cáo. Cảm ơn bạn đã giúp cộng đồng an toàn hơn.');
    } catch (error) { showError(error); }
  });
}
