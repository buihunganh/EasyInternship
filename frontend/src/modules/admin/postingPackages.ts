import { formatVnd } from '../../core/format';
import { esc } from '../../core/ui/actions';
import { dialog, toast } from '../../core/ui/feedback';
import { listPostingPackages, savePostingPackage, type PostingPackage } from './api';

const statusLabels = { draft: 'Bản nháp', active: 'Đang bán', stopped: 'Đã ngừng bán' };
const columns = ['Gói', 'Giá', 'Tin hoạt động', 'Thời hạn', 'Trạng thái', 'Thao tác'];

export async function renderPostingPackages(panel: HTMLElement, alive: () => boolean, reload: () => void) {
  const { packages, updatedAt } = await listPostingPackages();
  if (!alive()) return;

  async function save(pkg: PostingPackage, create: boolean, message: string) {
    await savePostingPackage(pkg, create, updatedAt);
    toast(message);
    if (alive()) reload();
  }

  function openEditor(pkg?: PostingPackage) {
    if (pkg?.code === 'free') {
      dialog('Chỉnh sửa gói miễn phí', `
        <label>Hạn mức tin<input name="limit" type="number" required min="1" max="9999" step="1" value="${pkg.maxActiveJobs}"></label>
        <p class="admin-muted">Hạn mức áp dụng khi doanh nghiệp không có gói trả phí còn hiệu lực và đăng thêm tin.</p>
      `, 'Lưu thay đổi', form => save({
        ...pkg, maxActiveJobs: Number(new FormData(form).get('limit')),
      }, false, 'Đã cập nhật hạn mức miễn phí.'), { keepOpen: true });
      return;
    }
    dialog(pkg ? 'Chỉnh sửa gói' : 'Tạo gói đăng tin', `
      <label>Tên gói<input name="name" required maxlength="80" value="${esc(pkg?.name ?? '')}"></label>
      <label>Mã gói
        <input name="code" required maxlength="32" pattern="[a-z][a-z0-9_&#92;-]{0,31}"
          value="${esc(pkg?.code ?? '')}" ${pkg ? 'readonly' : 'placeholder="tuyen-dung-30-ngay" aria-describedby="admin-package-code-hint"'}>
      </label>
      ${pkg ? '' : '<p class="admin-muted" id="admin-package-code-hint">Bắt đầu bằng chữ thường. Có thể dùng số, dấu gạch ngang hoặc gạch dưới. Mã gói cố định sau khi tạo.</p>'}
      <div class="admin-package-fields">
        <label>Giá (₫)<input name="price" type="number" required min="1" max="999999999" step="1" value="${pkg?.priceVnd ?? ''}"></label>
        <label>Hạn mức tin<input name="limit" type="number" required min="1" max="9999" step="1" value="${pkg?.maxActiveJobs ?? ''}"></label>
        <label>Thời hạn (ngày)<input name="duration" type="number" required min="1" max="999" step="1" value="${pkg?.durationDays ?? ''}"></label>
      </div>
      ${pkg?.status === 'active' ? '<p class="admin-muted">Giá và quyền lợi mới áp dụng cho đơn tạo sau khi lưu.</p>' : ''}
    `, pkg ? 'Lưu thay đổi' : 'Lưu nháp', async form => {
      const data = new FormData(form);
      await save({
        code: pkg?.code ?? String(data.get('code')).trim(),
        name: String(data.get('name')).trim(),
        priceVnd: Number(data.get('price')),
        maxActiveJobs: Number(data.get('limit')),
        durationDays: Number(data.get('duration')),
        status: pkg?.status ?? 'draft',
      }, !pkg, pkg ? 'Đã lưu thay đổi.' : 'Đã tạo bản nháp.');
    }, { keepOpen: true });
  }

  function confirmSaleChange(pkg: PostingPackage) {
    const stopping = pkg.status === 'active';
    const label = stopping ? 'Ngừng bán' : pkg.status === 'stopped' ? 'Mở bán lại' : 'Mở bán';
    dialog(label, `<p><strong>${esc(pkg.name)}</strong> · ${formatVnd(pkg.priceVnd)} · ${pkg.maxActiveJobs} tin · ${pkg.durationDays} ngày</p>
      <p>${stopping
        ? 'Doanh nghiệp sẽ ngừng thấy gói này khi tạo đơn mới. Đơn còn hạn và quyền lợi đã mua vẫn có hiệu lực.'
        : 'Doanh nghiệp đã xác thực sẽ thấy gói này và có thể đặt mua theo giá trên.'}</p>`,
    label, () => save({ ...pkg, status: stopping ? 'stopped' : 'active' }, false, stopping ? 'Đã ngừng bán gói.' : 'Đã mở bán gói.'),
    { keepOpen: true });
  }

  panel.innerHTML = `<section class="admin-packages" aria-label="Danh sách gói đăng tin">
    <div class="admin-packages__toolbar">
      <p class="admin-muted">${packages.length} gói</p>
      <button type="button" class="ui-btn ui-btn--primary" data-package-create>Tạo gói</button>
    </div>
    ${packages.length ? `<div class="admin-table-wrap"><table class="admin-table">
      <thead><tr>${columns.map(column => `<th scope="col">${column}</th>`).join('')}</tr></thead>
      <tbody>${packages.map(pkg => {
        const free = pkg.code === 'free';
        const saleLabel = pkg.status === 'active' ? 'Ngừng bán' : pkg.status === 'stopped' ? 'Mở bán lại' : 'Mở bán';
        return `<tr>
          <td><strong>${free ? 'Miễn phí' : esc(pkg.name)}</strong><small>${esc(pkg.code)}</small></td>
          <td data-label="Giá">${formatVnd(pkg.priceVnd)}</td>
          <td data-label="Tin hoạt động">${pkg.maxActiveJobs} tin</td>
          <td data-label="Thời hạn">${free ? 'Mặc định' : `${pkg.durationDays} ngày`}</td>
          <td data-label="Trạng thái"><span class="ei-chip ei-chip-${pkg.status === 'active' ? 'active' : 'draft'}">${free ? 'Mặc định' : statusLabels[pkg.status]}</span></td>
          <td><div class="admin-actions" data-package="${esc(pkg.code)}">
            <button type="button" data-package-edit aria-label="Sửa gói ${free ? 'miễn phí' : esc(pkg.name)}">Chỉnh sửa</button>
            ${free ? '' : `<button type="button" data-package-sale aria-label="${saleLabel} gói ${esc(pkg.name)}">${saleLabel}</button>`}
          </div></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>` : '<p class="admin-empty">Chưa có gói đăng tin.</p>'}
  </section>`;

  panel.querySelector('[data-package-create]')!.addEventListener('click', () => openEditor());
  const byCode = new Map(packages.map(pkg => [pkg.code, pkg]));
  panel.querySelectorAll<HTMLElement>('[data-package]').forEach(row => {
    const pkg = byCode.get(row.dataset.package!)!;
    row.querySelector('[data-package-edit]')!.addEventListener('click', () => openEditor(pkg));
    row.querySelector('[data-package-sale]')?.addEventListener('click', () => confirmSaleChange(pkg));
  });
}
