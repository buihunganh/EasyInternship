import type { FeatureModule } from '../../core/module';
import { setupMessages } from './messages';
import { setupMessagesDock } from './dock';

/** Messages: student ↔ recruiter conversations (process 6). */
export const messages: FeatureModule = {
  pages: ['messages'],
  setup: setupMessages,
};

/** The messaging dock on every page a signed-in student or employer can open, except the messages page itself. */
export const messagesDock: FeatureModule = {
  pages: ['jobs', 'community', 'employer', 'candidates', 'post-job', 'job-detail', 'company', 'cv-builder', 'profile', 'university',
    'company-settings', 'applications', 'cv', 'notifications', 'verify', 'university-portal', 'about', 'help', 'terms', 'privacy'],
  setup: setupMessagesDock,
};
