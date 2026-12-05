import { readWritingContext } from '../_shared/gemini-writing.ts';

const textFields = {
  fullname: [120, 'Họ và tên đầy đủ'],
  title: [160, 'Vị trí ứng tuyển hoặc chức danh mong muốn'],
  email: [254, 'Địa chỉ email của sinh viên'],
  phone: [32, 'Số điện thoại của sinh viên'],
  location: [160, 'Địa điểm cư trú'],
  github: [500, 'Liên kết hồ sơ GitHub'],
  linkedin: [500, 'Liên kết hồ sơ LinkedIn'],
  summary: [500, 'Tóm tắt mục tiêu nghề nghiệp bằng tiếng Việt, 2–3 câu'],
  school: [200, 'Tên trường'],
  major: [160, 'Ngành học'],
  period: [100, 'Thời gian học'],
  gpa: [40, 'Điểm trung bình và thang điểm nếu có'],
  courses: [500, 'Môn học liên quan'],
  projectTitle: [200, 'Tên dự án chính'],
  projectStack: [300, 'Công nghệ sử dụng trong dự án chính'],
  projectLink: [500, 'Liên kết của dự án chính'],
  projectDescription: [1200, 'Mô tả đóng góp của sinh viên trong dự án chính'],
} satisfies Record<string, [number, string]>;

type TextField = keyof typeof textFields;
type CvField = TextField | 'skills';
const exactFields = new Set<TextField>(['fullname', 'email', 'phone', 'github', 'linkedin', 'period', 'gpa', 'projectLink']);
const linkFields = new Set<TextField>(['github', 'linkedin', 'projectLink']);

const instruction = [
  'Điền các trường CV thực tập được yêu cầu dựa trên dữ kiện sinh viên viết trong prompt.',
  'Dùng các trường CV đã có để hiểu ngữ cảnh và viết tóm tắt. Nếu CV đã có dự án chính, chỉ bổ sung chi tiết được nêu rõ về chính dự án đó.',
  'Bỏ qua trường chưa có dữ kiện. Không suy diễn kinh nghiệm, giải thưởng, kỹ năng, số liệu, thông tin liên hệ hay liên kết.',
  'Sao chép nguyên văn họ tên, email, điện thoại, liên kết, thời gian học và GPA từ prompt nếu có.',
  'Chỉ viết bằng tiếng Việt, giữ nguyên tên riêng và tên công nghệ. Chỉ xuất JSON theo lược đồ yêu cầu.',
].join(' ');

function isCvField(field: unknown): field is CvField {
  return typeof field === 'string' && (field === 'skills' || Object.hasOwn(textFields, field));
}

function validateText(field: TextField, value: unknown, prompt: string) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.length > textFields[field][0]) return '';
  if (field !== 'projectDescription' && /[\r\n]/.test(text)) return '';
  if (exactFields.has(field) && !prompt.normalize('NFC').includes(text.normalize('NFC'))) return '';
  if (field === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return '';
  if (field === 'phone' && !/^\+?\d[\d(). -]{5,30}\d$/.test(text)) return '';
  if (linkFields.has(field)) {
    const href = URL.parse(text.includes('://') ? text : `https://${text}`);
    if (!href || !['https:', 'http:'].includes(href.protocol) || !href.hostname.includes('.') || href.username || href.password) return '';
    if (field === 'github' && !['github.com', 'www.github.com'].includes(href.hostname)) return '';
    if (field === 'linkedin' && href.hostname !== 'linkedin.com' && !href.hostname.endsWith('.linkedin.com')) return '';
  }
  return text;
}

export function readCvFillTask(value: unknown, context: Record<string, string>) {
  const promptInput = readWritingContext(value, { prompt: 3000 });
  const fields = (value as Record<string, unknown>).fields;
  if (!promptInput?.prompt || !Array.isArray(fields) || fields.length === 0 ||
      fields.length > Object.keys(textFields).length + 1 || !fields.every(isCvField)) return null;
  const requested = [...new Set(fields)];
  const { prompt } = promptInput;
  return {
    context: { ...context, prompt },
    instruction,
    maxOutputTokens: 2048,
    responseSchema: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(requested.map(field => [field, field === 'skills'
        ? { type: 'array', description: 'Tối đa 10 kỹ năng được nêu rõ trong prompt', items: { type: 'string' }, maxItems: 10 }
        : { type: 'string', description: `${textFields[field][1]}, tối đa ${textFields[field][0]} ký tự` }])),
    },
    output(text: string) {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch { return null; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const items = parsed as Record<string, unknown>;
      const suggestions: Record<string, string | string[]> = {};
      const source = prompt.normalize('NFC').toLocaleLowerCase('vi');
      for (const field of requested) {
        const value = items[field];
        if (field === 'skills') {
          if (!Array.isArray(value)) continue;
          const skills = value.filter((item): item is string => typeof item === 'string').map(item => item.trim())
            .filter(item => item && item.length <= 80 && !/[\r\n]/.test(item) &&
              source.includes(item.normalize('NFC').toLocaleLowerCase('vi')));
          if (skills.length) suggestions.skills = [...new Set(skills)].slice(0, 10);
        } else {
          const suggestion = validateText(field, value, prompt);
          if (suggestion) suggestions[field] = suggestion;
        }
      }
      return { suggestions };
    },
  };
}
