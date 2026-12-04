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
 * Each product is shown once per article. Tables, buy-button rows and the
 * "Our Picks at a Glance" list are left alone. If Amazon returns no photo,
 * nothing is added.
 */
import { getProductImages } from './amazonImages.mjs';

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

export default function rehypeAmazonImages() {
  return async (tree) => {
    const blocks = tree.children || [];

    // Collect every ASIN first so the API is called in batches of 10.
    const all = amazonLinks(tree);
    if (!all.length) return;
    const photos = await getProductImages(all.map((l) => l.asin));
    if (!photos.size) return;

    const shown = new Set();
    const out = [];

    // Pass 1: review headings claim their products first.
    const headingFor = new Map();
    for (const n of blocks) {
      if (isEl(n, 'h2') && NUMBERED_H2_RE.test(textOf(n))) {
        const first = amazonLinks(n)[0];
        if (first && photos.has(first.asin) && !shown.has(first.asin)) {
          headingFor.set(n, first);
          shown.add(first.asin);
        }
      }
    }

    // Pass 2: build the new tree.
    for (const n of blocks) {
      out.push(n);

      const h = headingFor.get(n);
      if (h) {
        const name = h.name || textOf(n).replace(NUMBERED_H2_RE, '').split(':')[0].trim();
        out.push(
          el('figure', { className: ['product-photo', 'not-prose'] }, [
            link(h.href, [img(photos.get(h.asin), name, 'product-photo-img')], 'product-photo-link'),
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
