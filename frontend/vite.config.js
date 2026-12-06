import { defineConfig, loadEnv } from 'vite';
import { resolve } from 'node:path';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fontLinks } from './scripts/font-links.mjs';

// Paths are relative to this folder (frontend/), so the config works from any working directory.
const root = fileURLToPath(new URL('.', import.meta.url));
const pages = ['index.html', ...readdirSync(resolve(root, 'pages')).map(name => `pages/${name}/index.html`)];
const envDir = resolve(root, '..');   // .env.local lives at the repo root

export default defineConfig(({ mode }) => ({
  root,
  envDir,
  // Lean Google Fonts links (only the icons in use) + preconnects to Fonts and Supabase: scripts/font-links.mjs
  plugins: [fontLinks({ root, supabaseUrl: loadEnv(mode, envDir, 'VITE_').VITE_SUPABASE_URL })],
  build: {
    rollupOptions: {
      input: Object.fromEntries(pages.map(file => [file, resolve(root, file)]))
    }
  }
}));
