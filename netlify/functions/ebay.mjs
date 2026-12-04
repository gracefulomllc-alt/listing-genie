// All eBay actions for Listing Genie. The app sends its eBay sign-in (refresh token) with each call;
// the app secret stays here on the server.
const API = 'https://api.ebay.com';
const MKT = 'EBAY_US';
const CAT = [{ name: 'ALL_EXCLUDING_MOTORS_VEHICLES' }];
const SCOPES = 'https://api.ebay.com/oauth/api_scope https://api.ebay.com/oauth/api_scope/sell.inventory https://api.ebay.com/oauth/api_scope/sell.account https://api.ebay.com/oauth/api_scope/sell.fulfillment';
const env = k => (globalThis.Netlify?.env?.get?.(k)) ?? process.env[k];
const out = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
const basic = () => 'Basic ' + btoa(env('EBAY_CLIENT_ID') + ':' + env('EBAY_CLIENT_SECRET'));

class EbayError extends Error { constructor(m, d) { super(m); this.details = d; } }
const errText = j => (j?.errors || []).map(e => e.longMessage || e.message).filter(Boolean).join(' • ') || j?.error_description || '';

async function userToken(auth) {
  if (auth?.at && auth.exp > Date.now() + 60000) return { token: auth.at, auth };
  const r = await fetch(API + '/identity/v1/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic() },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: auth.rt, scope: SCOPES }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new EbayError('Your eBay sign-in expired. Tap ⚙️ → Connect eBay again.', j);
  const na = { ...auth, at: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 };
  return { token: na.at, auth: na };
}
let appTok = null;
async function appToken() {
  if (appTok && appTok.exp > Date.now()) return appTok.t;
  const r = await fetch(API + '/identity/v1/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: basic() },
    body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' }),
  });
  const j = await r.json(); if (!r.ok) throw new EbayError('eBay app keys were rejected.', j);
  appTok = { t: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 }; return appTok.t;
}
async function call(token, method, path, body, extraHeaders = {}) {
  const r = await fetch(API + path, {
    method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'content-language': 'en-US', 'accept-language': 'en-US', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text(); let j = {}; try { j = text ? JSON.parse(text) : {}; } catch (_) { j = { raw: text }; }
  return { ok: r.ok, status: r.status, j, headers: r.headers };
}
async function must(token, method, path, body, what) {
  const r = await call(token, method, path, body);
  if (!r.ok) throw new EbayError(`${what}: ${errText(r.j) || ('error ' + r.status)}`, r.j);
  return r.j;
}

// ---------- one-time seller setup: policies + item location ----------
async function setup(token, p) {
  await call(token, 'POST', '/sell/account/v1/program/opt_in', { programType: 'SELLING_POLICY_MANAGEMENT' });
  const find = async (kind, listKey, name) => {
    const r = await call(token, 'GET', `/sell/account/v1/${kind}?marketplace_id=${MKT}`);
    return (r.j[listKey] || []).find(x => x.name === name);
  };
  const ensure = async (kind, listKey, idKey, body) => {
    const ex = await find(kind, listKey, body.name);
    if (ex) return ex[idKey];
    const j = await must(token, 'POST', `/sell/account/v1/${kind}`, body, 'Setting up ' + kind.replace('_', ' '));
    return j[idKey];
  };
  const fulfillmentPolicyId = await ensure('fulfillment_policy', 'fulfillmentPolicies', 'fulfillmentPolicyId', {
    name: 'Listing Genie – Calculated shipping', marketplaceId: MKT, categoryTypes: CAT,
    handlingTime: { value: 2, unit: 'DAY' },
    shippingOptions: [{ optionType: 'DOMESTIC', costType: 'CALCULATED', shippingServices: [
      { shippingCarrierCode: 'USPS', shippingServiceCode: 'USPSPriority', sortOrder: 1 },
      { shippingCarrierCode: 'UPS', shippingServiceCode: 'UPSGround', sortOrder: 2 },
    ] }],
  });
  const paymentPolicyId = await ensure('payment_policy', 'paymentPolicies', 'paymentPolicyId', {
    name: 'Listing Genie – Payment', marketplaceId: MKT, categoryTypes: CAT, immediatePay: true,
  });
  const returnPolicyId = await ensure('return_policy', 'returnPolicies', 'returnPolicyId', {
    name: 'Listing Genie – 30 day returns, buyer pays', marketplaceId: MKT, categoryTypes: CAT,
    returnsAccepted: true, returnPeriod: { value: 30, unit: 'DAY' }, returnShippingCostPayer: 'BUYER', refundMethod: 'MONEY_BACK',
  });
  const locationKey = 'listing-genie-home';
  const loc = await call(token, 'GET', `/sell/inventory/v1/location/${locationKey}`);
  if (!loc.ok) {
    await must(token, 'POST', `/sell/inventory/v1/location/${locationKey}`, {
      location: { address: { city: p.city || 'Loveland', stateOrProvince: p.state || 'CO', postalCode: p.zip, country: 'US' } },
      locationTypes: ['WAREHOUSE'], merchantLocationStatus: 'ENABLED', name: 'Listing Genie',
    }, 'Setting up your item location');
  }
  return { fulfillmentPolicyId, paymentPolicyId, returnPolicyId, locationKey };
}

// ---------- photos: upload to eBay's picture hosting ----------
async function uploadImage(token, dataUrl) {
  const [, mime, b64] = dataUrl.match(/^data:(image\/[\w+.-]+);base64,(.+)$/) || [];
  if (!b64) throw new EbayError('A photo could not be read.');
  const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const fd = new FormData(); fd.append('image', new Blob([bin], { type: mime }), 'photo.' + (mime.split('/')[1] || 'jpg'));
  const r = await fetch('https://apim.ebay.com/commerce/media/v1_beta/image/create_image_from_file', {
    method: 'POST', headers: { authorization: 'Bearer ' + token }, body: fd,
  });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (_) {}
  if (!r.ok) throw new EbayError('Photo upload to eBay failed: ' + (errText(j) || r.status), j);
  if (j.imageUrl) return j.imageUrl;
  const loc = r.headers.get('location');
  if (loc) { const g = await fetch(loc, { headers: { authorization: 'Bearer ' + token } }); const gj = await g.json(); if (gj.imageUrl) return gj.imageUrl; }
  throw new EbayError('eBay did not return a photo link.');
}

// ---------- category + required item details ----------
async function suggestCategory(q) {
  const t = await appToken();
  const r = await call(t, 'GET', `/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=${encodeURIComponent(q)}`);
  const s = (r.j.categorySuggestions || [])[0];
  if (!s) throw new EbayError('eBay could not find a category for this item. Try a clearer title.');
  return { id: s.category.categoryId, name: [...(s.categoryTreeNodeAncestors || []).map(a => a.categoryName).reverse(), s.category.categoryName].join(' > ') };
}
async function requiredAspects(categoryId) {
  const t = await appToken();
  const r = await call(t, 'GET', `/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category?category_id=${categoryId}`);
  return (r.j.aspects || []).filter(a => a.aspectConstraint?.aspectRequired).map(a => ({
    name: a.localizedAspectName, values: (a.aspectValues || []).slice(0, 40).map(v => v.localizedValue),
  }));
}

const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const html = t => '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5">' + esc(t).replace(/\n/g, '<br>') + '</div>';

async function publish(token, p) {
  const sku = String(p.sku).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 50);
  const cat = p.categoryId ? { id: p.categoryId, name: p.categoryName || '' } : await suggestCategory(p.categoryHint || p.title);
  const aspects = {};
  for (const [k, v] of Object.entries(p.aspects || {})) if (v) aspects[k] = [String(v).slice(0, 65)];
  const req = await requiredAspects(cat.id);
  const missing = req.filter(a => !Object.keys(aspects).some(k => k.toLowerCase() === a.name.toLowerCase()));
  if (missing.length) return { needAspects: missing, category: cat };

  const imageUrls = [];
  for (const im of (p.images || []).slice(0, 12)) imageUrls.push(im.startsWith('http') ? im : await uploadImage(token, im));
  if (!imageUrls.length) throw new EbayError('Add at least one photo for eBay.');

  const item = {
    availability: { shipToLocationAvailability: { quantity: p.quantity } },
    condition: p.condition || 'NEW',
    product: { title: p.title.slice(0, 80), description: p.description.slice(0, 4000), aspects, imageUrls },
    packageWeightAndSize: {
      dimensions: { length: +p.box.l, width: +p.box.w, height: +p.box.h, unit: 'INCH' },
      weight: { value: +p.weightLbs, unit: 'POUND' },
    },
  };
  const put = await call(token, 'PUT', `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`, item);
  if (!put.ok) throw new EbayError('Saving the item: ' + (errText(put.j) || put.status), put.j);

  const offer = {
    sku, marketplaceId: MKT, format: 'FIXED_PRICE', availableQuantity: p.quantity, categoryId: cat.id,
    listingDescription: html(p.description), merchantLocationKey: p.setup.locationKey,
    listingPolicies: { fulfillmentPolicyId: p.setup.fulfillmentPolicyId, paymentPolicyId: p.setup.paymentPolicyId, returnPolicyId: p.setup.returnPolicyId },
    pricingSummary: { price: { value: Number(p.price).toFixed(2), currency: 'USD' } },
  };
  let offerId;
  const existing = await call(token, 'GET', `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}&marketplace_id=${MKT}`);
  if (existing.ok && existing.j.offers?.length) {
    offerId = existing.j.offers[0].offerId;
    await must(token, 'PUT', `/sell/inventory/v1/offer/${offerId}`, offer, 'Updating the offer');
  } else {
    offerId = (await must(token, 'POST', '/sell/inventory/v1/offer', offer, 'Creating the offer')).offerId;
  }
  const pub = await must(token, 'POST', `/sell/inventory/v1/offer/${offerId}/publish`, {}, 'Publishing');
  return { sku, offerId, listingId: pub.listingId, url: 'https://www.ebay.com/itm/' + pub.listingId, category: cat, imageUrls };
}

async function updatePrice(token, p) {
  const r = await must(token, 'POST', '/sell/inventory/v1/bulk_update_price_quantity', {
    requests: [{ offers: [{ offerId: p.offerId, availableQuantity: p.quantity, price: { value: Number(p.price).toFixed(2), currency: 'USD' } }] }],
  }, 'Updating price');
  const bad = (r.responses || []).find(x => x.statusCode >= 400);
  if (bad) throw new EbayError('Updating price: ' + errText(bad), bad);
  return { ok: true };
}

async function sales(token, p) {
  const since = new Date(Date.now() - (p.days || 30) * 864e5).toISOString();
  const j = await must(token, 'GET', `/sell/fulfillment/v1/order?filter=${encodeURIComponent(`creationdate:[${since}..]`)}&limit=200`, undefined, 'Checking sales');
  const lines = [];
  for (const o of j.orders || []) {
    if (o.orderPaymentStatus && !/PAID/.test(o.orderPaymentStatus)) continue;
    for (const li of o.lineItems || []) {
      if (!li.sku) continue;
      lines.push({ lineItemId: li.lineItemId, orderId: o.orderId, sku: li.sku, quantity: li.quantity,
        total: Number(li.lineItemCost?.value || 0), date: o.creationDate, title: li.title });
    }
  }
  return { lines };
}

export default async (req) => {
  if (req.method !== 'POST') return out({ error: 'POST only' }, 405);
  if (!env('EBAY_CLIENT_ID') || !env('EBAY_CLIENT_SECRET')) return out({ error: 'eBay keys are not set up on Netlify yet.' }, 500);
  let p; try { p = await req.json(); } catch (_) { return out({ error: 'bad request' }, 400); }
  try {
    if (!p.auth?.rt) throw new EbayError('Connect your eBay account first (⚙️ → Connect eBay).');
    const { token, auth } = await userToken(p.auth);
    let result;
    if (p.action === 'setup') result = await setup(token, p);
    else if (p.action === 'publish') result = await publish(token, p);
    else if (p.action === 'price') result = await updatePrice(token, p);
    else if (p.action === 'sales') result = await sales(token, p);
    else if (p.action === 'image') result = { url: await uploadImage(token, p.image) };
    else if (p.action === 'ping') result = { ok: true };
    else throw new EbayError('Unknown action');
    return out({ ...result, auth });
  } catch (e) {
    return out({ error: e.message, details: e.details || null }, 200);
  }
};
