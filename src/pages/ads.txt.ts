import type { APIRoute } from 'astro';
import { siteConfig } from '@/data/site';

// Serves /ads.txt for Google AdSense, built from the publisher ID in src/data/site.ts.
export const GET: APIRoute = () => {
  const pub = siteConfig.adsenseClient.replace(/^ca-/, '');
  const body = pub ? `google.com, ${pub}, DIRECT, f08c47fec0942fa0\n` : '';
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
