import { safeReturnPath, flash } from '../../core/auth';
import { label, routes } from '../../core/navigation';
import { dialog, toast } from '../../core/ui/feedback';
import { bind, field, value } from '../../core/ui/actions';
import { currentRole, isActive, refreshProfile, roleHome, signOut, updatePassword, type Role } from '../../core/session';
import { showError, toAppError } from '../../core/errors';
import { el } from '../../core/render';
import { employerHasCompany, listUniversities, sendPasswordReset, signIn, signInWithGoogle, signUp } from './api';

/** Register page role buttons → database role. */
const registerRoles: Record<string, Exclude<Role, 'admin'>> = { student: 'student', employer: 'employer', university: 'university_officer' };

const nextParam = () => safeReturnPath(new URLSearchParams(location.search).get('next'));

function setupRoleSwitcher(applyRole: (role: string) => void) {
  const selector = document.getElementById('role-selector');
  if (!selector) return;
  const buttons = Array.from(selector.querySelectorAll<HTMLButtonElement>('.role-btn'));
  if (!buttons.length) return;

  selector.setAttribute('role', 'tablist');
  const caption = selector.previousElementSibling?.textContent?.trim();
  if (caption) selector.setAttribute('aria-label', caption);
  const setTabStop = (target: HTMLButtonElement) => {
    for (const button of buttons) button.tabIndex = button === target ? 0 : -1;
  };
  const select = (target: HTMLButtonElement) => {
    for (const button of buttons) {
      const selected = button === target;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-selected', String(selected));
    }
    setTabStop(target);
    applyRole(target.dataset.role ?? '');
  };

  buttons.forEach((button, index) => {
    button.setAttribute('role', 'tab');
    button.addEventListener('keydown', event => {
      const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (!direction) return;
      event.preventDefault();
      const target = buttons[(index + direction + buttons.length) % buttons.length];
      setTabStop(target);
      target.focus();
    });
  });
  // Intercept pointer and native Enter/Space clicks before the exported design handlers.
  selector.addEventListener('click', event => {
    const target = (event.target as Element).closest<HTMLButtonElement>('.role-btn');
    if (!target || !buttons.includes(target)) return;
    event.stopPropagation();
    select(target);
  }, true);
  selector.addEventListener('focusout', event => {
    if (event.relatedTarget instanceof Node && selector.contains(event.relatedTarget)) return;
    const selected = buttons.find(button => button.classList.contains('is-selected'));
    if (selected) setTabStop(selected);
  });
  select(buttons.find(button => button.classList.contains('is-selected')) ?? buttons[0]);
}

/** Where to go after signing in: the allow-listed `next` page if the role may open it, else the role's home. */
async function destinationAfterLogin() {
  const role = currentRole();
  const next = nextParam();
  if (role === 'employer' && !(await employerHasCompany())) return routes['company-settings'];
  if (next) {
    const path = new URL(next, location.origin).pathname;
    const studentOnly = ['/pages/profile/', '/pages/cv-builder/', '/pages/applications/'].includes(path);
    const employerOnly = ['/pages/employer/', '/pages/candidates/', '/pages/post-job/', '/pages/company-settings/'].includes(path);
    if ((!studentOnly || role === 'student') && (!employerOnly || role === 'employer')) return next;
  }
  return roleHome(role);
}

function formError(form: HTMLFormElement) {
  let box = form.querySelector<HTMLElement>('.app-form-error');
  if (!box) { box = el('p', { className: 'app-form-error', role: 'alert', hidden: true }); form.prepend(box); }
  return box;
}

function busy(button: HTMLButtonElement | null, on: boolean, text?: string) {
  if (!button) return;
  button.disabled = on;
  button.setAttribute('aria-busy', String(on));
  const span = button.querySelector('span:first-child') ?? button;
  if (on) { button.dataset.label = span.textContent || ''; span.textContent = text || 'Đang xử lý...'; }
  else if (button.dataset.label) span.textContent = button.dataset.label;
}

/** After sign-in: check the account status (BR-03, BR-02), then redirect. */
async function finishSignIn(form: HTMLFormElement) {
  const profile = await refreshProfile();
  if (!profile) throw toAppError({ message: 'Không tải được hồ sơ tài khoản.' });
  if (!isActive()) {
    await signOut();
    const box = formError(form);
    box.textContent = profile.status === 'pending_verification'
      ? 'Tài khoản cán bộ nhà trường đang chờ quản trị viên kích hoạt. Bạn sẽ nhận được thông báo khi tài khoản sẵn sàng.'
      : `Tài khoản đã bị khóa${profile.status === 'suspended' ? '' : ' hoặc ngừng hoạt động'}. Vui lòng liên hệ quản trị viên.`;
    box.hidden = false;
    return;
  }
  location.assign(await destinationAfterLogin());
}

/** Supabase returns OAuth errors in the fragment or query, depending on the auth flow. */
function googleCallbackError() {
  const url = new URL(location.href);
  if (url.searchParams.get('oauth') !== 'google') return null;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const errors = ['error', 'error_code', 'error_description'].map(key => {
    const value = fragment.get(key) ?? url.searchParams.get(key);
    url.searchParams.delete(key);
    return value;
  });
  url.searchParams.delete('oauth');
  history.replaceState(history.state, '', url.pathname + url.search);
  if (errors.some(error => error?.includes('google_student_only'))) {
    return 'Đăng nhập bằng Google chỉ dành cho tài khoản sinh viên đang hoạt động.';
  }
  return errors.some(Boolean) ? 'Đăng nhập Google chưa thành công. Vui lòng thử lại hoặc dùng email và mật khẩu.' : null;
}

async function setupLogin(form: HTMLFormElement) {
  const googleError = googleCallbackError();
  if (isActive()) { location.replace(await destinationAfterLogin()); return; }
  if (googleError) {
    const box = formError(form);
    box.textContent = googleError;
    box.hidden = false;
  }
  const google = document.getElementById('login-google') as HTMLButtonElement | null;
  google?.addEventListener('click', async () => {
    const box = formError(form);
    box.hidden = true;
    google.disabled = true;
    google.setAttribute('aria-busy', 'true');
    try { await signInWithGoogle(nextParam()); }
    catch (error) {
      showError(error, box);
      google.disabled = false;
      google.removeAttribute('aria-busy');
    }
  });
  // No role picker: the role comes from the account's profile, and destinationAfterLogin() routes by it.
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const box = formError(form); box.hidden = true;
    busy(submit, true, 'Đang đăng nhập...');
    try {
      await signIn(value(form, 'email'), (form.elements.namedItem('password') as HTMLInputElement).value);
      await finishSignIn(form);
    } catch (error) { showError(error, box); }
    finally { busy(submit, false); }
  });
}

async function setupRegister(form: HTMLFormElement) {
  if (isActive()) { location.replace(await destinationAfterLogin()); return; }
  let selectedRole: Exclude<Role, 'admin'> = 'student';
  const school = document.querySelector<HTMLSelectElement>('#university');
  const schoolBlock = school?.closest<HTMLElement>('div:has(> label[for="university"])') ?? school?.parentElement?.parentElement ?? null;

  // Optional MSSV for students, styled like the phone field
  const phone = document.querySelector<HTMLInputElement>('#phone');
  let studentCode: HTMLInputElement | null = null;
  if (schoolBlock && phone) {
    const phoneBlock = phone.closest<HTMLElement>('div:has(> label)');
    if (phoneBlock) {
      const codeBlock = phoneBlock.cloneNode(true) as HTMLElement;
      const codeLabel = codeBlock.querySelector('label');
      studentCode = codeBlock.querySelector('input');
      if (codeLabel && studentCode) {
        codeLabel.htmlFor = 'student-code'; codeLabel.textContent = 'Mã số sinh viên (MSSV) — không bắt buộc';
        studentCode.id = 'student-code'; studentCode.type = 'text'; studentCode.required = false;
        studentCode.placeholder = 'VD: 2112345'; studentCode.value = ''; studentCode.removeAttribute('name');
        codeBlock.querySelector('.material-symbols-outlined')?.replaceChildren('badge');
        schoolBlock.after(codeBlock);
      }
    }
  }

  // Name field: a person's name for students, the company's name for employers. University accounts have no
  // name field: the chosen university is the account's name ("Tên trường").
  const fullname = form.querySelector<HTMLInputElement>('#fullname');
  const nameLabelText = form.querySelector('label[for="fullname"]')?.firstChild;
  const nameIcon = fullname?.parentElement?.querySelector('.material-symbols-outlined');
  const nameBlock = fullname?.closest<HTMLElement>('div:has(> label)');
  const studentPlaceholderName = fullname?.placeholder ?? '';
  const schoolLabelText = form.querySelector('label[for="university"]')?.firstChild;
  const schoolLabel = schoolLabelText?.textContent ?? '';
  // University accounts: "Tên trường" moves to the top, where the name field is for the other roles
  const schoolHome = document.createComment('university field');
  schoolBlock?.before(schoolHome);
  const nameRow = nameBlock?.parentElement;
  const nameCopy = {
    student: { label: 'Họ và tên ', placeholder: studentPlaceholderName, icon: 'person' },
    employer: { label: 'Tên doanh nghiệp ', placeholder: 'VD: Công ty TNHH Công nghệ ABC', icon: 'domain' },
  };

  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]');
  const submitLabel = submit?.querySelector('span:first-child');
  const email = form.querySelector<HTMLInputElement>('#email');
  const emailLabel = form.querySelector('label[for="email"]');
  const emailLabelText = emailLabel?.firstChild;
  const emailBadge = emailLabel?.parentElement?.querySelector<HTMLElement>('label + span');
  const emailHint = emailLabel?.closest('.accounts-field')?.querySelector('.accounts-field__hint');
  const studentLabel = emailLabelText?.textContent ?? '';
  const studentPlaceholder = email?.placeholder ?? '';
  const studentHint = Array.from(emailHint?.childNodes ?? []);
  const roleCopy = {
    student: {
      label: studentLabel,
      placeholder: studentPlaceholder,
      submit: 'Tạo tài khoản sinh viên',
    },
    employer: {
      label: 'Email công việc ',
      placeholder: 'hr@company.vn',
      hint: 'Dùng email do doanh nghiệp cấp. Được công ty mời làm HR? Đăng ký bằng đúng email được mời để vào thẳng nhóm tuyển dụng.',
      submit: 'Tạo tài khoản Doanh nghiệp',
    },
    university_officer: {
      label: 'Email cơ quan ',
      placeholder: 'vanphong@university.edu.vn',
      hint: 'Dùng email do trường hoặc viện cấp.',
      submit: 'Tạo tài khoản Đại học / Viện',
    },
  };

  setupRoleSwitcher(next => {
    const role = registerRoles[next] ?? 'student';
    selectedRole = role;
    const copy = roleCopy[role];
    if (emailLabelText) emailLabelText.textContent = copy.label;
    if (email) email.placeholder = copy.placeholder;
    if (emailBadge) emailBadge.hidden = role !== 'student';
    if ('hint' in copy) emailHint?.replaceChildren(copy.hint);
    else emailHint?.replaceChildren(...studentHint);
    if (submit?.disabled) submit.dataset.label = copy.submit;
    else if (submitLabel) submitLabel.textContent = copy.submit;

    const officer = role === 'university_officer';
    if (nameBlock) nameBlock.hidden = officer;
    if (fullname) {
      fullname.required = !officer;
      if (!officer) {
        const name = nameCopy[role];
        if (nameLabelText) nameLabelText.textContent = name.label;
        fullname.placeholder = name.placeholder;
        fullname.maxLength = role === 'employer' ? 200 : 120;
        nameIcon?.replaceChildren(name.icon);
      }
    }
    if (schoolLabelText) schoolLabelText.textContent = officer ? 'Tên trường ' : schoolLabel;
    if (schoolBlock && nameRow) { if (officer) nameRow.before(schoolBlock); else schoolHome.after(schoolBlock); }
    // A university account must belong to a listed university (it is named after it and runs its portal)
    const other = school?.querySelector<HTMLOptionElement>('option[value="other"]');
    if (other) { other.hidden = officer; other.disabled = officer; if (officer && school!.value === 'other') school!.value = ''; }

    const needsSchool = role !== 'employer';
    if (school) { school.required = needsSchool; if (schoolBlock) schoolBlock.hidden = !needsSchool; }
    const codeBlock = studentCode?.closest<HTMLElement>('div:has(> label)');
    if (codeBlock) codeBlock.hidden = role !== 'student';
  });

  // Load universities after wiring the role selector so it works while the request is pending.
  if (school) {
    try {
      const universities = await listUniversities();
      const placeholder = school.querySelector('option[value=""]');
      school.replaceChildren(...[placeholder, ...universities.map(u => new Option(`${u.name}${u.short_name ? ` (${u.short_name})` : ''}`, u.id)),
        new Option('Trường khác (chưa có trong danh sách)', 'other')].filter(Boolean) as HTMLOptionElement[]);
      school.value = '';
      const other = school.querySelector<HTMLOptionElement>('option[value="other"]');
      if (other && (selectedRole as Role) === 'university_officer') { other.hidden = true; other.disabled = true; }
    } catch (error) { showError(error); }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const box = formError(form); box.hidden = true;
    const pw = form.querySelector<HTMLInputElement>('#password')!;
    const confirm = form.querySelector<HTMLInputElement>('#confirm-password');
    if (pw.value.length < 8) { pw.setCustomValidity('Mật khẩu cần ít nhất 8 ký tự.'); pw.reportValidity(); pw.addEventListener('input', () => pw.setCustomValidity(''), { once: true }); return; }
    if (confirm && confirm.value !== pw.value) { confirm.setCustomValidity('Mật khẩu xác nhận chưa khớp.'); confirm.reportValidity(); confirm.addEventListener('input', () => confirm.setCustomValidity(''), { once: true }); return; }
    const role = selectedRole;
    const universityId = school && school.value && school.value !== 'other' ? school.value : null;
    const typedName = fullname?.value.trim() || '';
    if (role === 'employer' && typedName.length < 2) { fullname?.setCustomValidity('Tên doanh nghiệp cần ít nhất 2 ký tự.'); fullname?.reportValidity(); fullname?.addEventListener('input', () => fullname.setCustomValidity(''), { once: true }); return; }
    busy(submit, true, 'Đang tạo tài khoản...');
    try {
      const signedIn = await signUp({
        email: form.querySelector<HTMLInputElement>('#email')!.value.trim(), password: pw.value, role,
        // University accounts take the university's name (the sign-up trigger sets it from university_id)
        full_name: role === 'university_officer' ? (school?.selectedOptions[0]?.text ?? '') : typedName,
        company_name: role === 'employer' ? typedName : null,
        phone: phone?.value.trim() || undefined,
        university_id: role === 'employer' ? null : universityId,
        student_code: role === 'student' ? studentCode?.value.trim() || null : null,
      });
      if (!signedIn) {
        box.textContent = 'Đăng ký thành công! Vui lòng kiểm tra email để xác nhận tài khoản trước khi đăng nhập.';
        box.classList.add('app-form-success'); box.hidden = false;
        return;
      }
      if (role === 'university_officer') {
        await signOut();
        flash('Tài khoản chờ quản trị viên kích hoạt. Bạn sẽ nhận được thông báo khi tài khoản sẵn sàng.');
        location.assign(routes.login);
        return;
      }
      await refreshProfile();
      flash(role === 'employer' ? 'Tạo tài khoản thành công! Bổ sung mã số thuế và giấy phép kinh doanh để xác thực doanh nghiệp trước khi đăng tin.' : 'Chào mừng bạn đến với Internship!');
      location.assign(role === 'employer' ? routes['company-settings'] : nextParam() || routes.jobs);
    } catch (error) { showError(error, box); }
    finally { busy(submit, false); }
  });
}

/** Login / register form submission, "?next=" handling. Runs in the forms phase. */
export async function setupAuthForms(page: string) {
  const form = document.querySelector<HTMLFormElement>('main form, form');
  if (!form) return;
  const next = nextParam();
  if (next) {
    const notice = el('p', { className: 'app-muted', role: 'status' }, 'Vui lòng đăng nhập để sử dụng chức năng này. Bạn sẽ được đưa trở lại sau khi đăng nhập.');
    form.prepend(notice);
    document.querySelectorAll<HTMLAnchorElement>('a').forEach(link => {
      if (['/pages/login/', '/pages/register/'].includes(link.pathname)) link.search = '?next=' + encodeURIComponent(next);
    });
  }
  if (page === 'login') await setupLogin(form);
  else await setupRegister(form);
}

/** Password strength, forgot password, social sign-in placeholders. Runs in the controls phase. */
export function setupAuthPage() {
  const pw = document.querySelector<HTMLInputElement>('#password');
  const strength = document.getElementById('strength-text');
  const strengthRow = strength?.closest<HTMLElement>('.accounts-pw-strength');
  const updateStrength = () => {
    if (!pw || !strength) return;
    if (!pw.value) {
      if (strengthRow) strengthRow.style.display = 'none';
      strength.textContent = '';
      return;
    }
    if (strengthRow) strengthRow.style.display = 'flex';
    strength.textContent = pw.value.length < 8 ? 'Cần ít nhất 8 ký tự' : pw.value.length < 12 ? 'Khá' : 'Tốt';
  };
  if (pw && strength) {
    updateStrength();
    pw.addEventListener('input', updateStrength);
  }
  // Password visibility: one handler in the module (it preempts the design script's own toggle) that flips the
  // icon and keeps the accessible name in sync: "Hiện mật khẩu" when hidden, "Ẩn mật khẩu" when shown.
  document.querySelectorAll<HTMLButtonElement>('#toggle-password, #toggle-pw').forEach(toggle => {
    if (!pw) return;
    const icon = toggle.id === 'toggle-password' ? toggle.querySelector('.material-symbols-outlined') : toggle;
    const paintLabel = () => toggle.setAttribute('aria-label', pw.type === 'password' ? 'Hiện mật khẩu' : 'Ẩn mật khẩu');
    paintLabel();
    bind(toggle, () => {
      const reveal = pw.type === 'password';
      pw.type = reveal ? 'text' : 'password';
      if (icon) icon.textContent = reveal ? 'visibility_off' : 'visibility';
      paintLabel();
    });
  });
  document.querySelectorAll<HTMLAnchorElement>('a').forEach(a=>{
    if(!/quên mật khẩu/i.test(label(a)))return;
    // Opens the reset dialog below, not a page: drop the "no destination yet" marker navigation.ts put on href="#"
    delete a.dataset.generic; a.setAttribute('role','button'); a.setAttribute('aria-haspopup','dialog');
    bind(a,()=>dialog('Lấy lại mật khẩu',field('email','Email đăng ký','','email')+'<p class="app-muted">Chúng tôi sẽ gửi đường dẫn đặt lại mật khẩu đến email này.</p>','Gửi email',async form=>{
      try { await sendPasswordReset(value(form,'email')); toast('Đã gửi email đặt lại mật khẩu. Vui lòng kiểm tra hộp thư.'); }
      catch (error) { showError(error); }
    }));
  });
}

/** /pages/reset-password/: set a new password after following the recovery e-mail link. */
export function setupResetPassword() {
  const form = document.querySelector<HTMLFormElement>('#reset-password-form');
  if (!form) return;
  const box = formError(form);
  if (!isActive()) {
    box.textContent = 'Đường dẫn đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Vui lòng yêu cầu email mới từ trang đăng nhập.';
    box.hidden = false;
  }
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const pw = form.querySelector<HTMLInputElement>('#new-password')!;
    const confirm = form.querySelector<HTMLInputElement>('#confirm-new-password')!;
    if (pw.value.length < 8) { pw.setCustomValidity('Mật khẩu cần ít nhất 8 ký tự.'); pw.reportValidity(); pw.addEventListener('input', () => pw.setCustomValidity(''), { once: true }); return; }
    if (confirm.value !== pw.value) { confirm.setCustomValidity('Mật khẩu xác nhận chưa khớp.'); confirm.reportValidity(); confirm.addEventListener('input', () => confirm.setCustomValidity(''), { once: true }); return; }
    busy(submit, true);
    try {
      await updatePassword(pw.value);
      flash('Đã cập nhật mật khẩu mới.');
      location.assign(roleHome(currentRole()));
    } catch (error) { showError(error, box); }
    finally { busy(submit, false); }
  });
}
