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
 * Fail-safe: if credentials are missing or Amazon refuses a request, it
 * returns no photos and the build carries on normally.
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
const GAP_MS = 1100; // stay at about one request per second

const cache = new Map(); // asin -> { url, width, height } | null
let token = null;
let tokenExpires = 0;
let disabled = false; // set after a hard failure so the build stops asking
let lastCall = 0;
let warned = false;

const env = (k) => (process.env[k] || '').trim();

function warnOnce(msg) {
  if (!warned) {
    console.warn(`[amazon-images] ${msg}`);
    warned = true;
  }
}

async function getToken() {
  if (token && Date.now() < tokenExpires) return token;
  const id = env('AMAZON_CREATORS_CLIENT_ID');
  const secret = env('AMAZON_CREATORS_CLIENT_SECRET');
  const version = env('AMAZON_CREATORS_VERSION').replace(/^v/i, '') || '3.1';
  if (!id || !secret) {
    disabled = true;
    warnOnce('No Creators API credentials found, skipping product photos.');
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
    warnOnce(`Token request refused (HTTP ${res.status}). Check the credentials in Netlify.`);
    return null;
  }
  const data = await res.json();
  token = data.access_token;
  tokenExpires = Date.now() + ((data.expires_in || 3600) - 120) * 1000;
  return token;
}

async function fetchBatch(asins) {
  const t = await getToken();
  if (!t) return;
  const wait = lastCall + GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();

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

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401 || res.status === 403 || /NotEligible/i.test(body)) {
      disabled = true;
      warnOnce(`Amazon refused photo requests (HTTP ${res.status}). ${body.slice(0, 200)}`);
    } else {
      console.warn(`[amazon-images] GetItems HTTP ${res.status} for ${asins.join(',')}`);
    }
    return;
  }

  const data = await res.json();
  stats.requests++;
  let found = 0;
  // Walk the reply and pick up every item that has an ASIN and a primary image,
  // whatever the exact casing of the field names.
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const asin = node.asin || node.ASIN;
    const images = node.images || node.Images;
    const primary = images && (images.primary || images.Primary);
    const large = primary && (primary.large || primary.Large || primary.medium || primary.Medium);
    const url = large && (large.url || large.URL);
    if (asin && url) {
      cache.set(String(asin).toUpperCase(), { url, width: large.width || large.Width || 500, height: large.height || large.Height || 500 });
      found++;
      return;
    }
    Object.values(node).forEach(walk);
  };
  walk(data);
  stats.photos += found;
  if (!found && !stats.sampleLogged) {
    stats.sampleLogged = true;
    console.warn(`[amazon-images] Reply had no photos. Sample: ${JSON.stringify(data).slice(0, 400)}`);
  }
}

const stats = { asins: 0, requests: 0, photos: 0, sampleLogged: false };
let started = false;
process.on('exit', () => {
  if (started) {
    console.log(`[amazon-images] Summary: ${stats.asins} products looked up, ${stats.requests} requests answered, ${stats.photos} photos received.`);
  }
});

/** Returns a Map of asin -> { url, width, height } for the ASINs Amazon returned. */
export async function getProductImages(asins) {
  if (!started) {
    started = true;
    console.log('[amazon-images] Photo step is running.');
  }
  const wanted = [...new Set(asins)].filter((a) => !cache.has(a));
  stats.asins += wanted.length;
  if (wanted.length && !disabled) {
    for (let i = 0; i < wanted.length && !disabled; i += BATCH) {
      const batch = wanted.slice(i, i + BATCH);
      try {
        await fetchBatch(batch);
      } catch (err) {
        console.warn(`[amazon-images] ${err.message}`);
      }
      // remember misses so the same ASIN is not requested again this build
      for (const a of batch) if (!cache.has(a)) cache.set(a, null);
    }
  }
  const out = new Map();
  for (const a of asins) {
    const hit = cache.get(a);
    if (hit) out.set(a, hit);
  }
  return out;
}
