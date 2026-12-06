import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('..',import.meta.url))); // paths below are relative to frontend/
const template=await fs.readFile('public/footer-template.html','utf8');
// The admin console (pages/admin, pages/admin-login) does not load main.ts, so siteFooter.ts never replaces a static
// footer there: keep its own slim <footer class="admin-footer"> instead of the marketing template.
const skip=new Set(['admin','admin-login']);
const files=['index.html',...(await fs.readdir('pages',{withFileTypes:true})).filter(entry=>entry.isDirectory()&&!skip.has(entry.name)).map(entry=>path.join('pages',entry.name,'index.html'))];
for(const file of files){
  let html=await fs.readFile(file,'utf8');
  html=html.replace(/<footer[\s\S]*?<\/footer>/i,template);
  await fs.writeFile(file,html);
}
console.log(`Injected exact footer template into ${files.length} pages.`);
