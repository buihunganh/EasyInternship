# university

**Owner:** _(name)_ · **Pages:** `university`, `university-portal`, `verify` · **Diagrams:** UseCase_University, DFD 8.3 / 8.4

| File | What it does |
|---|---|
| `index.ts` | `controls` → one setup per page |
| `api.ts` | universities, active partners (+ open job counts), events, registrations (`register_for_event`), booths, partner inquiries; officer portal queries and RPCs (`verify_student`, `review_exclusive_job`, `certify_internship_report`, `check_in_event`, `review_event_booth`, `get_university_placement`), events / partnerships CRUD; `verify_internship_certificate` |
| `university.ts` | public page `?id=` (defaults: officer's / student's university, else HCMUT): identity (logo from `company-assets/universities/<code>.png`, founding year), introduction (`universities.description`, blank lines = paragraphs, `#university-about`), contact card (`address`, website, `contact_email`, `contact_phone`, e-mail domain, `#university-contact`), faculties (`universities.faculties`, `#university-faculties-card`, hidden when empty), campuses (`universities.campuses`, else the address, with a Google Maps embed of the first one, `#university-campus-card`); the design's campus cover photo is shown for HCMUT only, live stats, events (student register + ticket, employer booth request, organizer link), partners grid, contact modal → `partner_inquiries` |
| `portal.ts` | officer portal, hash tabs: `#overview` (KPI tiles, funnel, to-do, warehouse table), `#students` (verify / reject / revoke, applications), `#jobs` (exclusive job approval), `#reports` (certify / request changes), `#events` (CRUD, publish / cancel, registrations + check-in by ticket, booth review), `#partners` (MoU CRUD), `#inquiries` (status), `#profile` ("Hồ sơ trường": introduction, address, province, website, founding year, career-office e-mail/phone, faculties one per line, campuses "Tên | Địa chỉ" per line → `update_university_profile`) |
| `verify.ts` | `/pages/verify/?code=`: certificate lookup, QR code (`qrcode` package) pointing back to the page, print |
| `university.css` | public page styles |
| `portal.css` | portal (`up-`) and certificate (`verify-`) styles |

**Roles:** officers land on `/pages/university-portal/` (`roleHome`), which is limited to `university_officer` in `core/auth.ts`. Every officer write is scoped by RLS / RPC checks to `private.officer_university_id()`.

**Other modules' side of Phase 10:** students submit the internship report from My Applications (`applications` module, hired roles); employers request booths on this page and post exclusive jobs from post-job (`recruiting` module, partner universities from `university_partnerships`).

**Watch out**
- The profile shows the latest three open partner vacancies and upcoming events before the introduction. The vacancy count includes all matches. Faculties, campuses and career-office contacts come from each university's row (migration `…07020000`); officers edit them in the portal's "Hồ sơ trường" tab (`#profile`, RPC `update_university_profile`).
- Demo data for the 16 universities (profiles, logos, officers `officer.<code>@demo.internship.site`, students, MoUs, events, reports) lives in the dev database only; there is no seed script for it. Logo sources: see "Logo sources" below.
- `placementStudentCount` embeds `student_profiles!student_profiles_user_id_fkey`: `student_profiles` has two foreign keys to `profiles` (`user_id`, `verified_by`), so an unnamed embed is ambiguous (PostgREST 300) and broke the portal overview.
- The partnership inquiry form is for companies and guests: students and officers don't get "Liên hệ P. CTSV & Hướng nghiệp" / "Gửi đề xuất" (the contact card keeps address and website).
- The contact modal markup (`#contact-modal`, `#btn-contact-career`, `#close-modal`, `#cancel-modal`) is kept from the design; `university.ts` now drives it (the design script was removed). Core's generic button handling still skips those ids.
- Placement KPIs come from the analytics warehouse (refreshed nightly); the portal shows live counts next to them.
- Excel exports cover placement KPIs (academic-year and live sheets), students, internship reports, and event registrations.
- Partner inquiries cannot be deleted by clients (no delete grant); officers close them instead.

## Logo sources

University logos are stored in Supabase Storage (`company-assets/universities/<code>.png`, `universities.logo_path`), rendered on a white 512×512 canvas, for an educational demo. The logos and names belong to the universities.

| Storage file | University | Source | Licence (as listed by the source) |
|---|---|---|---|
| hust.png | Đại học Bách khoa Hà Nội | commons.wikimedia.org/wiki/File:Logo_of_HUST_(English).svg | Public domain |
| hcmut.png | Trường ĐH Bách khoa – ĐHQG TP.HCM | commons.wikimedia.org/wiki/File:HCMCUT.svg | Public domain |
| ueh.png | Đại học Kinh tế TP.HCM | commons.wikimedia.org/wiki/File:Logo_UEH_xanh.png | Public domain |
| ptit.png | Học viện Công nghệ Bưu chính Viễn thông | commons.wikimedia.org/wiki/File:Logo_PTIT_University.png | Public domain |
| dut.png | Trường ĐH Bách khoa – ĐH Đà Nẵng | commons.wikimedia.org/wiki/File:Logo_dhbkdn.jpg | CC BY-SA 4.0 |
| fptu.png | Trường Đại học FPT | commons.wikimedia.org/wiki/File:Logo_fpt_university.jpg | Public domain |
| hcmus.png | Trường ĐH Khoa học Tự nhiên – ĐHQG TP.HCM | commons.wikimedia.org/wiki/File:Logo-dai-hoc-khoa-hoc-tu-nhien.png | CC BY-SA 4.0 |
| utc.png | Trường Đại học Giao thông Vận tải | commons.wikimedia.org/wiki/File:LogoUTC.jpg | CC BY-SA 4.0 |
| uth.png | Trường ĐH Giao thông vận tải TP.HCM | commons.wikimedia.org/wiki/File:Logo_UTH.png | CC0 |
| hcmute.png | Trường ĐH Công nghệ Kỹ thuật TP.HCM | commons.wikimedia.org/wiki/File:Logo_Trường_Đại_Học_Công_nghệ_Kỹ_Thuật_TP_Hồ_Chí_Minh.png | CC BY-SA 4.0 |
| uit.png | Trường ĐH Công nghệ Thông tin – ĐHQG TP.HCM | uit.edu.vn (site header logo) | Trademark of UIT, used for education only |
| ftu.png | Trường Đại học Ngoại thương | ftu.edu.vn (site header logo) | Trademark of FTU, used for education only |
| neu.png | Đại học Kinh tế Quốc dân | neu.edu.vn (site logo, 70-year edition) | Trademark of NEU, used for education only |
| uet.png | Trường ĐH Công nghệ – ĐHQG Hà Nội | uet.vnu.edu.vn (site header logo) | Trademark of UET, used for education only |
| ctu.png | Trường Đại học Cần Thơ | ctu.edu.vn (site header logo) | Trademark of CTU, used for education only |
| tdtu.png | Trường Đại học Tôn Đức Thắng | tdtu.edu.vn (site logo) | Trademark of TDTU, used for education only |
