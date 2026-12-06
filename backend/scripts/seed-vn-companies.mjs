// Education demo data: 10 well-known companies in Vietnam from different fields, each with 2-3 internship
// postings modelled on their public internship programmes (FPT Software OJT, Deloitte Passport, MoMo QC Intern,
// Vinamilk Supply Chain Intern…). Everything goes through the real workflow: sign up → create company →
// upload GPKD → admin verifies → logo → post job (+ skills, screening questions) → submit → admin approves.
// Idempotent: existing accounts, companies, logos and jobs (matched by title) are reused.
//
//   npm run db:seed:vn        (needs the admin@ account from `npm run db:seed`)
//
// FOR EDUCATIONAL USE ONLY. Company names and logos belong to their owners; the postings are illustrative
// samples, not real vacancies, and the tax codes (99000000xx) are placeholders. Logo sources and licences are
// listed in ./assets/vn-companies/SOURCES.md. Don't load this into a public production project.
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { loadEnv } from './env.mjs';

const { url, anonKey } = loadEnv();
const PASSWORD = 'Demo@2026';
const DOMAIN = 'demo.internship.site';
const log = (...a) => console.log('  ·', ...a);
const check = (r, what) => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r.data; };
const client = () => createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const logoFile = slug => readFileSync(new URL(`./assets/vn-companies/${slug}.png`, import.meta.url));
const inDays = d => new Date(Date.now() + d * 86400000).toISOString();
const MINIMAL_PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

async function signIn(local, signUpMeta) {
  const email = `${local}@${DOMAIN}`;
  const c = client();
  let r = await c.auth.signInWithPassword({ email, password: PASSWORD });
  if (r.error && signUpMeta) {
    check(await client().auth.signUp({ email, password: PASSWORD, options: { data: signUpMeta } }), `sign up ${email}`);
    log('account', email);
    r = await c.auth.signInWithPassword({ email, password: PASSWORD });
  }
  if (r.error) throw new Error(`sign in ${email}: ${r.error.message} (run npm run db:seed first)`);
  return { c, id: r.data.user.id, email };
}

const admin = await signIn('admin');
const industries = Object.fromEntries(check(await admin.c.from('industries').select('id, slug'), 'industries').map(i => [i.slug, i.id]));

/** The owner's company: created, documented, verified by the admin, with logo and profile. */
async function company(owner, f) {
  let id = check(await owner.c.from('company_members').select('company_id').eq('user_id', owner.id).eq('member_role', 'owner').limit(1), 'membership')[0]?.company_id;
  if (!id) {
    id = check(await owner.c.rpc('create_company', { p_name: f.name, p_tax_code: f.tax_code, p_industry_id: industries[f.industry],
      p_city: f.city, p_address: f.address, p_website: f.website, p_company_size: f.company_size, p_description: f.description }), `create ${f.name}`);
    log('company', f.name);
  }
  check(await owner.c.from('companies').update({ founded_year: f.founded_year ?? null, profile: f.profile ?? {} }).eq('id', id), `profile ${f.name}`);
  const { verification_status: status, logo_path } = check(await owner.c.from('companies').select('verification_status, logo_path').eq('id', id).single(), 'status');
  if (status === 'unverified' || status === 'rejected') {
    const path = `${id}/giay-phep-kinh-doanh.pdf`;
    await owner.c.storage.from('company-documents').upload(path, MINIMAL_PDF, { contentType: 'application/pdf', upsert: true });
    check(await owner.c.from('company_documents').insert({ company_id: id, doc_type: 'business_license', file_path: path }), 'GPKD');
    check(await owner.c.rpc('submit_company_verification', { p_company: id }), 'submit verification');
  }
  if (status !== 'verified') {
    check(await admin.c.rpc('review_company_verification', { p_company: id, p_decision: 'verified' }), `verify ${f.name}`);
    log('verified by admin', f.name);
  }
  if (!logo_path) {
    const path = `${id}/logo.png`;
    check(await owner.c.storage.from('company-assets').upload(path, logoFile(f.logo), { contentType: 'image/png', upsert: true }), `logo ${f.logo}`);
    check(await owner.c.from('companies').update({ logo_path: path }).eq('id', id), 'logo path');
    log('logo', f.logo);
  }
  return id;
}

/** One posting: draft + skills + screening questions → submit → admin approves. Skipped when the title exists. */
async function job(owner, companyId, f, { skills = [], questions = [], deadlineDays = 30 } = {}) {
  const found = check(await owner.c.from('jobs').select('id').eq('company_id', companyId).eq('title', f.title), 'job lookup')[0];
  if (found) return found.id;
  const { industry, ...fields } = f;
  const row = check(await owner.c.from('jobs').insert({ company_id: companyId, deadline: inDays(deadlineDays), industry_id: industries[industry], ...fields })
    .select('id').single(), `job ${f.title}`);
  const ids = [...new Set(await Promise.all(skills.map(async name => check(await owner.c.rpc('ensure_skill', { p_name: name }), `skill ${name}`))))];
  if (ids.length) check(await owner.c.from('job_skills').insert(ids.map(skill_id => ({ job_id: row.id, skill_id }))), 'job skills');
  for (const [position, q] of questions.entries()) {
    const question = check(await owner.c.from('screening_questions').insert({ job_id: row.id, position, question: q.question, kind: q.kind ?? 'yes_no',
      options: q.options ?? [], is_required: q.required ?? true, is_knockout: q.knockout ?? false }).select('id').single(), 'question');
    if (q.ideal) check(await owner.c.from('screening_question_keys').insert({ question_id: question.id, ideal_answer: q.ideal }), 'answer key');
  }
  check(await owner.c.rpc('submit_job', { p_job: row.id }), `submit ${f.title}`);
  check(await admin.c.rpc('moderate_job', { p_job: row.id, p_approve: true }), `approve ${f.title}`);
  log('job approved', f.title);
  return row.id;
}

// Reusable screening questions
const fullTime = months => ({ question: `Bạn có thể thực tập toàn thời gian (tối thiểu 40 giờ/tuần) trong ${months} tháng không?`, knockout: true, ideal: 'yes' });
const partTime = hours => ({ question: `Bạn có thể dành tối thiểu ${hours} giờ mỗi tuần cho công việc không?`, knockout: true, ideal: 'yes' });
const year = { question: 'Bạn đang là sinh viên năm mấy?', kind: 'single_choice', options: ['Năm 2', 'Năm 3', 'Năm 4', 'Năm cuối / chờ tốt nghiệp'] };
const english = { question: 'Trình độ tiếng Anh hiện tại của bạn?', kind: 'single_choice', options: ['Cơ bản', 'Giao tiếp được', 'Thành thạo (IELTS 6.5+ hoặc tương đương)'], ideal: 'Thành thạo (IELTS 6.5+ hoặc tương đương)' };
const link = what => ({ question: `Chia sẻ đường dẫn ${what} của bạn`, kind: 'short_text', required: false });
const why = name => ({ question: `Vì sao bạn muốn thực tập tại ${name}? (2-3 câu)`, kind: 'short_text' });

const companies = [
  // 1 ─ Công nghệ
  { local: 'fpt-software', hr: 'Tuyển dụng FPT Software', logo: 'fpt-software', name: 'FPT Software', tax_code: '9900000001', industry: 'cong-nghe-thong-tin',
    city: 'Hà Nội', address: 'FPT Tower, 10 Phạm Văn Bạch, Cầu Giấy, Hà Nội', website: 'https://fptsoftware.com', company_size: '1000+', founded_year: 1999,
    description: 'Công ty phần mềm thuộc Tập đoàn FPT, cung cấp dịch vụ chuyển đổi số, AI, cloud và phát triển phần mềm cho khách hàng tại hơn 30 quốc gia. Sinh viên đi theo lộ trình Intern → Fresher → Engineer.',
    profile: { tagline: 'Lộ trình Intern → Fresher → Engineer', program: { title: 'Chương trình Intern / OJT', description: 'Thực tập có hướng dẫn trên dự án thật, đánh giá cuối kỳ để chuyển lên Fresher.' },
      culture: ['Đào tạo bài bản qua FPT Software Academy', 'Làm việc với khách hàng quốc tế', 'Câu lạc bộ thể thao, nghệ thuật sôi nổi'] },
    jobs: [
      [{ title: 'Thực tập sinh AI Engineer', industry: 'cong-nghe-thong-tin', city: 'Hà Nội', address: 'FPT Tower, 10 Phạm Văn Bạch, Cầu Giấy, Hà Nội',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 10, stipend_min: 3000000, stipend_max: 5000000, department: 'AI Center',
        target_study_years: [3, 4], target_majors: ['Khoa học Máy tính', 'Trí tuệ nhân tạo', 'Khoa học dữ liệu'], perks: ['Mentor 1-1', 'Đào tạo nội bộ', 'Cơ hội lên Fresher'],
        description: 'Tham gia nhóm AI xây dựng các giải pháp xử lý ngôn ngữ tự nhiên và thị giác máy tính cho khách hàng: thu thập, làm sạch dữ liệu, huấn luyện và đánh giá mô hình, đóng gói mô hình thành API và viết báo cáo thử nghiệm hằng tuần.',
        requirements: 'Sinh viên năm 3-4 ngành CNTT hoặc liên quan. Thành thạo Python, nắm vững kiến thức Machine Learning cơ bản; đã dùng PyTorch hoặc TensorFlow. Đọc hiểu tài liệu tiếng Anh.',
        benefits: 'Phụ cấp 3-5 triệu/tháng, được đào tạo theo chương trình OJT, đánh giá cuối kỳ để nhận offer Fresher, môi trường làm việc với khách hàng Nhật, Mỹ, châu Âu.' },
        { skills: ['Python', 'Machine Learning', 'PyTorch', 'Git'], questions: [fullTime(3), year, link('GitHub hoặc Kaggle')], deadlineDays: 35 }],
      [{ title: 'Thực tập sinh Business Analyst', industry: 'cong-nghe-thong-tin', city: 'Hà Nội', address: 'FPT Tower, 10 Phạm Văn Bạch, Cầu Giấy, Hà Nội',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 5, stipend_min: 3000000, stipend_max: 5000000, department: 'Delivery',
        target_study_years: [3, 4], target_majors: ['Hệ thống thông tin', 'Công nghệ thông tin', 'Quản trị kinh doanh'], perks: ['Mentor 1-1', 'Cơ hội lên Fresher'],
        description: 'Hỗ trợ BA dự án thu thập và phân tích yêu cầu từ khách hàng, viết user story, vẽ luồng nghiệp vụ (BPMN/UML), dựng wireframe và phối hợp với đội phát triển, kiểm thử trong suốt vòng đời sprint.',
        requirements: 'Tư duy logic tốt, giao tiếp và viết tài liệu rõ ràng. Hiểu cơ bản về SQL và quy trình phát triển phần mềm (Scrum). Tiếng Anh đọc viết tốt.',
        benefits: 'Phụ cấp 3-5 triệu/tháng, được tham gia họp với khách hàng nước ngoài, đào tạo kỹ năng BA theo chuẩn nội bộ.' },
        { skills: ['UML', 'SQL', 'Scrum', 'Figma'], questions: [fullTime(3), english], deadlineDays: 30 }],
      [{ title: 'Thực tập sinh Kiểm thử phần mềm (Tester)', industry: 'cong-nghe-thong-tin', city: 'TP. Hồ Chí Minh', address: 'F-Town, Khu Công nghệ cao, TP. Thủ Đức, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 8, stipend_min: 3000000, stipend_max: 4500000, department: 'Quality Assurance',
        target_study_years: [3, 4], target_majors: ['Kỹ thuật phần mềm', 'Công nghệ thông tin'], perks: ['Đào tạo ISTQB', 'Xe đưa đón', 'Cơ hội lên Fresher'],
        description: 'Thiết kế và thực thi test case cho ứng dụng web và mobile, ghi nhận lỗi trên Jira, tham gia kiểm thử hồi quy và bước đầu viết script kiểm thử tự động bằng Selenium.',
        requirements: 'Nắm kiến thức kiểm thử phần mềm cơ bản, cẩn thận và tỉ mỉ. Biết SQL và một ngôn ngữ lập trình (Java hoặc Python) là lợi thế.',
        benefits: 'Phụ cấp 3-4,5 triệu/tháng, hỗ trợ ôn thi chứng chỉ ISTQB Foundation, xe đưa đón trong khu Công nghệ cao.' },
        { skills: ['Manual Testing', 'Selenium', 'SQL', 'Jira'], questions: [fullTime(3), year], deadlineDays: 28 }],
    ] },

  // 2 ─ Ngân hàng
  { local: 'vietcombank', hr: 'Tuyển dụng Vietcombank', logo: 'vietcombank', name: 'Vietcombank', tax_code: '9900000002', industry: 'tai-chinh-ngan-hang',
    city: 'Hà Nội', address: '198 Trần Quang Khải, Hoàn Kiếm, Hà Nội', website: 'https://www.vietcombank.com.vn', company_size: '1000+', founded_year: 1963,
    description: 'Ngân hàng TMCP Ngoại thương Việt Nam, một trong những ngân hàng thương mại lớn nhất Việt Nam với mạng lưới chi nhánh, phòng giao dịch trên cả nước và các khối nghiệp vụ bán lẻ, bán buôn, công nghệ và quản lý rủi ro.',
    profile: { tagline: 'Chương trình Sinh viên tài năng', program: { title: 'Sinh viên tài năng', description: 'Thực tập tại các khối Công nghệ thông tin & Dữ liệu, Quản lý rủi ro và chi nhánh.' },
      culture: ['Quy trình chuyên nghiệp, chuẩn mực', 'Đào tạo nghiệp vụ ngân hàng', 'Cơ hội trở thành nhân viên chính thức'] },
    jobs: [
      [{ title: 'Thực tập sinh Dịch vụ khách hàng', industry: 'tai-chinh-ngan-hang', city: 'TP. Hồ Chí Minh', address: 'Chi nhánh TP. Hồ Chí Minh, Quận 1, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 6, stipend_min: 3000000, stipend_max: 4000000, department: 'Khối Bán lẻ',
        target_study_years: [3, 4], target_majors: ['Tài chính - Ngân hàng', 'Quản trị kinh doanh', 'Kinh tế'], perks: ['Đào tạo nghiệp vụ', 'Xác nhận thực tập', 'Đồng phục'],
        description: 'Hỗ trợ giao dịch viên và chuyên viên tư vấn đón tiếp khách hàng, hướng dẫn mở tài khoản, đăng ký ngân hàng số VCB Digibank, tiếp nhận yêu cầu và chăm sóc khách hàng sau giao dịch tại chi nhánh.',
        requirements: 'Ngoại hình ưa nhìn, giao tiếp tự tin, thái độ phục vụ tốt. Dùng thành thạo tin học văn phòng. Ưu tiên sinh viên ngành Tài chính - Ngân hàng.',
        benefits: 'Phụ cấp 3-4 triệu/tháng, đào tạo nghiệp vụ dịch vụ khách hàng chuẩn Vietcombank, ưu tiên xét tuyển khi ngân hàng có đợt tuyển dụng.' },
        { skills: ['Giao tiếp', 'Chăm sóc khách hàng', 'Excel'], questions: [fullTime(3), why('Vietcombank')], deadlineDays: 25 }],
      [{ title: 'Thực tập sinh Khối Công nghệ thông tin & Dữ liệu', industry: 'du-lieu', city: 'Hà Nội', address: '198 Trần Quang Khải, Hoàn Kiếm, Hà Nội',
        work_type: 'onsite', schedule: 'full_time', duration_months: 6, openings: 5, stipend_min: 5000000, stipend_max: 7000000, department: 'Trung tâm Dữ liệu',
        target_study_years: [3, 4], target_majors: ['Khoa học dữ liệu', 'Hệ thống thông tin', 'Toán tin'], perks: ['Mentor 1-1', 'Đào tạo nội bộ'],
        description: 'Tham gia xây dựng kho dữ liệu và báo cáo quản trị: viết truy vấn SQL, làm sạch dữ liệu giao dịch, dựng dashboard Power BI theo dõi chỉ số kinh doanh và hỗ trợ các bài toán phân tích hành vi khách hàng.',
        requirements: 'Thành thạo SQL, biết Python (pandas) hoặc R. Hiểu biết về thống kê cơ bản. GPA từ 3.0/4.0 trở lên.',
        benefits: 'Phụ cấp 5-7 triệu/tháng, làm việc với dữ liệu thực tế của ngân hàng lớn, cơ hội được giữ lại làm việc chính thức.' },
        { skills: ['SQL', 'Python', 'Power BI'], questions: [fullTime(6), year], deadlineDays: 40 }],
      [{ title: 'Thực tập sinh Quản lý rủi ro', industry: 'tai-chinh-ngan-hang', city: 'Hà Nội', address: '198 Trần Quang Khải, Hoàn Kiếm, Hà Nội',
        work_type: 'onsite', schedule: 'full_time', duration_months: 4, openings: 3, stipend_min: 4000000, stipend_max: 6000000, department: 'Khối Quản lý rủi ro',
        target_study_years: [3, 4], target_majors: ['Tài chính - Ngân hàng', 'Toán kinh tế', 'Kinh tế'], perks: ['Đào tạo nghiệp vụ', 'Xác nhận thực tập'],
        description: 'Hỗ trợ chuyên viên rủi ro tín dụng thu thập số liệu, cập nhật mô hình chấm điểm, phân tích danh mục cho vay theo ngành và lập báo cáo định kỳ về chất lượng tài sản.',
        requirements: 'Kiến thức vững về tài chính doanh nghiệp, Excel nâng cao. Biết SQL hoặc phần mềm thống kê (SPSS, Stata) là lợi thế.',
        benefits: 'Phụ cấp 4-6 triệu/tháng, tiếp cận quy trình quản trị rủi ro theo chuẩn Basel tại ngân hàng hàng đầu.' },
        { skills: ['Excel', 'Phân tích tài chính', 'SQL'], questions: [fullTime(4), why('Vietcombank')], deadlineDays: 32 }],
    ] },

  // 3 ─ Agency
  { local: 'ogilvy', hr: 'Tuyển dụng Ogilvy Vietnam', logo: 'ogilvy', name: 'Ogilvy Vietnam', tax_code: '9900000003', industry: 'marketing',
    city: 'TP. Hồ Chí Minh', address: 'Văn phòng Ogilvy, TP. Hồ Chí Minh', website: 'https://www.ogilvy.com', company_size: '200-500',
    description: 'Văn phòng tại Việt Nam của mạng lưới agency sáng tạo toàn cầu Ogilvy, cung cấp dịch vụ quảng cáo, PR, digital và trải nghiệm khách hàng (Ogilvy One) cho nhiều thương hiệu lớn.',
    profile: { tagline: 'Thực tập 6 tháng tại agency sáng tạo', program: { title: 'Ogilvy Internship', description: 'Thực tập 4-6 tháng tại các phòng Account, Creative, Strategy và Ogilvy One.' },
      culture: ['Không gian sáng tạo, cởi mở', 'Làm việc trên chiến dịch thật', 'Feedback trực tiếp từ Creative Director'] },
    jobs: [
      [{ title: 'Account Intern (Thực tập sinh Quản lý khách hàng)', industry: 'marketing', city: 'TP. Hồ Chí Minh', address: 'Văn phòng Ogilvy, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 6, openings: 3, stipend_min: 4000000, stipend_max: 5000000, department: 'Account Management',
        target_study_years: [3, 4], target_majors: ['Marketing', 'Quan hệ công chúng', 'Quản trị kinh doanh'], perks: ['Mentor 1-1', 'Giờ làm linh hoạt'],
        description: 'Hỗ trợ đội Account làm việc với khách hàng: ghi biên bản họp, theo dõi tiến độ dự án, chuẩn bị tài liệu thuyết trình, tổng hợp báo cáo chiến dịch và phối hợp giữa khách hàng với đội Creative, Production.',
        requirements: 'Giao tiếp tốt, chủ động, sắp xếp công việc khoa học. Tiếng Anh giao tiếp tốt. Thành thạo PowerPoint và Excel.',
        benefits: 'Phụ cấp 4-5 triệu/tháng, tham gia các chiến dịch cho thương hiệu lớn, được review năng lực cuối kỳ.' },
        { skills: ['Giao tiếp', 'PowerPoint', 'Quản lý dự án'], questions: [fullTime(6), english, why('Ogilvy')], deadlineDays: 30 }],
      [{ title: 'Copywriter Intern', industry: 'thiet-ke', city: 'TP. Hồ Chí Minh', address: 'Văn phòng Ogilvy, TP. Hồ Chí Minh',
        work_type: 'hybrid', schedule: 'full_time', duration_months: 6, openings: 2, stipend_min: 4000000, stipend_max: 5000000, department: 'Creative',
        target_study_years: [2, 3, 4], target_majors: ['Báo chí', 'Ngôn ngữ học', 'Marketing'], perks: ['Hybrid 2 ngày/tuần', 'Mentor 1-1'],
        description: 'Cùng đội Creative lên ý tưởng và viết nội dung cho chiến dịch: slogan, kịch bản TVC/video ngắn, bài đăng mạng xã hội, key visual copy bằng tiếng Việt và tiếng Anh.',
        requirements: 'Viết tiếng Việt sáng tạo, có portfolio bài viết. Viết tiếng Anh tốt là lợi thế. Cập nhật xu hướng mạng xã hội.',
        benefits: 'Phụ cấp 4-5 triệu/tháng, được Creative Director góp ý trực tiếp, sản phẩm có thể đưa vào portfolio cá nhân.' },
        { skills: ['Copywriting', 'Content Writing', 'Social Media'], questions: [fullTime(6), link('portfolio bài viết')], deadlineDays: 26 }],
      [{ title: 'Digital & Experience Intern (Ogilvy One)', industry: 'marketing', city: 'TP. Hồ Chí Minh', address: 'Văn phòng Ogilvy, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 4, openings: 2, stipend_min: 4000000, stipend_max: 5000000, department: 'Ogilvy One',
        target_study_years: [3, 4], target_majors: ['Marketing', 'Thương mại điện tử', 'Hệ thống thông tin quản lý'], perks: ['Mentor 1-1', 'Đào tạo công cụ digital'],
        description: 'Hỗ trợ xây dựng chiến lược digital và trải nghiệm khách hàng: phân tích dữ liệu chiến dịch, theo dõi chỉ số trên Google Analytics và nền tảng quảng cáo, tổng hợp insight người dùng và hỗ trợ đội Account điều phối dự án.',
        requirements: 'Tư duy số liệu tốt, biết Excel; đã dùng Google Analytics hoặc Meta Ads Manager là lợi thế. Tiếng Anh đọc hiểu tốt.',
        benefits: 'Phụ cấp 4-5 triệu/tháng, tiếp cận công cụ và dữ liệu chiến dịch thực tế.' },
        { skills: ['Google Analytics', 'Excel', 'Digital Marketing'], questions: [fullTime(4), year], deadlineDays: 34 }],
    ] },

  // 4 ─ FMCG / Sản xuất
  { local: 'vinamilk', hr: 'Tuyển dụng Vinamilk', logo: 'vinamilk', name: 'Vinamilk', tax_code: '9900000004', industry: 'ky-thuat',
    city: 'TP. Hồ Chí Minh', address: '10 Tân Trào, Tân Phú, Quận 7, TP. Hồ Chí Minh', website: 'https://www.vinamilk.com.vn', company_size: '1000+', founded_year: 1976,
    description: 'Công ty Cổ phần Sữa Việt Nam, doanh nghiệp sữa hàng đầu Việt Nam, sản xuất và phân phối sữa cùng các sản phẩm dinh dưỡng với hệ thống nhà máy, trang trại bò sữa trong nước và xuất khẩu sang nhiều quốc gia.',
    profile: { tagline: 'Tìm kiếm tiềm năng và tư duy, không cần kinh nghiệm', program: { title: 'Vinamilk Internship & Graduate Talent Program', description: 'Thực tập tại khối Chuỗi cung ứng, Chất lượng và Marketing; ứng viên xuất sắc được mời tham gia Graduate Talent Program.' },
      culture: ['Thương hiệu quốc gia', 'Quy trình sản xuất chuẩn quốc tế', 'Phát triển nhân tài trẻ'] },
    jobs: [
      [{ title: 'Thực tập sinh Chuỗi cung ứng (Supply Chain Intern)', industry: 'logistics', city: 'TP. Hồ Chí Minh', address: '10 Tân Trào, Tân Phú, Quận 7, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 4, openings: 8, stipend_min: 5000000, stipend_max: 6000000, department: 'Supply Chain',
        target_study_years: [3, 4], target_majors: ['Logistics', 'Quản trị chuỗi cung ứng', 'Kinh tế', 'Kỹ thuật công nghiệp'], perks: ['Hỗ trợ ăn trưa', 'Mentor 1-1', 'Xác nhận thực tập'],
        description: 'Tham gia các mảng hoạch định nhu cầu, quản lý tồn kho, mua hàng và vận tải: thu thập và phân tích số liệu, cập nhật báo cáo tồn kho, đề xuất cải tiến quy trình cùng chuyên viên chuỗi cung ứng.',
        requirements: 'Sinh viên năm 3-4 hoặc mới tốt nghiệp. Excel tốt, tư duy phân tích. Vinamilk ưu tiên tiềm năng và tư duy hơn kinh nghiệm.',
        benefits: 'Phụ cấp 5-6 triệu/tháng, hỗ trợ ăn trưa, được ưu tiên vào vòng trong của Graduate Talent Program.' },
        { skills: ['Excel', 'Power BI', 'Quản lý tồn kho'], questions: [fullTime(4), year], deadlineDays: 30 }],
      [{ title: 'Thực tập sinh Đảm bảo chất lượng (QA) nhà máy', industry: 'ky-thuat', city: 'Bình Dương', address: 'Nhà máy Sữa Việt Nam, KCN Mỹ Phước 2, Bến Cát, Bình Dương',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 4, stipend_min: 4000000, stipend_max: 5000000, department: 'Quản lý chất lượng',
        target_study_years: [3, 4], target_majors: ['Công nghệ thực phẩm', 'Công nghệ sinh học', 'Hóa học'], perks: ['Xe đưa đón', 'Hỗ trợ ăn ca', 'Bảo hộ lao động'],
        description: 'Hỗ trợ kiểm soát chất lượng tại nhà máy: lấy mẫu và kiểm nghiệm nguyên liệu, bán thành phẩm, theo dõi điểm kiểm soát tới hạn (CCP) và cập nhật hồ sơ theo tiêu chuẩn ISO 22000/HACCP.',
        requirements: 'Kiến thức về vi sinh, hóa thực phẩm; cẩn thận, tuân thủ quy trình. Có thể làm việc theo ca tại nhà máy.',
        benefits: 'Phụ cấp 4-5 triệu/tháng, xe đưa đón từ TP.HCM, hỗ trợ ăn ca, trải nghiệm nhà máy sữa tự động hóa hiện đại.' },
        { skills: ['HACCP', 'ISO 22000', 'Kiểm nghiệm vi sinh'], questions: [fullTime(3), { question: 'Bạn có thể làm việc theo ca tại nhà máy Bình Dương không?', knockout: true, ideal: 'yes' }], deadlineDays: 24 }],
      [{ title: 'Thực tập sinh Marketing nhãn hàng', industry: 'marketing', city: 'TP. Hồ Chí Minh', address: '10 Tân Trào, Tân Phú, Quận 7, TP. Hồ Chí Minh',
        work_type: 'hybrid', schedule: 'full_time', duration_months: 4, openings: 2, stipend_min: 5000000, stipend_max: 6000000, department: 'Marketing',
        target_study_years: [3, 4], target_majors: ['Marketing', 'Quản trị kinh doanh'], perks: ['Hybrid', 'Mentor 1-1'],
        description: 'Hỗ trợ Brand Manager theo dõi thị phần, tổng hợp nghiên cứu người tiêu dùng, chuẩn bị tài liệu ra mắt sản phẩm và phối hợp với agency triển khai hoạt động truyền thông, trade marketing.',
        requirements: 'Đam mê ngành hàng tiêu dùng nhanh, tư duy số liệu, trình bày tốt. Tiếng Anh khá.',
        benefits: 'Phụ cấp 5-6 triệu/tháng, học quy trình quản lý thương hiệu tại doanh nghiệp FMCG hàng đầu.' },
        { skills: ['Brand Marketing', 'Nghiên cứu thị trường', 'PowerPoint'], questions: [fullTime(4), why('Vinamilk')], deadlineDays: 36 }],
    ] },

  // 5 ─ Kiểm toán
  { local: 'deloitte', hr: 'Tuyển dụng Deloitte Việt Nam', logo: 'deloitte', name: 'Deloitte Việt Nam', tax_code: '9900000005', industry: 'ke-toan-kiem-toan',
    city: 'Hà Nội', address: 'Tầng 15, Vinaconex Tower, 34 Láng Hạ, Đống Đa, Hà Nội', website: 'https://www.deloitte.com/vn', company_size: '1000+', founded_year: 1991,
    description: 'Thành viên của mạng lưới Deloitte toàn cầu, cung cấp dịch vụ Kiểm toán & Đảm bảo, Thuế & Pháp lý, Tư vấn và Tư vấn tài chính cho doanh nghiệp tại Hà Nội và TP. Hồ Chí Minh.',
    profile: { tagline: 'Deloitte Passport cho sinh viên năm 3-4', program: { title: 'Deloitte Passport & Amplify', description: 'Chuỗi đào tạo và thực tập toàn thời gian tại Audit & Assurance hoặc Tax & Legal; người hoàn thành tốt có cơ hội trở thành nhân viên chính thức.' },
      culture: ['Đào tạo chuẩn Big Four', 'Làm việc trực tiếp tại khách hàng', 'Môi trường quốc tế, dùng tiếng Anh hằng ngày'] },
    jobs: [
      [{ title: 'Thực tập sinh Kiểm toán (Audit & Assurance)', industry: 'ke-toan-kiem-toan', city: 'Hà Nội', address: 'Tầng 15, Vinaconex Tower, 34 Láng Hạ, Đống Đa, Hà Nội',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 20, stipend_min: 5000000, stipend_max: 6000000, department: 'Audit & Assurance',
        target_study_years: [3, 4], target_majors: ['Kế toán', 'Kiểm toán', 'Tài chính'], perks: ['Đào tạo chuẩn Big Four', 'Cơ hội nhận offer chính thức', 'Laptop'],
        description: 'Tham gia đoàn kiểm toán tại khách hàng mùa cao điểm: kiểm tra chứng từ, đối chiếu số dư, thực hiện thủ tục kiểm toán các khoản mục cơ bản, hỗ trợ lập giấy tờ làm việc và báo cáo kiểm toán dưới sự hướng dẫn của trưởng nhóm.',
        requirements: 'Sinh viên năm 3-4 tốt nghiệp năm 2027 hoặc 2028, ngành Kế toán, Kiểm toán, Tài chính. Tiếng Anh tốt, Excel thành thạo, sẵn sàng đi công tác.',
        benefits: 'Phụ cấp 5-6 triệu/tháng, đào tạo kiểm toán bài bản, người hoàn thành xuất sắc có cơ hội trở thành nhân viên chính thức.' },
        { skills: ['Kiểm toán', 'Kế toán tài chính', 'Excel', 'Tiếng Anh'], questions: [fullTime(3), english, { question: 'Bạn có sẵn sàng đi công tác tại khách hàng không?', knockout: true, ideal: 'yes' }], deadlineDays: 30 }],
      [{ title: 'Thực tập sinh Thuế & Pháp lý (Tax & Legal)', industry: 'ke-toan-kiem-toan', city: 'TP. Hồ Chí Minh', address: 'Times Square, 22-36 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 6, stipend_min: 5000000, stipend_max: 6000000, department: 'Tax & Legal',
        target_study_years: [3, 4], target_majors: ['Kế toán', 'Luật kinh tế', 'Tài chính'], perks: ['Đào tạo chuẩn Big Four', 'Mentor 1-1'],
        description: 'Chương trình thực tập 12 tuần tại mảng Thuế doanh nghiệp và Thuế gián thu: hỗ trợ lập tờ khai, rà soát tuân thủ thuế cho khách hàng, nghiên cứu văn bản pháp luật thuế và chuẩn bị tài liệu tư vấn.',
        requirements: 'Kiến thức thuế và kế toán tốt, tiếng Anh thành thạo (đọc hiểu văn bản chuyên ngành). Cẩn thận, chịu được áp lực deadline.',
        benefits: 'Phụ cấp 5-6 triệu/tháng, làm dự án thật cùng chuyên gia thuế, cơ hội tham gia Deloitte Passport.' },
        { skills: ['Thuế', 'Kế toán tài chính', 'Tiếng Anh'], questions: [fullTime(3), english], deadlineDays: 38 }],
    ] },

  // 6 ─ Logistics
  { local: 'viettelpost', hr: 'Tuyển dụng Viettel Post', logo: 'viettel-post', name: 'Viettel Post', tax_code: '9900000006', industry: 'logistics',
    city: 'Hà Nội', address: 'Số 1 Giang Văn Minh, Ba Đình, Hà Nội', website: 'https://viettelpost.com.vn', company_size: '1000+', founded_year: 1997,
    description: 'Tổng Công ty Cổ phần Bưu chính Viettel, doanh nghiệp chuyển phát nhanh và logistics thuộc Tập đoàn Viettel với mạng lưới bưu cục, kho và trung tâm khai thác trên cả nước.',
    profile: { tagline: 'Viettel Future Changemakers', program: { title: 'Thực tập & Management Trainee', description: 'Thực tập tại khối Vận hành, B2B và Dữ liệu; cơ hội vào chương trình Operation Management Trainee.' },
      culture: ['Tốc độ và kỷ luật', 'Ứng dụng công nghệ vào logistics', 'Thử thách thực tế ngay từ đầu'] },
    jobs: [
      [{ title: 'Thực tập sinh Vận hành B2B', industry: 'logistics', city: 'Hà Nội', address: 'Số 1 Giang Văn Minh, Ba Đình, Hà Nội',
        work_type: 'onsite', schedule: 'flexible', duration_months: 3, openings: 5, stipend_min: 4000000, stipend_max: 5000000, department: 'Khối Khách hàng doanh nghiệp',
        target_study_years: [2, 3, 4], target_majors: ['Logistics', 'Kinh tế', 'Quản trị kinh doanh'], perks: ['Part-time hoặc full-time', 'Hỗ trợ ăn trưa'],
        description: 'Theo dõi đơn hàng của khách hàng doanh nghiệp trên hệ thống, xử lý phát sinh khi giao nhận, đối soát cước và COD, tổng hợp báo cáo chất lượng dịch vụ hằng tuần cho trưởng nhóm.',
        requirements: 'Excel thành thạo (VLOOKUP, Pivot), giao tiếp điện thoại tốt, chủ động xử lý vấn đề.',
        benefits: 'Phụ cấp 4-5 triệu/tháng, được chọn làm part-time hoặc full-time, ưu tiên xét tuyển chính thức.' },
        { skills: ['Excel', 'Logistics', 'Chăm sóc khách hàng'], questions: [partTime(24), year], deadlineDays: 27 }],
      [{ title: 'Thực tập sinh Quản trị vận hành (Operation Management Trainee)', industry: 'logistics', city: 'Hà Nội', address: 'Số 1 Giang Văn Minh, Ba Đình, Hà Nội',
        work_type: 'onsite', schedule: 'full_time', duration_months: 6, openings: 4, stipend_min: 6000000, stipend_max: 8000000, department: 'Khối Vận hành',
        target_study_years: [4], target_majors: ['Logistics', 'Kỹ thuật công nghiệp', 'Quản trị chuỗi cung ứng'], perks: ['Luân chuyển nhiều bộ phận', 'Mentor quản lý cấp cao'],
        description: 'Luân chuyển qua trung tâm khai thác, kho và bưu cục để hiểu toàn bộ chuỗi vận hành; phân tích năng suất, đề xuất tối ưu tuyến và quy trình chia chọn, tham gia dự án cải tiến cùng quản lý vận hành.',
        requirements: 'Sinh viên năm cuối, tư duy phân tích và giải quyết vấn đề tốt, sẵn sàng làm việc tại kho và trung tâm khai thác.',
        benefits: 'Phụ cấp 6-8 triệu/tháng, lộ trình phát triển lên quản lý vận hành, được mentor bởi quản lý cấp cao.' },
        { skills: ['Excel', 'Lean', 'Phân tích dữ liệu'], questions: [fullTime(6), why('Viettel Post')], deadlineDays: 42 }],
      [{ title: 'Thực tập sinh Phân tích dữ liệu vận hành', industry: 'du-lieu', city: 'Hà Nội', address: 'Số 1 Giang Văn Minh, Ba Đình, Hà Nội',
        work_type: 'hybrid', schedule: 'full_time', duration_months: 4, openings: 2, stipend_min: 5000000, stipend_max: 7000000, department: 'Trung tâm Dữ liệu',
        target_study_years: [3, 4], target_majors: ['Khoa học dữ liệu', 'Toán tin', 'Hệ thống thông tin'], perks: ['Hybrid', 'Mentor 1-1'],
        description: 'Xây dựng báo cáo tỷ lệ giao thành công, thời gian toàn trình và năng suất bưu tá; viết truy vấn SQL trên kho dữ liệu, dựng dashboard và hỗ trợ dự báo sản lượng mùa cao điểm.',
        requirements: 'Thành thạo SQL, biết Python hoặc Power BI. Tư duy số liệu tốt.',
        benefits: 'Phụ cấp 5-7 triệu/tháng, làm việc với dữ liệu hàng triệu đơn hàng mỗi ngày.' },
        { skills: ['SQL', 'Python', 'Power BI'], questions: [fullTime(4), link('GitHub hoặc portfolio')], deadlineDays: 33 }],
    ] },

  // 7 ─ Y tế
  { local: 'vinmec', hr: 'Tuyển dụng Vinmec', logo: 'vinmec', name: 'Vinmec', tax_code: '9900000007', industry: 'y-te',
    city: 'Hà Nội', address: '458 Minh Khai, Hai Bà Trưng, Hà Nội', website: 'https://www.vinmec.com', company_size: '1000+', founded_year: 2012,
    description: 'Hệ thống y tế thuộc Tập đoàn Vingroup, gồm các bệnh viện và phòng khám đa khoa quốc tế tại nhiều tỉnh thành, hướng tới tiêu chuẩn chất lượng quốc tế trong khám chữa bệnh và chăm sóc người bệnh.',
    profile: { tagline: 'Thực tập trong môi trường bệnh viện chuẩn quốc tế', program: { title: 'Thực tập lâm sàng & khối văn phòng', description: 'Thực tập tại các bệnh viện Vinmec Times City, Central Park và khối văn phòng.' },
      culture: ['Lấy người bệnh làm trung tâm', 'Quy trình chuẩn quốc tế', 'Đào tạo liên tục'] },
    jobs: [
      [{ title: 'Thực tập sinh Điều dưỡng', industry: 'y-te', city: 'Hà Nội', address: 'Bệnh viện Vinmec Times City, 458 Minh Khai, Hai Bà Trưng, Hà Nội',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 10, stipend_min: 3000000, stipend_max: 4000000, department: 'Khối Điều dưỡng',
        target_study_years: [3, 4], target_majors: ['Điều dưỡng'], perks: ['Đồng phục', 'Hỗ trợ ăn ca', 'Đào tạo kỹ năng lâm sàng'],
        description: 'Thực tập lâm sàng tại các khoa nội trú dưới sự hướng dẫn của điều dưỡng trưởng: theo dõi dấu hiệu sinh tồn, hỗ trợ chăm sóc người bệnh, chuẩn bị dụng cụ, ghi chép hồ sơ điều dưỡng và giao tiếp với người nhà bệnh nhân.',
        requirements: 'Sinh viên năm 3-4 ngành Điều dưỡng, có giấy giới thiệu thực tập của trường. Tận tâm, kiên nhẫn, sẵn sàng làm theo ca.',
        benefits: 'Phụ cấp 3-4 triệu/tháng, hỗ trợ ăn ca, được đào tạo quy trình chăm sóc chuẩn quốc tế, ưu tiên tuyển dụng sau tốt nghiệp.' },
        { skills: ['Chăm sóc người bệnh', 'Giao tiếp', 'Sơ cấp cứu'], questions: [fullTime(3), { question: 'Bạn có giấy giới thiệu thực tập của trường không?', knockout: true, ideal: 'yes' }], deadlineDays: 29 }],
      [{ title: 'Thực tập sinh Dược lâm sàng', industry: 'y-te', city: 'TP. Hồ Chí Minh', address: 'Bệnh viện Vinmec Central Park, 208 Nguyễn Hữu Cảnh, Bình Thạnh, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 3, stipend_min: 3000000, stipend_max: 4000000, department: 'Khoa Dược',
        target_study_years: [4, 5], target_majors: ['Dược học'], perks: ['Đồng phục', 'Hỗ trợ ăn ca'],
        description: 'Hỗ trợ dược sĩ lâm sàng rà soát đơn thuốc, theo dõi tương tác và phản ứng có hại của thuốc, cập nhật thông tin thuốc và tham gia cấp phát thuốc tại nhà thuốc bệnh viện.',
        requirements: 'Sinh viên năm 4-5 ngành Dược, nắm vững dược lý; cẩn thận, chính xác. Đọc hiểu tài liệu chuyên ngành tiếng Anh.',
        benefits: 'Phụ cấp 3-4 triệu/tháng, được hướng dẫn bởi dược sĩ lâm sàng giàu kinh nghiệm.' },
        { skills: ['Dược lý', 'Tư vấn thuốc', 'Tiếng Anh'], questions: [fullTime(3), year], deadlineDays: 31 }],
      [{ title: 'Thực tập sinh Marketing dịch vụ y tế', industry: 'marketing', city: 'Hà Nội', address: '458 Minh Khai, Hai Bà Trưng, Hà Nội',
        work_type: 'hybrid', schedule: 'full_time', duration_months: 3, openings: 2, stipend_min: 4000000, stipend_max: 5000000, department: 'Marketing',
        target_study_years: [3, 4], target_majors: ['Marketing', 'Báo chí', 'Quan hệ công chúng'], perks: ['Hybrid', 'Mentor 1-1'],
        description: 'Hỗ trợ lên kế hoạch nội dung cho website và mạng xã hội, phối hợp với bác sĩ biên tập bài viết kiến thức sức khỏe, tổ chức sự kiện khám sàng lọc và đo lường hiệu quả chiến dịch.',
        requirements: 'Viết tốt, cẩn trọng với thông tin y khoa. Biết Canva hoặc công cụ thiết kế cơ bản.',
        benefits: 'Phụ cấp 4-5 triệu/tháng, trải nghiệm marketing trong lĩnh vực y tế.' },
        { skills: ['Content Marketing', 'Canva', 'Social Media'], questions: [fullTime(3), link('bài viết hoặc portfolio')], deadlineDays: 27 }],
    ] },

  // 8 ─ Fintech
  { local: 'momo', hr: 'Tuyển dụng MoMo', logo: 'momo', name: 'MoMo', tax_code: '9900000008', industry: 'tai-chinh-ngan-hang',
    city: 'TP. Hồ Chí Minh', address: 'Quận 7, TP. Hồ Chí Minh', website: 'https://www.momo.vn', company_size: '1000+', founded_year: 2007,
    description: 'Công ty CP Dịch vụ Di động Trực tuyến (M_Service), đơn vị phát triển siêu ứng dụng ví điện tử MoMo với hàng chục triệu người dùng, cung cấp thanh toán, chuyển tiền và các dịch vụ tài chính số.',
    profile: { tagline: 'Fintech cho hàng chục triệu người Việt', program: { title: 'MoMo Internship & MoMo Talent', description: 'Thực tập 4-6 tháng tại Tech, Marketing, Data; ứng viên tốt có thể ứng tuyển MoMo Talent.' },
      culture: ['Tốc độ startup, quy mô lớn', 'Dữ liệu dẫn dắt quyết định', 'Văn phòng hiện đại'] },
    jobs: [
      [{ title: 'QC Intern (Thực tập sinh Kiểm thử)', industry: 'cong-nghe-thong-tin', city: 'TP. Hồ Chí Minh', address: 'Quận 7, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 6, openings: 4, stipend_min: 8000000, stipend_max: 8000000, department: 'Engineering',
        target_study_years: [3, 4], target_majors: ['Kỹ thuật phần mềm', 'Công nghệ thông tin'], perks: ['Macbook', 'Mentor 1-1', 'Bữa trưa'],
        description: 'Kiểm thử tính năng trên ứng dụng MoMo: phân tích yêu cầu, viết test case, kiểm thử API bằng Postman, kiểm thử trên nhiều thiết bị di động, báo lỗi và theo dõi đến khi được sửa.',
        requirements: 'Kiến thức kiểm thử phần mềm, biết SQL cơ bản; đã dùng Postman là lợi thế. Có thể làm toàn thời gian 6 tháng.',
        benefits: 'Phụ cấp 8 triệu/tháng trong 6 tháng, cấp Macbook, làm việc với sản phẩm hàng chục triệu người dùng.' },
        { skills: ['Manual Testing', 'Postman', 'SQL'], questions: [fullTime(6), year], deadlineDays: 30 }],
      [{ title: 'Thực tập sinh Digital Marketing', industry: 'marketing', city: 'TP. Hồ Chí Minh', address: 'Quận 7, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 6, openings: 3, stipend_min: 6000000, stipend_max: 7000000, department: 'Marketing',
        target_study_years: [3, 4], target_majors: ['Marketing', 'Thương mại điện tử'], perks: ['Mentor 1-1', 'Bữa trưa'],
        description: 'Hỗ trợ triển khai chiến dịch quảng bá tính năng và ưu đãi trên ứng dụng: lên lịch nội dung, theo dõi hiệu quả quảng cáo Facebook/TikTok/Google, phân tích chỉ số chuyển đổi và đề xuất tối ưu.',
        requirements: 'Hiểu về digital marketing, tư duy số liệu, cập nhật xu hướng Gen Z. Biết Excel; đã chạy quảng cáo là lợi thế.',
        benefits: 'Phụ cấp 6-7 triệu/tháng, tham gia chiến dịch quy mô toàn quốc.' },
        { skills: ['Facebook Ads', 'Google Analytics', 'Content Marketing'], questions: [fullTime(6), why('MoMo')], deadlineDays: 28 }],
      [{ title: 'Customer Intelligence Intern', industry: 'du-lieu', city: 'TP. Hồ Chí Minh', address: 'Quận 7, TP. Hồ Chí Minh',
        work_type: 'hybrid', schedule: 'full_time', duration_months: 6, openings: 2, stipend_min: 7000000, stipend_max: 8000000, department: 'Data',
        target_study_years: [3, 4], target_majors: ['Khoa học dữ liệu', 'Toán ứng dụng', 'Thống kê'], perks: ['Macbook', 'Hybrid'],
        description: 'Phân tích hành vi người dùng ví điện tử: phân khúc khách hàng, đo lường hiệu quả khuyến mãi, xây dựng dashboard và hỗ trợ các thí nghiệm A/B cùng đội sản phẩm.',
        requirements: 'Thành thạo SQL, biết Python (pandas); nắm vững thống kê cơ bản. GPA từ 3.2/4.0 là lợi thế.',
        benefits: 'Phụ cấp 7-8 triệu/tháng, làm việc với dữ liệu quy mô lớn cùng đội Data giàu kinh nghiệm.' },
        { skills: ['SQL', 'Python', 'Thống kê'], questions: [fullTime(6), link('GitHub hoặc dự án phân tích')], deadlineDays: 35 }],
    ] },

  // 9 ─ Bán lẻ
  { local: 'mwg', hr: 'Tuyển dụng Thế Giới Di Động', logo: 'mwg', name: 'Thế Giới Di Động (MWG)', tax_code: '9900000009', industry: 'kinh-doanh',
    city: 'TP. Hồ Chí Minh', address: 'Khu Công nghệ cao, TP. Thủ Đức, TP. Hồ Chí Minh', website: 'https://mwg.vn', company_size: '1000+', founded_year: 2004,
    description: 'Công ty CP Đầu tư Thế Giới Di Động, tập đoàn bán lẻ đa ngành sở hữu các chuỗi Thế Giới Di Động, Điện Máy Xanh, Bách Hóa Xanh, An Khang với hàng nghìn cửa hàng trên toàn quốc.',
    profile: { tagline: 'Bán lẻ quy mô hàng nghìn cửa hàng', program: { title: 'Thực tập & Store Management Trainee', description: 'Thực tập tại văn phòng (Nhân sự, Dữ liệu) và chương trình quản lý cửa hàng.' },
      culture: ['Khách hàng là trung tâm', 'Thăng tiến theo năng lực', 'Văn hóa thực chiến'] },
    jobs: [
      [{ title: 'Thực tập sinh Tuyển dụng (Recruitment Intern)', industry: 'nhan-su', city: 'TP. Hồ Chí Minh', address: 'Khu Công nghệ cao, TP. Thủ Đức, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 3, openings: 4, stipend_min: 3500000, stipend_max: 4500000, department: 'Nhân sự',
        target_study_years: [3, 4], target_majors: ['Quản trị nhân lực', 'Quản trị kinh doanh', 'Tâm lý học'], perks: ['Xe đưa đón', 'Hỗ trợ ăn trưa'],
        description: 'Hỗ trợ tuyển dụng nhân viên bán hàng và kho cho hệ thống cửa hàng: đăng tin, sàng lọc hồ sơ, gọi điện mời phỏng vấn, tổ chức ngày hội tuyển dụng và cập nhật dữ liệu ứng viên.',
        requirements: 'Giao tiếp tốt qua điện thoại, chủ động, chịu được khối lượng công việc lớn. Excel cơ bản.',
        benefits: 'Phụ cấp 3,5-4,5 triệu/tháng, xe đưa đón, học quy trình tuyển dụng quy mô lớn.' },
        { skills: ['Tuyển dụng', 'Giao tiếp', 'Excel'], questions: [fullTime(3), year], deadlineDays: 26 }],
      [{ title: 'Thực tập sinh Quản lý cửa hàng (Store Management Trainee)', industry: 'kinh-doanh', city: 'TP. Hồ Chí Minh', address: 'Hệ thống cửa hàng Thế Giới Di Động / Điện Máy Xanh, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 6, openings: 15, stipend_min: 6000000, stipend_max: 8000000, department: 'Vận hành bán lẻ',
        target_study_years: [4], target_majors: ['Quản trị kinh doanh', 'Kinh doanh thương mại', 'Marketing'], perks: ['Thưởng theo doanh số', 'Lộ trình lên quản lý'],
        description: 'Trải nghiệm toàn bộ vận hành cửa hàng: bán hàng và tư vấn, quản lý tồn kho, trưng bày, chăm sóc khách hàng; sau đó hỗ trợ quản lý cửa hàng điều phối nhân sự ca và theo dõi doanh số.',
        requirements: 'Sinh viên năm cuối, năng động, yêu thích bán lẻ, sẵn sàng làm theo ca và cuối tuần.',
        benefits: 'Phụ cấp 6-8 triệu/tháng cộng thưởng doanh số, lộ trình rõ ràng để trở thành quản lý cửa hàng.' },
        { skills: ['Bán hàng', 'Quản lý cửa hàng', 'Chăm sóc khách hàng'], questions: [fullTime(6), { question: 'Bạn có thể làm việc theo ca và cuối tuần không?', knockout: true, ideal: 'yes' }], deadlineDays: 40 }],
      [{ title: 'Thực tập sinh Phân tích dữ liệu bán lẻ', industry: 'du-lieu', city: 'TP. Hồ Chí Minh', address: 'Khu Công nghệ cao, TP. Thủ Đức, TP. Hồ Chí Minh',
        work_type: 'onsite', schedule: 'full_time', duration_months: 4, openings: 3, stipend_min: 5000000, stipend_max: 6000000, department: 'Phân tích kinh doanh',
        target_study_years: [3, 4], target_majors: ['Khoa học dữ liệu', 'Hệ thống thông tin quản lý', 'Toán kinh tế'], perks: ['Mentor 1-1', 'Xe đưa đón'],
        description: 'Phân tích doanh số theo ngành hàng và khu vực, theo dõi hiệu quả khuyến mãi, xây dựng báo cáo tự động và hỗ trợ dự báo nhu cầu cho bộ phận mua hàng.',
        requirements: 'Thành thạo SQL và Excel; biết Power BI hoặc Python là lợi thế.',
        benefits: 'Phụ cấp 5-6 triệu/tháng, dữ liệu bán lẻ thực tế từ hàng nghìn cửa hàng.' },
        { skills: ['SQL', 'Excel', 'Power BI'], questions: [fullTime(4), link('portfolio phân tích')], deadlineDays: 34 }],
    ] },

  // 10 ─ Giáo dục
  { local: 'apollo', hr: 'Tuyển dụng Apollo English', logo: 'apollo', name: 'Apollo English', tax_code: '9900000010', industry: 'giao-duc',
    city: 'Hà Nội', address: 'Trung tâm Apollo English, Hà Nội', website: 'https://apollo.edu.vn', company_size: '1000+', founded_year: 1994,
    description: 'Tổ chức giáo dục và đào tạo Anh ngữ với hơn 75 trung tâm tại Hà Nội và TP. Hồ Chí Minh, đào tạo tiếng Anh cho trẻ em, thiếu niên và người lớn.',
    profile: { tagline: 'Hơn 75 trung tâm tại Hà Nội và TP.HCM', program: { title: 'Teaching Assistant & Thực tập văn phòng', description: 'Trợ giảng bán thời gian cùng giáo viên bản ngữ và thực tập khối Marketing.' },
      culture: ['Môi trường song ngữ', 'Làm việc cùng giáo viên bản ngữ', 'Lịch linh hoạt cho sinh viên'] },
    jobs: [
      [{ title: 'Trợ giảng tiếng Anh (Teaching Assistant)', industry: 'giao-duc', city: 'Hà Nội', address: 'Các trung tâm Apollo English tại Hà Nội',
        work_type: 'onsite', schedule: 'part_time', duration_months: 4, openings: 10, stipend_min: 3000000, stipend_max: 4000000, department: 'Đào tạo',
        target_study_years: [2, 3, 4], target_majors: ['Ngôn ngữ Anh', 'Sư phạm tiếng Anh'], perks: ['Lịch làm cuối tuần', 'Làm việc với giáo viên bản ngữ'],
        description: 'Hỗ trợ giáo viên bản ngữ trong lớp học trẻ em và thiếu niên: quản lý lớp, giải thích bài khi giáo viên yêu cầu, chấm bài tập, theo dõi tiến độ học sinh và trao đổi với phụ huynh.',
        requirements: 'Tiếng Anh tốt (IELTS 6.5 hoặc tương đương), yêu trẻ, kiên nhẫn. Có thể làm buổi tối và cuối tuần.',
        benefits: 'Thu nhập 3-4 triệu/tháng theo số ca, môi trường song ngữ, nâng cao kỹ năng sư phạm.' },
        { skills: ['Tiếng Anh', 'Giảng dạy', 'Giao tiếp'], questions: [partTime(12), english], deadlineDays: 25 }],
      [{ title: 'Thực tập sinh Marketing', industry: 'marketing', city: 'TP. Hồ Chí Minh', address: 'Các trung tâm Apollo English tại TP. Hồ Chí Minh',
        work_type: 'hybrid', schedule: 'part_time', duration_months: 3, openings: 2, stipend_min: 2000000, stipend_max: 4000000, department: 'Marketing',
        target_study_years: [2, 3, 4], target_majors: ['Marketing', 'Quan hệ công chúng'], perks: ['Hybrid', 'Giờ làm linh hoạt'],
        description: 'Hỗ trợ sản xuất nội dung cho fanpage và TikTok, tổ chức sự kiện tại trung tâm (open day, workshop cho phụ huynh), theo dõi chỉ số chiến dịch tuyển sinh.',
        requirements: 'Sáng tạo, biết Canva và quay dựng video cơ bản. Yêu thích lĩnh vực giáo dục.',
        benefits: 'Phụ cấp 2-4 triệu/tháng, giờ làm linh hoạt phù hợp lịch học.' },
        { skills: ['Content Marketing', 'Canva', 'TikTok'], questions: [partTime(20), link('kênh hoặc sản phẩm nội dung')], deadlineDays: 30 }],
    ] },
];

let jobCount = 0;
for (const co of companies) {
  console.log(`\n${co.name}`);
  const owner = await signIn(co.local, { role: 'employer', full_name: co.hr });
  const id = await company(owner, co);
  for (const [fields, opts] of co.jobs) { await job(owner, id, fields, opts); jobCount++; }
}
console.log(`\nDone: ${companies.length} companies, ${jobCount} internships. Employer logins (password ${PASSWORD}):`);
console.log(companies.map(c => `  ${c.local}@${DOMAIN}  →  ${c.name}`).join('\n'));
