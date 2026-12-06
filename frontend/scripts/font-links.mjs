// Vite plugin: rewrites every page's Google Fonts links so each page downloads only what it uses.
//   * Material Symbols Outlined: only the icons the code uses (`icon_names=`), with the axes the UI uses pinned
//     (opsz 24, wght 400, GRAD 0) and FILL 0..1 kept for the filled variants — ≈ 26 kB instead of ≈ 1.1 MB.
//   * Inter: one variable file 400..900 for every page (some pages loaded 100..900, others 4 static weights).
//   * Preconnects to Google Fonts and to the Supabase origin, so their TLS handshakes start early.
// Icons are found by scanning frontend/src, frontend/pages and index.html: text inside `material-symbols-*` elements,
// string literals in TS/JS that are exactly an icon name (icons picked through variables or maps) and CSS
// `content: "<icon>"` (pseudo-element icons). Names are
// checked against the official list in material-symbols-names.txt (from google/material-design-icons, variablefont
// codepoints). The scan runs on every build and on every page served by the dev server, so new icons need no step.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ICONS_URL = 'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@24,400,0..1,0';
const INTER_URL = 'https://fonts.googleapis.com/css2?family=Inter:wght@400..900&display=swap';

function sourceFiles(root) {
  const files = [join(root, 'index.html')];
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (!['generated', 'node_modules', 'dist'].includes(entry.name)) walk(path); }
      else if (/\.(html|ts|js|css)$/.test(entry.name)) files.push(path);
    }
  };
  walk(join(root, 'src'));
  walk(join(root, 'pages'));
  return files;
}

/** Icon names used anywhere in the frontend, sorted (Google Fonts requires sorted icon_names). */
export function usedIcons(root, official) {
  const used = new Set();
  for (const file of sourceFiles(root)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/material-symbols-[a-z]+[^>]*>\s*([a-z0-9_]+)\s*</g)) if (official.has(m[1])) used.add(m[1]);
    if (/\.(ts|js)$/.test(file)) for (const m of text.matchAll(/['"`]([a-z0-9_]{2,40})['"`]/g)) if (official.has(m[1])) used.add(m[1]);
    // Icons drawn by CSS pseudo-elements: content: "folder_open"
    for (const m of text.matchAll(/content:\s*['"]([a-z0-9_]{2,40})['"]/g)) if (official.has(m[1])) used.add(m[1]);
  }
  return [...used].sort();
}

export function fontLinks({ root, supabaseUrl }) {
  const official = new Set(readFileSync(new URL('./material-symbols-names.txt', import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean));
  const supabaseOrigin = supabaseUrl ? new URL(supabaseUrl).origin : null;
  return {
    name: 'font-links',
    transformIndexHtml(html) {
      const icons = usedIcons(root, official);
      const iconsHref = `${ICONS_URL}&icon_names=${icons.join(',')}&display=block`.replace(/&/g, '&amp;');
      const out = html
        .replace(/href="https:\/\/fonts\.googleapis\.com\/css2\?family=Material\+Symbols\+Outlined[^"]*"/g, `href="${iconsHref}"`)
        .replace(/href="https:\/\/fonts\.googleapis\.com\/css2\?family=Inter[^"]*"/g, `href="${INTER_URL.replace(/&/g, '&amp;')}"`);
      const preconnects = [
        '<link rel="preconnect" href="https://fonts.googleapis.com">',
        '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
        supabaseOrigin ? `<link rel="preconnect" href="${supabaseOrigin}" crossorigin>` : '',
      ].filter(Boolean).join('');
      return out.includes('rel="preconnect"') ? out : out.replace(/<head>/i, `<head>${preconnects}`);
    },
  };
}
