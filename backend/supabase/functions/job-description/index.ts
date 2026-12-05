import { geminiWritingHandler, plainTextTask, readWritingContext } from '../_shared/gemini-writing.ts';

Deno.serve(geminiWritingHandler('job-description', value => {
  const context = readWritingContext(value, { title: 200, prompt: 2000 });
  if (!context?.prompt) return null;
  return plainTextTask(context, [
    'Soạn nội dung mục Mô tả công việc cho một tin tuyển thực tập sinh bằng tiếng Việt, tối đa 4.000 ký tự.',
    'Dùng chức danh (title) làm ngữ cảnh và làm theo yêu cầu (prompt) trong phạm vi viết mô tả công việc.',
    'Tập trung vào nhiệm vụ và yêu cầu ứng viên. Chỉ đưa thông tin cụ thể về công ty, phụ cấp, quyền lợi, địa điểm và thời hạn khi được cung cấp.',
    'Dùng ngôn ngữ rõ ràng, hướng tới sinh viên. Chỉ trả về mô tả dạng văn bản thuần, có thể xuống dòng; không dùng HTML, Markdown hoặc thêm lời dẫn.',
  ].join(' '), 'description', 4000, 1024);
}));
