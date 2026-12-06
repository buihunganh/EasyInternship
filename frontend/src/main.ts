// Entry point for every user-facing page (admin pages have their own entries in modules/admin).
// Core renders the shared shell; feature modules plug in through the phases in core/module.ts.
import { setupAccess } from './core/auth';
import { setupNavigation } from './core/navigation';
import { setupGenericForms } from './core/forms';
import { runPhase, type FeatureModule } from './core/module';
import { renderSiteHeader } from './core/layout/siteHeader';
import { renderSiteFooter } from './core/layout/siteFooter';
import { renderRecruiterSidebar } from './core/layout/recruiterSidebar';
import { setupWorkflow } from './core/layout/workflow';
import { setupAccount } from './core/layout/accountMenu';
import { markDecorativeIcons, prepareOptionButtons, setupCommonControls } from './core/demo/demoShell';
import { initSession, startPresence } from './core/session';
import { startActions } from './core/ui/actions';
import { accounts } from './modules/accounts';
import { jobs } from './modules/jobs';
import { profileCv } from './modules/profile-cv';
import { applications } from './modules/applications';
import { recruiting } from './modules/recruiting';
import { messages, messagesDock } from './modules/messages';
import { community } from './modules/community';
import { university } from './modules/university';
import { notifications } from './modules/notifications';
import { info } from './modules/info';
import './styles/demo.css';
import './styles/platform.css';

// One module per line, so adding a module never conflicts with another branch adding one.
const modules: FeatureModule[] = [
  accounts,
  jobs,
  profileCv,
  applications,
  recruiting,
  messages,
  messagesDock,
  community,
  university,
  notifications,
  info,
];

// Start loading the icon font right away. The page is revealed once it is ready, or at the latest ~1s after the
// navigation started, so a slow font never holds the page back (the font itself uses display=block, so icons stay
// invisible instead of showing their ligature text, e.g. "search", while it loads).
const iconFont = document.fonts?.load('24px "Material Symbols Outlined"').catch(() => undefined);
const iconFontOrTimeout = () => Promise.race([iconFont, new Promise(resolve => setTimeout(resolve, Math.max(0, 1000 - performance.now())))]);

async function main() {
  const page = document.body.dataset.page || 'jobs';
  await initSession();   // the Supabase session is restored asynchronously
  if (!setupAccess(page)) return;
  startPresence();
  // Only buttons from the page's design HTML get core's generic fallback; buttons modules create never do
  document.querySelectorAll<HTMLElement>('button').forEach(b => { b.dataset.designButton = ''; });
  renderSiteFooter(page); renderRecruiterSidebar(page); renderSiteHeader(page);
  await iconFontOrTimeout();
  document.body.dataset.shell = '';   // the real header/footer are in place: app.css stops hiding the static markup
  setupNavigation(); setupWorkflow(page);
  await runPhase(modules, 'shortcuts', page);
  await runPhase(modules, 'forms', page);
  setupGenericForms(page);
  setupAccount(page);
  await runPhase(modules, 'setup', page);
  prepareOptionButtons(page);
  markDecorativeIcons();
  await runPhase(modules, 'controls', page);
  setupCommonControls(page);
  startActions();
  document.body.dataset.ready = 'true';   // tests wait for this
}

main().catch(error => {
  console.error(error);
  // Reveal the page (app.css hides it until data-shell / data-ready) without signalling success to the tests
  document.body.dataset.shell = '';
  document.body.dataset.ready = 'error';
});
