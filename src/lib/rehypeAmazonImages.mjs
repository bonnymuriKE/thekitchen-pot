/**
 * rehypeAmazonImages
 *
 * Adds Amazon's official product photo for every Amazon product an article
 * links to. Photos come from the Creators API at build time (see
 * amazonImages.mjs) and load from Amazon's own image server.
 *
 * - Review articles: the photo goes right under each numbered product
 *   heading ("## 1. [Product](amazon link): Best Overall").
 * - Everywhere else: a small linked photo row goes under the paragraph or
 *   list that first mentions the product.
 *
 * - A numbered heading with no link of its own ("## 1. Product: Best Overall")
 *   borrows the Amazon link from its section's "Check Price" button: the
 *   product name in the heading becomes a link and the photo goes under it.
 *
 * Each product is shown once per article. Tables, buy-button rows and the
 * "Our Picks at a Glance" list are left alone. If Amazon returns no photo,
 * nothing is added.
 */
import { getProductImages, missingReason } from './amazonImages.mjs';

const ASIN_RE = /amazon\.com\/(?:[^\s"?#]*\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})/i;
const NUMBERED_H2_RE = /^\s*\d+\.\s+/;
const SKIP_CLASSES = ['picks-list', 'cta-row', 'spec-card', 'pros-cons'];

const isEl = (n, tag) => n && n.type === 'element' && (!tag || n.tagName === tag);
const el = (tagName, properties = {}, children = []) => ({ type: 'element', tagName, properties, children });
const txt = (value) => ({ type: 'text', value });

function textOf(n) {
  if (!n) return '';
  if (n.type === 'text') return n.value;
  return (n.children || []).map(textOf).join('');
}

function classesOf(n) {
  const c = n?.properties?.className;
  return Array.isArray(c) ? c : c ? String(c).split(/\s+/) : [];
}

/** All Amazon links inside a node, in order: [{ asin, href, name }] */
function amazonLinks(node, out = []) {
  if (isEl(node, 'a')) {
    const href = String(node.properties?.href || '');
    const m = href.match(ASIN_RE);
    if (m) out.push({ asin: m[1].toUpperCase(), href, name: textOf(node).trim() });
    return out;
  }
  for (const c of node.children || []) amazonLinks(c, out);
  return out;
}

function img(photo, alt, cls) {
  return el('img', {
    src: photo.url,
    alt,
    width: photo.width,
    height: photo.height,
    loading: 'lazy',
    decoding: 'async',
    className: [cls],
  });
}

function link(href, children, cls) {
  return el('a', { href, target: '_blank', rel: 'nofollow sponsored noopener', className: [cls] }, children);
}

function firstLink(node) {
  if (isEl(node, 'a') && node.properties?.href) return { asin: null, href: String(node.properties.href) };
  for (const c of node.children || []) {
    const l = firstLink(c);
    if (l) return l;
  }
  return null;
}

/** Link for a numbered heading: the section's Amazon button, else its first retailer button. */
function sectionButtonLink(blocks, i) {
  let fallback = null;
  for (let k = i + 1; k < blocks.length; k++) {
    const n = blocks[k];
    if (isEl(n, 'h2')) break;
    if (isEl(n) && classesOf(n).includes('cta-row')) {
      const l = amazonLinks(n)[0];
      if (l) return l;
      fallback ||= firstLink(n); // retailer (AWIN) button: link the title, no photo
    }
  }
  return fallback;
}

/** Turns "1. Product Name: Award" into "1. [Product Name](link): Award". */
function linkHeading(h2, l) {
  if (!(h2.children || []).every((c) => c.type === 'text')) return null;
  const m = textOf(h2).match(/^(\s*\d+\.\s+)(.+?)(:\s.*)?$/s);
  if (!m) return null;
  const name = m[2].trim();
  h2.children = [txt(m[1]), link(l.href, [txt(name)], 'product-title-link')];
  if (m[3]) h2.children.push(txt(m[3]));
  return name;
}

function nextElement(blocks, i) {
  for (let k = i + 1; k < blocks.length; k++) if (isEl(blocks[k])) return blocks[k];
  return null;
}

/** Puts the photo inside the product's spec card: photo left, specs right. */
function addPhotoToSpecCard(card, href, photo) {
  const kids = card.children || [];
  const g = kids.findIndex((c) => isEl(c, 'dl') && classesOf(c).includes('spec-grid'));
  if (g < 0) return false;
  kids[g] = el('div', { className: ['spec-body'] }, [link(href, [photo], 'spec-photo'), kids[g]]);
  return true;
}

function articleName(file) {
  const p = file?.path || file?.history?.[0] || '';
  return p ? p.split(/[\\/]/).pop().replace(/\.mdx?$/, '') : 'an article';
}

export default function rehypeAmazonImages() {
  return async (tree, file) => {
    const blocks = tree.children || [];

    // Numbered headings without a link borrow their section's Amazon button link.
    const headingLinks = new Map();
    blocks.forEach((n, i) => {
      if (!isEl(n, 'h2') || !NUMBERED_H2_RE.test(textOf(n))) return;
      if (amazonLinks(n).length || (n.children || []).some((c) => isEl(c, 'a'))) return;
      const l = sectionButtonLink(blocks, i);
      if (!l) return;
      const name = linkHeading(n, l);
      if (name) headingLinks.set(n, { ...l, name });
    });

    // Collect every ASIN first so the API is called in batches of 10.
    const all = amazonLinks(tree);
    if (!all.length) return;
    const photos = await getProductImages(all.map((l) => l.asin));

    const missing = [...new Set(all.map((l) => l.asin))].filter((a) => !photos.has(a));
    if (missing.length) {
      console.warn(
        `[amazon-images] No photo in ${articleName(file)}: ` +
          missing.map((a) => `${a} (${missingReason(a)})`).join(', '),
      );
    }
    if (!photos.size) return;

    const shown = new Set();
    const out = [];

    // Pass 1: review headings claim their products first.
    const headingFor = new Map();
    for (const n of blocks) {
      if (isEl(n, 'h2') && NUMBERED_H2_RE.test(textOf(n))) {
        const first = headingLinks.get(n) || amazonLinks(n)[0];
        if (first && photos.has(first.asin) && !shown.has(first.asin)) {
          headingFor.set(n, first);
          shown.add(first.asin);
        }
      }
    }
    // Pass 2: build the new tree.
    for (let i = 0; i < blocks.length; i++) {
      const n = blocks[i];
      out.push(n);

      const h = headingFor.get(n);
      if (h) {
        const name = h.name || textOf(n).replace(NUMBERED_H2_RE, '').split(':')[0].trim();
        const photo = img(photos.get(h.asin), name, 'product-photo-img');
        const card = nextElement(blocks, i);
        if (card && classesOf(card).includes('spec-card') && addPhotoToSpecCard(card, h.href, photo)) continue;
        out.push(
          el('figure', { className: ['product-photo', 'not-prose'] }, [
            link(
              h.href,
              [
                el('span', { className: ['product-photo-frame'] }, [photo]),
                el('span', { className: ['product-photo-name'] }, [txt(name)]),
              ],
              'product-photo-link',
            ),
          ]),
        );
        continue;
      }

      if (!isEl(n)) continue;
      if (!['p', 'ul', 'ol'].includes(n.tagName)) continue;
      if (SKIP_CLASSES.some((c) => classesOf(n).includes(c))) continue;

      const fresh = [];
      for (const l of amazonLinks(n)) {
        if (photos.has(l.asin) && !shown.has(l.asin)) {
          shown.add(l.asin);
          fresh.push(l);
        }
      }
      if (!fresh.length) continue;

      out.push(
        el(
          'div',
          { className: ['product-thumbs', 'not-prose'] },
          fresh.map((l) =>
            link(
              l.href,
              [
                el('span', { className: ['product-thumb-frame'] }, [img(photos.get(l.asin), l.name, 'product-thumb-img')]),
                el('span', { className: ['product-thumb-name'] }, [txt(l.name)]),
              ],
              'product-thumb',
            ),
          ),
        ),
      );
    }

    tree.children = out;
  };
}
