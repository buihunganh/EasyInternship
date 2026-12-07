// ATS fixture: a verified company with one live job (2 openings) and eight applicants, one per hiring state:
// new, CV viewed, screening, interviewing, offered, hired, rejected, withdrawn. Everything uses throwaway accounts
// (helpers.mjs createUser), so cleanup() removes it. Used by ats-audit.e2e.mjs.
import { clientFor, createUser, service } from './helpers.mjs';

const ok = ({ data, error }, what) => { if (error) throw new Error(`${what}: ${error.message}`); return data; };
const inDays = d => new Date(Date.now() + d * 86400000).toISOString();

export const STATES = ['new', 'viewed', 'screening', 'interviewing', 'offered', 'hired', 'rejected', 'withdrawn'];

export async function atsFixture({ openings = 2 } = {}) {
  const stamp = Date.now().toString(36);
  const owner = await createUser({ role: 'employer', company_name: `Công ty ATS ${stamp}` });
  const employer = await clientFor(owner.email);
  const { company_id: companyId } = ok(await service.from('company_members').select('company_id').eq('user_id', owner.id).single(), 'company');
  ok(await service.from('companies').update({ verification_status: 'verified', verified_at: new Date().toISOString() }).eq('id', companyId), 'verify');
  const job = ok(await employer.from('jobs').insert({
    company_id: companyId, title: `Thực tập sinh Frontend ${stamp}`, description: 'Phát triển giao diện React cho sản phẩm thật. '.repeat(3),
    city: 'TP. Hồ Chí Minh', openings, stipend_min: 4000000, stipend_max: 6000000, deadline: inDays(30),
  }).select('id').single(), 'job');
  ok(await service.from('jobs').update({ status: 'active', published_at: new Date().toISOString() }).eq('id', job.id), 'publish');
  const stages = ok(await service.from('pipeline_stages').select('id, name, kind, position').eq('job_id', job.id).order('position'), 'stages');

  const unis = ok(await service.from('universities').select('id, short_name').in('short_name', ['HCMUT', 'UIT', 'NEU']), 'unis');
  const skillsBy = [['React', 'TypeScript'], ['Vue'], ['React'], ['Python', 'SQL'], ['React', 'Node.js'], ['TypeScript'], ['Java'], ['React']];
  const students = [];
  for (const [i, state] of STATES.entries()) {
    const s = await createUser({ role: 'student', full_name: `SV ${i + 1} ${state}` });
    const uni = unis[i % unis.length];
    ok(await service.from('student_profiles').update({ university_id: uni.id, gpa: [3.8, 3.1, 3.5, 2.9, 3.6, 3.3, 3.0, 3.7][i], graduation_year: 2026 + (i % 2), major: 'Kỹ thuật phần mềm' }).eq('user_id', s.id), 'profile');
    const client = await clientFor(s.email);
    ok(await client.from('cvs').insert({ title: 'CV', is_default: true, content: { version: 1, summary: `Sinh viên ${state}`, skills: skillsBy[i], personal: { name: `SV ${i + 1} ${state}` } } }), 'cv');
    const appId = ok(await client.rpc('apply_to_job', { p_job: job.id }), `apply ${state}`);
    students.push({ ...s, state, client, appId, university: uni.short_name, skills: skillsBy[i] });
  }
  const by = Object.fromEntries(students.map(s => [s.state, s]));
  for (const s of students.slice(1)) ok(await employer.rpc('mark_application_viewed', { p_application: s.appId }), `view ${s.state}`);
  ok(await employer.rpc('move_application_stage', { p_application: by.screening.appId, p_stage: stages[1].id, p_note: null }), 'screening');
  for (const st of ['interviewing', 'offered', 'hired']) {
    ok(await employer.rpc('schedule_interview', { p_application: by[st].appId, p_scheduled_at: inDays(st === 'interviewing' ? 3 : 1), p_duration_minutes: 45, p_mode: 'online', p_meeting_url: 'https://meet.google.com/ats-audit', p_location: null }), `interview ${st}`);
  }
  for (const st of ['offered', 'hired']) {
    ok(await employer.rpc('send_offer', { p_application: by[st].appId, p_start_date: inDays(10).slice(0, 10), p_expires_at: inDays(5).slice(0, 10), p_stipend_amount: 5000000, p_letter_path: null, p_terms: null }), `offer ${st}`);
  }
  const offer = ok(await service.from('offers').select('id').eq('application_id', by.hired.appId).single(), 'offer row');
  ok(await by.hired.client.rpc('respond_offer', { p_offer: offer.id, p_accept: true, p_note: null }), 'accept');
  ok(await employer.rpc('update_application_status', { p_application: by.rejected.appId, p_status: 'rejected', p_note: 'Hồ sơ chưa phù hợp.' }), 'reject');
  ok(await by.withdrawn.client.rpc('withdraw_application', { p_application: by.withdrawn.appId, p_reason: 'Đã nhận nơi khác' }), 'withdraw');
  return { owner, employer, companyId, jobId: job.id, stages, students, by };
}
