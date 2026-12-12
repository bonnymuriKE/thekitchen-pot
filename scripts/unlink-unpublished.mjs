// Runs after `astro build`.
// Scheduled (future-dated) articles have no page yet, so any link to them would be a 404.
// This turns those links into plain text. When the article goes live, the next daily
// build finds its page and the links come back automatically.
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve('dist');
const linkRe = /<a\b([^>]*?)\bhref="(?:https?:\/\/(?:www\.)?thekitchenpot\.com)?\/blog\/([a-z0-9-]+)\/?(?:#[^"]*)?"([^>]*)>([\s\S]*?)<\/a>/gi;
const reserved = new Set(['category', 'tag', 'page']);

function htmlFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...htmlFiles(p));
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}

// Slugs that redirect somewhere (public/_redirects) still work, so leave those links alone.
const redirected = new Set();
const redirectsFile = path.join(dist, '_redirects');
if (fs.existsSync(redirectsFile)) {
  for (const line of fs.readFileSync(redirectsFile, 'utf8').split('\n')) {
    const m = line.trim().match(/^\/blog\/([a-z0-9-]+)\/?\s/i);
    if (m) redirected.add(m[1].toLowerCase());
  }
}

const exists = new Map();
function isLive(slug) {
  if (reserved.has(slug) || /^\d+$/.test(slug) || redirected.has(slug.toLowerCase())) return true;
  if (!exists.has(slug)) exists.set(slug, fs.existsSync(path.join(dist, 'blog', slug, 'index.html')));
  return exists.get(slug);
}

let files = 0, links = 0;
const missing = new Set();
for (const file of htmlFiles(dist)) {
  const html = fs.readFileSync(file, 'utf8');
  const next = html.replace(linkRe, (whole, _a, slug, _b, inner) => {
    if (isLive(slug)) return whole;
    links++; missing.add(slug);
    return `<span>${inner}</span>`;
  });
  if (next !== html) { fs.writeFileSync(file, next); files++; }
}
console.log(`[unlink-unpublished] ${links} link(s) to ${missing.size} not-yet-published article(s) turned into plain text in ${files} page(s).`);
if (missing.size) console.log('[unlink-unpublished] waiting:', [...missing].sort().join(', '));
