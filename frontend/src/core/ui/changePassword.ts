import { updatePassword } from '../session';
import { dialog, toast } from './feedback';

export function changePassword() {
  const modal = dialog('Đổi mật khẩu', `
    <label>Mật khẩu hiện tại
      <input name="current-password" type="password" autocomplete="current-password" required autofocus>
    </label>
    <label>Mật khẩu mới
      <input name="new-password" type="password" autocomplete="new-password" minlength="8" required aria-describedby="change-password-hint">
    </label>
    <p id="change-password-hint" class="app-muted">Mật khẩu mới cần ít nhất 8 ký tự.</p>
    <label>Nhập lại mật khẩu mới
      <input name="confirm-password" type="password" autocomplete="new-password" required>
    </label>
  `, 'Lưu mật khẩu mới', async form => {
    const current = form.elements.namedItem('current-password') as HTMLInputElement;
    const password = form.elements.namedItem('new-password') as HTMLInputElement;
    const confirmation = form.elements.namedItem('confirm-password') as HTMLInputElement;
    if (password.value !== confirmation.value) {
      confirmation.focus();
      throw new Error('Mật khẩu xác nhận chưa khớp.');
    }
    if (password.value === current.value) {
      password.focus();
      throw new Error('Mật khẩu mới phải khác mật khẩu hiện tại.');
    }
    await updatePassword(password.value, current.value);
    form.reset();
    toast('Đã đổi mật khẩu.');
  }, { keepOpen: true });
  modal.classList.add('app-password-dialog');
}
