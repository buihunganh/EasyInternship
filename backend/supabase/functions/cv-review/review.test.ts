// Unit tests for the pure cv-review logic. Run: npm run test:functions (node --test, native TypeScript stripping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, cvIsEmpty, isPdf, normalizeCv, normalizeJob, redactText, sha256Hex } from './normalize.ts';
import { builderEvidence, levelFor, mentions, scoreReview, textEvidence, WEIGHTS } from './score.ts';
import { maxOutputTokens, responseSchema } from './prompt.ts';

const builderContent = {
  version: 1,
  personal: { name: 'Nguyễn Văn A', title: 'Thực tập sinh Frontend', email: 'a@example.com', phone: '0912345678',
    location: 'TP. Hồ Chí Minh', github: 'https://github.com/a', linkedin: 'https://linkedin.com/in/a' },
  summary: 'Sinh viên năm 3   yêu thích giao diện.',
  education: [{ school: 'ĐH Bách Khoa', major: 'Khoa học Máy tính', period: '2022 – 2026', gpa: '3.4/4', courses: 'Cấu trúc dữ liệu' }],
  projects: [{ title: 'Website bán hàng', stack: 'React, TypeScript', link: 'https://shop.example.com', description: 'Xây dựng giỏ hàng bằng React hooks.' }],
  skills: ['React', 'Figma', 'JavaScript'],
  activities: [{ title: 'CLB Lập trình', detail: 'Trưởng ban kỹ thuật' }],
  theme: 'modern', color: '#123456', avatar: 'data:image/png;base64,AAAA',
  editor: { fields: { fullname: 'Nguyễn Văn A' }, extras: [], removed: [] },
};

const jobRow = {
  title: 'Thực tập sinh Frontend', description: 'Phát triển giao diện', requirements: '- Biết React\n- Biết Git',
  duration_months: 3, schedule: 'full_time', work_type: 'hybrid', city: 'TP. Hồ Chí Minh', status: 'active', view_count: 10,
  job_skills: [
    { is_required: true, skill: { name: 'React' } },
    { is_required: true, skill: { name: 'Git' } },
    { is_required: false, skill: { name: 'Figma' } },
    { is_required: false, skill: { name: 'Java' } },
  ],
};

test('normalizeCv drops personal data and UI state', () => {
  const cv = normalizeCv(builderContent);
  const text = JSON.stringify(cv);
  for (const secret of ['Nguyễn Văn A', 'a@example.com', '0912345678', 'github.com', 'linkedin', 'data:image', '#123456', 'editor', 'shop.example.com']) {
    assert.ok(!text.includes(secret), `leaked ${secret}`);
  }
  assert.equal(cv.title, 'Thực tập sinh Frontend');
  assert.equal(cv.summary, 'Sinh viên năm 3 yêu thích giao diện.');
  assert.equal(cv.projects[0].hasLink, true);
  assert.deepEqual(cv.skills, ['React', 'Figma', 'JavaScript']);
});

test('normalizeCv accepts the older seeded shape and detects empty CVs', () => {
  const cv = normalizeCv({ summary: 'hi', education: [{ school: 'ĐH Bách Khoa', degree: 'Kỹ sư', from: '2021', to: '2026', gpa: '3.65' }] });
  assert.equal(cv.education[0].major, 'Kỹ sư');
  assert.equal(cv.education[0].period, '2021 – 2026');
  assert.equal(cvIsEmpty(normalizeCv({})), true);
  assert.equal(cvIsEmpty(normalizeCv({ theme: 'modern', personal: { name: 'A' } })), true);
  assert.equal(cvIsEmpty(cv), false);
});

test('fingerprints ignore key order and counters', async () => {
  const a = await sha256Hex(canonicalJson(normalizeCv(builderContent)));
  const reordered = Object.fromEntries(Object.entries(builderContent).reverse());
  assert.equal(await sha256Hex(canonicalJson(normalizeCv(reordered))), a);
  assert.match(a, /^[0-9a-f]{64}$/);
  const job1 = await sha256Hex(canonicalJson(normalizeJob(jobRow)));
  const job2 = await sha256Hex(canonicalJson(normalizeJob({ ...jobRow, view_count: 99, job_skills: [...jobRow.job_skills].reverse() })));
  assert.equal(job1, job2);
  assert.notEqual(await sha256Hex(canonicalJson(normalizeJob({ ...jobRow, requirements: 'Khác' }))), job1);
});

test('isPdf checks the signature', () => {
  assert.equal(isPdf(new TextEncoder().encode('%PDF-1.7\n')), true);
  assert.equal(isPdf(new TextEncoder().encode('PK\u0003\u0004')), false);
});

test('mentions matches whole skills only', () => {
  assert.equal(mentions('react, typescript', 'React'), true);
  assert.equal(mentions('javascript', 'Java'), false);
  assert.equal(mentions('c++ va c#', 'C++'), true);
  assert.equal(mentions('node.js', 'Node.js'), true);
});

const sections = { projects: { score: 80, feedback: 'Tốt' }, education: { score: 70, feedback: 'Ổn' },
  activities: { score: 60, feedback: 'Ổn' }, presentation: { score: 90, feedback: 'Rõ' } };

function output(extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    overall_comment: 'Khá phù hợp.',
    skills: [
      { name: 'React', status: 'strong', evidence: 'Xây dựng giỏ hàng bằng React hooks', feedback: 'Đã có kỹ năng React, tuy nhiên nên nêu kết quả.' },
      { name: 'Git', status: 'strong', evidence: 'Dùng Git hằng ngày', feedback: 'Bịa' },          // not in the CV → downgraded
      { name: 'Java', status: 'missing', evidence: '', feedback: 'Chưa thấy Java.' },
    ],                                                                                                // Figma omitted → listed → partial
    requirements: [
      { requirement: 'Biết React', status: 'met', feedback: 'Có' },
      { requirement: 'Biết Git', status: 'unmet', feedback: 'Không' },
      { requirement: 'Tiếng Anh', status: 'unknown', feedback: '' },
    ],
    sections,
    strengths: ['Dự án React'],
    improvements: [{ section: 'skills', action: 'Thêm Git' }, { section: 'weird', action: 'Khác' }],
    recruiter_summary: 'Ứng viên có nền tảng React.',
    ...extra,
  });
}

test('scoreReview cross-checks skills against a builder CV and computes the score', () => {
  const job = normalizeJob(jobRow);
  const cv = normalizeCv(builderContent);
  const scored = scoreReview(output(), job, builderEvidence(cv))!;
  assert.ok(scored);
  const byName = Object.fromEntries(scored.result.skills.map(s => [s.name, s]));
  assert.deepEqual(scored.result.skills.map(s => s.name), ['Figma', 'Git', 'Java', 'React'], 'exactly the job skills');
  assert.equal(byName.React.status, 'strong');
  assert.equal(byName.React.adjusted, undefined);
  assert.equal(byName.Git.status, 'partial', 'unproven strong is downgraded');
  assert.equal(byName.Git.adjusted, true);
  assert.equal(byName.Git.evidence, '');
  assert.equal(byName.Figma.status, 'partial', 'omitted but listed in the CV');
  assert.match(byName.Figma.feedback, /^Đã có kỹ năng Figma/);
  assert.equal(byName.Java.status, 'missing', 'JavaScript does not count as Java');
  assert.equal(scored.result.improvements[1].section, 'other');

  // skills: React 2*1 + Git 2*0.5 + Figma 1*0.5 + Java 0 = 3.5 / 6
  assert.equal(scored.skill_score, 58);
  // requirements: (1 + 0) / 2 = 0.5 → fit = 24 + 15 + 10.5 + 9 + 9 = 67.5
  assert.equal(scored.fit_score, 68);
  assert.equal(scored.score, Math.round(0.45 * 58 + 0.55 * 68));
  assert.equal(scored.result.level, levelFor(scored.score));
  assert.equal(scored.result.cv_kind, 'builder');
});

test('scoreReview trusts the model for PDFs and handles jobs without skills', () => {
  const pdf = scoreReview(output(), normalizeJob(jobRow), null, 'pdf')!;
  assert.equal(pdf.result.cv_kind, 'pdf');
  assert.equal(pdf.result.skills.find(s => s.name === 'Git')!.status, 'strong');
  assert.equal(pdf.result.skills.find(s => s.name === 'Figma')!.status, 'missing');

  const noSkills = scoreReview(output({ requirements: [] }), normalizeJob({ ...jobRow, job_skills: [] }), builderEvidence(normalizeCv(builderContent)))!;
  assert.equal(noSkills.skill_score, null);
  assert.equal(noSkills.result.skills.length, 0);
  assert.equal(noSkills.score, noSkills.fit_score);
  assert.equal(noSkills.fit_score, Math.round(24 + 15 + 10.5 + 9 + 9));
});

test('scoreReview rejects unusable output and ignores a self-awarded score', () => {
  const job = normalizeJob(jobRow);
  assert.equal(scoreReview('not json', job, null), null);
  assert.equal(scoreReview(JSON.stringify({ overall_comment: 'x' }), job, null), null);
  assert.equal(scoreReview(output({ sections: { ...sections, projects: { score: 'cao' } } }), job, null), null);
  const inflated = scoreReview(output({ score: 100, overall: 100 }), job, builderEvidence(normalizeCv(builderContent)))!;
  assert.ok(inflated.score < 100);
  const clamped = scoreReview(output({ sections: { ...sections, presentation: { score: 500, feedback: '' } } }), job, null)!;
  assert.equal(clamped.result.sections.presentation.score, 100);
});

test('responseSchema lists the job skills as an enum only when there are skills', () => {
  const schema = responseSchema(normalizeJob(jobRow)) as { properties: Record<string, any>; required: string[] };
  assert.deepEqual(schema.properties.skills.items.properties.name.enum, ['Figma', 'Git', 'Java', 'React']);
  assert.ok(schema.required.includes('skills'));
  const none = responseSchema(normalizeJob({ ...jobRow, job_skills: [] })) as { properties: Record<string, unknown>; required: string[] };
  assert.equal(none.properties.skills, undefined);
  assert.ok(!none.required.includes('skills'));
});

test('redactText removes contact details but keeps technology names', () => {
  const text = redactText(`Nguyễn Văn A
Email: nguyen.van.a@gmail.com · SĐT: +84 912 345 678 · 0912.345.678
GitHub: github.com/nguyenvana · https://portfolio.example.dev/me · www.blog.vn
Kỹ năng: ASP.NET, Node.js, C++, React 18, Next.js; GPA 3.6/4 (2022 – 2026)`);
  for (const secret of ['nguyen.van.a@gmail.com', '912 345 678', '0912.345.678', 'github.com/nguyenvana', 'portfolio.example.dev', 'www.blog.vn']) {
    assert.ok(!text.includes(secret), `leaked ${secret}`);
  }
  for (const kept of ['ASP.NET', 'Node.js', 'C++', 'React 18', 'Next.js', 'GPA 3.6/4', '2022 – 2026']) assert.ok(text.includes(kept), `lost ${kept}`);
  assert.match(text, /\[email\]/);
  assert.match(text, /\[phone\]/);
  assert.match(text, /\[link\]/);
});

test('PDF text evidence is cross-checked like a builder CV', () => {
  const job = normalizeJob(jobRow);
  const evidence = textEvidence('Dự án: Website bán hàng. Xây dựng giỏ hàng bằng React hooks.\nKỹ năng: React, Figma');
  const scored = scoreReview(output(), job, evidence, 'pdf')!;
  const byName = Object.fromEntries(scored.result.skills.map(s => [s.name, s]));
  assert.equal(scored.result.cv_kind, 'pdf');
  assert.equal(scored.result.evidence_checked, true);
  assert.equal(byName.React.status, 'strong');
  assert.equal(byName.Git.status, 'partial', 'invented evidence is downgraded');
  assert.equal(byName.Figma.status, 'partial', 'mentioned in the text');
  assert.equal(scoreReview(output(), job, null, 'pdf')!.result.evidence_checked, false);
});

test('weights add up and the output budget follows the number of skills', () => {
  const fit = Object.values(WEIGHTS.fit).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(fit - 1) < 1e-9);
  assert.ok(WEIGHTS.skillShare > 0 && WEIGHTS.skillShare < 1);
  assert.equal(maxOutputTokens(normalizeJob({ ...jobRow, job_skills: [] })), 4096);
  const many = normalizeJob({ ...jobRow, job_skills: Array.from({ length: 30 }, (_, i) => ({ is_required: true, skill: { name: `Skill ${i}` } })) });
  assert.equal(maxOutputTokens(many), 3072 + 256 * 30);
});
