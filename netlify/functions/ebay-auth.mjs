// eBay sign-in: /.netlify/functions/ebay-auth?step=start  →  eBay  →  ?code=... back here
const SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.account',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
].join(' ');
const env = k => (globalThis.Netlify?.env?.get?.(k)) ?? process.env[k];

export default async (req) => {
  const url = new URL(req.url);
  const id = env('EBAY_CLIENT_ID'), secret = env('EBAY_CLIENT_SECRET'), runame = env('EBAY_RUNAME');
  const home = url.origin + '/';
  if (!id || !secret || !runame) return Response.redirect(home + '#ebayerr=' + encodeURIComponent('eBay keys are not set up on Netlify yet.'), 302);

  const code = url.searchParams.get('code');
  if (!code) {
    if (url.searchParams.get('error')) return Response.redirect(home + '#ebayerr=' + encodeURIComponent('eBay sign-in was cancelled.'), 302);
    const go = new URL('https://auth.ebay.com/oauth2/authorize');
    go.search = new URLSearchParams({ client_id: id, redirect_uri: runame, response_type: 'code', scope: SCOPES, prompt: 'login' }).toString();
    return Response.redirect(go.toString(), 302);
  }
  const r = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ' + btoa(id + ':' + secret) },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: runame }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.refresh_token) return Response.redirect(home + '#ebayerr=' + encodeURIComponent('eBay sign-in failed: ' + (j.error_description || j.error || r.status)), 302);
  const pack = btoa(JSON.stringify({ rt: j.refresh_token, at: j.access_token, exp: Date.now() + (j.expires_in - 120) * 1000 }));
  return Response.redirect(home + '#ebay=' + encodeURIComponent(pack), 302);
};
