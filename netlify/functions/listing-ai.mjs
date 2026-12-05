// Photo → listing, run on the server with the user's free Gemini key.
// step=identify: look at photos, return product facts.  step=price: free Google-search price check.
const API = 'https://generativelanguage.googleapis.com/v1beta/models/';
const env = k => (globalThis.Netlify?.env?.get?.(k)) ?? process.env[k];
const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
const DEFAULT_MODELS = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite'];

function cfg(m, extra) {
  const c = { temperature: 0.2, ...extra };
  if (/2\.5/.test(m)) c.thinkingConfig = { thinkingBudget: 0 };
  return c;
}
async function gemini(key, models, body, ms) {
  let last = '';
  const t0 = Date.now();
  for (const m of models) {
    const left = ms - (Date.now() - t0); if (left < 1500) break;
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), left);
    try {
      const r = await fetch(API + m + ':generateContent?key=' + encodeURIComponent(key), {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ ...body, generationConfig: cfg(m, body.generationConfig) }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        const c = j.candidates?.[0];
        const text = (c?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
        if (text) return { text, model: m, grounding: c.groundingMetadata };
        last = 'empty answer'; continue;
      }
      const msg = j.error?.message || ('error ' + r.status);
      if (r.status === 400 && /API key/i.test(msg)) throw Object.assign(new Error('Your Google key was rejected. Tap ⚙️ and paste it again.'), { fatal: true });
      last = r.status === 429 ? 'Google free limit reached – wait a minute and try again.' : msg;
    } catch (e) { if (e.fatal) throw e; last = e.name === 'AbortError' ? 'Google took too long.' : e.message; }
    finally { clearTimeout(timer); }
  }
  throw new Error(last || 'Google AI did not answer.');
}
const parse = t => { const m = String(t).match(/\{[\s\S]*\}/); if (!m) throw new Error('AI answer was not readable.'); return JSON.parse(m[0]); };

const IDENTIFY = (p) => `You are an expert reseller writing Facebook Marketplace and eBay listings.
Look closely at the photo(s). Read every label, model number, sticker and box text. Identify the EXACT product.
Seller says: condition "${p.condition}", quantity ${p.qty}, notes "${p.notes || 'none'}".
Return ONLY JSON:
{
 "item_name": "full product name with brand, model line and size",
 "brand": "", "model": "exact model number ONLY if visible or certain, else empty",
 "category": "short category, e.g. Ceiling Fan, Chest Freezer, Bathroom Vanity",
 "dims": ["2-3 bullets with real measurements (W x H x D inches), cutout/rough-in, weight, power needs – ONLY numbers you can read or are sure of for this exact model"],
 "features": ["3-4 short bullets: capacity, key features, finish/color, what makes it desirable"],
 "included": ["what comes with it, if a set/kit; else empty array"],
 "condition_notes": ["1-2 short honest notes based on the photos and the seller's condition, e.g. 'Box opened, item unused' or 'Light scuffs on frame'"],
 "fb_title": "Facebook title under 60 chars, e.g. 'Kohler Highline Chair-Height Toilet – NEW'",
 "ebay_title": "eBay keyword title, max 80 chars",
 "search_query": "best words to search stores for this exact item",
 "shippable": true or false (false for furniture, appliances, vanities, anything over ~50 lbs or very bulky),
 "est_weight_lbs": number, "est_box_in": [length,width,height],
 "item_specifics": {"Brand":"", "Model":"", "Type":"", "Color":""},
 "retail_guess": number (typical new price in USD),
 "price_fair": number, "price_quick": number, "price_high": number (fair local resale prices for this condition, realistic, based on what similar items SELL for used/open-box)
}`;

const PRICE = (p) => `Search the web for current prices of: "${p.item}"${p.model ? ' (model ' + p.model + ')' : ''}.
1) The current NEW price at Lowe's, Home Depot, Walmart, Amazon, Best Buy or the brand.
2) What it sells for used / open-box (eBay sold listings, Facebook Marketplace).
Condition of the seller's item: ${p.condition}.
Reply with ONLY JSON:
{"retail_price": number or null, "store": "store name", "used_low": number or null, "used_high": number or null,
 "price_fair": number, "price_quick": number, "price_high": number,
 "note": "one short sentence on where the new price came from"}`;

export default async (req) => {
  if (req.method !== 'POST') return out({ error: 'POST only' }, 405);
  let p; try { p = await req.json(); } catch (_) { return out({ error: 'bad request' }, 400); }
  const key = (p.key || env('GEMINI_API_KEY') || '').trim();
  if (!key) return out({ error: 'Add your free Google key first (⚙️).' });
  const models = [...new Set([...(p.models || []), ...DEFAULT_MODELS])].slice(0, 5);
  try {
    if (p.step === 'identify') {
      const parts = [{ text: IDENTIFY(p) }, ...(p.images || []).slice(0, 4).map(d => ({ inline_data: { mime_type: 'image/jpeg', data: d.replace(/^data:[^,]+,/, '') } }))];
      const r = await gemini(key, models, { contents: [{ role: 'user', parts }], generationConfig: { responseMimeType: 'application/json' } }, 9000);
      return out({ ...parse(r.text), aiModel: r.model });
    }
    if (p.step === 'price') {
      const r = await gemini(key, models, { contents: [{ role: 'user', parts: [{ text: PRICE(p) }] }], tools: [{ google_search: {} }] }, 9000);
      const d = parse(r.text);
      d.sources = (r.grounding?.groundingChunks || []).map(g => g.web).filter(Boolean).slice(0, 4);
      return out({ ...d, aiModel: r.model });
    }
    return out({ error: 'unknown step' }, 400);
  } catch (e) { return out({ error: e.message }); }
};
