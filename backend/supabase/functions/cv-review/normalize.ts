// Pure helpers (no Deno APIs) so they run under `node --test` too.
// Turns a stored CV / job into the minimal input sent to Gemini, and fingerprints it for the cache.

export type CvInput = {
  title: string;
  location: string;
  summary: string;
  education: { school: string; major: string; period: string; gpa: string; courses: string }[];
  projects: { title: string; stack: string; description: string; hasLink: boolean }[];
  skills: string[];
  activities: { title: string; detail: string }[];
};

export type JobSkill = { name: string; required: boolean };

export type JobInput = {
  title: string;
  description: string;
  requirements: string;
  duration_months: number | null;
  schedule: string;
  work_type: string;
  city: string;
  skills: JobSkill[];
};

const MAX_ITEMS = 10;

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict => !!value && typeof value === 'object' && !Array.isArray(value);
const list = (value: unknown) => (Array.isArray(value) ? value : []).slice(0, MAX_ITEMS * 2);

/** Trimmed single-spaced text, cut to `max` characters. Non-strings become ''. */
export function clean(value: unknown, max: number, keepLines = false) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  let text = String(value).normalize('NFC');
  text = keepLines
    ? text.replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    : text.replace(/\s+/g, ' ').trim();
  return text.slice(0, max);
}

/** CvContent (any version the builder or the seed wrote) → CvInput without personal data or UI state. */
export function normalizeCv(content: unknown): CvInput {
  const cv = isDict(content) ? content : {};
  const personal = isDict(cv.personal) ? cv.personal : {};
  const education = list(cv.education).filter(isDict).map(e => ({
    school: clean(e.school, 200),
    major: clean(e.major ?? e.degree, 160),
    period: clean(e.period ?? [e.from, e.to].filter(Boolean).join(' – '), 100),
    gpa: clean(e.gpa, 40),
    courses: clean(e.courses, 500),
  })).filter(e => e.school || e.major).slice(0, MAX_ITEMS);
  const projects = list(cv.projects).filter(isDict).map(p => ({
    title: clean(p.title, 200),
    stack: clean(p.stack, 300),
    description: clean(p.description, 1200, true),
    hasLink: !!clean(p.link, 500),
  })).filter(p => p.title || p.description).slice(0, MAX_ITEMS);
  const skills = [...new Set(list(cv.skills).map(s => clean(s, 80)).filter(Boolean))].slice(0, 30);
  const activities = list(cv.activities).filter(isDict).map(a => ({
    title: clean(a.title, 200),
    detail: clean(a.detail, 500),
  })).filter(a => a.title || a.detail).slice(0, MAX_ITEMS);
  return {
    title: clean(personal.title, 160),
    location: clean(personal.location, 160),
    summary: clean(cv.summary, 800, true),
    education, projects, skills, activities,
  };
}

/** Too little to review: no summary, project, skill or education. */
export function cvIsEmpty(cv: CvInput) {
  return !cv.summary && !cv.projects.length && !cv.skills.length && !cv.education.length;
}

/** A jobs row (+ job_skills joined as { is_required, skill: { name } }) → JobInput. */
export function normalizeJob(row: Dict): JobInput {
  const skills = (Array.isArray(row.job_skills) ? row.job_skills : []).slice(0, 60).filter(isDict).map(js => ({
    name: clean(isDict(js.skill) ? js.skill.name : '', 80),
    required: js.is_required !== false,
  })).filter(s => s.name);
  const unique = new Map<string, JobSkill>();
  for (const skill of skills) if (!unique.has(fold(skill.name))) unique.set(fold(skill.name), skill);
  return {
    title: clean(row.title, 200),
    description: clean(row.description, 6000, true),
    requirements: clean(row.requirements, 6000, true),
    duration_months: typeof row.duration_months === 'number' ? row.duration_months : null,
    schedule: clean(row.schedule, 40),
    work_type: clean(row.work_type, 40),
    city: clean(row.city, 120),
    skills: [...unique.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 30),
  };
}

/** Lower-case, no Vietnamese diacritics, single spaces: for comparing skills and evidence. */
export function fold(text: string) {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** All CV text, folded, for checking that quoted evidence really appears in the CV. */
export function cvText(cv: CvInput) {
  return fold([
    cv.title, cv.summary,
    ...cv.education.flatMap(e => [e.school, e.major, e.courses]),
    ...cv.projects.flatMap(p => [p.title, p.stack, p.description]),
    ...cv.skills,
    ...cv.activities.flatMap(a => [a.title, a.detail]),
  ].join('\n'));
}

/** JSON with sorted object keys, so equal content always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isDict(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

export async function sha256Hex(data: string | Uint8Array) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Minimum extracted characters for a PDF to be reviewed from its text (below: scanned / image PDF → sent as a file). */
export const MIN_PDF_TEXT = 200;

/** Contact details removed from a PDF CV's text before it reaches Gemini: e-mails, links, phone numbers.
    (Names cannot be told apart reliably in free text; the privacy page says the PDF content is sent.) */
export function redactText(text: string, max = 12000) {
  return text.normalize('NFC')
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[a-z]{2,}/giu, '[email]')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]')
    .replace(/\b(?:[a-z0-9-]+\.)?(?:github|gitlab|linkedin|facebook|fb|behance|dribbble|medium|topcv|vercel|netlify)\.(?:com|io|app|me|vn)(?:\/\S*)?/gi, '[link]')
    .replace(/(?<![\p{L}\p{N}])(?:\+\s?84|0)(?:[\s.()-]*\d){8,10}(?![\p{N}])/gu, '[phone]')
    .replace(/(?<![\p{L}\p{N}])\+\d(?:[\s.()-]*\d){7,13}(?![\p{N}])/gu, '[phone]')
    .replace(/[ \t\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    .slice(0, max);
}

/** True when the bytes start with the PDF signature "%PDF-". */
export function isPdf(bytes: Uint8Array) {
  return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}
