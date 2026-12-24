# Remote Jadwal Shalat (Cloudflare)

Aplikasi web/PWA untuk mengontrol TV masjid dari mana saja. Login: email + password + 2FA (TOTP).
TV tetap sumber data; layar TV membuka koneksi keluar (WebSocket) ke Worker, sehingga tidak perlu buka port router.

## Pasang (sekali saja)
1. Buat akun Cloudflare (gratis), buka Workers & Pages sekali agar subdomain `*.workers.dev` terbentuk.
2. Buat API Token (template "Edit Cloudflare Workers"). Catat juga Account ID.
3. Di GitHub repo: Settings > Secrets and variables > Actions, tambah:
   - `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`
   - `PEPPER` (acak, min. 16 karakter, jangan diubah lagi setelah dipakai)
   - `SETUP_KEY` (kunci rahasia untuk membuat akun pemilik pertama)
4. Actions > "Deploy Remote Cloud" > Run workflow. Alamat: `https://jadwal-shalat-remote.<subdomain>.workers.dev/c/`

## Pemakaian
1. Buka `/c/`, masukkan SETUP_KEY, buat akun pemilik, pasang 2FA (aplikasi authenticator: masukkan kunci rahasia / tautan otpauth), simpan 8 kode pemulihan.
2. Tab TV > Tambah TV: muncul kode pairing (berlaku 15 menit).
3. Di Back Office lokal (WiFi masjid) > "Remote Cloud": isi alamat server + kode > Hubungkan.
4. Admin lain: tab Admin > Undang; kirim kode undangan (sekali pakai). Mereka wajib memasang 2FA.

## Keamanan
- Password: HMAC+PBKDF2; TOTP terenkripsi; kode pemulihan sekali pakai; kunci akun setelah 5 gagal.
- Sesi cookie HttpOnly/Secure/SameSite=Strict, 7 hari / 12 jam tidak aktif.
- CSRF (Origin + header X-BO), CSP ketat. Reset, ganti password lokal, pengaturan cloud, dan perintah tidur TIDAK bisa lewat internet.

## Batasan jujur
- Diuji dengan simulasi runtime Cloudflare, belum di Cloudflare sungguhan maupun TV asli.
- Tanpa QR (pakai kunci/tautan) dan tanpa verifikasi email (diganti undangan dari pemilik + 2FA wajib).
- TV yang sedang tidur (mode kunci layar) tampil offline. Unggah via internet maks. 25 MB.
- PBKDF2 100k bisa menyentuh batas CPU paket gratis; bila login gagal karena CPU, gunakan paket Workers berbayar.
