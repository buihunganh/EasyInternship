# Backend (Supabase)

The database schema, row-level security, workflow RPCs, storage buckets and analytics warehouse.
The frontend uses it for accounts, jobs, companies, posting and moderation (phases 0–5 of `IMPLEMENTATION_PLAN.md`).

```
backend/
└── supabase/
    ├── config.toml       Supabase CLI project config
    ├── migrations/       timestamped SQL, applied in order
    ├── seed.sql          reference data (universities, industries, skills, settings)
    ├── tests/            PGlite business-rule tests (npm run test:db)
    └── .temp/            CLI link state (gitignored, per machine)
backend/scripts/
├── env.mjs               loads .env.local
└── seed-demo.mjs         demo accounts + companies + jobs through the real RPCs (npm run db:seed)
```

The existing migrations are split by layer. Every module's tables are in `…000002`, its RPCs in `…000004`,
and its policies in `…000005`:

| Migration | Contents |
|---|---|
| `…000001_extensions_and_types` | extensions, enums |
| `…000002_core_tables` | all tables |
| `…000003_helpers_and_triggers` | helper functions, triggers |
| `…000004_business_rpcs` | workflow RPCs (`submit_job`, `apply_to_job`, `send_offer`, …) |
| `…000005_rls_policies` | row-level security policies, grants |
| `…000006_storage` | storage buckets and policies |
| `…000007_analytics_warehouse` | `analytics.*` star schema and KPI views |
| `…000008_scheduled_jobs` | `pg_cron` jobs |
| `20261101000009_ui_alignment` | job department / target students / perks, `companies.profile`, `is_discoverable`, `application_match_scores`, `search_candidates`, `duplicate_job`, `company_interviews` |
| `20261101000010_search_jobs_filters` | `search_jobs` v2: several work types / schedules, quick chips, partner universities, card fields |
| `20261101000011_applications_links` | notification links → `/pages/applications/?id=` |
| `20261127000012_notifications_email_automation` | `pg_net` hooks: notifications INSERT → `notify-email`, daily `ei-job-alerts` cron → `job-alerts` (inactive until the Vault secrets exist) |
| `20261205000015_profile_cv_summary_quota` | Server-only quota for AI suggestions in the CV builder |
| `20261205090900_recruiting_ai_writing_quota` | Shared server-only writing quota for CV summaries and job descriptions |

## E-mail automation (Phase 12)

Two Edge Functions in `supabase/functions/` send transactional e-mail through [Resend](https://resend.com) (decision D5):

| Function | Trigger | What it does |
|---|---|---|
| `notify-email` | `notifications` INSERT (trigger `notifications_email_hook`) | reloads the notification, checks `notification_preferences` (application updates / messages / job alerts / community), sends one e-mail |
| `job-alerts` | `pg_cron` `ei-job-alerts`, 08:00 Vietnam | for each due alert (daily, or weekly on Mondays) sends a digest of `job_alert_matches()` and moves `last_sent_at` |

Both only accept requests carrying `x-webhook-secret` (`verify_jwt = false` in `config.toml`). Setup, once per project:

```bash
# 1. secrets for the functions (SUPABASE_URL / SERVICE_ROLE_KEY are provided by the runtime)
npx supabase --workdir backend secrets set RESEND_API_KEY=re_xxx EMAIL_FROM="Internships.io <noreply@your-domain>" \
  SITE_URL=https://your-site EI_WEBHOOK_SECRET=<long random string>
# 2. deploy
npm run fn:deploy
# 3. apply the migration, then tell the database where the functions are (SQL editor):
#    select vault.create_secret('https://<project-ref>.supabase.co/functions/v1', 'ei_functions_url');
#    select vault.create_secret('<same EI_WEBHOOK_SECRET>', 'ei_webhook_secret');
```

Until step 3 the hooks are no-ops, and an e-mail failure never blocks the notification insert (it becomes a warning).
Check deliveries in Resend and calls in Dashboard → Edge Functions → Logs; scheduled runs in `cron.job_run_details`.

## Writing with Gemini

Both functions use Gemini 3.1 Flash-Lite with its minimum thinking level. `cv-summary` drafts a Vietnamese CV summary for an active student
using the position, field of study, school, skills and project titles. When the student provides a prompt,
the function returns suggestions for the requested blank fields. It uses the existing student quota RPC
for both modes. `job-description` drafts a Vietnamese
internship description for an active employer using the job title and their prompt. Users review the
result before applying it. The server allows one request per 30 seconds and 20 requests per UTC day
per user and feature. Requests that reach Gemini count toward the limit.

Run from the repo root with the intended Supabase project linked. Apply the migration before deploying
the functions, following the shared project workflow in [CONTRIBUTING.md](../CONTRIBUTING.md#6-backend-migrations).

```bash
npm run db:push
npx supabase --workdir backend secrets set --env-file backend/supabase/functions/.env.cv-summary
npx supabase --workdir backend functions deploy cv-summary job-description
```

The ignored `backend/supabase/functions/.env.cv-summary` file contains `GEMINI_API_KEY=…`. On a local
Supabase stack, apply the migrations and use
`npx supabase --workdir backend functions serve --env-file backend/supabase/functions/.env.cv-summary`.

All three Gemini functions call the model through `functions/_shared/gemini.ts` (`callGemini`).

## Reviewing CVs with Gemini (`cv-review`)

Design and decisions: [`AI_CV_REVIEW_PLAN.md`](../AI_CV_REVIEW_PLAN.md). Migration `…06040000_ai_cv_review`.

- **Modes.** `preview` (student, JWT): scores one of their CVs against an active job; `cachedOnly: true` never calls
  Gemini. `application` (DB trigger with `x-webhook-secret`, or the student right after applying): scores the CV frozen
  in the application, copying a matching preview when there is one. `rescore` (company member, JWT): a fresh review.
- **Input.** Builder CVs are normalized first (`cv-review/normalize.ts`): name, e-mail, phone, links, avatar and editor
  state are never sent. A CV with no structured content is read from its PDF (`cvs` bucket, ≤ 5 MB, `%PDF` signature):
  its text is extracted with `npm:unpdf@2.2.1`, e-mails / phones / links are redacted (`redactText`) and the text is sent
  and used to cross-check evidence like a builder CV; a scanned PDF (< 200 characters of text) is sent as the file and
  flagged `evidence_checked: false`. `.doc`/`.docx` return `unsupported_file`.
- **Score.** Gemini returns verdicts only (per job skill strong/partial/missing with a quoted evidence, requirements,
  four section scores, strengths, improvements, a recruiter summary). `cv-review/score.ts` cross-checks skills against a
  builder CV and computes "% phù hợp" = 45 % skill score + 55 % fit score (§5.6 of the plan). Bump `PROMPT_VERSION` in
  `prompt.ts` when the instruction or schema changes: cached reviews with another version are ignored.
- **Storage.** `public.cv_job_reviews` (one preview per CV × job, one review per application), written only through the
  service-role RPC `store_cv_review`. Students read their own rows; recruiters read application reviews through
  `application_reviews(p_job)`, which drops `improvements`; they never see previews.
- **Quotas** (`reserve_ai_writing_request`, per user and UTC day): `cv-review` student 10 s / 30, `cv-review-employer`
  5 s / 100; automatic application reviews: `reserve_company_review`, 300 per company per day. Cache hits and copied
  previews are free.
- **Freshness without a function call.** `jobs.content_updated_at` (migration `…06050000_ai_cv_review_freshness`) moves only
  when the reviewed job fields or its skills change; previews keep `cv_updated_at` / `job_content_at`. The job page reads
  the preview from the table and calls the function (`cachedOnly`) only when a timestamp differs; the function then
  compares fingerprints and stores the new timestamps when the content is unchanged.
- **One Gemini call per application.** `claim_cv_review` / `release_cv_review` (3-minute claim); a concurrent caller gets
  `202 { pending: true }`. Members of the hiring company may call mode `application` too: the candidates board asks for up
  to 5 missing reviews per visit, so applications get scored even without the Vault trigger.
- **Gemini errors.** 429 / 5xx are retried twice with backoff (`callGemini({ retries })`); a persisting 429 returns `busy`
  (not the user's `rate_limited`). The output budget grows with the job's skills (`maxOutputTokens`, 4 096–16 384).
- **Env.** `GEMINI_API_KEY`; optional `GEMINI_REVIEW_MODEL` (default `gemini-3.1-flash-lite`); `EI_WEBHOOK_SECRET` plus
  the Vault secrets of the e-mail section for the trigger path. Without them the frontend's post-apply call and the
  recruiter's "Đánh giá lại" still work.

```bash
npm run test:db && npm run test:functions        # PGlite (cv-review.test.mjs) + pure logic (cv-review/review.test.ts)
npx -y deno@2.9.6 check --node-modules-dir=none backend/supabase/functions/cv-review/index.ts
node backend/scripts/try-cv-review.mjs           # after deploying: real Gemini, ≈ 5 calls, prints the checks
npx supabase --workdir backend functions deploy cv-review --use-api
```

## Commands (run from the repo root)

```bash
npx supabase login                          # once per machine
npm run db:link -- --project-ref <ref>      # once per machine, writes supabase/.temp/
npm run db:new -- recruiting_offer_expiry   # creates migrations/<timestamp>_recruiting_offer_expiry.sql
npm run db:migrations                       # compare local and remote
npm run test:db                             # run every migration in PGlite + business-rule tests (no network)
npm run test:functions                      # unit tests of pure Edge Function logic (functions/**/*.test.ts)
npm run db:push                             # apply pending migrations
npm run db:types                            # regenerate frontend/src/core/database.types.ts
npm run db:seed                             # demo data (needs SUPABASE_SERVICE_ROLE_KEY in .env.local)
```

Any other CLI command works the same way: `npx supabase --workdir backend <command>`.

## Rules

- **Never edit a migration that has been pushed.** Fix it with a new migration.
- New migrations each cover one change and are named after the module they serve
  (`accounts_…`, `jobs_…`, `recruiting_…`, `messages_…`, `community_…`, `university_…`, `admin_…`),
  so each frontend module owner can find their schema changes.
- Two people adding migrations at the same time: whoever merges second renames their file to a
  timestamp later than the last migration on `main` before merging, so the order stays linear.
- Permissions and business rules live in the database (RLS + RPCs). The frontend only hides actions.
- Every migration gets tests in `tests/` in the same PR. New public tables get Supabase's default grants to
  `anon`/`authenticated`; revoke what isn't needed (the PGlite harness reproduces those defaults, so the tests catch it).
