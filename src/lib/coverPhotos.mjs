import { getProductImages } from './amazonImages.mjs';

/**
 * Real product photos for listing cards.
 * For every post with `coverAsin` in its frontmatter, looks up that product's
 * Amazon photo (fetched once per build and shared with the article pages).
 * Returns a Map of post id -> photo URL. Posts without a photo are left out,
 * so callers fall back to the post's own image or the category cover.
 */
export async function getCoverPhotos(posts = []) {
  const asins = posts.map((p) => p?.data?.coverAsin).filter(Boolean);
  const out = new Map();
  if (!asins.length) return out;
  const photos = await getProductImages(asins);
  for (const p of posts) {
    const photo = p?.data?.coverAsin && photos.get(p.data.coverAsin);
    if (photo) out.set(p.id, photo.url);
  }
  return out;
}
