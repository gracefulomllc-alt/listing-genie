// Finds product photos for a search phrase. Tries Bing Images, then DuckDuckGo.
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } });
const decode = s => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function bing(q) {
  const r = await fetch('https://www.bing.com/images/search?form=HDRSC2&first=1&q=' + encodeURIComponent(q), {
    headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', accept: 'text/html' }
  });
  if (!r.ok) throw new Error('bing ' + r.status);
  const html = await r.text();
  const out = [];
  for (const m of html.matchAll(/\sm="(\{[^"]*?murl[^"]*?\})"/g)) {
    try {
      const d = JSON.parse(decode(m[1]));
      if (d.murl) out.push({ url: d.murl, thumb: d.turl || d.murl, title: d.t || '', source: d.purl || '' });
    } catch (_) {}
    if (out.length >= 16) break;
  }
  return out;
}

async function ddg(q) {
  const h = { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' };
  const r1 = await fetch('https://duckduckgo.com/?iax=images&ia=images&q=' + encodeURIComponent(q), { headers: h });
  const t = await r1.text();
  const vqd = (t.match(/vqd=["']?([\d-]+)/) || [])[1];
  if (!vqd) throw new Error('ddg token');
  const r2 = await fetch(`https://duckduckgo.com/i.js?l=us-en&o=json&f=,,,,,&p=1&q=${encodeURIComponent(q)}&vqd=${vqd}`, { headers: { ...h, referer: 'https://duckduckgo.com/' } });
  const j = await r2.json();
  return (j.results || []).slice(0, 16).map(x => ({ url: x.image, thumb: x.thumbnail || x.image, title: x.title || '', source: x.url || '' }));
}

export default async (req) => {
  const q = (new URL(req.url).searchParams.get('q') || '').trim().slice(0, 150);
  if (!q) return json({ error: 'missing q' }, 400);
  const errors = [];
  for (const fn of [bing, ddg]) {
    try {
      let images = await fn(q);
      if (images.length) {
        const lw = x => /lowes\.com/i.test(x.url + ' ' + x.source) ? 0 : 1;
        images = images.map((x, i) => ({ ...x, i })).sort((a, b) => lw(a) - lw(b) || a.i - b.i);
        return json({ q, images });
      }
      errors.push(fn.name + ': none');
    }
    catch (e) { errors.push(fn.name + ': ' + e.message); }
  }
  return json({ q, images: [], errors }, 200);
};
