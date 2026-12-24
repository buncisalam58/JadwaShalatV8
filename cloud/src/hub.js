// Hub: satu Durable Object (SQLite) yang menyimpan akun admin, sesi, perangkat TV, dan catatan audit.
// Semua pekerjaan kripto berat (PBKDF2) dilakukan di sini, bukan di Worker depan.
import {
  b64u, unb64u, randBytes, randToken, sha256Hex, hashPassword, safeEqual,
  encryptText, decryptText, newTotpSecret, verifyTotp, recoveryCode, pairCode, normCode,
} from './crypto.js';

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SESSION_ABS = 7 * DAY, SESSION_IDLE = 12 * HOUR, PRE_TTL = 5 * MIN;
const PAIR_TTL = 15 * MIN, INVITE_TTL = 48 * HOUR;
const COMMON = ['password123', '1234567890', 'qwertyuiop', 'masjid12345', 'passw0rd123', 'iloveyou123'];

class HttpErr extends Error { constructor(status, msg) { super(msg); this.status = status; } }

export class Hub {
  constructor(state, env) {
    this.state = state; this.env = env; this.sql = state.storage.sql;
    state.blockConcurrencyWhile(async () => this.migrate());
  }

  // ---------- util database ----------
  all(q, ...p) { return this.sql.exec(q, ...p).toArray(); }
  one(q, ...p) { return this.all(q, ...p)[0] || null; }
  run(q, ...p) { this.sql.exec(q, ...p); }

  migrate() {
    const stmts = [
      `CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
        pw_salt TEXT NOT NULL, pw_hash TEXT NOT NULL, totp_enc TEXT, totp_on INTEGER NOT NULL DEFAULT 0, totp_step INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS sessions(h TEXT PRIMARY KEY, user_id TEXT NOT NULL, stage TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
        created INTEGER NOT NULL, seen INTEGER NOT NULL, exp INTEGER NOT NULL, ip TEXT, ua TEXT)`,
      `CREATE TABLE IF NOT EXISTS recovery(user_id TEXT NOT NULL, h TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id,h))`,
      `CREATE TABLE IF NOT EXISTS invites(h TEXT PRIMARY KEY, role TEXT NOT NULL, exp INTEGER NOT NULL, by_user TEXT, used INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, name TEXT NOT NULL, secret_h TEXT NOT NULL, created INTEGER NOT NULL, by_user TEXT)`,
      `CREATE TABLE IF NOT EXISTS pairs(h TEXT PRIMARY KEY, name TEXT NOT NULL, exp INTEGER NOT NULL, by_user TEXT, used INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS attempts(k TEXT PRIMARY KEY, n INTEGER NOT NULL, first INTEGER NOT NULL, locked INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user TEXT, action TEXT NOT NULL, detail TEXT, ip TEXT)`,
    ];
    for (const s of stmts) this.run(s);
  }

  get pepper() {
    if (!this.env.PEPPER || String(this.env.PEPPER).length < 16) throw new HttpErr(500, 'Server belum dikonfigurasi (PEPPER)');
    return this.env.PEPPER;
  }

  // ---------- titik masuk ----------
  async fetch(request) {
    try {
      const body = await request.json();
      const fn = this['op_' + body.op];
      if (typeof fn !== 'function') throw new HttpErr(400, 'op tidak dikenal');
      const out = await fn.call(this, body);
      return Response.json({ ok: true, ...out });
    } catch (e) {
      const status = e instanceof HttpErr ? e.status : 500;
      if (!(e instanceof HttpErr)) console.log('hub error', e && e.stack || e);
      return Response.json({ ok: false, error: e instanceof HttpErr ? e.message : 'Kesalahan server' }, { status });
    }
  }

  // ---------- pembantu ----------
  audit(user, action, detail, ip) {
    this.run('INSERT INTO audit(ts,user,action,detail,ip) VALUES(?,?,?,?,?)', Date.now(), user || null, action, detail ? String(detail).slice(0, 300) : null, ip || null);
    this.run('DELETE FROM audit WHERE id <= (SELECT MAX(id) FROM audit) - 500');
  }
  userView(u) { return { id: u.id, email: u.email, name: u.name, role: u.role, totp: !!u.totp_on }; }
  validEmail(e) { return typeof e === 'string' && e.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e); }
  checkPassword(pw, email) {
    if (typeof pw !== 'string' || pw.length < 10) throw new HttpErr(400, 'Password minimal 10 karakter');
    if (pw.length > 200) throw new HttpErr(400, 'Password terlalu panjang');
    const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
    if (classes < 2) throw new HttpErr(400, 'Password harus campuran huruf dan angka/simbol');
    if (COMMON.includes(pw.toLowerCase()) || (email && pw.toLowerCase().includes(String(email).split('@')[0].toLowerCase()) && String(email).split('@')[0].length >= 4))
      throw new HttpErr(400, 'Password terlalu mudah ditebak');
  }
  async newPassword(pw) {
    const salt = randBytes(16);
    return { pw_salt: b64u(salt), pw_hash: await hashPassword(pw, salt, this.pepper) };
  }
  async verifyPassword(user, pw) {
    // selalu hitung hash, walau user tidak ada, agar waktu respons seragam
    const salt = user ? unb64u(user.pw_salt) : new Uint8Array(16);
    const h = await hashPassword(String(pw || ''), salt, this.pepper);
    return !!user && safeEqual(h, user.pw_hash);
  }

  // pembatas percobaan login
  locked(k) { const r = this.one('SELECT locked FROM attempts WHERE k=?', k); return !!r && r.locked > Date.now(); }
  fail(k, limit) {
    const now = Date.now(); const r = this.one('SELECT * FROM attempts WHERE k=?', k);
    let n = 1, first = now;
    if (r && now - r.first < 15 * MIN) { n = r.n + 1; first = r.first; }
    this.run('INSERT OR REPLACE INTO attempts(k,n,first,locked) VALUES(?,?,?,?)', k, n, first, n >= limit ? now + 15 * MIN : 0);
  }
  clear(k) { this.run('DELETE FROM attempts WHERE k=?', k); }

  async newSession(userId, stage, ip, ua) {
    const token = randToken(32); const now = Date.now();
    this.run('INSERT INTO sessions(h,user_id,stage,created,seen,exp,ip,ua) VALUES(?,?,?,?,?,?,?,?)',
      await sha256Hex(token), userId, stage, now, now, now + (stage === 'pre' ? PRE_TTL : SESSION_ABS), ip || null, (ua || '').slice(0, 120));
    return token;
  }
  async getSession(token, stage = 'full') {
    if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
    const h = await sha256Hex(token); const now = Date.now();
    const s = this.one('SELECT * FROM sessions WHERE h=?', h);
    if (!s || s.stage !== stage || s.exp < now || (stage === 'full' && now - s.seen > SESSION_IDLE)) {
      if (s) this.run('DELETE FROM sessions WHERE h=?', h);
      return null;
    }
    const user = this.one('SELECT * FROM users WHERE id=?', s.user_id);
    if (!user || user.disabled) return null;
    if (stage === 'full' && now - s.seen > MIN) this.run('UPDATE sessions SET seen=? WHERE h=?', now, h);
    return { s, user, h };
  }
  async need(token, role) {
    const x = await this.getSession(token);
    if (!x) throw new HttpErr(401, 'Belum masuk atau sesi habis');
    if (role === 'owner' && x.user.role !== 'owner') throw new HttpErr(403, 'Hanya pemilik akun');
    return x;
  }

  // ---------- status & pembuatan akun ----------
  async op_state() { return { hasUsers: this.one('SELECT COUNT(*) c FROM users').c > 0 }; }

  async op_setup({ setupKey, email, name, password, ip }) {
    if (this.one('SELECT COUNT(*) c FROM users').c > 0) throw new HttpErr(403, 'Sistem sudah disiapkan');
    if (this.locked('ip:' + ip)) throw new HttpErr(429, 'Terlalu banyak percobaan, coba lagi nanti');
    if (!this.env.SETUP_KEY || !safeEqual(String(setupKey || ''), String(this.env.SETUP_KEY))) {
      this.fail('ip:' + ip, 10); throw new HttpErr(403, 'Kunci setup salah');
    }
    return this.createUser({ email, name, password, role: 'owner', ip, action: 'setup' });
  }
  async createUser({ email, name, password, role, ip, action }) {
    email = String(email || '').trim().toLowerCase(); name = String(name || '').trim().slice(0, 60);
    if (!this.validEmail(email)) throw new HttpErr(400, 'Email tidak valid');
    if (!name) throw new HttpErr(400, 'Nama wajib diisi');
    this.checkPassword(password, email);
    if (this.one('SELECT id FROM users WHERE email=?', email)) throw new HttpErr(409, 'Email sudah terdaftar');
    const id = crypto.randomUUID(); const pw = await this.newPassword(password);
    this.run('INSERT INTO users(id,email,name,role,pw_salt,pw_hash,created) VALUES(?,?,?,?,?,?,?)', id, email, name, role, pw.pw_salt, pw.pw_hash, Date.now());
    this.audit(id, action, email, ip);
    return { created: true };
  }
  async op_join({ code, email, name, password, ip }) {
    if (this.locked('ip:' + ip)) throw new HttpErr(429, 'Terlalu banyak percobaan, coba lagi nanti');
    const h = await sha256Hex(normCode(code)); const inv = this.one('SELECT * FROM invites WHERE h=?', h);
    if (!inv || inv.used || inv.exp < Date.now()) { this.fail('ip:' + ip, 10); throw new HttpErr(403, 'Kode undangan salah atau kedaluwarsa'); }
    const r = await this.createUser({ email, name, password, role: inv.role, ip, action: 'join' });
    this.run('UPDATE invites SET used=1 WHERE h=?', h);
    return r;
  }

  // ---------- masuk (2 langkah) ----------
  async op_login({ email, password, ip, ua }) {
    email = String(email || '').trim().toLowerCase();
    const ek = 'em:' + await sha256Hex(email);
    if (this.locked('ip:' + ip) || this.locked(ek)) throw new HttpErr(429, 'Terlalu banyak percobaan. Coba lagi 15 menit lagi.');
    const user = this.one('SELECT * FROM users WHERE email=?', email);
    const ok = await this.verifyPassword(user, password);
    if (!ok || user.disabled) {
      this.fail('ip:' + ip, 20); this.fail(ek, 5); this.audit(user && user.id, 'login_gagal', email, ip);
      throw new HttpErr(401, 'Email atau password salah');
    }
    const pre = await this.newSession(user.id, 'pre', ip, ua);
    return { pre, need: user.totp_on ? 'totp' : 'enroll' };
  }
  async op_enroll({ pre }) {
    const x = await this.getSession(pre, 'pre');
    if (!x) throw new HttpErr(401, 'Langkah masuk kedaluwarsa, ulangi dari awal');
    if (x.user.totp_on) throw new HttpErr(400, '2FA sudah aktif');
    let secret;
    if (x.user.totp_enc) secret = await decryptText(x.user.totp_enc, this.pepper);
    else { secret = newTotpSecret(); this.run('UPDATE users SET totp_enc=? WHERE id=?', await encryptText(secret, this.pepper), x.user.id); }
    const label = encodeURIComponent('Jadwal Shalat:' + x.user.email);
    return { secret, otpauth: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('Jadwal Shalat')}&digits=6&period=30` };
  }
  async preTry(x) {
    if (x.s.tries >= 5) { this.run('DELETE FROM sessions WHERE h=?', x.h); throw new HttpErr(429, 'Terlalu banyak salah. Masuk lagi dari awal.'); }
    this.run('UPDATE sessions SET tries=tries+1 WHERE h=?', x.h);
  }
  async op_verify2fa({ pre, code, ip, ua }) {
    const x = await this.getSession(pre, 'pre');
    if (!x) throw new HttpErr(401, 'Langkah masuk kedaluwarsa, ulangi dari awal');
    await this.preTry(x);
    if (!x.user.totp_enc) throw new HttpErr(400, 'Belum ada rahasia 2FA');
    const secret = await decryptText(x.user.totp_enc, this.pepper);
    const step = await verifyTotp(secret, code, x.user.totp_step);
    if (step == null) { this.audit(x.user.id, 'totp_gagal', null, ip); throw new HttpErr(401, 'Kode salah atau sudah dipakai'); }
    this.run('UPDATE users SET totp_step=? WHERE id=?', step, x.user.id);
    let recovery;
    if (!x.user.totp_on) { this.run('UPDATE users SET totp_on=1 WHERE id=?', x.user.id); recovery = await this.makeRecovery(x.user.id); this.audit(x.user.id, '2fa_aktif', null, ip); }
    return this.finish(x, ip, ua, recovery);
  }
  async op_recover({ pre, code, ip, ua }) {
    const x = await this.getSession(pre, 'pre');
    if (!x) throw new HttpErr(401, 'Langkah masuk kedaluwarsa, ulangi dari awal');
    if (!x.user.totp_on) throw new HttpErr(400, '2FA belum aktif');
    await this.preTry(x);
    const h = await sha256Hex(normCode(code));
    const r = this.one('SELECT * FROM recovery WHERE user_id=? AND h=? AND used=0', x.user.id, h);
    if (!r) { this.audit(x.user.id, 'recovery_gagal', null, ip); throw new HttpErr(401, 'Kode pemulihan salah'); }
    this.run('UPDATE recovery SET used=1 WHERE user_id=? AND h=?', x.user.id, h);
    this.audit(x.user.id, 'recovery_dipakai', null, ip);
    const left = this.one('SELECT COUNT(*) c FROM recovery WHERE user_id=? AND used=0', x.user.id).c;
    const out = await this.finish(x, ip, ua);
    return { ...out, recoveryLeft: left };
  }
  async finish(x, ip, ua, recovery) {
    this.run('DELETE FROM sessions WHERE h=?', x.h);
    const sid = await this.newSession(x.user.id, 'full', ip, ua);
    this.clear('ip:' + ip); this.clear('em:' + await sha256Hex(x.user.email));
    this.audit(x.user.id, 'login', null, ip);
    return { sid, user: this.userView(x.user), recovery };
  }
  async makeRecovery(userId) {
    this.run('DELETE FROM recovery WHERE user_id=?', userId);
    const codes = [];
    for (let i = 0; i < 8; i++) { const c = recoveryCode(); codes.push(c); this.run('INSERT INTO recovery(user_id,h) VALUES(?,?)', userId, await sha256Hex(normCode(c))); }
    return codes;
  }

  // ---------- sesi & akun sendiri ----------
  async op_session({ sid }) { const x = await this.getSession(sid); return { user: x ? this.userView(x.user) : null }; }
  async op_logout({ sid }) { if (typeof sid === 'string') this.run('DELETE FROM sessions WHERE h=?', await sha256Hex(sid)); return {}; }
  async op_sessions({ sid }) {
    const x = await this.need(sid);
    return { sessions: this.all("SELECT h,created,seen,ip,ua FROM sessions WHERE user_id=? AND stage='full' ORDER BY seen DESC", x.user.id)
      .map((r) => ({ handle: r.h.slice(0, 12), current: r.h === x.h, created: r.created, seen: r.seen, ip: r.ip, ua: r.ua })) };
  }
  async op_revoke({ sid, handle }) {
    const x = await this.need(sid);
    this.run('DELETE FROM sessions WHERE user_id=? AND substr(h,1,12)=? AND h<>?', x.user.id, String(handle), x.h);
    return {};
  }
  async op_password({ sid, old, password, ip }) {
    const x = await this.need(sid);
    if (!(await this.verifyPassword(x.user, old))) throw new HttpErr(401, 'Password lama salah');
    this.checkPassword(password, x.user.email);
    const pw = await this.newPassword(password);
    this.run('UPDATE users SET pw_salt=?, pw_hash=? WHERE id=?', pw.pw_salt, pw.pw_hash, x.user.id);
    this.run("DELETE FROM sessions WHERE user_id=? AND h<>?", x.user.id, x.h);
    this.audit(x.user.id, 'ganti_password', null, ip);
    return {};
  }
  async op_recoveryNew({ sid, code, ip }) {
    const x = await this.need(sid);
    const secret = await decryptText(x.user.totp_enc, this.pepper);
    const step = await verifyTotp(secret, code, x.user.totp_step);
    if (step == null) throw new HttpErr(401, 'Kode 2FA salah atau sudah dipakai');
    this.run('UPDATE users SET totp_step=? WHERE id=?', step, x.user.id);
    this.audit(x.user.id, 'recovery_baru', null, ip);
    return { recovery: await this.makeRecovery(x.user.id) };
  }

  // ---------- manajemen admin (pemilik) ----------
  async op_invite({ sid, role, ip }) {
    const x = await this.need(sid, 'owner');
    const code = pairCode() + '-' + pairCode().slice(0, 4);
    this.run('INSERT INTO invites(h,role,exp,by_user) VALUES(?,?,?,?)', await sha256Hex(normCode(code)), role === 'owner' ? 'owner' : 'admin', Date.now() + INVITE_TTL, x.user.id);
    this.audit(x.user.id, 'undang_admin', role, ip);
    return { code, expires: Date.now() + INVITE_TTL };
  }
  async op_users({ sid }) {
    await this.need(sid, 'owner');
    return { users: this.all('SELECT id,email,name,role,totp_on,disabled,created FROM users ORDER BY created').map((u) => ({ ...u, totp_on: !!u.totp_on, disabled: !!u.disabled })) };
  }
  async op_userSet({ sid, id, action, ip }) {
    const x = await this.need(sid, 'owner');
    const u = this.one('SELECT * FROM users WHERE id=?', id);
    if (!u) throw new HttpErr(404, 'Pengguna tidak ada');
    if (u.id === x.user.id) throw new HttpErr(400, 'Tidak bisa mengubah akun sendiri di sini');
    if (action === 'disable') { this.run('UPDATE users SET disabled=1 WHERE id=?', id); this.run('DELETE FROM sessions WHERE user_id=?', id); }
    else if (action === 'enable') this.run('UPDATE users SET disabled=0 WHERE id=?', id);
    else if (action === 'reset2fa') { this.run('UPDATE users SET totp_enc=NULL,totp_on=0,totp_step=0 WHERE id=?', id); this.run('DELETE FROM recovery WHERE user_id=?', id); this.run('DELETE FROM sessions WHERE user_id=?', id); }
    else if (action === 'delete') { this.run('DELETE FROM users WHERE id=?', id); this.run('DELETE FROM sessions WHERE user_id=?', id); this.run('DELETE FROM recovery WHERE user_id=?', id); }
    else throw new HttpErr(400, 'Aksi tidak dikenal');
    this.audit(x.user.id, 'pengguna_' + action, u.email, ip);
    return {};
  }
  async op_audit({ sid }) {
    await this.need(sid, 'owner');
    return { rows: this.all('SELECT a.ts,a.action,a.detail,a.ip,u.email FROM audit a LEFT JOIN users u ON u.id=a.user ORDER BY a.id DESC LIMIT 120') };
  }
  async op_auditAdd({ sid, action, detail, ip }) {
    const x = await this.need(sid); this.audit(x.user.id, String(action).slice(0, 40), detail, ip); return {};
  }

  // ---------- perangkat TV ----------
  async op_devices({ sid }) {
    await this.need(sid);
    return { devices: this.all('SELECT id,name,created FROM devices ORDER BY created') };
  }
  async op_deviceOwns({ sid, id }) {
    await this.need(sid);
    return { exists: !!this.one('SELECT id FROM devices WHERE id=?', id) };
  }
  async op_pairCreate({ sid, name, ip }) {
    const x = await this.need(sid);
    name = String(name || '').trim().slice(0, 40) || 'TV Masjid';
    const code = pairCode(); const exp = Date.now() + PAIR_TTL;
    this.run('DELETE FROM pairs WHERE exp < ?', Date.now());
    this.run('INSERT INTO pairs(h,name,exp,by_user) VALUES(?,?,?,?)', await sha256Hex(normCode(code)), name, exp, x.user.id);
    this.audit(x.user.id, 'kode_pairing', name, ip);
    return { code, expires: exp };
  }
  // publik: dipanggil dari halaman Back Office lokal di TV/HP
  async op_pairClaim({ code, ip }) {
    if (this.locked('ip:' + ip)) throw new HttpErr(429, 'Terlalu banyak percobaan, coba lagi nanti');
    const h = await sha256Hex(normCode(code)); const p = this.one('SELECT * FROM pairs WHERE h=?', h);
    if (!p || p.used || p.exp < Date.now()) { this.fail('ip:' + ip, 10); throw new HttpErr(403, 'Kode salah atau kedaluwarsa'); }
    this.run('UPDATE pairs SET used=1 WHERE h=?', h);
    const id = randToken(9), secret = randToken(32);
    this.run('INSERT INTO devices(id,name,secret_h,created,by_user) VALUES(?,?,?,?,?)', id, p.name, await sha256Hex(secret), Date.now(), p.by_user);
    this.audit(p.by_user, 'tv_terhubung', p.name, ip);
    return { id, secret, name: p.name };
  }
  async op_deviceRename({ sid, id, name }) {
    await this.need(sid);
    this.run('UPDATE devices SET name=? WHERE id=?', String(name || '').trim().slice(0, 40) || 'TV Masjid', id); return {};
  }
  async op_deviceDelete({ sid, id, ip }) {
    const x = await this.need(sid);
    const d = this.one('SELECT name FROM devices WHERE id=?', id);
    this.run('DELETE FROM devices WHERE id=?', id);
    if (d) this.audit(x.user.id, 'tv_dihapus', d.name, ip);
    return {};
  }
  async op_deviceAuth({ id, secret, ip }) {
    if (this.locked('ip:' + ip)) throw new HttpErr(429, 'Terlalu banyak percobaan');
    const d = typeof id === 'string' ? this.one('SELECT * FROM devices WHERE id=?', id) : null;
    const h = await sha256Hex(String(secret || ''));
    if (!d || !safeEqual(h, d.secret_h)) { this.fail('ip:' + ip, 30); throw new HttpErr(401, 'Perangkat tidak dikenal'); }
    return { name: d.name };
  }
  async op_proxyAuth({ sid, id }) {
    const x = await this.getSession(sid);
    if (!x) throw new HttpErr(401, 'Belum masuk atau sesi habis');
    return { user: this.userView(x.user), exists: !!(id && this.one('SELECT id FROM devices WHERE id=?', id)) };
  }
  async op_deviceExists({ id }) { return { exists: !!this.one('SELECT id FROM devices WHERE id=?', id) }; }
}
