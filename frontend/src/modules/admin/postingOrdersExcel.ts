import { downloadExcelReport, excelDate, excelFormats, excelReportDate } from '../../core/ui/excelReport';
import type { PostingOrder } from './api';

export function exportPostingOrdersExcel(
  orders: PostingOrder[],
  labels: Record<PostingOrder['status'], string>,
  { status, term }: { status: string; term: string },
) {
  return downloadExcelReport(`bao-cao-don-goi-dang-tin-${excelReportDate()}`, [{
    name: 'Đơn gói đăng tin',
    title: 'Báo cáo đơn gói đăng tin',
    context: term ? `${status} · Tìm kiếm “${term}”` : status,
    columns: [
      ['Doanh nghiệp', 36], ['Gói đăng tin', 27], ['Mã gói', 19], ['Mã đơn', 22], ['Giá gói (VND)', 18],
      ['Hạn mức tin', 15], ['Số ngày', 12], ['Trạng thái', 24], ['Tạo đơn', 23, excelFormats.dateTime],
      ['Hạn thanh toán', 23, excelFormats.dateTime], ['Đã thanh toán lúc', 23, excelFormats.dateTime],
      ['Hạn sử dụng gói', 23, excelFormats.dateTime],
    ],
    rows: orders.map(order => [
      order.company_name, order.package_name, order.package_code, order.payment_code,
      order.amount_vnd, order.max_active_jobs, order.duration_days, labels[order.status],
      excelDate(order.created_at), excelDate(order.expires_at), excelDate(order.paid_at), excelDate(order.active_until),
    ]),
  }]);
}
