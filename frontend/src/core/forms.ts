import { requireSignIn } from './auth';
import { toast } from './ui/feedback';

/** Pages whose forms are handled by a module. Any other design form has no backend yet and says so. */
const ownForms=['login','register','reset-password','jobs','post-job','company-settings','applications','cv','university','university-portal','verify'];
export function setupGenericForms(page: string) {
  if (ownForms.includes(page)) return;
  document.querySelectorAll('form').forEach(form => {
    form.addEventListener('submit', e => {e.preventDefault();toast('Tính năng này đang được phát triển.');});
  });
}

/** Apply-to-job action. The jobs module registers the real dialog; until then, guests are sent to log in. */
let applyHandler: ((jobId?: string) => void) | null = null;
export function registerApply(handler: (jobId?: string) => void) { applyHandler = handler; }
export function apply(jobId?: string) {
  if (!requireSignIn()) return;
  if (applyHandler) applyHandler(jobId);
  else toast('Vui lòng mở chi tiết tin tuyển dụng để ứng tuyển.');
}
