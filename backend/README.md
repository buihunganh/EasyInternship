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

## Commands (run from the repo root)

```bash
npx supabase login                          # once per machine
npm run db:link -- --project-ref <ref>      # once per machine, writes supabase/.temp/
npm run db:new -- recruiting_offer_expiry   # creates migrations/<timestamp>_recruiting_offer_expiry.sql
npm run db:migrations                       # compare local and remote
npm run test:db                             # run every migration in PGlite + business-rule tests (no network)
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
