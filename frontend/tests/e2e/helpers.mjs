// Shared helpers for the end-to-end checks that run against the dev Supabase project.
// Throwaway accounts use unique e-mails (e2e-<id>@demo.internship.site) and are deleted in cleanup().
import { createClient } from '@supabase/supabase-js';
import { loadEnv } from '../../../backend/scripts/env.mjs';

export const APP = process.env.APP_URL || 'http://127.0.0.1:5173';
export const DEMO_PASSWORD = 'Demo@2026';
export const demo = local => `${local}@demo.internship.site`;

const env = loadEnv();
export const service = env.serviceKey
  ? createClient(env.url, env.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  : null;
const created = [];

export function uniqueEmail(prefix = 'e2e') {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@demo.internship.site`;
}

/** Track an account created through the UI so cleanup() removes it. */
export function track(email) { created.push(email); }

/** Create a confirmed throwaway user with the service key. Returns { id, email, password }. */
export async function createUser(metadata = {}, email = uniqueEmail()) {
  if (!service) throw new Error('SUPABASE_SERVICE_ROLE_KEY is required for this test');
  const { data, error } = await service.auth.admin.createUser({ email, password: DEMO_PASSWORD, email_confirm: true, user_metadata: metadata });
  if (error) throw error;
  created.push(email);
  return { id: data.user.id, email, password: DEMO_PASSWORD };
}

/** A signed-in supabase-js client for an existing account. */
export async function clientFor(email, password = DEMO_PASSWORD) {
  const client = createClient(env.url, env.anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign in ${email}: ${error.message}`);
  return client;
}

/** Storage buckets whose top-level folder is the id of the owning row (backend/supabase/migrations/…06_storage.sql). */
const STORAGE_OWNERS = {
  avatars: 'user', cvs: 'user', 'post-attachments': 'user', 'internship-reports': 'user',
  'company-assets': 'companies', 'company-documents': 'companies',
  'message-attachments': 'conversations', 'offer-letters': 'applications',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function storageFiles(bucket, prefix) {
  const { data } = await service.storage.from(bucket).list(prefix, { limit: 1000 });
  const files = [];
  for (const o of data ?? []) files.push(...(o.id ? [`${prefix}/${o.name}`] : await storageFiles(bucket, `${prefix}/${o.name}`)));
  return files;
}

/** Delete storage folders whose owner (user, company, conversation, application) no longer exists — files left behind
    by deleted throwaway accounts, their companies and cascaded rows. Only uuid-named top-level folders are considered. */
export async function sweepOrphanStorage() {
  if (!service) return 0;
  // Any failed lookup aborts the sweep: an empty "alive" set would make every folder look orphaned
  const users = new Set();
  for (let page = 1; page < 100; page++) {
    const { data, error } = await service.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    data.users.forEach(u => users.add(u.id));
    if (data.users.length < 200) break;
  }
  if (!users.size) throw new Error('no users listed');
  const ids = async table => {   // paged: PostgREST returns at most 1000 rows per request
    const set = new Set();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await service.from(table).select('id').order('id').range(from, from + 999);
      if (error) throw error;
      data.forEach(r => set.add(r.id));
      if (data.length < 1000) return set;
    }
  };
  const alive = { user: users, companies: await ids('companies'), conversations: await ids('conversations'), applications: await ids('applications') };
  let removed = 0;
  for (const [bucket, owner] of Object.entries(STORAGE_OWNERS)) {
    const { data: top, error } = await service.storage.from(bucket).list('', { limit: 1000 });
    if (error) throw error;
    for (const folder of top.filter(o => !o.id && UUID.test(o.name) && !alive[owner].has(o.name))) {
      const paths = await storageFiles(bucket, folder.name);
      for (let i = 0; i < paths.length; i += 100) removed += (await service.storage.from(bucket).remove(paths.slice(i, i + 100))).data?.length ?? 0;
    }
  }
  return removed;
}

export async function cleanup() {
  if (!service) return;
  const hadAccounts = created.length > 0;
  for (const email of created.splice(0)) {
    for (let page = 1; page < 20; page++) {
      const { data } = await service.auth.admin.listUsers({ page, perPage: 200 });
      const user = data?.users.find(u => u.email === email);
      if (user) {
        // Companies created by throwaway employers are removed with them
        const { data: memberships } = await service.from('company_members').select('company_id').eq('user_id', user.id).eq('member_role', 'owner');
        for (const m of memberships ?? []) await service.from('companies').delete().eq('id', m.company_id);
        await service.auth.admin.deleteUser(user.id);
        break;
      }
      if (!data || data.users.length < 200) break;
    }
  }
  // Their CVs, avatars, company documents, chat attachments and offer letters stay in Storage otherwise
  if (hadAccounts) await sweepOrphanStorage().catch(error => console.warn('storage sweep skipped:', error.message));
}

/** Wait until main.ts (or admin.ts) has finished enhancing the page. */
export async function ready(page) {
  await page.waitForSelector('body[data-ready="true"]', { timeout: 20000 });
}

/** Log in through the real login page. */
export async function login(page, email, password = DEMO_PASSWORD, next = '') {
  await page.goto(`${APP}/pages/login/${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  await ready(page);
  await page.fill('#email', email);
  await page.fill('#password', password);
  await Promise.all([page.waitForURL(url => !url.pathname.startsWith('/pages/login/'), { timeout: 20000 }), page.click('form button[type=submit]')]);
  await ready(page);
}

export async function logout(page) {
  await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('sb-')).forEach(k => localStorage.removeItem(k)));
}

/** Collect uncaught page errors so a check can assert there were none. */
export function trackErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  return errors;
}
