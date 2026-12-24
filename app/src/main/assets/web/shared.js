/* Jadwal Shalat v7 - modul bersama (layar TV + Back Office) */
(function (root) {
  'use strict';

  var PRAYERS = ['imsak', 'fajr', 'sunrise', 'dhuhr', 'asr', 'maghrib', 'isha'];
  var PRAYER_LABEL = { imsak: 'Imsak', fajr: 'Subuh', sunrise: 'Terbit', dhuhr: 'Dzuhur', asr: 'Ashar', maghrib: 'Maghrib', isha: 'Isya' };
  var ADZAN_PRAYERS = ['fajr', 'dhuhr', 'asr', 'maghrib', 'isha'];
  var DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  var MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  var HIJRI_MONTHS = ['Muharram', 'Safar', 'Rabiul Awal', 'Rabiul Akhir', 'Jumadil Awal', 'Jumadil Akhir', 'Rajab', 'Sya’ban',
    'Ramadhan', 'Syawal', 'Dzulqa’dah', 'Dzulhijjah'];

  var HOLIDAYS = [
    { id: 'muharram', name: 'Tahun Baru Islam', m: 1, d: 1 },
    { id: 'asyura', name: 'Hari Asyura', m: 1, d: 10 },
    { id: 'maulid', name: 'Maulid Nabi Muhammad SAW', m: 3, d: 12 },
    { id: 'isra', name: 'Isra Mi’raj', m: 7, d: 27 },
    { id: 'nisfu', name: 'Nisfu Sya’ban', m: 8, d: 15 },
    { id: 'ramadhan', name: 'Awal Ramadhan', m: 9, d: 1 },
    { id: 'nuzul', name: 'Nuzulul Qur’an', m: 9, d: 17 },
    { id: 'fitri', name: 'Idul Fitri', m: 10, d: 1 },
    { id: 'arafah', name: 'Hari Arafah', m: 12, d: 9 },
    { id: 'adha', name: 'Idul Adha', m: 12, d: 10 }
  ];

  var DEFAULT_HADITHS = [
    { text: 'Sesungguhnya setiap amal itu tergantung pada niatnya.', source: 'HR. Bukhari & Muslim' },
    { text: 'Sebaik-baik kalian adalah orang yang belajar Al-Qur’an dan mengajarkannya.', source: 'HR. Bukhari' },
    { text: 'Shalat berjamaah lebih utama dua puluh tujuh derajat daripada shalat sendirian.', source: 'HR. Bukhari & Muslim' },
    { text: 'Barangsiapa membangun masjid karena Allah, Allah akan membangunkan untuknya rumah di surga.', source: 'HR. Bukhari & Muslim' },
    { text: 'Sebaik-baik manusia adalah yang paling bermanfaat bagi manusia lainnya.', source: 'HR. Ahmad & Thabrani' },
    { text: 'Senyummu di hadapan saudaramu adalah sedekah.', source: 'HR. Tirmidzi' },
    { text: 'Barangsiapa beriman kepada Allah dan hari akhir, hendaklah ia berkata baik atau diam.', source: 'HR. Bukhari & Muslim' },
    { text: 'Luruskan shaf-shaf kalian, karena lurusnya shaf termasuk kesempurnaan shalat.', source: 'HR. Bukhari & Muslim' },
    { text: 'Doa di antara adzan dan iqamah tidak akan ditolak.', source: 'HR. Abu Dawud & Tirmidzi' },
    { text: 'Sedekah tidak akan mengurangi harta.', source: 'HR. Muslim' },
    { text: 'Bersuci adalah separuh dari iman.', source: 'HR. Muslim' },
    { text: 'Barangsiapa menempuh jalan untuk mencari ilmu, Allah mudahkan baginya jalan menuju surga.', source: 'HR. Muslim' }
  ];

  var DEFAULTS = {
    ownerName: 'Masjid Daarussalaam Ganjuran',
    ownerAddress: 'Jl. Kinanti 99 Ganjuran Manukan Condongcatur Depok Sleman',
    tagline: '',
    logo: '',
    bgImage: '',
    cardOpacity: 78,
    bgDim: 12,

    city: 'Sleman, Yogyakarta',
    lat: -7.7569,
    lon: 110.4022,
    elevation: 0,
    tzMode: 'fixed',          // 'fixed' = pakai tzOffsetMin, 'device' = ikut zona waktu perangkat
    tzOffsetMin: 420,         // WIB = 420, WITA = 480, WIT = 540
    ihtiyat: 2,
    imsakMinutes: 10,
    adjust: { imsak: 0, fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
    hijriOffset: 0,

    // menit menunggu dari adzan sampai iqamah, per waktu shalat
    iqamah: { fajr: 15, dhuhr: 10, asr: 10, maghrib: 7, isha: 10 },
    // lama layar "sedang shalat" tampil setelah iqamah (menit), per waktu shalat
    shalat: { fajr: 10, dhuhr: 10, asr: 10, maghrib: 8, isha: 10 },
    jumat: { enabled: true, wait: 30, duration: 20 },
    iqamahView: 'full',       // 'full' = layar penuh, 'panel' = hanya di kotak kanan
    shalatView: 'animation',  // 'animation' atau 'black'
    iqamahBell: true,

    adzan: {
      enabled: { fajr: true, dhuhr: true, asr: true, maghrib: true, isha: true },
      audio: '', audioFajr: '', volume: 80, fallback: 'bell'   // fallback: 'bell' atau 'none'
    },
    murottal: {
      enabled: false, minutes: 10, volume: 60,
      prayers: { fajr: true, dhuhr: true, asr: true, maghrib: false, isha: true },
      tracks: []              // [{name, url}]
    },

    slides: [],               // [{image, caption}]
    photoSec: 8,
    photoFit: 'contain',
    infos: [
      { title: 'Kajian Rutin Ba’da Maghrib', desc: 'Bersama Ustadz Pengasuh Masjid\nSelasa malam & Kamis malam\nTerbuka untuk umum' }
    ],
    infoSec: 10,
    agendas: [
      { time: 'Ahad, 06.00 WIB', title: 'Kajian Subuh & Sarapan Berkah' },
      { time: 'Jumat, 11.45 WIB', title: 'Shalat Jumat Berjamaah' }
    ],
    qr: { image: '', title: 'Scan QRIS Infaq & Sedekah', sub: 'Jazakumullahu khairan' },
    hadithEnabled: true,
    hadiths: DEFAULT_HADITHS,
    hadithSec: 15,

    holidays: { muharram: true, asyura: false, maulid: true, isra: true, nisfu: false, ramadhan: true, nuzul: true, fitri: true, arafah: false, adha: true },
    holidayMax: 5,
    holidaySec: 6,
    customEvents: [],         // [{name, date:'YYYY-MM-DD'}]

    screen: { scale: 100, x: 0, y: 0 },   // kalibrasi layar TV (skala %, geser px)
    runningText: '',
    sleep: {                   // tidur otomatis: layar mati pada jam 'off', menyala lagi pada jam 'on'
      enabled: false, off: '21:00', on: '03:00', mode: 'lock', tempWakeSec: 60
    },
    fullscreen: {              // slide layar penuh bergantian dengan tampilan utama
      enabled: true, mainSec: 60, clockDigits: 'arab',
      countdown: { enabled: true, sec: 20 },
      live: { enabled: false, url: '', title: 'Siaran Langsung Masjidil Haram', sec: 120, muted: true }
    },
    launcherHome: false
  };

  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function merge(base, over) {
    var out = clone(base);
    if (!isObj(over)) return out;
    Object.keys(over).forEach(function (k) {
      if (isObj(out[k]) && isObj(over[k])) out[k] = merge(out[k], over[k]);
      else if (over[k] !== undefined && over[k] !== null) out[k] = over[k];
    });
    return out;
  }
  function withDefaults(cfg) { return merge(DEFAULTS, cfg); }

  /* ----------------------------------------------------------------- waktu lokal */
  function tzMinutes(cfg, nowMs) {
    if (cfg.tzMode === 'device') return -new Date(nowMs == null ? Date.now() : nowMs).getTimezoneOffset();
    return Number(cfg.tzOffsetMin) || 0;
  }
  /** "waktu lokal ms": Date.UTC-style, baca dengan getUTC* */
  function localMs(cfg, nowMs) {
    nowMs = nowMs == null ? Date.now() : nowMs;
    return nowMs + tzMinutes(cfg, nowMs) * 60000;
  }
  function ymd(lms) { var d = new Date(lms); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; }
  function dayStart(lms) { return Math.floor(lms / 86400000) * 86400000; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function hhmm(min) { min = ((Math.round(min) % 1440) + 1440) % 1440; return pad(Math.floor(min / 60)) + ':' + pad(min % 60); }

  /* ----------------------------------------------------------------- hisab waktu shalat */
  var RAD = Math.PI / 180, DEG = 180 / Math.PI;
  function sind(x) { return Math.sin(x * RAD); }
  function cosd(x) { return Math.cos(x * RAD); }
  function jdFrom(y, m, d) {
    if (m <= 2) { y -= 1; m += 12; }
    var A = Math.floor(y / 100), B = 2 - A + Math.floor(A / 4);
    return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + d + B - 1524.5;
  }
  function sunAt(jd) {
    var T = (jd - 2451545.0) / 36525;
    var L0 = (280.46646 + 36000.76983 * T) % 360;
    var M = 357.52911 + 35999.05029 * T;
    var e = 0.016708634 - 0.000042037 * T;
    var C = (1.914602 - 0.004817 * T) * sind(M) + (0.019993 - 0.000101 * T) * sind(2 * M) + 0.000289 * sind(3 * M);
    var omega = 125.04 - 1934.136 * T;
    var lam = L0 + C - 0.00569 - 0.00478 * sind(omega);
    var eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
    var eps = eps0 + 0.00256 * cosd(omega);
    var decl = Math.asin(sind(eps) * sind(lam)) * DEG;
    var yy = Math.pow(Math.tan(eps * RAD / 2), 2);
    var eot = 4 * DEG * (yy * sind(2 * L0) - 2 * e * sind(M) + 4 * e * yy * sind(M) * cosd(2 * L0)
      - 0.5 * yy * yy * sind(4 * L0) - 1.25 * e * e * sind(2 * M));
    return { decl: decl, eot: eot };
  }
  function hourAngle(alt, lat, decl) {
    var c = (sind(alt) - sind(lat) * sind(decl)) / (cosd(lat) * cosd(decl));
    if (c > 1 || c < -1) return NaN;
    return Math.acos(c) * DEG;
  }

  /**
   * Waktu shalat metode Kemenag RI (hisab): Subuh -20°, Isya -18°, Ashar bayangan = 1x tinggi benda (Syafi'i),
   * terbit/terbenam -0.833°, ihtiyat +2 menit (Terbit -2 menit), Imsak = Subuh - 10 menit, dibulatkan ke atas.
   * Hasil: menit sejak tengah malam (bilangan bulat) per kunci PRAYERS.
   */
  function computeTimes(cfg, y, m, d) {
    var lat = Number(cfg.lat), lon = Number(cfg.lon);
    var tz = (cfg.tzMode === 'device') ? -new Date(Date.UTC(y, m - 1, d, 12)).getTimezoneOffset() : (Number(cfg.tzOffsetMin) || 0);
    var jd = jdFrom(y, m, d) + (12 - tz / 60) / 24;
    var s = sunAt(jd);
    var noon = 720 - 4 * lon + tz - s.eot;
    var dip = cfg.elevation > 0 ? 0.0347 * Math.sqrt(Number(cfg.elevation)) : 0;
    var hSun = -(0.8333 + dip);
    var ih = Number(cfg.ihtiyat); if (isNaN(ih)) ih = 2;
    var asrAlt = Math.atan(1 / (1 + Math.tan(Math.abs(lat - s.decl) * RAD))) * DEG;

    var fajr = noon - hourAngle(-20, lat, s.decl) * 4;
    var sunrise = noon - hourAngle(hSun, lat, s.decl) * 4;
    var asr = noon + hourAngle(asrAlt, lat, s.decl) * 4;
    var maghrib = noon + hourAngle(hSun, lat, s.decl) * 4;
    var isha = noon + hourAngle(-18, lat, s.decl) * 4;

    var up = function (x) { return Math.ceil(x - 1e-9); };
    var r = {
      fajr: up(fajr + ih),
      sunrise: Math.floor(sunrise - ih),
      dhuhr: up(noon + ih),
      asr: up(asr + ih),
      maghrib: up(maghrib + ih),
      isha: up(isha + ih)
    };
    r.imsak = r.fajr - (Number(cfg.imsakMinutes) || 10);
    var adj = cfg.adjust || {};
    PRAYERS.forEach(function (k) { r[k] += Number(adj[k]) || 0; });
    return r;
  }

  /* ----------------------------------------------------------------- kalender Hijriah */
  var hijriFmt = null;
  function hijriFromGregorian(y, m, d, offset) {
    var dt = new Date(Date.UTC(y, m - 1, d + (offset || 0), 12));
    try {
      if (!hijriFmt) hijriFmt = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC' });
      var parts = hijriFmt.formatToParts(dt), o = {};
      parts.forEach(function (p) { if (p.type === 'day' || p.type === 'month' || p.type === 'year') o[p.type] = parseInt(String(p.value).replace(/[^0-9]/g, ''), 10); });
      if (o.year > 1300 && o.month >= 1 && o.month <= 12 && o.day >= 1) return { y: o.year, m: o.month, d: o.day };
    } catch (e) { /* jatuh ke algoritma tabular */ }
    return tabularHijri(dt);
  }
  function tabularHijri(dt) { // algoritma Kuwaiti (cadangan jika Intl tidak ada)
    var jd = Math.floor(dt.getTime() / 86400000 + 2440587.5 + 0.5);
    var l = jd - 1948440 + 10632, n = Math.floor((l - 1) / 10631);
    l = l - 10631 * n + 354;
    var j = Math.floor((10985 - l) / 5316) * Math.floor(50 * l / 17719) + Math.floor(l / 5670) * Math.floor(43 * l / 15238);
    l = l - Math.floor((30 - j) / 15) * Math.floor(17719 * j / 50) - Math.floor(j / 16) * Math.floor(15238 * j / 43) + 29;
    var mo = Math.floor(24 * l / 709), da = l - Math.floor(709 * mo / 24), yr = 30 * n + j - 30;
    return { y: yr, m: mo, d: da };
  }

  /** Daftar hari besar Islam mendatang (terurut), + acara khusus dari BO. */
  function upcomingEvents(cfg, nowLms) {
    var t0 = ymd(nowLms), base = Date.UTC(t0.y, t0.m - 1, t0.d);
    var scan = [];
    for (var i = 0; i <= 400; i++) {
      var g = new Date(base + i * 86400000);
      scan.push(hijriFromGregorian(g.getUTCFullYear(), g.getUTCMonth() + 1, g.getUTCDate(), cfg.hijriOffset));
    }
    var out = [];
    HOLIDAYS.forEach(function (h) {
      if (!cfg.holidays || !cfg.holidays[h.id]) return;
      for (var i = 0; i < scan.length; i++) {
        if (scan[i].m === h.m && scan[i].d === h.d) { out.push({ id: h.id, name: h.name + ' ' + scan[i].y + ' H', days: i }); break; }
      }
    });
    (cfg.customEvents || []).forEach(function (ev, idx) {
      var mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ev.date || '');
      if (!mm || !ev.name) return;
      var days = Math.round((Date.UTC(+mm[1], +mm[2] - 1, +mm[3]) - base) / 86400000);
      if (days >= 0 && days <= 400) out.push({ id: 'c' + idx, name: ev.name, days: days });
    });
    out.sort(function (a, b) { return a.days - b.days; });
    return out.slice(0, Math.max(1, Number(cfg.holidayMax) || 5));
  }

  /* ----------------------------------------------------------------- jadwal untuk satu hari */
  /** Kembalikan {key: menit} untuk tanggal lokal tertentu (hisab lokal). */
  function scheduleFor(cfg, lmsOfDay) {
    var d = ymd(lmsOfDay);
    return computeTimes(cfg, d.y, d.m, d.d);
  }

  /**
   * Parameter satu siklus shalat: berapa menit adzan->iqamah dan lama layar "sedang shalat".
   * Dzuhur hari Jumat memakai pengaturan Jumat jika diaktifkan.
   */
  function cycleParams(cfg, key, dow) {
    var wait = Number((cfg.iqamah || {})[key]), dur = Number((cfg.shalat || {})[key]);
    if (isNaN(wait)) wait = 10;
    if (isNaN(dur)) dur = 10;
    var label = PRAYER_LABEL[key];
    if (key === 'dhuhr' && dow === 5 && cfg.jumat && cfg.jumat.enabled) {
      wait = Number(cfg.jumat.wait); dur = Number(cfg.jumat.duration);
      if (isNaN(wait)) wait = 30;
      if (isNaN(dur)) dur = 20;
      label = 'Jumat';
    }
    return { waitMin: wait, durMin: dur, label: label };
  }

  root.SH = {
    PRAYERS: PRAYERS, PRAYER_LABEL: PRAYER_LABEL, ADZAN_PRAYERS: ADZAN_PRAYERS,
    DAYS: DAYS, MONTHS: MONTHS, HIJRI_MONTHS: HIJRI_MONTHS, HOLIDAYS: HOLIDAYS,
    DEFAULTS: DEFAULTS, DEFAULT_HADITHS: DEFAULT_HADITHS,
    merge: merge, withDefaults: withDefaults, clone: clone,
    tzMinutes: tzMinutes, localMs: localMs, ymd: ymd, dayStart: dayStart, pad: pad, hhmm: hhmm,
    computeTimes: computeTimes, scheduleFor: scheduleFor, cycleParams: cycleParams,
    hijriFromGregorian: hijriFromGregorian, upcomingEvents: upcomingEvents
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.SH;
})(typeof window !== 'undefined' ? window : globalThis);
