// AiTM canary worker: a Cloudflare Worker that logs what it can observe about each
// request and returns a 1x1 transparent GIF. The database (D1) lives on
// Cloudflare, not in the Worker; the Worker is stateless and only writes rows.
// There is no read endpoint: query the data with `wrangler d1 execute`.
// See README.md for the reusable pattern and setup.

// Built once per isolate, reused across every request this isolate serves.
const PIXEL = Uint8Array.from([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00,
  0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02,
  0x44, 0x01, 0x00, 0x3b,
]);

const PIXEL_HEADERS = {
  'content-type': 'image/gif',
  'cache-control': 'no-store', // without this the browser caches the pixel and you log one hit
  'access-control-allow-origin': '*', // harmless for a pixel; lets CSS/img load it cross-origin
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Every path is treated as a canary pixel request.
    const hit = capture(request, url);

    // Loads from your own site are expected, not a signal: serve the pixel, skip the row.
    // The response is identical either way, so the filter is invisible to a prober.
    if (isIgnoredOrigin(hit.referer, env.IGNORE_ORIGINS)) {
      return new Response(PIXEL, { headers: PIXEL_HEADERS });
    }

    // Let the DB write finish after the response is sent, so the pixel stays fast.
    if (env.DB) {
      ctx.waitUntil(logHit(env, hit).catch((err) => console.error('log failed', err)));
    } else {
      // No binding (e.g. local `wrangler dev` without --remote): log to console instead.
      console.info('hit', hit);
    }

    return new Response(PIXEL, { headers: PIXEL_HEADERS });
  },
};

// Read what Cloudflare and the request itself expose. Header values are claims
// the client makes (forgeable); the cf.* fields and cf-connecting-ip are observed
// by Cloudflare at the network/TLS layer and are much harder to fake.
function capture(request, url) {
  const cf = request.cf ?? {};
  return {
    ts: new Date().toISOString(),
    referer: request.headers.get('referer'), // null when absent (no-referer case)
    ua: request.headers.get('user-agent'),
    ip: request.headers.get('cf-connecting-ip'), // real client IP, not the socket
    lure: url.searchParams.get('lure'), // identity-in-the-URL demo: ?lure=<token>
    path: url.pathname,
    country: cf.country ?? null,
    asn: cf.asn ?? null,
    as_org: cf.asOrganization ?? null,
    tls: cf.tlsVersion ?? null,
    http: cf.httpProtocol ?? null,
    colo: cf.colo ?? null,
  };
}

// IGNORE_ORIGINS is a comma-separated list of origins, e.g.
// "https://example.com,https://www.example.com". Matching is on the Referer's
// origin (scheme + host + port), so any path on those sites is ignored. The
// Referer is a client claim: forging it can only hide a hit, never add one.
function isIgnoredOrigin(referer, list) {
  if (!referer || !list) return false;
  let origin;
  try {
    origin = new URL(referer).origin;
  } catch {
    return false; // malformed Referer: log it, it may be interesting
  }
  return list
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
    .includes(origin.toLowerCase());
}

function logHit(env, h) {
  return env.DB.prepare(
    `INSERT INTO hits
       (ts, referer, ua, ip, lure, path, country, asn, as_org, tls, http, colo)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(h.ts, h.referer, h.ua, h.ip, h.lure, h.path, h.country, h.asn, h.as_org, h.tls, h.http, h.colo)
    .run();
}
