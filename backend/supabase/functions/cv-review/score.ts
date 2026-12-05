// Pure helpers (no Deno APIs): validate Gemini's verdicts, cross-check skills against the CV and compute "% phù hợp".
// The percentage is computed here from the verdicts, never taken from the model (AI_CV_REVIEW_PLAN.md §5.6).
import { clean, cvText, fold, type CvInput, type JobInput } from './normalize.ts';
import { IMPROVEMENT_SECTIONS, SECTION_KEYS } from './prompt.ts';

export type SkillStatus = 'strong' | 'partial' | 'missing';
export type SkillVerdict = { name: string; required: boolean; status: SkillStatus; evidence: string; feedback: string; adjusted?: true };
export type RequirementVerdict = { requirement: string; status: 'met' | 'partial' | 'unmet' | 'unknown'; feedback: string };
export type SectionKey = typeof SECTION_KEYS[number];

export type ReviewResult = {
  level: string;
  cv_kind: 'builder' | 'pdf';
  /** false for a scanned / image PDF: the model read the file and its evidence could not be cross-checked */
  evidence_checked: boolean;
  overall_comment: string;
  skills: SkillVerdict[];
  requirements: RequirementVerdict[];
  sections: Record<SectionKey, { score: number; feedback: string }>;
  strengths: string[];
  improvements: { section: typeof IMPROVEMENT_SECTIONS[number]; action: string }[];
  recruiter_summary: string;
};

export type ScoredReview = { score: number; skill_score: number | null; fit_score: number; result: ReviewResult };

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict => !!value && typeof value === 'object' && !Array.isArray(value);
const SKILL_VALUE: Record<SkillStatus, number> = { strong: 1, partial: 0.5, missing: 0 };
const REQUIREMENT_VALUE = { met: 1, partial: 0.5, unmet: 0 } as const;

/** Score weights (AI_CV_REVIEW_PLAN.md §5.6). Changing them changes every new score: bump PROMPT_VERSION too,
    so cached reviews computed with the old weights are not reused. */
export const WEIGHTS = {
  skillShare: 0.45,                                          // % phù hợp = skillShare · skill_score + (1 − skillShare) · fit_score
  fit: { projects: 0.30, requirements: 0.30, education: 0.15, activities: 0.15, presentation: 0.10 },
  requiredSkill: 2, preferredSkill: 1,
} as const;

/** What the model's skill verdicts are checked against: the CV's text and the skills it lists. */
export type EvidenceSource = { text: string; listed: (skill: string) => boolean };

export function builderEvidence(cv: CvInput): EvidenceSource {
  return {
    text: cvText(cv),
    listed: name => cv.skills.some(s => fold(s) === fold(name) || mentions(fold(s), name)) ||
      cv.projects.some(p => mentions(fold(p.stack), name)),
  };
}

/** Text extracted from a PDF CV: a skill counts as listed when it is mentioned anywhere. */
export function textEvidence(text: string): EvidenceSource {
  const folded = fold(text);
  return { text: folded, listed: name => mentions(folded, name) };
}

export function levelFor(score: number) {
  return score >= 80 ? 'Rất phù hợp' : score >= 60 ? 'Khá phù hợp' : score >= 40 ? 'Phù hợp một phần' : 'Chưa phù hợp';
}

const clamp = (n: number) => Math.min(100, Math.max(0, Math.round(n)));
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-word match of a folded skill in folded text ("java" does not match "javascript"). */
export function mentions(text: string, skill: string) {
  const name = fold(skill);
  if (!name) return false;
  return new RegExp(`(^|[^a-z0-9+#])${escapeRegex(name)}($|[^a-z0-9+#])`).test(text);
}

const feedbackFor = {
  listed: (name: string) => `Đã có kỹ năng ${name} trong danh sách kỹ năng, tuy nhiên CV chưa cho thấy bạn đã dùng nó ở dự án hay hoạt động nào.`,
  unproven: (name: string) => `Đã có kỹ năng ${name}, tuy nhiên CV chưa có dự án hay hoạt động cụ thể chứng minh mức độ sử dụng.`,
  missing: (name: string) => `Chưa thấy kỹ năng ${name} trong CV. Hãy bổ sung nếu bạn đã từng sử dụng, kèm dự án minh hoạ.`,
};

/** Parse and validate the model output; null when it is unusable. `evidence` is null when the CV text is unknown
    (scanned PDF): the verdicts are then taken as given. */
export function scoreReview(raw: string, job: JobInput, evidence: EvidenceSource | null, cvKind: 'builder' | 'pdf' = 'builder'): ScoredReview | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!isDict(parsed) || !isDict(parsed.sections)) return null;
  const output = parsed;
  const rawSections = parsed.sections;

  // Sections: all four are required
  const sections = {} as ReviewResult['sections'];
  for (const key of SECTION_KEYS) {
    const section = rawSections[key];
    if (!isDict(section) || typeof section.score !== 'number' || !Number.isFinite(section.score)) return null;
    sections[key] = { score: clamp(section.score), feedback: clean(section.feedback, 300) };
  }

  // Skills: exactly the job's skills, in the job's order
  const given = new Map<string, Dict>();
  for (const item of Array.isArray(output.skills) ? output.skills : []) {
    if (isDict(item) && typeof item.name === 'string' && !given.has(fold(item.name))) given.set(fold(item.name), item);
  }
  const text = evidence?.text ?? '';
  const listed = (name: string) => !!evidence && evidence.listed(name);
  const skills: SkillVerdict[] = job.skills.map(({ name, required }) => {
    const item = given.get(fold(name));
    const status = item && ['strong', 'partial', 'missing'].includes(item.status as string) ? item.status as SkillStatus : null;
    const verdict: SkillVerdict = {
      name, required,
      status: status ?? 'missing',
      evidence: status && status !== 'missing' ? clean(item!.evidence, 200) : '',
      feedback: clean(item?.feedback, 300) || feedbackFor.missing(name),
    };
    if (!status) { verdict.adjusted = true; verdict.feedback = feedbackFor.missing(name); }
    if (!evidence) return verdict;

    // Known CV text: the evidence must really be in the CV, and a listed skill is never "missing"
    const proven = !!verdict.evidence && text.includes(fold(verdict.evidence));
    if (verdict.status !== 'missing' && !proven) {
      verdict.evidence = '';
      if (verdict.status === 'strong') { verdict.adjusted = true; verdict.status = 'partial'; verdict.feedback = feedbackFor.unproven(name); }
      else if (!listed(name)) { verdict.adjusted = true; verdict.status = 'missing'; verdict.feedback = feedbackFor.missing(name); }
    }
    if (verdict.status === 'missing' && listed(name)) {
      verdict.adjusted = true;
      verdict.status = 'partial';
      verdict.feedback = feedbackFor.listed(name);
    }
    return verdict;
  });

  const requirements: RequirementVerdict[] = (Array.isArray(output.requirements) ? output.requirements : [])
    .filter(isDict)
    .map(r => ({
      requirement: clean(r.requirement, 160),
      status: (['met', 'partial', 'unmet', 'unknown'].includes(r.status as string) ? r.status : 'unknown') as RequirementVerdict['status'],
      feedback: clean(r.feedback, 300),
    }))
    .filter(r => r.requirement)
    .slice(0, 8);

  const strengths = (Array.isArray(output.strengths) ? output.strengths : []).map(s => clean(s, 200)).filter(Boolean).slice(0, 4);
  const improvements = (Array.isArray(output.improvements) ? output.improvements : []).filter(isDict).map(i => ({
    section: (IMPROVEMENT_SECTIONS as readonly string[]).includes(i.section as string) ? i.section as ReviewResult['improvements'][number]['section'] : 'other',
    action: clean(i.action, 300),
  })).filter(i => i.action).slice(0, 5);

  // Scores
  const weight = (s: SkillVerdict) => s.required ? WEIGHTS.requiredSkill : WEIGHTS.preferredSkill;
  const totalWeight = skills.reduce((sum, s) => sum + weight(s), 0);
  const skill_score = totalWeight ? clamp(100 * skills.reduce((sum, s) => sum + weight(s) * SKILL_VALUE[s.status], 0) / totalWeight) : null;
  const judged = requirements.filter(r => r.status !== 'unknown');
  const reqScore = judged.length ? judged.reduce((sum, r) => sum + REQUIREMENT_VALUE[r.status as keyof typeof REQUIREMENT_VALUE], 0) / judged.length : 0.5;
  const w = WEIGHTS.fit;
  const fit_score = clamp(w.projects * sections.projects.score + w.requirements * 100 * reqScore + w.education * sections.education.score +
    w.activities * sections.activities.score + w.presentation * sections.presentation.score);
  const score = skill_score == null ? fit_score : clamp(WEIGHTS.skillShare * skill_score + (1 - WEIGHTS.skillShare) * fit_score);

  const level = levelFor(score);
  return {
    score, skill_score, fit_score,
    result: {
      level,
      cv_kind: cvKind,
      evidence_checked: !!evidence,
      overall_comment: clean(output.overall_comment, 400) || `CV ${level.toLowerCase()} với vị trí này.`,
      skills, requirements, sections, strengths, improvements,
      recruiter_summary: clean(output.recruiter_summary, 400),
    },
  };
}
