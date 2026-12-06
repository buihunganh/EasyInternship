# jobs

**Owner:** _(name)_ · **Pages:** `jobs` (home, `/`), `job-detail` (`?id=`), `company` (`?id=`) · **Diagrams:** DFD Process 3, Activity_Candidate_Apply

| File | What it does |
|---|---|
| `index.ts` | `setup` → job search on `jobs`; `controls` → job detail / company page (awaited) |
| `api.ts` | `searchJobs` (RPC `search_jobs`), `getJob`, `recordView`, `getCompany`, ratings/reviews, follow, `myCvs`, `applyToJob`, `reviewCv` / `reviewApplication` (Edge Function `cv-review`) |
| `jobSearch.ts` | home list: filters, quick pills, sort, pagination (`total_count`), save; rows cloned from the first `article.jobs-row`; skeleton rows while loading; mobile "Bộ lọc" toggle; URL keeps `?q=&city=&ward=&industry=`; the location field is two selects (34 provinces → wards, `core/locations.ts`) and `search_jobs` gets `p_city` + `p_ward`. Match score shows from 30 (`--mid` grey 30–69, green ≥70). Exports `setIconText`, `deadlineClock` ("Còn N ngày", `.is-soon` at ≤3 days) and `skeletonRows` |
| `homeSidebar.ts` | home side widgets on real data: the student's profile card (shared `renderProfileCard` from `core/layout/profileCard.ts`, the same card as the community page; removed for other roles), featured companies (most open jobs, follow), upcoming published events (each opens a side panel, `core/ui/sidePanel.ts`: date, organizer, time, place, capacity, description; guests/students register or see and cancel their ticket; the card is hidden when there are none), `renderRailFooter` on the right rail |
| `jobDetail.ts` | job page: header (single dot separators, address/city de-duplicated; students get the "N% phù hợp với CV của bạn" chip from the AI review), description, requirements + skills, perks, deadline, company widget, location card with an "Mở trong Google Maps" link, similar jobs, save, guest report, view count |
| `companyPage.ts` | company page, LinkedIn pattern: top card (cover, logo, tagline, "ngành · trụ sở · người theo dõi · quy mô", follow / Xem việc làm / share / report) and hash tabs `#home` (overview excerpt + numbers, 3 latest jobs, 2 latest posts, intern reviews), `#about` (description, facts, mission/vision, programme from `companies.profile`, Google Maps embed), `#posts` (RPC `company_posts`, type chips, paged), `#jobs` (`#jobs-section`, every open job, paged), `#people` (RPC `company_people` + `profile.mentors`); right rail: office/contact, similar companies |
| `jobs.css` | page styles for all three pages (prefix `jobs-`), linked after `design-system.css`; built on the shared `ui-*` classes |
| `applyDialog.ts` | apply: CV picker (with the current stored AI score of the selected CV, table read only), cover letter, screening questions → `apply_to_job`, then `reviewApplication`; tells the student the recruiter will see the AI score |
| `cvReviewCard.ts` | "Mức độ phù hợp của CV" card on top of the job page rail (students, active jobs): CV picker; on load the stored preview is read from `cv_job_reviews` (`cachedReview` + `previewIsCurrent`, no function call), the function is asked (`cachedOnly`) only when the CV or job changed since, "Đánh giá CV với tin này" / "Đánh giá lại" (stale), errors; the card keeps only the summary, "Xem nhận xét chi tiết" opens the full review in a modal (`openReviewModal`); the view is `core/cvReview.ts` (see `AI_CV_REVIEW_PLAN.md`) |

**Data:** `jobs`, `companies`, `job_skills`, `screening_questions` (RLS: guests see only active, unexpired jobs), `cv_job_reviews` (via `cv-review`), `saved_jobs` and `company_follows` (student), `reports` (guests allowed), `company_ratings` / `post_feed` views, RPCs `company_posts` / `company_people` (migration `…07010000`).

**Layout ("Giấy & Mực")**: home = `.jobs-home` grid (search card on top of the middle column; left rail filters, right rail discovery; one column <768px with filters behind the "Bộ lọc" pill). Job detail and company = `<main>` wrapping `.ui-shell--main-right`; core's workflow trail is prepended into `<main>` above the shell.

**Watch out**
- Home pagination exposes the buttons "Trang trước" and "Trang sau" to assistive technology.
- Test contracts: `#job-results article h3` (title text), `main h2 span` (count), `form input` / `form button[type=submit]` (first form = search), `section button` (quick pills; text matched by regex in `jobSearch.ts`), `aside label … input` (filters), `button[title="Lưu công việc"]`; job detail `main h1`, `main button` "Ứng Tuyển Ngay", `main aside a` "Xem hồ sơ công ty" (the about-company card is an `<aside>` in the main column); company `main h1`, `#jobs-section h3`.
- `search_jobs` returns `is_featured` for a public job selected under an active paid package. Default relevance and skill-match views prioritize featured results within the same filters. The explicit sorts still order by date, stipend or views.
- `job-detail` / `company` also render in the recruiter workspace (`?workspace=employer`); `core/layout/workflow.ts` swaps the apply button there.
- The apply action is registered with `registerApply()` so core's generic "Ứng tuyển ngay" handling opens this dialog.
- Home extras: the empty search state keeps the design sentence and adds "Xóa từ khóa và bộ lọc" (the same reset as "Thiết lập lại") plus "Thử tìm:" chips (Frontend / Marketing / Data). Quick filters: "Tuyển gấp" (deadline within 7 days), "Phụ cấp > 8 triệu", "Remote / Hybrid", "Thực tập tốt nghiệp"; the hardcoded "ĐHQG & Bách Khoa" filter, the "Cẩm nang & Công cụ thi tuyển" card and the featured companies' "Tất cả" link were removed (HARDCODE_AUDIT_PLAN.md).
- The home list shows "N% kỹ năng" (`search_jobs`, profile skills only); "% phù hợp" is reserved for the AI review on the job page.
- `myCvs()` filters by `student_id`: the `cvs` RLS policy also returns other students' **public** CVs, so never rely on RLS alone for "my …" lists.

- Apply dialog: a short-answer screening question shows a live "x/50 từ" counter and cannot be submitted over 50 words (the database checks it too).
