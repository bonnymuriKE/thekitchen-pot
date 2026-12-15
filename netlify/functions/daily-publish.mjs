// Rebuilds the site once a day so scheduled (future-dated) articles go live on their date.
// Netlify runs this on time, unlike GitHub's scheduled jobs, which can be many hours late.
// Needs one environment variable in Netlify: NETLIFY_BUILD_HOOK (your build hook URL).
export default async () => {
  const hook = process.env.NETLIFY_BUILD_HOOK;
  if (!hook) {
    console.log("NETLIFY_BUILD_HOOK is not set");
    return new Response("NETLIFY_BUILD_HOOK is not set", { status: 500 });
  }
  const res = await fetch(hook, { method: "POST", body: "{}" });
  console.log(`Build hook called: ${res.status}`);
  return new Response(`Build hook called: ${res.status}`);
};

// 00:05 UTC = 3:05 AM Nairobi, every day
export const config = { schedule: "5 0 * * *" };
