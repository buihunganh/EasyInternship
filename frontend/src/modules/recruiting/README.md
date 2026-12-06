# recruiting

**Owner:** _(name)_ · **Pages:** `employer`, `post-job` (`?id=` to edit), `company-settings`, `candidates` (all employer-only, recruiter workspace) · **Diagrams:** DFD Processes 3 & 5, Sequence_Employer_Recruitment_ATS, Activity_Employer_Recruitment

| File | What it does |
|---|---|
| `index.ts` | `shortcuts`; `controls` → dashboard / posting / company settings / candidates |
| `api.ts` | company (create, update, logo/cover, documents, verification, members), jobs (list, stats, lifecycle RPCs, save, skills, questions), today's interviews, AI reviews (`applicationReviews` → RPC `application_reviews`, `rescoreApplication` → `cv-review` mode `rescore`) |
| `dashboard.ts` | employer dashboard (own markup, ids `employer-*`): stat strip, 30-day applications chart (`#employer-charts`, `applicationsByDay` in `api.ts`), "Ứng viên phù hợp" card, pill filters, job table rows (`[data-job-id]`) with pause / resume / close / duplicate / delete / submit, Excel export, today's interviews |
| `posting.ts` | post-job form → draft insert/update, `ensure_skill` skills, screening questions + answer keys, `submit_job`, rejection reason, live-edit warning, live preview, quality score |
| `companySettings.ts` + `company-settings.css` | create/edit company (location: province → ward selects + street, saved as `city` = province and `address` = "street, ward, province"), page content (`companies.profile`), GPKD upload + `submit_company_verification`, team members |
| `pipeline.ts` + `candidates.css` | candidate board — company and selected job status in the header, KPI tiles by kanban column, drawer actions, scorecards, offers, Excel export, search box and the Bảng / Kanban toggle |
| `candidateTable.ts` | table view of the board: "Đang xét" / per-stage / "Đã loại" tabs with counts, sortable columns (name, match, GPA, scorecard score, applied), row selection with bulk Chuyển vòng / Nhắn tin / Xuất Excel / Từ chối, 25 rows a page; a row opens the same drawer, `order()` feeds the drawer's Trước / Sau |
| `recruiting.css` | UI refresh styles: employer dashboard (`rc-*` classes, stat strip, job table) and post-job restyle; linked from employer and post-job |
| `shortcuts.ts` | dashboard design links about applicants → candidates board |

**Data:** `companies`, `company_members`, `company_documents` (+ storage `company-documents/<company_id>/`, `company-assets/<company_id>/`), `jobs`, `job_skills`, `screening_questions` / `screening_question_keys`, `applications` (counts), RPC `company_interviews`.

**AI description:** `posting.ts` asks for a prompt and sends it with the job title through `api.ts` to
`job-description`. The employer can edit the suggestion in the preview before applying it to the
unsaved description. See [Gemini deployment](../../../../backend/README.md#writing-with-gemini).

The job form supports moving between four steps and submitting from the last step. For vacancies with no applications the candidate board shows one empty state with a link to the listing.
**Xem chi tiết** opens the recruiting drawer with the AI review and scorecard. **Xem CV** opens the submitted PDF or shows the CV snapshot in the builder's A4 layout.

**Gói đăng tin:** `billing.ts` opens **Thanh toán** from the employer dashboard for company owners and managers.
The overview shows the current package, quota, pending checkout and recent transactions. **Chọn gói đăng tin**
compares plans and shows how many additional listings each allows at the current usage before checkout.
Checkouts and history details open in their own views.
At the active-listing limit, database publishing and resuming are blocked. The dashboard and post form
show how many listings to pause. Free-tier managers can choose a plan with room for another listing.
Managers on a paid plan see when they can buy again. Other members are directed to their manager.
It uses `posting-billing` through `api.ts` for package prices, checkout and recent orders.
Supabase activates packages after SePay confirms the transfer. While a paid package is active,
managers can select one public, open job using **Đưa lên nổi bật** in the dashboard and remove the
selection in **Gói đăng tin**. See [SePay setup](../../../../backend/README.md#sepay-posting-packages).

**Watch out**
- Employer audit rules (E2E `employer-flow`):
  - Dashboard tile "Hồ sơ chờ xử lý" counts applications still waiting for a decision (`applied`, `cv_viewed`); "+N hồ sơ mới hôm nay" stays below.
  - The drawer's filled button is the next step: "Xếp lịch phỏng vấn" before any interview (the offer becomes the small "Gửi offer"), the offer button from the interview on (send / withdraw, then "Đánh giá thực tập sinh"). Styled by role (`.cand-action--main`), not by id.
  - The offer form starts from the job's `stipend_max` (else `stipend_min`), shows the advertised range under the field and warns when the amount is outside it.
  - "Quy trình": default columns (`kind` set) can only be renamed; a column the company added can be removed while empty (trigger `pipeline_stages_before_delete`, migration `…150000`); "Thêm vòng mới" goes before "Offer" (`addPipelineStage` shifts the later columns).
  - Kanban column counts are the candidates still in play; finished cards stay visible and dimmed (the count's tooltip gives both numbers).
  - Post-job: a job that is not a draft / rejected has no "Lưu bản nháp" ("Lưu thay đổi" saves it); "Tiếp tục" checks the current step (the step tabs stay free).
  - Company notifications name the candidate and the job and link to `candidates?job=…&application=…` (migration `…140000`).
- Kanban column and status stay in step (migration `…070000_ats_stage_sync`): every column has a role (`pipeline_stages.kind`: new / screening / interview / offer / hired, from its name; custom columns have none). A status change moves the card forward to the column of that status — shortlisted → screening, interviewing → interview, offered → offer, hired → hired (always) — never backwards. "Chuyển vòng" calls `move_application_stage(p_application, p_stage, p_note)`: the note goes to the status history, and a card still `applied` / `cv_viewed` moved to a later column becomes `shortlisted`. When an application reaches an offer or ends (offered, hired, offer declined, rejected, withdrawn), interviews still "scheduled" are closed: past ones "completed", future ones "cancelled" (migration `…120000_ats_close_interviews`), so the student no longer sees RSVP buttons. `?schedule=<iso>` (from the student's "Lịch rảnh" chat card) opens that application's interview form with the time filled in, once; "Xếp lịch phỏng vấn" is disabled after an offer or the end of the application. Finished cards keep their column with a status chip (hired green; rejected / withdrawn / declined dimmed, `.cand-card--closed`).
- "% phù hợp" (`match_score`) is the AI review of the submitted CV when there is one (`match_source: 'ai'`, "AI" badge), else the skills-only `application_match_scores` (`'skills'`; the kanban card says "N% kỹ năng"). The drawer's "Đánh giá AI" section (`renderAiReview`) shows the summary; "Xem chi tiết" opens the full review in a modal (`openReviewModal`), without the student-only `improvements`; "Đánh giá lại" calls `cv-review` mode `rescore` (quota `cv-review-employer`). After each load the board asks for up to 5 applications still without a review (`backfillReviews` → `requestApplicationReview`, company daily cap), once per application per visit. See `AI_CV_REVIEW_PLAN.md`.
- The drawer shows the CV submitted with the application and the latest saved evaluation. A recruiter editing a scorecard sees their own saved evaluation.
- Updating the interview link keeps the appointment time and RSVP. The chat invitation and student notification reflect the updated link.
- Drawer: Trước / Sau (and J / K, Esc closes) walk the list the recruiter is looking at: the table's tab + sort, or the kanban columns in order. Opening a candidate clears its "Mới" badge locally (`mark_application_viewed` does it in the DB).
- Bulk actions loop the existing RPCs one application at a time: `update_application_status(rejected, reason)` (reason templates in `REJECT_TEMPLATES`), `move_application_stage`, `start_conversation` + a text message (`{ten}` → the candidate's name). "Gửi mail loạt" in the header used to only show a toast; it is relabelled "Nhắn tin loạt" at runtime and sends those messages to the filtered candidates. Partial failures are reported inside the dialog.
- Kanban columns show 10 cards, then "Xem thêm N ứng viên".
- Candidates view: `?view=table|board`, else the remembered choice (`internships:recruiting:candidates-view`), else table when the job has more than 15 applicants and kanban otherwise. `body[data-cand-view]` switches the CSS. The e2e tests drive the kanban (`.candidate-board`), which small test jobs still open in.
- Only verified companies can submit jobs (BR-08). Unverified employers can still save drafts.
- Editing title / description / benefits / stipend of a live job sends it back to moderation (BR-16, database trigger).
- Screening questions are replaced on save only while the job has no applications (answers would be lost otherwise).
- Post-job maps the design's controls to columns: work mode → `work_type` + `schedule`, department → `department` + `industry_id`, student years → `target_study_years` (5 = recently graduated). The "partner university" block is hidden until Phase 10.

**Talent search** (dashboard "Tìm kiếm hồ sơ sinh viên tài năng"): RPC `search_candidates` lists students who turned on "Cho phép nhà tuyển dụng tìm thấy hồ sơ" as soon as the dialog opens. Every keyword (split on spaces/commas) must appear in name, major, headline, bio, university, city or skills; the province is a select. **Post-job location:** province → ward selects + street input (`#job-city`, `#job-ward`, `#location`), prefilled from the company address; a non-remote job needs a province to be submitted.

**Người phụ trách:** recruiter accounts carry the company's name, so each team member has an optional contact name and title (`company_members.contact_name` / `position_title`, RPC `update_member_contact`: the member themself or a manager; migration `…07040000`). "Sửa" in the team list of company settings edits them. Students see the contact name in chats (sender names, dock header with the company below it) and on the company page's "Mọi người" tab; the admin audit log shows the e-mail next to the account name.

**Inviting HR:** in the team list a manager enters an e-mail. An existing employer account joins at once (its unused sign-up company is removed); an e-mail with no account gets an invitation (`company_invitations`, migration `…07050000`), shown as "Đã mời … · chờ đăng ký" with "Hủy lời mời". When that e-mail signs up, the trigger makes it an employer in the inviting company, named after it, with no company of its own. Scorecard notes show the author's "Người phụ trách".

**Screening form (post-job, step 4):** a Google Forms style builder (`#question-builder`, `.rc-qb*`): each card has the question, a type ("Trắc nghiệm" = `single_choice`, 2–10 options, Enter adds an option, the radio beside an option marks the correct answer and click again clears it; "Trả lời ngắn" = `short_text`, at most 50 words), "Loại nếu chọn sai" (only with a correct answer), duplicate, delete and a "Bắt buộc" switch. Up to 10 questions; blank cards are dropped on save; an incomplete card blocks saving with its number. Old "Có / Không" questions open as multiple choice. The database requires 2+ options and refuses short answers over 50 words (migration `…07060000`).

**Candidates board rules (ATS_AUDIT.md):** "Đang xét" = not hired and not closed; KPIs count open applications by column `kind`; filters for school and skill are built from the job's applicants (`fillFilterOptions`) and shown as removable chips; closed applications are off the kanban ("Đã loại" tab in the table); the header shows "Đã tuyển x/y" (`jobs.openings`) and, once full, a banner closes the job and answers the remaining applicants; the offer form warns past the headcount; a rejected application can be restored ("Khôi phục hồ sơ"); finished applications cannot change column and "Đã tuyển" is reached only by accepting an offer (migrations `…07070000`, `…07080000`). Without `?job=` the board opens the busiest live job (`busiestJob`).
