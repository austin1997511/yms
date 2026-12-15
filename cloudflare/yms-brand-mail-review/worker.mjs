// Review-only routing prototype. The Worker entry point is unconditionally disabled.
const PATH = '/v1/brand-mail';
const KEYS = 'https://www.googleapis.com/oauth2/v3/certs';
const MAX_BODY = 32768;
const encoder = new TextEncoder();
const opaque = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const text = (v, max) => typeof v === 'string' && !!v.trim() && v.length <= max;
const strict = (v, keys) => !!v && Object.getPrototypeOf(v) === Object.prototype && Object.keys(v).every(k => keys.includes(k));
const email = value => typeof value === 'string' && /^[A-Za-z0-9._+%-]{1,128}@gmail\.com$/.test(value);
const actions = new Map([
  ['list', [['unread','pageToken'], p => (p.unread === undefined || typeof p.unread === 'boolean') && (p.pageToken === undefined || (text(p.pageToken,512) && /^[A-Za-z0-9._~-]+$/.test(p.pageToken)))]],
  ['open', [['id'], p => opaque(p.id)]],
  ['read', [['id'], p => opaque(p.id)]],
  ['unread', [['id'], p => opaque(p.id)]],
  ['trash', [['id'], p => opaque(p.id)]],
  ['prepareReply', [['id', 'body'], p => opaque(p.id) && text(p.body, 7000)]],
  ['confirmReply', [['confirmation'], p => text(p.confirmation, 512) && /^[A-Za-z0-9._~-]+$/.test(p.confirmation)]],
]);

function reply(status, data, origin) {
  const headers = new Headers({'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin'});
  if (origin) headers.set('Access-Control-Allow-Origin', origin);
  if (status === 204) {
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'authorization, content-type');
    return new Response(null, {status, headers});
  }
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), {status, headers});
}
function decode(s) {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
const parsePart = part => JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(decode(part)));
async function smallJson(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > MAX_BODY) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let size = 0, body = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      size += value.byteLength;
      if (size > MAX_BODY) { await reader.cancel(); return null; }
      body += decoder.decode(value, {stream:true});
    }
  } catch { return null; }
}
function config(options) {
  try {
    const {origin,audience,members} = options;
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin || !/^[\w-]+\.apps\.googleusercontent\.com$/.test(audience)) return null;
    if (!Array.isArray(members) || members.length !== 3 || !members.every(m => strict(m, ['email','sub']) && email(m.email) && opaque(m.sub))) return null;
    if (new Set(members.map(m => m.email.toLowerCase())).size !== 3 || new Set(members.map(m => m.sub)).size !== 3) return null;
    return {origin,audience,allow:new Map(members.map(m => [m.sub, m.email.toLowerCase()]))};
  } catch { return null; }
}
async function identity(auth, cfg, fetchKeys, now) {
  try {
    if (!auth || auth.length > 10000) return null;
    const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(auth);
    if (!match) return null;
    const [, h,p,s] = match, head = parsePart(h), claim = parsePart(p);
    if (!strict(head,['alg','kid','typ']) || head.alg !== 'RS256' || !opaque(head.kid) || (head.typ !== undefined && head.typ !== 'JWT')) return null;
    if (!['https://accounts.google.com','accounts.google.com'].includes(claim.iss) || claim.aud !== cfg.audience || (claim.azp !== undefined && claim.azp !== cfg.audience)) return null;
    if (!Number.isSafeInteger(claim.exp) || !Number.isSafeInteger(claim.iat) || claim.exp <= now || claim.iat > now + 30 || claim.exp <= claim.iat || claim.exp - claim.iat > 3700) return null;
    if (claim.nbf !== undefined && (!Number.isSafeInteger(claim.nbf) || claim.nbf > now)) return null;
    if (!opaque(claim.sub) || !email(claim.email) || claim.email_verified !== true || cfg.allow.get(claim.sub) !== claim.email.toLowerCase()) return null;
    const response = await fetchKeys(KEYS, {redirect:'error', signal:AbortSignal.timeout(5000)});
    if (!response.ok) return null;
    const {keys} = await response.json();
    if (!Array.isArray(keys) || keys.length > 32) return null;
    const matches = keys.filter(k => k?.kid === head.kid);
    if (matches.length !== 1) return null;
    const key = matches[0];
    if (key.kty !== 'RSA' || key.alg !== 'RS256' || key.use !== 'sig' || typeof key.n !== 'string' || decode(key.n).byteLength < 256) return null;
    const algorithm = {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'};
    const imported = await crypto.subtle.importKey('jwk', key, algorithm, false, ['verify']);
    if (!await crypto.subtle.verify(algorithm, imported, decode(s), encoder.encode(h+'.'+p))) return null;
    return Object.freeze({sub:claim.sub});
  } catch { return null; }
}

// Deliberately no environment parsing, Gmail adapter, secret binding, or deployment config.
// Injectable interfaces are for fixture tests and later isolated review.
export function createFixtureHandler(options, {backend, fetchKeys=globalThis.fetch, clock=()=>Math.floor(Date.now()/1000)} = {}) {
  const cfg = config(options), enabled = options?.enabled === true;
  return async (request) => {
    const fail = (status, code, allowedOrigin) => reply(status,{ok:false,error:code},allowedOrigin);
    if (!cfg || !enabled || typeof backend !== 'function' || new URL(request.url).pathname !== PATH || new URL(request.url).search) return fail(404,'not_found');
    const origin = request.headers.get('Origin');
    if (origin !== cfg.origin) return fail(403,'forbidden');
    if (request.method === 'OPTIONS') {
      const headers = (request.headers.get('Access-Control-Request-Headers') || '').trim().toLowerCase().split(/\s*,\s*/);
      if (request.headers.get('Access-Control-Request-Method') !== 'POST' || headers.some(h => !['authorization','content-type'].includes(h))) return fail(403,'forbidden');
      return reply(204,null,origin);
    }
    if (request.method !== 'POST') return fail(405,'method_not_allowed',origin);
    const actor = await identity(request.headers.get('Authorization'),cfg,fetchKeys,clock());
    if (!actor) return fail(401,'reauth_required',origin);
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type') || '')) return fail(415,'unsupported_media_type',origin);
    const payload = await smallJson(request);
    if (!strict(payload,['action','params'])) return fail(400,'invalid_request',origin);
    const rule = actions.get(payload.action);
    if (!rule || !strict(payload.params,rule[0]) || !rule[1](payload.params)) return fail(400,'invalid_request',origin);
    try {
      // Staff bearer, Origin, request headers, owner ID and arbitrary Gmail operations are never forwarded.
      const result = await backend(Object.freeze({actor, action:payload.action, params:Object.freeze(payload.params)}));
      if (result?.code === 'stale' && payload.action === 'confirmReply') return fail(409,'refresh_confirmation',origin);
      if (result?.code === 'reauth_required') return fail(401,'reauth_required',origin);
      if (result?.ok !== true) return fail(503,'mail_unavailable',origin);
      return reply(200,{ok:true,data:result.data ?? null},origin);
    } catch { return fail(503,'mail_unavailable',origin); }
  };
}

export default {fetch:() => reply(404,{ok:false,error:'not_found'})};
