/**
 * amazonImages
 *
 * Fetches official Amazon product photos through the Amazon Creators API
 * at build time. Credentials come from Netlify environment variables:
 *
 *   AMAZON_CREATORS_CLIENT_ID      Credential ID
 *   AMAZON_CREATORS_CLIENT_SECRET  Secret
 *   AMAZON_CREATORS_VERSION        3.1 (US), 3.2 (EU) or 3.3 (FE)
 *
 * Astro builds many articles at the same time, so every request goes through
 * ONE shared queue: one call at a time, about 1.2 seconds apart. When Amazon
 * answers 429 (too many requests), the call waits and tries again.
 *
 * Fail-safe: if credentials are missing or Amazon refuses, the article simply
 * has no photos and the build carries on normally.
 */

const PARTNER_TAG = 'kitchenpot-20';
const MARKETPLACE = 'www.amazon.com';
const GET_ITEMS_URL = 'https://creatorsapi.amazon/catalog/v1/getItems';
const TOKEN_URLS = {
  '3.1': 'https://api.amazon.com/auth/o2/token',
  '3.2': 'https://api.amazon.co.uk/auth/o2/token',
  '3.3': 'https://api.amazon.co.jp/auth/o2/token',
};
const BATCH = 10; // Amazon allows up to 10 ASINs per GetItems call
const GAP_MS = 1200; // time between calls, shared by the whole build
const RETRY_WAITS = [3000, 6000, 12000, 24000]; // waits after a 429
const MAX_THROTTLED_BATCHES = 5; // give up after this many batches stay throttled

const results = new Map(); // asin -> Promise<{ url, width, height } | null>
const reasons = new Map(); // asin -> why Amazon gave no photo
let token = null;
let tokenExpires = 0;
let tokenPromise = null;
let disabled = false;
let queue = Promise.resolve();
let lastCall = 0;
let throttledBatches = 0;
const warned = new Set();
const stats = { asins: 0, calls: 0, answered: 0, photos: 0, throttled: 0 };

const env = (k) => (process.env[k] || '').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function warnOnce(key, msg) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[amazon-images] ${msg}`);
}

console.log('[amazon-images] Photo step is running.');
process.on('exit', () => {
  console.log(
    `[amazon-images] Summary: ${stats.asins} products looked up, ${stats.calls} requests sent, ` +
      `${stats.answered} answered, ${stats.throttled} slowed down by Amazon, ${stats.photos} photos received.`
  );
});

async function fetchToken() {
  const id = env('AMAZON_CREATORS_CLIENT_ID');
  const secret = env('AMAZON_CREATORS_CLIENT_SECRET');
  const version = env('AMAZON_CREATORS_VERSION').replace(/^v/i, '') || '3.1';
  if (!id || !secret) {
    disabled = true;
    warnOnce('creds', 'No Creators API credentials found, skipping product photos.');
    return null;
  }
  const res = await fetch(TOKEN_URLS[version] || TOKEN_URLS['3.1'], {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'client_credentials',
      client_id: id,
      client_secret: secret,
      scope: 'creatorsapi::default',
    }),
  });
  if (!res.ok) {
    disabled = true;
    const body = await res.text().catch(() => '');
    warnOnce('token', `Token request refused (HTTP ${res.status}). ${body.slice(0, 200)}`);
    return null;
  }
  const data = await res.json();
  token = data.access_token;
  tokenExpires = Date.now() + ((data.expires_in || 3600) - 120) * 1000;
  return token;
}

async function getToken() {
  if (token && Date.now() < tokenExpires) return token;
  if (!tokenPromise) tokenPromise = fetchToken().finally(() => (tokenPromise = null));
  return tokenPromise;
}

/** Finds every object in the reply that carries an ASIN and a photo URL. */
function collectPhotos(node, found) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) collectPhotos(n, found);
    return;
  }
  const asin = node.asin || node.ASIN;
  const images = node.images || node.Images;
  const primary = images?.primary || images?.Primary;
  const img = primary?.large || primary?.Large || primary?.medium || primary?.Medium;
  const url = img?.url || img?.URL;
  if (asin && url) {
    found.set(asin, { url, width: img.width || img.Width || 500, height: img.height || img.Height || 500 });
    return;
  }
  for (const v of Object.values(node)) collectPhotos(v, found);
}

/** One GetItems call, run inside the shared queue. Returns Map asin -> photo. */
async function callAmazon(asins) {
  const found = new Map();
  for (let attempt = 0; attempt <= RETRY_WAITS.length; attempt++) {
    if (disabled) return found;
    const t = await getToken();
    if (!t) return found;

    const wait = lastCall + GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
    stats.calls++;

    const res = await fetch(GET_ITEMS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${t}`,
        'Content-Type': 'application/json',
        'x-marketplace': MARKETPLACE,
      },
      body: JSON.stringify({
        itemIds: asins,
        itemIdType: 'ASIN',
        marketplace: MARKETPLACE,
        partnerTag: PARTNER_TAG,
        resources: ['images.primary.large'],
      }),
    });

    if (res.status === 429) {
      stats.throttled++;
      if (attempt < RETRY_WAITS.length) {
        const retryAfter = Number(res.headers.get('retry-after')) * 1000;
        const pause = retryAfter > 0 ? retryAfter : RETRY_WAITS[attempt];
        lastCall = Date.now() + pause - GAP_MS; // the whole queue pauses too
        continue;
      }
      throttledBatches++;
      warnOnce('429', 'Amazon kept saying "too many requests" (HTTP 429) after several retries.');
      if (throttledBatches >= MAX_THROTTLED_BATCHES) {
        disabled = true;
        warnOnce(
          'limit',
          'Stopping photo requests for this build: Amazon is still limiting this account. ' +
            'This is usually the daily request limit; it resets on its own.'
        );
      }
      return found;
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      if (res.status === 401 || res.status === 403 || /NotEligible/i.test(body)) {
        disabled = true;
        warnOnce('refused', `Amazon refused photo requests (HTTP ${res.status}). ${body.slice(0, 300)}`);
      } else {
        console.warn(`[amazon-images] GetItems HTTP ${res.status}: ${body.slice(0, 200)}`);
      }
      return found;
    }

    stats.answered++;
    throttledBatches = 0;
    const data = await res.json().catch(() => null);
    collectPhotos(data, found);
    for (const e of data?.errors || data?.Errors || []) {
      const msg = String(e.message || e.Message || '');
      const m = msg.match(/\b([A-Z0-9]{10})\b/);
      if (m) reasons.set(m[1], e.code || e.Code || 'error');
    }
    if (!found.size && !(data?.errors || data?.Errors)?.length)
      warnOnce('shape', `Reply had no photos. Sample: ${JSON.stringify(data).slice(0, 400)}`);
    stats.photos += found.size;
    return found;
  }
  return found;
}

/** Adds a call to the shared queue so only one request runs at a time. */
function enqueue(asins) {
  const job = queue.then(() => callAmazon(asins)).catch((err) => {
    console.warn(`[amazon-images] ${err.message}`);
    return new Map();
  });
  queue = job;
  return job;
}

/** Why Amazon gave no photo for this ASIN, if it said. */
export function missingReason(asin) {
  return reasons.get(asin) || (disabled ? 'photo step stopped' : 'no photo returned');
}

/** Returns a Map of asin -> { url, width, height } for the ASINs Amazon returned. */
export async function getProductImages(asins) {
  const unique = [...new Set(asins)];
  const fresh = unique.filter((a) => !results.has(a));
  stats.asins += fresh.length;

  for (let i = 0; i < fresh.length; i += BATCH) {
    const batch = fresh.slice(i, i + BATCH);
    const job = disabled ? Promise.resolve(new Map()) : enqueue(batch);
    for (const a of batch) results.set(a, job.then((m) => m.get(a) || null));
  }

  const out = new Map();
  for (const a of unique) {
    const hit = await results.get(a);
    if (hit) out.set(a, hit);
  }
  return out;
}
