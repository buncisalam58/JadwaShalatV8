// Worker depan: halaman admin (PWA), API akun, dan jembatan ke TV.
import { Hub } from './hub.js';
import { Relay } from './relay.js';
import { UI } from './ui.js';
import { b64u, unb64u, hmac, safeEqual } from './crypto.js';

export { Hub, Relay };

const enc = new TextEncoder();
const MAX_JSON = 20000;
const MAX_UPLOAD = 25 * 1024 * 1024;

// ---- yang boleh diteruskan ke TV (TV juga memeriksa daftar yang sama) ----
const GET_OK = [/^\/bo$/, /^\/shared\.js$/, /^\/(logo|bg)-default\.svg$/, /^\/media\/[A-Za-z0-9_-]+\.[A-Za-z0-9]{2,5}$/, /^\/api\/(ping|state|config|me|media)$/];
const POST_OK = [/^\/api\/(config|upload|command)$/];
const allowed = (m, p) => (m === 'GET' || m === 'HEAD' ? GET_OK : m === 'POST' ? POST_OK : []).some((r) => r.test(p));

const CSP_APP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const CSP_BO = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' https://geocoding-api.open-meteo.com https://api.open-meteo.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function secure(res, csp) {
  const h = new Headers(res.headers);
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'no-referrer');
  h.set('X-Frame-Options', 'DENY');
  h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (csp && !h.has('Content-Security-Policy')) h.set('Content-Security-Policy', csp);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h, webSocket: res.webSocket });
}
const jres = (obj, status = 200, extra) => Response.json(obj, { status, headers: { 'Cache-Control': 'no-store', ...(extra || {}) } });

function cookies(request) {
  const out = {};
  for (const part of (request.headers.get('Cookie') || '').split(/;\s*/)) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i)] = part.slice(i + 1); }
  return out;
}
function cookieNames(url) { const sec = url.protocol === 'https:'; return { sid: sec ? '__Host-sid' : 'sid', dev: sec ? '__Host-dev' : 'dev', sec }; }
function setCookie(name, value, url, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}; Max-Age=${maxAge}`;
}

async function hub(env, op, data) {
  const stub = env.HUB.get(env.HUB.idFromName('main'));
  const r = await stub.fetch('https://hub/rpc', { method: 'POST', body: JSON.stringify({ op, ...data }) });
  const j = await r.json();
  return { status: r.status, body: j };
}
const relay = (env, id) => env.RELAY.get(env.RELAY.idFromName(id));

async function readJson(request) {
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_JSON) throw Object.assign(new Error('Permintaan terlalu besar'), { status: 413 });
  const t = await request.text();
  if (t.length > MAX_JSON) throw Object.assign(new Error('Permintaan terlalu besar'), { status: 413 });
  try { return t ? JSON.parse(t) : {}; } catch (e) { throw Object.assign(new Error('JSON tidak valid'), { status: 400 }); }
}

export default {
  async fetch(request, env, ctx) {
    try { return await route(request, env, ctx); }
    catch (e) {
      const status = e && e.status || 500;
      if (status === 500) console.log('error', e && e.stack || e);
      return secure(jres({ error: status === 500 ? 'Kesalahan server' : e.message }, status));
    }
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const p = url.pathname;
  const m = request.method;

  if (p === '/') return Response.redirect(url.origin + '/c/', 302);
  if (p === '/c') return Response.redirect(url.origin + '/c/', 301);
  if (p.startsWith('/c/api/')) return secure(await api(request, env, ctx, url));
  if (p.startsWith('/c/')) return secure(staticFile(p.slice(3) || 'index.html'), CSP_APP);
  if (p === '/d/ticket') return secure(await deviceTicket(request, env, url));
  if (p === '/d/ws') return deviceSocket(request, env, url);
  if (allowed(m, p)) return adminProxy(request, env, ctx, url);
  return secure(jres({ error: 'tidak ditemukan' }, 404));
}

function staticFile(name) {
  const key = name === '' ? 'index.html' : name;
  const f = Object.prototype.hasOwnProperty.call(UI, key) ? UI[key] : null;
  if (!f) return jres({ error: 'tidak ditemukan' }, 404);
  const body = f.b64 ? Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)) : f.body;
  return new Response(body, { headers: { 'Content-Type': f.type, 'Cache-Control': 'no-cache' } });
}

// =============================================================== API akun & perangkat
const PUBLIC_CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };

async function api(request, env, ctx, url) {
  const name = url.pathname.slice('/c/api/'.length);
  const m = request.method;
  const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
  const ua = request.headers.get('User-Agent') || '';
  const ck = cookieNames(url);
  const sid = cookies(request)[ck.sid] || '';

  // ---- publik, dipanggil dari Back Office lokal (lintas asal) ----
  if (name === 'pair/claim') {
    if (m === 'OPTIONS') return new Response(null, { status: 204, headers: PUBLIC_CORS });
    if (m !== 'POST') return jres({ error: 'method' }, 405);
    const b = await readJson(request);
    const r = await hub(env, 'pairClaim', { code: b.code, ip });
    delete r.body.sid;
    return jres(r.body, r.status, PUBLIC_CORS);
  }

  // ---- perlindungan CSRF untuk semua permintaan yang mengubah data ----
  if (m !== 'GET' && m !== 'HEAD') {
    const origin = request.headers.get('Origin');
    if (origin !== url.origin || request.headers.get('X-BO') !== '1') return jres({ error: 'Permintaan ditolak (asal tidak sah)' }, 403);
  }
  const body = m === 'POST' ? await readJson(request) : {};
  const call = async (op, extra) => { const r = await hub(env, op, { ...body, sid, ip, ua, ...extra }); return jres(r.body, r.status); };

  switch (`${m} ${name}`) {
    case 'GET state': {
      const st = await hub(env, 'state', {});
      let user = null;
      if (sid) { const s = await hub(env, 'session', { sid }); user = s.body.user || null; }
      return jres({ hasUsers: st.body.hasUsers, user });
    }
    case 'POST setup': return call('setup');
    case 'POST join': return call('join');
    case 'POST login': return call('login');
    case 'POST enroll': return call('enroll');
    case 'POST verify2fa': case 'POST recover': {
      const r = await hub(env, name === 'recover' ? 'recover' : 'verify2fa', { ...body, ip, ua });
      if (!r.body.ok) return jres(r.body, r.status);
      const { sid: newSid, ...rest } = r.body;
      return jres(rest, 200, { 'Set-Cookie': setCookie(ck.sid, newSid, url, 7 * 86400) });
    }
    case 'POST logout': {
      await hub(env, 'logout', { sid });
      const h = new Headers({ 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
      h.append('Set-Cookie', setCookie(ck.sid, '', url, 0)); h.append('Set-Cookie', setCookie(ck.dev, '', url, 0));
      return new Response('{"ok":true}', { headers: h });
    }
    case 'GET sessions': return call('sessions');
    case 'POST sessions/revoke': return call('revoke');
    case 'POST password': return call('password');
    case 'POST recovery/new': return call('recoveryNew');
    case 'POST invite': return call('invite');
    case 'GET users': return call('users');
    case 'POST users/set': return call('userSet');
    case 'GET audit': return call('audit');
    case 'POST devices/pair': return call('pairCreate');
    case 'POST devices/rename': return call('deviceRename');
    case 'POST devices/delete': {
      const r = await hub(env, 'deviceDelete', { sid, id: body.id, ip });
      if (r.body.ok && body.id) { try { await relay(env, body.id).fetch('https://relay/kick'); } catch (e) { /* abaikan */ } }
      return jres(r.body, r.status);
    }
    case 'POST devices/select': {
      const r = await hub(env, 'deviceOwns', { sid, id: body.id });
      if (!r.body.ok) return jres(r.body, r.status);
      if (!r.body.exists) return jres({ error: 'TV tidak ditemukan' }, 404);
      return jres({ ok: true }, 200, { 'Set-Cookie': setCookie(ck.dev, encodeURIComponent(body.id), url, 86400) });
    }
    case 'GET devices': {
      const r = await hub(env, 'devices', { sid });
      if (!r.body.ok) return jres(r.body, r.status);
      const list = await Promise.all(r.body.devices.map(async (d) => {
        try { const s = await (await relay(env, d.id).fetch('https://relay/status')).json(); return { ...d, ...s }; }
        catch (e) { return { ...d, online: false }; }
      }));
      return jres({ ok: true, devices: list });
    }
    default: return jres({ error: 'tidak ditemukan' }, 404);
  }
}

// =============================================================== sambungan TV
async function ticketSig(env, id, exp) { return b64u(await hmac(env.PEPPER + ':ticket', `${id}.${exp}`)); }

async function deviceTicket(request, env, url) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return jres({ error: 'method' }, 405, cors);
  const b = await readJson(request);
  const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
  const r = await hub(env, 'deviceAuth', { id: b.id, secret: b.secret, ip });
  if (!r.body.ok) return jres({ error: r.body.error }, r.status, cors);
  const exp = Date.now() + 60000;
  const ticket = `${b.id}.${exp}.${await ticketSig(env, b.id, exp)}`;
  return jres({ ok: true, ticket, name: r.body.name, ws: `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}/d/ws` }, 200, cors);
}

async function deviceSocket(request, env, url) {
  if (request.headers.get('Upgrade') !== 'websocket') return secure(jres({ error: 'butuh websocket' }, 426));
  const t = (url.searchParams.get('t') || '').split('.');
  if (t.length !== 3) return secure(jres({ error: 'tiket tidak valid' }, 401));
  const [id, exp, sig] = t;
  if (Number(exp) < Date.now() || !safeEqual(sig, await ticketSig(env, id, exp))) return secure(jres({ error: 'tiket tidak valid' }, 401));
  const ex = await hub(env, 'deviceExists', { id });
  if (!ex.body.exists) return secure(jres({ error: 'TV sudah dihapus' }, 401));
  return relay(env, id).fetch('https://relay/ws', request);
}

// =============================================================== jembatan admin -> TV
async function adminProxy(request, env, ctx, url) {
  const ck = cookieNames(url);
  const jar = cookies(request);
  const devId = decodeURIComponent(jar[ck.dev] || '');
  const m = request.method;
  const p = url.pathname;

  const auth = await hub(env, 'proxyAuth', { sid: jar[ck.sid] || '', id: devId });
  if (!auth.body.ok) return secure(p === '/bo' ? Response.redirect(url.origin + '/c/', 302) : jres({ error: auth.body.error }, auth.status));
  if (!devId || !auth.body.exists) return secure(p === '/bo' ? Response.redirect(url.origin + '/c/', 302) : jres({ error: 'Pilih TV dulu di aplikasi remote' }, 409));

  if (m === 'POST') {
    // tulis: wajib asal sama + header khusus (anti CSRF) dan batas ukuran
    if (request.headers.get('Origin') !== url.origin || request.headers.get('X-BO') !== '1') return secure(jres({ error: 'Permintaan ditolak (asal tidak sah)' }, 403));
    const len = Number(request.headers.get('Content-Length') || 0);
    if (p === '/api/upload' && len > MAX_UPLOAD) return secure(jres({ error: 'Lewat Internet maksimal 25 MB. Untuk file besar, unggah dari WiFi masjid.' }, 413));
    if (p !== '/api/upload' && len > 2 * 1024 * 1024) return secure(jres({ error: 'Terlalu besar' }, 413));
  }

  const head = { m, p: (p === '/bo' ? '/bo.html' : p) + url.search, h: {} };
  const range = request.headers.get('Range'); if (range) head.h.range = range;
  const ct = request.headers.get('Content-Type'); if (ct && m === 'POST') head.h['content-type'] = ct;

  let res;
  try {
    res = await relay(env, devId).fetch('https://relay/proxy', { method: 'POST', headers: { 'X-Relay': JSON.stringify(head) }, body: m === 'POST' ? request.body : null });
  } catch (e) { return secure(jres({ error: 'TV tidak terjangkau' }, 502)); }

  if (m === 'POST') {
    const sid = jar[ck.sid];
    ctx.waitUntil(hub(env, 'auditAdd', { sid, action: 'tv_ubah', detail: `${devId.slice(0, 6)} ${p}`, ip: request.headers.get('CF-Connecting-IP') || '' }));
  }
  const h = new Headers();
  for (const k of ['content-type', 'content-range', 'accept-ranges', 'content-length']) { const v = res.headers.get(k); if (v) h.set(k, v); }
  h.set('Cache-Control', 'no-store');

  if (p === '/bo' && res.status === 200) {
    let html = await res.text();
    const bar = '<a href="/c/" style="position:fixed;z-index:9999;left:8px;bottom:8px;background:#0c5a37;color:#f6d366;border:2px solid #e9bd3f;border-radius:20px;padding:8px 14px;font:700 14px sans-serif;text-decoration:none;box-shadow:0 2px 8px rgba(0,0,0,.4)">&#9664; Remote</a>';
    html = html.replace(/<head[^>]*>/i, (x) => x + '<script>window.BO_REMOTE=1;</script>').replace(/<body[^>]*>/i, (x) => x + bar);
    h.delete('content-length'); h.set('Content-Type', 'text/html; charset=utf-8');
    return secure(new Response(html, { status: 200, headers: h }), CSP_BO);
  }
  // file unggahan dianggap tidak tepercaya: tidak boleh menjalankan skrip di asal ini
  return secure(new Response(res.body, { status: res.status, headers: h }), p.startsWith('/media/') ? 'sandbox; default-src \'none\'' : "default-src 'none'; sandbox");
}
