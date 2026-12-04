// Fetches a public image so the app can save it (browsers block this directly).
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const bad = h => /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1|172\.(1[6-9]|2\d|3[01])\.)/i.test(h) || !h.includes('.');

export default async (req) => {
  let u;
  try { u = new URL(new URL(req.url).searchParams.get('u')); } catch (_) { return new Response('bad url', { status: 400 }); }
  if (!/^https?:$/.test(u.protocol) || bad(u.hostname)) return new Response('not allowed', { status: 400 });
  try {
    const r = await fetch(u, { headers: { 'user-agent': UA, accept: 'image/avif,image/webp,image/*,*/*;q=0.8', referer: u.origin + '/' }, redirect: 'follow' });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !type.startsWith('image/')) return new Response('not an image', { status: 502 });
    const buf = await r.arrayBuffer();
    if (buf.byteLength > 6_000_000) return new Response('too big', { status: 413 });
    return new Response(buf, { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400' } });
  } catch (e) { return new Response('fetch failed', { status: 502 }); }
};
