// Vietnam's two-level administrative map since 1 July 2025: 34 provinces / centrally-run cities,
// each split into wards, communes and special zones (no districts any more).
// Data: frontend/public/data/vn-locations.json, built from provinces.open-api.vn (API v2, depth=2):
// [{ code, name (display label, e.g. "Hà Nội", "TP. Hồ Chí Minh"), full ("Thành phố Hà Nội"), wards: ["Phường Ba Đình", …] }]
// It is fetched once, lazily, so it stays out of the page bundles.
//
// Stored values: `city` columns hold the province label (`Province.name`); addresses are composed as
// "street, ward, province" so `splitAddress` can restore the selects when a form is edited.
// The database normalises old names (TP.HCM, Bình Dương, Thừa Thiên Huế…) with `private.vn_province`.

export interface Province { code: number; name: string; full: string; wards: string[] }

let cache: Promise<Province[]> | null = null;

const collator = new Intl.Collator('vi');
/** Sort key: "TP. Hồ Chí Minh" sorts under H, like the other provinces. */
const sortName = (p: Province) => p.name.replace(/^TP\.\s*/, '');

export function loadProvinces(): Promise<Province[]> {
  cache ??= fetch('/data/vn-locations.json')
    .then(response => { if (!response.ok) throw new Error(`vn-locations ${response.status}`); return response.json() as Promise<Province[]>; })
    .then(list => list
      .map(p => ({ ...p, wards: [...p.wards].sort((a, b) => collator.compare(wardName(a), wardName(b))) }))
      .sort((a, b) => collator.compare(sortName(a), sortName(b))))
    .catch(error => { cache = null; throw error; });
  return cache;
}

/** Lower-case, accent-free, single-spaced text for comparisons ("Đà Nẵng" → "da nang"). */
export function plain(text: string) {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** "Phường Bến Thành" → "Bến Thành" (also "Xã …", "Đặc khu …", and the short "P." form). */
export function wardName(ward: string) {
  return ward.replace(/^(Phường|Xã|Đặc khu|Thị trấn|P\.|X\.)\s*/i, '').trim();
}

const provinceKey = (text: string) => plain(text).replace(/^(thanh pho|tinh|tp)\s+/, '');
const hcm = /\b(hcm|hcmc|tphcm|ho chi minh|sai gon)\b/;

/** The province a free-text city or address part refers to (exact label, full name or HCM aliases). */
export function findProvince(provinces: Province[], text?: string | null) {
  if (!text?.trim()) return undefined;
  const key = provinceKey(text);
  return provinces.find(p => provinceKey(p.name) === key || provinceKey(p.full) === key)
    ?? (hcm.test(plain(text)) ? provinces.find(p => p.code === 79) : undefined);
}

export function findWard(province: Province | undefined, text?: string | null) {
  if (!province || !text?.trim()) return undefined;
  const key = plain(wardName(text));
  return province.wards.find(w => plain(wardName(w)) === key);
}

/** "street, ward, province" with empty parts left out. */
export function composeAddress(street: string, ward: string, province: string) {
  return [street.trim(), ward, province].filter(Boolean).join(', ');
}

/** Reverse of `composeAddress`: finds the province and ward at the end of an address; the rest is the street. */
export function splitAddress(provinces: Province[], address?: string | null, city?: string | null) {
  const parts = (address ?? '').split(',').map(s => s.trim()).filter(Boolean);
  let province = findProvince(provinces, city);
  const last = parts.length ? findProvince(provinces, parts[parts.length - 1]) : undefined;
  if (last && (!province || last.code === province.code)) { province = last; parts.pop(); }
  const ward = parts.length ? findWard(province, parts[parts.length - 1]) : undefined;
  if (ward) parts.pop();
  return { province, ward, street: parts.join(', ') };
}

export interface LocationSelectOptions {
  /** Initial province (label, full name or an old alias such as "TP.HCM"). */
  city?: string | null;
  ward?: string | null;
  /** First option of each select, e.g. "Tất cả tỉnh/thành" for filters or "Chọn tỉnh/thành" for forms. */
  anyProvince?: string;
  anyWard?: string;
  onChange?: () => void;
}

function fillWards(select: HTMLSelectElement, province: Province | undefined, anyWard: string, value?: string) {
  select.replaceChildren(new Option(anyWard, ''), ...(province?.wards ?? []).map(w => new Option(w, w)));
  select.disabled = !province;
  select.value = value && province?.wards.includes(value) ? value : '';
}

/**
 * Fills a province select (and optionally a ward select that follows it). Option values are the stored labels:
 * province `name` and the full ward name. Returns the loaded list, or `[]` when the data could not be fetched
 * (the selects then keep a single disabled option).
 */
export async function bindLocationSelects(provinceSelect: HTMLSelectElement, wardSelect: HTMLSelectElement | null, options: LocationSelectOptions = {}) {
  const anyProvince = options.anyProvince ?? 'Chọn tỉnh/thành phố';
  const anyWard = options.anyWard ?? 'Chọn phường/xã';
  provinceSelect.replaceChildren(new Option('Đang tải…', ''));
  provinceSelect.disabled = true;
  if (wardSelect) { wardSelect.replaceChildren(new Option(anyWard, '')); wardSelect.disabled = true; }
  let provinces: Province[];
  try { provinces = await loadProvinces(); } catch {
    provinceSelect.replaceChildren(new Option('Không tải được danh sách tỉnh/thành', ''));
    return [];
  }
  const initial = findProvince(provinces, options.city);
  provinceSelect.replaceChildren(new Option(anyProvince, ''), ...provinces.map(p => new Option(p.name, p.name)));
  provinceSelect.disabled = false;
  provinceSelect.value = initial?.name ?? '';
  const current = () => provinces.find(p => p.name === provinceSelect.value);
  if (wardSelect) fillWards(wardSelect, initial, anyWard, findWard(initial, options.ward));
  provinceSelect.addEventListener('change', () => {
    if (wardSelect) fillWards(wardSelect, current(), anyWard);
    options.onChange?.();
  });
  wardSelect?.addEventListener('change', () => options.onChange?.());
  return provinces;
}
