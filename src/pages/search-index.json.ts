import type { APIRoute } from "astro";
import { getCollection } from "astro:content";

import { isPublished } from '@/lib/published';
export const GET: APIRoute = async () => {
  const posts = await getCollection("blog", isPublished);

  const index = posts.map((post) => ({
    title: post.data.title,
    slug: post.data.slug,
    description: post.data.description,
  }));

  return new Response(JSON.stringify(index), {
    headers: { "Content-Type": "application/json" },
  });
};
