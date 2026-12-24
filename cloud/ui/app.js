'use strict';
/* Remote Jadwal Shalat — aplikasi admin (PWA). Semua teks dari server dipasang lewat textContent (anti XSS). */
const $app = document.getElementById('app');
const PRAYERS = [['fajr', 'Subuh'], ['dhuhr', 'Dzuhur'], ['asr', 'Ashar'], ['maghrib', 'Maghrib'], ['isha', 'Isya']];
let me = null, tab = 'tv', timer = null;

// ---------------------------------------------------------------- util
function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const k in (props || {})) {
    const v = props[k];
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v; else if (v === true) e.setAttribute(k, ''); else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
function toast(msg, bad) { const t = document.getElementById('toast'); t.textContent = msg; t.className = bad ? 'err' : ''; t.style.display = 'block'; clearTimeout(toast.t); toast.t = setTimeout(() => { t.style.display = 'none'; }, bad ? 5000 : 2500); }
function show(...nodes) { clearInterval(timer); $app.replaceChildren(...nodes); window.scrollTo(0, 0); }
const when = (ms) => (ms ? new Date(ms).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '-');
const ago = (ms) => { if (!ms) return 'belum pernah'; const s = Math.round((Date.now() - ms) / 1000); return s < 60 ? 'baru saja' : s < 3600 ? Math.round(s / 60) + ' menit lalu' : s < 86400 ? Math.round(s / 3600) + ' jam lalu' : Math.round(s / 86400) + ' hari lalu'; };

async function api(method, path, body) {
  const r = await fetch('/c/api/' + path, { method, credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-BO': '1' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && me && path !== 'login') { me = null; location.reload(); }
  if (!r.ok) throw Object.assign(new Error(j.error || 'Kesalahan ' + r.status), { status: r.status });
  return j;
}
async function tv(method, path, body) {   // permintaan ke TV lewat jembatan
  const r = await fetch(path, { method, credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-BO': '1' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Kesalahan ' + r.status), { status: r.status });
  return j;
}
function field(label, props) { const i = h('input', props); return [h('label', null, label), i, i]; }
function form(...parts) { return parts; }
function btn(text, fn, cls) {
  const b = h('button', { class: cls || '', type: 'button' }, text);
  b.addEventListener('click', async () => { b.disabled = true; try { await fn(b); } catch (e) { toast(e.message, true); } finally { b.disabled = false; } });
  return b;
}
function header(sub) {
  return h('div', { class: 'top' }, h('img', { class: 'logo', src: '/c/icon-192.png', alt: '' }),
    h('div', { class: 't' }, h('b', null, 'Remote Jadwal Shalat'), h('small', null, sub || '')));
}

// ---------------------------------------------------------------- awal
async function boot() {
  try {
    const s = await api('GET', 'state');
    if (!s.hasUsers) return viewSetup();
    if (s.user) { me = s.user; return viewMain(); }
    viewLogin();
  } catch (e) { show(header(), h('div', { class: 'card' }, h('p', null, 'Tidak dapat terhubung ke server: ' + e.message), btn('Coba lagi', boot))); }
}

// ---------------------------------------------------------------- masuk / daftar
function viewSetup() {
  const key = h('input', { type: 'password', autocomplete: 'off' }), nm = h('input', { type: 'text', autocomplete: 'name' }),
    em = h('input', { type: 'email', autocomplete: 'username' }), p1 = h('input', { type: 'password', autocomplete: 'new-password' }), p2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'err' });
  show(header('Penyiapan pertama'), h('div', { class: 'card' },
    h('h2', null, 'Buat akun pemilik'), h('p', { class: 'mut' }, 'Kunci setup ada di pengaturan Cloudflare (rahasia SETUP_KEY). Hanya pemilik kunci yang dapat membuat akun pertama.'),
    h('label', null, 'Kunci setup'), key, h('label', null, 'Nama'), nm, h('label', null, 'Email'), em,
    h('label', null, 'Password (min. 10 karakter)'), p1, h('label', null, 'Ulangi password'), p2, err,
    btn('Buat akun', async () => {
      err.textContent = ''; if (p1.value !== p2.value) { err.textContent = 'Password tidak sama'; return; }
      try { await api('POST', 'setup', { setupKey: key.value, name: nm.value, email: em.value, password: p1.value }); toast('Akun dibuat. Silakan masuk.'); viewLogin(em.value); }
      catch (e) { err.textContent = e.message; }
    }, 'full')));
}
function viewLogin(prefill) {
  const em = h('input', { type: 'email', autocomplete: 'username', value: prefill || '' }), pw = h('input', { type: 'password', autocomplete: 'current-password' });
  const err = h('div', { class: 'err' });
  const go = async () => {
    err.textContent = '';
    try { const r = await api('POST', 'login', { email: em.value, password: pw.value }); pw.value = ''; r.need === 'enroll' ? viewEnroll(r.pre) : viewTotp(r.pre); }
    catch (e) { err.textContent = e.message; }
  };
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  show(header('Masuk admin'), h('div', { class: 'card' }, h('h2', null, 'Masuk'),
    h('label', null, 'Email'), em, h('label', null, 'Password'), pw, err, btn('Masuk', go, 'full'),
    h('p', { class: 'mut', style: 'margin-top:14px' }, 'Punya kode undangan? ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); viewJoin(); } }, 'Daftar di sini'))));
}
function viewJoin() {
  const code = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters' }), nm = h('input', { type: 'text' }), em = h('input', { type: 'email' }),
    p1 = h('input', { type: 'password', autocomplete: 'new-password' }), p2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'err' });
  show(header('Daftar dengan undangan'), h('div', { class: 'card' }, h('h2', null, 'Daftar admin'),
    h('label', null, 'Kode undangan'), code, h('label', null, 'Nama'), nm, h('label', null, 'Email'), em,
    h('label', null, 'Password (min. 10 karakter)'), p1, h('label', null, 'Ulangi password'), p2, err,
    btn('Daftar', async () => {
      err.textContent = ''; if (p1.value !== p2.value) { err.textContent = 'Password tidak sama'; return; }
      try { await api('POST', 'join', { code: code.value, name: nm.value, email: em.value, password: p1.value }); toast('Terdaftar. Silakan masuk.'); viewLogin(em.value); }
      catch (e) { err.textContent = e.message; }
    }, 'full'), btn('Kembali', () => viewLogin(), 'sec full')));
}
async function viewEnroll(pre) {
  let info; try { info = await api('POST', 'enroll', { pre }); } catch (e) { toast(e.message, true); return viewLogin(); }
  const code = h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', placeholder: '6 digit' });
  const err = h('div', { class: 'err' });
  show(header('Aktifkan verifikasi 2 langkah'), h('div', { class: 'card' }, h('h2', null, 'Pasang authenticator'),
    h('p', null, 'Akun admin wajib memakai kode 6 digit dari aplikasi authenticator (Google Authenticator, Microsoft Authenticator, Aegis, dll).'),
    h('p', null, '1. Di HP ini, ketuk tombol di bawah. Atau salin kunci rahasia dan masukkan manual.'),
    h('a', { class: 'btn sec', href: info.otpauth, style: 'display:block;margin:8px 0' }, 'Buka di aplikasi authenticator'),
    h('div', { class: 'code' }, info.secret.replace(/(.{4})/g, '$1 ').trim()),
    h('p', null, '2. Masukkan kode 6 digit yang muncul:'), code, err,
    btn('Aktifkan & masuk', async () => {
      err.textContent = '';
      try { const r = await api('POST', 'verify2fa', { pre, code: code.value }); me = r.user; viewRecovery(r.recovery); }
      catch (e) { err.textContent = e.message; }
    }, 'full')));
}
function viewRecovery(codes) {
  const chk = h('input', { type: 'checkbox' });
  show(header('Kode pemulihan'), h('div', { class: 'card' }, h('h2', null, 'Simpan kode pemulihan'),
    h('p', null, 'Jika HP authenticator hilang, setiap kode ini bisa dipakai satu kali untuk masuk. Simpan di tempat aman (catat di kertas / pengelola password). Kode tidak akan ditampilkan lagi.'),
    h('div', { class: 'codes' }, codes.map((c) => h('span', null, c))),
    h('label', { style: 'display:flex;gap:10px;align-items:center;color:var(--txt)' }, chk, 'Saya sudah menyimpan kode ini'),
    btn('Lanjut', async (b) => { if (!chk.checked) { toast('Centang dulu setelah menyimpan kode', true); return; } viewMain(); }, 'full')));
}
function viewTotp(pre, recover) {
  const code = h('input', { type: 'text', inputmode: recover ? 'text' : 'numeric', maxlength: recover ? 12 : 6, autocomplete: 'one-time-code', placeholder: recover ? 'XXXXX-XXXXX' : '6 digit' });
  const err = h('div', { class: 'err' });
  const go = async () => {
    err.textContent = '';
    try { const r = await api('POST', recover ? 'recover' : 'verify2fa', { pre, code: code.value }); me = r.user; if (r.recoveryLeft != null) toast('Sisa kode pemulihan: ' + r.recoveryLeft); viewMain(); }
    catch (e) { err.textContent = e.message; if (e.status === 401 && /kedaluwarsa|awal/.test(e.message)) viewLogin(); }
  };
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  show(header('Verifikasi 2 langkah'), h('div', { class: 'card' }, h('h2', null, recover ? 'Kode pemulihan' : 'Kode authenticator'),
    h('p', { class: 'mut' }, recover ? 'Masukkan salah satu kode pemulihan (sekali pakai).' : 'Buka aplikasi authenticator, masukkan kode 6 digit.'), code, err, btn('Masuk', go, 'full'),
    h('p', { class: 'mut', style: 'margin-top:14px' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); viewTotp(pre, !recover); } }, recover ? 'Pakai kode authenticator' : 'Pakai kode pemulihan'))));
  code.focus();
}

// ---------------------------------------------------------------- utama
function tabs() {
  const items = [['tv', '📺 TV'], ['akun', '👤 Akun']];
  if (me.role === 'owner') items.splice(1, 0, ['admin', '🛡 Admin'], ['log', '📜 Log']);
  return h('div', { class: 'tabs' }, items.map(([k, t]) => h('button', { class: tab === k ? 'on' : '', onclick: () => { tab = k; viewMain(); } }, t)));
}
async function viewMain() {
  clearInterval(timer);
  const body = h('div');
  show(header(me.name + ' · ' + (me.role === 'owner' ? 'pemilik' : 'admin')), body, tabs());
  if (tab === 'tv') return tabTv(body);
  if (tab === 'admin') return tabAdmin(body);
  if (tab === 'log') return tabLog(body);
  return tabAkun(body);
}

async function tabTv(body) {
  const draw = async () => {
    let list; try { list = (await api('GET', 'devices')).devices; } catch (e) { body.replaceChildren(h('div', { class: 'card err' }, e.message)); return; }
    body.replaceChildren(
      h('h2', null, 'TV masjid'),
      ...(list.length ? list.map((d) => h('div', { class: 'card' }, h('div', { class: 'tv' }, h('span', { class: 'dot ' + (d.online ? 'on' : '') }),
        h('div', { class: 'n' }, h('b', null, d.name), h('small', null, d.online ? 'Online' + (d.info && d.info.ip ? ' · ' + d.info.ip : '') : 'Offline · terakhir ' + ago(d.seen))),
        d.online ? btn('Kontrol', () => viewTv(d), '') : btn('Detail', () => viewTv(d), 'sec')))) :
        [h('div', { class: 'card' }, h('p', null, 'Belum ada TV. Tekan “Tambah TV” untuk menyambungkan.'))]),
      btn('+ Tambah TV', addTv, 'full'));
  };
  await draw(); timer = setInterval(draw, 15000);
}
async function addTv() {
  const nm = h('input', { type: 'text', value: 'TV Masjid', maxlength: 40 });
  const box = h('div');
  const m = h('div', { class: 'modal' }, h('div', { class: 'card' }, h('h2', null, 'Tambah TV'), box));
  const close = () => { m.remove(); };
  box.append(h('label', null, 'Nama TV'), nm, btn('Buat kode pairing', async () => {
    const r = await api('POST', 'devices/pair', { name: nm.value });
    box.replaceChildren(h('p', null, 'Kode pairing (berlaku 15 menit, sekali pakai):'), h('div', { class: 'code' }, r.code),
      h('p', null, 'Di HP/PC yang terhubung ke WiFi masjid, buka Back Office TV → menu ', h('b', null, '“Remote Cloud”'), ' → isi alamat server berikut dan kode di atas:'),
      h('div', { class: 'code', style: 'font-size:16px;letter-spacing:0' }, location.origin), btn('Selesai', close, 'full'));
  }, 'full'), btn('Batal', close, 'sec full'));
  document.body.append(m);
}

async function viewTv(d) {
  clearInterval(timer);
  const info = h('div', { class: 'card' }, h('p', { class: 'mut' }, 'Memeriksa TV…'));
  const body = h('div');
  show(header(d.name), btn('← Daftar TV', () => viewMain(), 'sec'), info, body, tabs());
  try { await api('POST', 'devices/select', { id: d.id }); } catch (e) { toast(e.message, true); return; }
  let cfgCache = null;
  const refresh = async () => {
    try {
      const p = await tv('GET', '/api/ping');
      info.replaceChildren(h('div', { class: 'tv' }, h('span', { class: 'dot on' }), h('div', { class: 'n' }, h('b', null, d.name + ' — online'), h('small', null, 'IP ' + p.ip + ' · v' + p.version))),
        p.defaultPassword ? h('p', { class: 'err' }, '⚠ Password Back Office lokal masih bawaan (123456). Ganti di WiFi masjid.') : null,
        p.sleep && !p.sleep.admin && p.sleep.canAdmin ? h('p', { class: 'mut' }, 'Izin matikan layar belum diberikan (menu Tidur Otomatis di Back Office).') : null);
      if (!body.firstChild) buildControls();
    } catch (e) {
      info.replaceChildren(h('div', { class: 'tv' }, h('span', { class: 'dot' }), h('div', { class: 'n' }, h('b', null, d.name + ' — offline'), h('small', null, e.message + '. TV mungkin mati / tidur / tanpa internet.'))));
      body.replaceChildren();
    }
  };
  const cmd = (o, okMsg) => btn(o.label, async () => { await tv('POST', '/api/command', o.cmd); toast(okMsg || 'Perintah dikirim ke TV'); }, o.cls || 'sec');
  async function getCfg() { cfgCache = await tv('GET', '/api/config'); return cfgCache; }
  async function saveCfg(mut, msg) { const c = await getCfg(); mut(c); await tv('POST', '/api/config', c); toast(msg || 'Tersimpan. TV memperbarui tampilan.'); }
  function toggle(label, getv, path) {
    const i = h('input', { type: 'checkbox' });
    getCfg().then((c) => { i.checked = !!path.split('.').reduce((a, k) => (a == null ? a : a[k]), c); }).catch(() => { });
    i.addEventListener('change', async () => { try { await saveCfg((c) => { const ks = path.split('.'); const l = ks.pop(); let o = c; for (const k of ks) { o[k] = o[k] || {}; o = o[k]; } o[l] = i.checked; }); } catch (e) { toast(e.message, true); i.checked = !i.checked; } });
    return h('div', { class: 'sw' }, h('span', null, label), i);
  }
  function buildControls() {
    const prayer = h('select', null, PRAYERS.map(([k, n]) => h('option', { value: k }, n)));
    const run = h('textarea', { maxlength: 500, placeholder: 'Teks berjalan di pita bawah layar TV' });
    getCfg().then((c) => { run.value = c.runningText || ''; }).catch(() => { });
    body.replaceChildren(
      h('div', { class: 'card' }, h('h3', null, 'Tes tampilan'),
        h('label', null, 'Waktu shalat yang disimulasikan'), prayer,
        h('div', { class: 'row', style: 'margin-top:10px' },
          btn('▶ Simulasi adzan & iqomah', async () => { await tv('POST', '/api/command', { type: 'simulate', prayer: prayer.value, waitSec: 15, durSec: 15 }); toast('Simulasi dimulai di TV'); }),
          cmd({ label: '🔊 Murottal 20 dtk', cmd: { type: 'murottal', seconds: 20 } }),
          cmd({ label: '🔔 Bel', cmd: { type: 'bell' } }),
          cmd({ label: '🕰 Slide hitung mundur', cmd: { type: 'fs', which: 'countdown', seconds: 25 } }),
          cmd({ label: '🕋 Slide live', cmd: { type: 'fs', which: 'live', seconds: 25 } }),
          cmd({ label: '🔄 Muat ulang layar', cmd: { type: 'reload' } }))),
      h('div', { class: 'card' }, h('h3', null, 'Teks berjalan cepat'), run,
        btn('Simpan teks', async () => { await saveCfg((c) => { c.runningText = run.value.trim(); }); }, 'full')),
      h('div', { class: 'card' }, h('h3', null, 'Fitur'),
        toggle('Slide layar penuh', null, 'fullscreen.enabled'), toggle('Murottal sebelum adzan', null, 'murottal.enabled'),
        toggle('Tidur otomatis', null, 'sleep.enabled'), toggle('Hadits di layar', null, 'hadithEnabled')),
      h('div', { class: 'card' }, h('h3', null, 'Lainnya'),
        h('a', { class: 'btn full', href: '/bo' }, '⚙ Buka Back Office lengkap'),
        btn('😴 Matikan layar sekarang', async () => { if (!confirm('Layar TV akan dimatikan sekarang. Lanjutkan?')) return; await tv('POST', '/api/command', { type: 'sleeptest' }); toast('Perintah dikirim'); }, 'sec full')));
  }
  await refresh(); timer = setInterval(refresh, 10000);
}

// ---------------------------------------------------------------- admin (pemilik)
async function tabAdmin(body) {
  const draw = async () => {
    const users = (await api('GET', 'users')).users;
    body.replaceChildren(h('h2', null, 'Admin'),
      ...users.map((u) => h('div', { class: 'card' }, h('b', null, u.name), u.role === 'owner' ? h('span', { class: 'badge' }, 'pemilik') : null, u.disabled ? h('span', { class: 'badge r' }, 'nonaktif') : null, u.totp_on ? null : h('span', { class: 'badge w' }, '2FA belum'),
        h('div', { class: 'mut' }, u.email), u.id === me.id ? h('small', null, 'Ini akun Anda') : h('div', { class: 'row', style: 'margin-top:10px' },
          btn(u.disabled ? 'Aktifkan' : 'Nonaktifkan', async () => { await api('POST', 'users/set', { id: u.id, action: u.disabled ? 'enable' : 'disable' }); draw(); }, 'sec'),
          btn('Reset 2FA', async () => { if (confirm('Reset 2FA ' + u.email + '? Ia harus mendaftarkan authenticator lagi.')) { await api('POST', 'users/set', { id: u.id, action: 'reset2fa' }); toast('2FA direset'); draw(); } }, 'sec'),
          btn('Hapus', async () => { if (confirm('Hapus akun ' + u.email + '?')) { await api('POST', 'users/set', { id: u.id, action: 'delete' }); draw(); } }, 'bad')))),
      btn('+ Undang admin baru', async () => {
        const r = await api('POST', 'invite', { role: 'admin' });
        const m = h('div', { class: 'modal' }, h('div', { class: 'card' }, h('h2', null, 'Kode undangan'), h('div', { class: 'code' }, r.code),
          h('p', null, 'Berlaku 48 jam, sekali pakai. Kirim kode ini dan alamat ', h('b', null, location.origin), ' kepada calon admin (buka lalu pilih “Daftar di sini”).'), btn('Tutup', () => m.remove(), 'full')));
        document.body.append(m);
      }, 'full'));
  };
  try { await draw(); } catch (e) { body.replaceChildren(h('div', { class: 'card err' }, e.message)); }
}
async function tabLog(body) {
  try {
    const rows = (await api('GET', 'audit')).rows;
    body.replaceChildren(h('h2', null, 'Catatan aktivitas'), h('div', { class: 'card' }, rows.length ? rows.map((r) => h('div', { class: 'sw', style: 'display:block' },
      h('b', null, r.action), ' ', h('small', null, r.email || '-'), h('div', { class: 'mut' }, when(r.ts) + (r.ip ? ' · ' + r.ip : '') + (r.detail ? ' · ' + r.detail : '')))) : h('p', null, 'Kosong')));
  } catch (e) { body.replaceChildren(h('div', { class: 'card err' }, e.message)); }
}

// ---------------------------------------------------------------- akun
async function tabAkun(body) {
  const old = h('input', { type: 'password', autocomplete: 'current-password' }), np = h('input', { type: 'password', autocomplete: 'new-password' });
  const code = h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, placeholder: 'kode 2FA' });
  const sess = h('div', { class: 'card' }, h('p', { class: 'mut' }, 'Memuat…'));
  body.replaceChildren(h('h2', null, 'Akun'),
    h('div', { class: 'card' }, h('b', null, me.name), h('div', { class: 'mut' }, me.email)),
    h('div', { class: 'card' }, h('h3', null, 'Ganti password'), h('label', null, 'Password lama'), old, h('label', null, 'Password baru (min. 10 karakter)'), np,
      btn('Simpan password', async () => { await api('POST', 'password', { old: old.value, password: np.value }); old.value = np.value = ''; toast('Password diganti. Perangkat lain dikeluarkan.'); renderSessions(); }, 'full')),
    h('div', { class: 'card' }, h('h3', null, 'Kode pemulihan baru'), h('p', { class: 'mut' }, 'Membuat 8 kode baru dan mematikan kode lama. Masukkan kode 2FA saat ini.'), code,
      btn('Buat kode baru', async () => { const r = await api('POST', 'recovery/new', { code: code.value }); code.value = ''; viewRecovery(r.recovery); }, 'sec full')),
    sess, btn('Keluar', async () => { await api('POST', 'logout'); me = null; location.reload(); }, 'bad full'));
  async function renderSessions() {
    const s = (await api('GET', 'sessions')).sessions;
    sess.replaceChildren(h('h3', null, 'Perangkat yang sedang masuk'), ...s.map((x) => h('div', { class: 'sw', style: 'display:block' }, h('b', null, x.current ? 'Perangkat ini' : (x.ua || 'Perangkat').slice(0, 50)), h('div', { class: 'mut' }, 'Aktif ' + ago(x.seen) + (x.ip ? ' · ' + x.ip : '')),
      x.current ? null : btn('Keluarkan', async () => { await api('POST', 'sessions/revoke', { handle: x.handle }); renderSessions(); }, 'sec'))));
  }
  renderSessions().catch(() => { });
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/c/sw.js').catch(() => { });
boot();
