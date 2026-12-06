# accounts

**Owner:** _(name)_ · **Pages:** `login`, `register`, `reset-password` · **Diagrams:** DFD Process 1, Sequence_User_Authentication

| File | What it does |
|---|---|
| `index.ts` | `forms` → auth forms / reset password, `controls` → `setupAuthPage` |
| `api.ts` | `signUp` (role in metadata), `signIn`, `signInWithGoogle`, `sendPasswordReset`, `listUniversities`, `employerHasCompany` |
| `authForms.ts` | register (role buttons → `student` / `employer` / `university_officer`, universities from the DB, optional MSSV), login with status checks, `?next=` redirect, forgot password, social sign-in placeholders, reset-password page |
| `accounts.css` | styles for minimal auth header, paper canvas, centered auth cards, role switcher, fields |

**Data:** Supabase Auth. The `on_auth_user_created` trigger creates `profiles` (+ `student_profiles` / `university_officers`). Officers start `pending_verification` until an admin activates them.

**Watch out**
- `authForms.ts` owns the registration role switcher. Left/Right arrows move focus, and Enter/Space selects the focused role. Selection updates the email guidance, the submit label and the role sent to sign-up.
- Organisation accounts carry the organisation's name, not a person's: for **Doanh nghiệp** the name field is "Tên doanh nghiệp" (sent as `company_name`; the sign-up trigger names the profile after it and creates the unverified company with the account as owner, migration `…07030000`); for **Trường ĐH** there is no name field, "Tên trường" (a listed university, no "Trường khác") moves to the top and the profile takes the university's name. Renaming the company renames member accounts that still carry the old name; adding a member to a team removes their unused sign-up company. An e-mail a company invited (`company_invitations`) signs up straight into that company as an HR account, whatever role or company name the form sent; the employer e-mail hint says so.
- Login offers e-mail + password for all roles and Google for students. The role comes from `profiles.role` and decides where the user lands. Registration leads with the role selector and asks “Bạn muốn tạo tài khoản cho ai?”.
- After login (by role, via `roleHome()`): employers without a company go to `/pages/company-settings/`; `next` is used only if it passes `safeReturnPath()` and the role may open it.
- Pending or suspended accounts are signed out again with a clear message (BR-02, BR-03).
- Enable `private.student_google_access_token` as the Supabase Custom Access Token Hook before deploying the Google button. It checks the account role for initial OAuth and refreshed OAuth sessions. Google is the only enabled external OAuth provider. Keep the Google callback at Supabase and allow `/pages/login/` as a redirect on the website. The Google provider credentials are configured in Supabase Auth.
- Supabase Auth settings (password length, redirect URLs) live in `backend/supabase/config.toml` → `npx supabase --workdir backend config push`.
- Signed-in users change their own password from the account menu using `core/ui/changePassword.ts` and `core/session.ts`. Enable **Require current password** in hosted Supabase Auth (`security_update_password_require_current_password`) before deploying this UI. Local Supabase uses `auth.email.require_current_password`. The reset page uses the recovery session from the emailed link.
- Login has no "remember me" control (the checkbox was removed); the password visibility buttons are handled in `setupAuthPage`, which keeps the icon and `aria-label` in sync ("Hiện mật khẩu" / "Ẩn mật khẩu").
