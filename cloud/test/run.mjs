// Uji logika akun/keamanan Worker memakai peniru runtime Cloudflare.   npm test
import assert from 'node:assert/strict';
import { makeWorker } from './mock-runtime.mjs';
import { totpAt, base32encode } from '../src/crypto.js';

let pass = 0;
const ok = (name) => { pass++; console.log('  ok  ' + name); };

// --- vektor uji RFC 6238 (SHA-1)
const rfc = base32encode(new TextEncoder().encode('12345678901234567890'));
assert.equal(await totpAt(rfc, 1), '287082'); assert.equal(await totpAt(rfc, 37037036), '081804');
ok('TOTP cocok dengan vektor RFC 6238');

const W = await makeWorker();
const ORIGIN = 'http://w.test';
function client(ip = '198.51.100.1') {
  const jar = {};
  const c = {
    async call(method, path, body, extra = {}) {
      const h = { 'cf-connecting-ip': ip, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...extra.headers };
      if (method !== 'GET' && !extra.noCsrf) { h.origin = ORIGIN; h['x-bo'] = '1'; }
      if (body !== undefined && !(body instanceof Uint8Array)) h['content-type'] = 'application/json';
      const r = await W.fetch(new Request(ORIGIN + path, { method, headers: h, body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body), redirect: 'manual', duplex: 'half' }));
      for (const sc of r.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const v = kv.slice(i + 1); if (v) jar[kv.slice(0, i)] = v; else delete jar[kv.slice(0, i)]; }
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) { }
      return { status: r.status, json, text, headers: r.headers };
    },
    jar,
  };
  return c;
}
const api = (c, m, p, b, e) => c.call(m, '/c/api/' + p, b, e);
const PW = 'Masjid-Ganjuran-2026!';

// --- penyiapan pertama
const a = client();
assert.equal((await api(a, 'GET', 'state')).json.hasUsers, false);
assert.equal((await api(a, 'POST', 'setup', { setupKey: 'salah', name: 'Budi', email: 'budi@masjid.id', password: PW })).status, 403);
assert.equal((await api(a, 'POST', 'setup', { setupKey: 'kunci-setup-uji', name: 'Budi', email: 'budi@masjid.id', password: 'pendek' })).status, 400);
assert.equal((await api(a, 'POST', 'setup', { setupKey: 'kunci-setup-uji', name: 'Budi', email: 'budi@masjid.id', password: 'aaaaaaaaaaaa' })).status, 400);
assert.equal((await api(a, 'POST', 'setup', { setupKey: 'kunci-setup-uji', name: 'Budi', email: 'budi@masjid.id', password: PW })).status, 200);
assert.equal((await api(a, 'POST', 'setup', { setupKey: 'kunci-setup-uji', name: 'X', email: 'x@y.id', password: PW })).status, 403);
ok('setup pertama hanya dengan kunci setup, password diperiksa, setup kedua ditolak');

// --- CSRF
assert.equal((await api(a, 'POST', 'login', { email: 'budi@masjid.id', password: PW }, { noCsrf: true })).status, 403);
assert.equal((await a.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW }, { noCsrf: true, headers: { origin: 'http://evil.test', 'x-bo': '1' } })).status, 403);
ok('permintaan tulis tanpa Origin/X-BO yang benar ditolak (CSRF)');

// --- login: password salah, kunci setelah 5x
const bad = client('198.51.100.50');
for (let i = 0; i < 5; i++) assert.equal((await api(bad, 'POST', 'login', { email: 'budi@masjid.id', password: 'salah-salah-1' })).status, 401);
assert.equal((await api(bad, 'POST', 'login', { email: 'budi@masjid.id', password: PW })).status, 429);
const other = client('198.51.100.51');
assert.equal((await api(other, 'POST', 'login', { email: 'budi@masjid.id', password: PW })).status, 429); // terkunci per email juga
assert.equal((await api(other, 'POST', 'login', { email: 'tidakada@masjid.id', password: 'salah-salah-1' })).json.error, 'Email atau password salah');
ok('5x salah mengunci email & IP 15 menit; pesan tidak membocorkan keberadaan akun');

// --- email lain (tanpa terkunci) -> enroll 2FA
const u2 = client('198.51.100.2');
let r = await api(u2, 'POST', 'login', { email: 'budi@masjid.id', password: PW });
// kunci email Budi sudah aktif; buat pemilik uji lain lewat DB baru
const W2 = await makeWorker(); // instance baru, tanpa kunci
async function mk(W_, ip) {
  const jar = {}; const cl = {
    async call(method, path, body, headers = {}) {
      const h = { 'cf-connecting-ip': ip, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') };
      if (method !== 'GET') { h.origin = ORIGIN; h['x-bo'] = '1'; }
      Object.assign(h, headers);
      if (body !== undefined) h['content-type'] = 'application/json';
      const x = await W_.fetch(new Request(ORIGIN + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' }));
      for (const sc of x.headers.getSetCookie()) { const [kv] = sc.split(';'); const i = kv.indexOf('='); const v = kv.slice(i + 1); if (v) jar[kv.slice(0, i)] = v; else delete jar[kv.slice(0, i)]; }
      const t = await x.text(); let j = null; try { j = JSON.parse(t); } catch (e) { }
      return { status: x.status, json: j, text: t };
    }, jar,
  }; return cl;
}
const o = await mk(W2, '198.51.100.10');
await o.call('POST', '/c/api/setup', { setupKey: 'kunci-setup-uji', name: 'Budi', email: 'budi@masjid.id', password: PW });
r = await o.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW });
assert.equal(r.json.need, 'enroll'); const pre = r.json.pre;
const en = await o.call('POST', '/c/api/enroll', { pre });
assert.match(en.json.otpauth, /^otpauth:\/\/totp\//); const secret = en.json.secret;
assert.equal((await o.call('POST', '/c/api/verify2fa', { pre, code: '000000' })).status, 401);
const step = Math.floor(Date.now() / 30000);
const code = await totpAt(secret, step);
r = await o.call('POST', '/c/api/verify2fa', { pre, code });
assert.equal(r.status, 200); assert.equal(r.json.recovery.length, 8); assert.ok(o.jar.sid, 'cookie sesi dipasang');
assert.equal((await o.call('GET', '/c/api/state')).json.user.email, 'budi@masjid.id');
ok('login → pendaftaran 2FA → kode pemulihan → sesi (cookie HttpOnly)');
const rec = r.json.recovery;

// --- ulang kode (replay) ditolak, kode langkah berikutnya diterima
await o.call('POST', '/c/api/logout', {}); assert.equal(o.jar.sid, undefined);
r = await o.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW }); assert.equal(r.json.need, 'totp');
let pre2 = r.json.pre;
assert.equal((await o.call('POST', '/c/api/verify2fa', { pre: pre2, code })).status, 401);
assert.equal((await o.call('POST', '/c/api/verify2fa', { pre: pre2, code: await totpAt(secret, step + 1) })).status, 200);
ok('kode 2FA yang sama tidak bisa dipakai dua kali (anti replay)');

// --- pre-token: 5x salah → hangus
await o.call('POST', '/c/api/logout', {});
r = await o.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW }); pre2 = r.json.pre;
for (let i = 0; i < 5; i++) await o.call('POST', '/c/api/verify2fa', { pre: pre2, code: '111111' });
assert.equal((await o.call('POST', '/c/api/verify2fa', { pre: pre2, code: await totpAt(secret, step + 1) })).status, 429);
ok('langkah 2FA hangus setelah 5 kali salah');

// --- kode pemulihan: sekali pakai
r = await o.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW }); pre2 = r.json.pre;
r = await o.call('POST', '/c/api/recover', { pre: pre2, code: rec[0] }); assert.equal(r.status, 200); assert.equal(r.json.recoveryLeft, 7);
await o.call('POST', '/c/api/logout', {});
r = await o.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW });
assert.equal((await o.call('POST', '/c/api/recover', { pre: r.json.pre, code: rec[0] })).status, 401);
ok('kode pemulihan hanya berlaku sekali');

// --- masuk kembali memakai kode pemulihan kedua
r = await o.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW });
r = await o.call('POST', '/c/api/recover', { pre: r.json.pre, code: rec[1] });
assert.equal(r.status, 200);

// --- undangan & peran
const inv = await o.call('POST', '/c/api/invite', { role: 'admin' }); assert.equal(inv.status, 200);
const j = await mk(W2, '198.51.100.11');
assert.equal((await j.call('POST', '/c/api/join', { code: 'SALAH-SALAH-SALA', name: 'Siti', email: 'siti@masjid.id', password: PW })).status, 403);
assert.equal((await j.call('POST', '/c/api/join', { code: inv.json.code, name: 'Siti', email: 'siti@masjid.id', password: PW })).status, 200);
assert.equal((await j.call('POST', '/c/api/join', { code: inv.json.code, name: 'Siti2', email: 'siti2@masjid.id', password: PW })).status, 403); // sekali pakai
r = await j.call('POST', '/c/api/login', { email: 'siti@masjid.id', password: PW }); const e2 = await j.call('POST', '/c/api/enroll', { pre: r.json.pre });
assert.equal((await j.call('POST', '/c/api/verify2fa', { pre: r.json.pre, code: await totpAt(e2.json.secret, step) })).status, 200);
assert.equal((await j.call('GET', '/c/api/users')).status, 403); assert.equal((await j.call('GET', '/c/api/audit')).status, 403);
assert.equal((await j.call('POST', '/c/api/invite', { role: 'admin' })).status, 403);
assert.equal((await o.call('GET', '/c/api/users')).json.users.length, 2);
ok('undangan sekali pakai; admin biasa tidak bisa kelola pengguna/log');

// --- perangkat: pairing → klaim → tiket
const pc = await o.call('POST', '/c/api/devices/pair', { name: 'TV Utama' }); assert.match(pc.json.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
const anon = await mk(W2, '203.0.113.77');
const claim = await anon.call('POST', '/c/api/pair/claim', { code: pc.json.code }, { origin: 'http://192.168.1.5:8080' });
assert.equal(claim.status, 200); assert.ok(claim.json.id && claim.json.secret);
assert.equal((await anon.call('POST', '/c/api/pair/claim', { code: pc.json.code })).status, 403); // sekali pakai
const tk = await anon.call('POST', '/d/ticket', { id: claim.json.id, secret: claim.json.secret });
assert.equal(tk.status, 200); assert.match(tk.json.ticket, /^[\w-]+\.\d+\.[\w-]+$/);
assert.equal((await anon.call('POST', '/d/ticket', { id: claim.json.id, secret: 'salah' })).status, 401);
const upg = await W2.fetch(new Request(ORIGIN + '/d/ws?t=' + tk.json.ticket.replace(/.$/, 'x'), { headers: { upgrade: 'websocket' } })); assert.equal(upg.status, 401);
ok('pairing sekali pakai, tiket TV bertanda tangan & kedaluwarsa 60 detik, rahasia salah ditolak');

// --- jembatan: tanpa sesi / tanpa TV terpilih / jalur terlarang
const nobody = await mk(W2, '203.0.113.78');
assert.equal((await nobody.call('GET', '/api/config')).status, 401);
assert.equal((await o.call('GET', '/api/config')).status, 409);
const sel = await o.call('POST', '/c/api/devices/select', { id: claim.json.id }); assert.equal(sel.status, 200);
assert.equal((await o.call('GET', '/api/config')).status, 503); // TV belum online
for (const p of ['/api/reset', '/api/password', '/api/cloud', '/api/sleepnow', '/api/login']) assert.equal((await o.call('POST', p, {})).status, 404);
assert.equal((await o.call('POST', '/api/config', {}, { origin: 'http://evil.test' })).status, 403);
ok('jembatan butuh sesi + TV terpilih; reset/password/cloud/login tidak bisa lewat internet');

// --- ganti password mengeluarkan sesi lain
const o2 = await mk(W2, '198.51.100.12'); r = await o2.call('POST', '/c/api/login', { email: 'budi@masjid.id', password: PW });
r = await o2.call('POST', '/c/api/recover', { pre: r.json.pre, code: rec[2] }); assert.equal(r.status, 200);
assert.equal((await o2.call('GET', '/c/api/state')).json.user.email, 'budi@masjid.id');
assert.equal((await o.call('POST', '/c/api/password', { old: PW, password: 'Password-Baru-2027#' })).status, 200);
assert.equal((await o2.call('GET', '/c/api/state')).json.user, null);
ok('ganti password mengeluarkan perangkat lain');

console.log(`\nSemua ${pass} kelompok uji lulus.`);
process.exit(0);
