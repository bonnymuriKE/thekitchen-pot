// Scheduled publishing.
// An article goes live on its pubDate. Articles dated in the future are left out of
// every page, list, feed and sitemap until a build runs on or after that date.
// A daily build (see .github/workflows/daily-publish.yml) releases each day's articles.

// Today's date at build time, as YYYY-MM-DD (UTC).
const today = new Date().toISOString().slice(0, 10);

export function isPublished(entry: { data: { pubDate?: Date } }): boolean {
  const date = entry.data.pubDate;
  if (!date || isNaN(date.getTime())) return true;
  return date.toISOString().slice(0, 10) <= today;
}
