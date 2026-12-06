# profile-cv

**Owner:** _(name)_ · **Pages:** `profile`, `cv-builder` (student-only), `cv` (public, `?slug=`) · **Diagrams:** DFD Process 2

| File | What it does |
|---|---|
| `index.ts` | `controls` → profile page / CV builder / public CV (awaited) |
| `api.ts` | profile + student profile + skills, avatar upload, verification request, recent applications, CVs (list, save, default, public, PDF upload, delete), public CV by slug |
| `profilePage.ts` | profile: header, contact links, about, education, projects & activities (from the default CV), skills (add/remove), completeness meter, default CV attachment, recent applications, edit dialog, verification request |
| `cvBuilder.ts` | the design's editor + live A4 preview saved as typed `CvContent` (`core/models.ts`) in `cvs.content`; toolbar for several CVs (`?id=`, `?id=new`), default, public link, PDF upload, delete; local draft per CV; `?return=` goes back to the job after creating a CV |
| `publicCv.ts` | `/pages/cv/?slug=`: renders and prints the public CV using the same `core/cvSheet.ts` A4 renderer as the editor and application viewer |
| `profile-cv.css` | UI refresh: profile "Thẻ sinh viên" top card (`prof-*`), CV builder restyle (Tailwind markup; selectors hook structure, so don't add/remove builder buttons), public CV sheet/bar |

**Data:** `profiles`, `student_profiles` (incl. `is_discoverable`), `student_skills` (+ `ensure_skill`), `cvs`; storage `avatars/<uid>/`, `cvs/<uid>/`. Applying freezes `cvs.content` into `applications.cv_snapshot`, which recruiters read in Phase 7, so keep `CvContent` backward compatible.

**"Thêm …" forms:** school (name with university suggestions, major, years, GPA + scale 4/10, courses), project (title, role, stack, link, months, contribution), skills (chips: Enter / comma / suggestion from `skills`, duplicates skipped) and activity (type Hoạt động / Giải thưởng / Chứng chỉ, name, organisation, time, description). The form fields stay in `editor.extras[].data`; `collect()` turns each item into the same `education` / `projects` / `activities` rows as the main fields (project role and period become the first line of `description`), so the preview, public CV, recruiters and the AI review (`cv-review/normalize.ts`) read them without a schema change. Items saved before these forms (title + detail only) still open and save.

**AI writing:** `cvBuilder.ts` calls the `cv-summary` Edge Function through `api.ts`. An empty prompt
requests a summary. A prompt requests suggestions for blank CV fields and the student selects which
ones to apply. The builder updates the draft and preview through the regular editor flow. See
[Gemini deployment](../../../../backend/README.md#writing-with-gemini).

**Storage (browser):** `internships:cv-draft:<cvId>` (or `:new`) holds unsaved CV edits.

**Watch out**
- A CV saved by the builder keeps its raw editor state in `content.editor`. CVs without it (seeded or new) are filled from the structured fields and the profile, and the design's sample tags / certificates are dropped.
- Removed sample items are remembered by button index (`tag-<n>`, `certificate-<n>`): don't insert buttons into the builder's `<main>` before `setupCvBuilder` runs.
- Changing university or MSSV resets verification (database trigger).
- The profile's empty sections (`prof-empty--work`, `prof-empty--folder`) are built in `profilePage.ts` with their own icon (set in `profile-cv.css`), not `stateBlock`.
- The "Chỉnh sửa CV › Hồ sơ › Tin nhắn" trail on `profile` and `cv-builder` comes from `core/layout/workflow.ts`; this module hides it with CSS (`display:none`) instead of editing core.
- The profile edit dialog's "Tỉnh / thành phố" is a province select (`core/locations.ts`), so talent search can filter students by province.
