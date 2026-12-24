// Utilitas kripto (WebCrypto) — jalan di Cloudflare Workers dan Node 20+.
const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64u(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64u(str) {
  const p = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const randBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
export const randToken = (n = 32) => b64u(randBytes(n));

export async function sha256Hex(str) {
  const d = await crypto.subtle.digest('SHA-256', typeof str === 'string' ? enc.encode(str) : str);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacKey(keyBytes, usage = ['sign']) {
  return crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, usage);
}
export async function hmac(key, data) {
  const k = await hmacKey(typeof key === 'string' ? enc.encode(key) : key);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, typeof data === 'string' ? enc.encode(data) : data));
}

// Kata sandi: HMAC(pepper, sandi) lalu PBKDF2-SHA256 (100.000 putaran = batas Cloudflare).
export async function hashPassword(password, saltBytes, pepper) {
  const pre = await hmac(pepper, password);
  const key = await crypto.subtle.importKey('raw', pre, 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: 100000 }, key, 256);
  return b64u(new Uint8Array(bits));
}

export function safeEqual(a, b) {
  const x = typeof a === 'string' ? enc.encode(a) : a;
  const y = typeof b === 'string' ? enc.encode(b) : b;
  let d = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) d |= (x[i % (x.length || 1)] || 0) ^ (y[i % (y.length || 1)] || 0);
  return d === 0;
}

// ---------- enkripsi rahasia TOTP di database (AES-GCM) ----------
async function aesKey(pepper) {
  const raw = await hmac(pepper, 'totp-encryption-key');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function encryptText(text, pepper) {
  const iv = randBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(pepper), enc.encode(text)));
  return b64u(iv) + '.' + b64u(ct);
}
export async function decryptText(blob, pepper) {
  const [iv, ct] = blob.split('.');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, await aesKey(pepper), unb64u(ct));
  return dec.decode(pt);
}

// ---------- TOTP (RFC 6238, SHA-1, 6 digit, 30 detik) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32encode(bytes) {
  let bits = 0, val = 0, out = '';
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function base32decode(str) {
  const s = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of s) {
    val = (val << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
export function newTotpSecret() { return base32encode(randBytes(20)); }

export async function totpAt(secretB32, step, digits = 6) {
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setUint32(4, step >>> 0);
  new DataView(msg.buffer).setUint32(0, Math.floor(step / 4294967296));
  const key = await crypto.subtle.importKey('raw', base32decode(secretB32), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}
/** Kembalikan step yang cocok (±1 jendela) dan lebih baru dari lastStep, atau null. */
export async function verifyTotp(secretB32, code, lastStep, nowMs = Date.now()) {
  if (!/^\d{6}$/.test(String(code || '').trim())) return null;
  const cur = Math.floor(nowMs / 30000);
  for (const d of [0, -1, 1]) {
    const step = cur + d;
    if (step <= (lastStep || 0)) continue;
    if (safeEqual(await totpAt(secretB32, step), String(code).trim())) return step;
  }
  return null;
}

export function recoveryCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = randBytes(10); let s = '';
  for (let i = 0; i < 10; i++) s += A[r[i] % A.length];
  return s.slice(0, 5) + '-' + s.slice(5);
}
export function pairCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const r = randBytes(8); let s = '';
  for (let i = 0; i < 8; i++) s += A[r[i] % A.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}
export const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
