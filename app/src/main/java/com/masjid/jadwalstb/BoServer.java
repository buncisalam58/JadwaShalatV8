package com.masjid.jadwalstb;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Server HTTP mini untuk layar TV + Back Office (BO).
 * Java murni (tanpa kelas android.*) supaya bisa diuji di JVM biasa.
 *
 *  - /display.html  : layar TV (dibuka WebView di 127.0.0.1)
 *  - /bo.html       : halaman pengaturan (dibuka dari HP / browser PC)
 *  - /api/*         : konfigurasi, upload media, login
 *  - /media/*       : gambar & audio yang diupload dari BO (disimpan di memori internal STB)
 */
public class BoServer {

    public interface AssetSource { InputStream open(String path) throws IOException; }

    public interface Listener { void onConfigSaved(String json); }

    public interface IpProvider { String getIp(); }

    /** Hubungan ke fitur sistem (tidur layar). act: "lock" | "perm". */
    public interface Hook { String status(); void act(String what); }

    private static final int MAX_CONFIG_BYTES = 3 * 1024 * 1024;
    private static final long MAX_UPLOAD_BYTES = 120L * 1024 * 1024;
    private static final String DEFAULT_PASSWORD = "123456";

    private final File dataDir;
    private final File mediaDir;
    private final File configFile;
    private final File authFile;
    private final File cloudFile;
    private final AssetSource assets;
    private final Listener listener;
    private final IpProvider ipProvider;
    private final SecureRandom random = new SecureRandom();
    private final AtomicLong rev = new AtomicLong(System.currentTimeMillis() / 1000L);
    private final AtomicLong cmdSeq = new AtomicLong(0);

    private volatile String lastCmd = null;
    private volatile Hook hook;
    private volatile ServerSocket serverSocket;
    private volatile boolean running;
    private ExecutorService pool;
    private int port;

    // data auth
    private String salt, hash, secret;
    private boolean passwordIsDefault;

    public BoServer(File dataDir, AssetSource assets, Listener listener, IpProvider ipProvider) {
        this.dataDir = dataDir;
        this.mediaDir = new File(dataDir, "media");
        this.configFile = new File(dataDir, "config.json");
        this.authFile = new File(dataDir, "auth.json");
        this.cloudFile = new File(dataDir, "cloud.json");
        this.assets = assets;
        this.listener = listener;
        this.ipProvider = ipProvider;
        //noinspection ResultOfMethodCallIgnored
        mediaDir.mkdirs();
        loadAuth();
    }

    // ------------------------------------------------------------------ lifecycle

    public synchronized int start(int preferredPort) throws IOException {
        if (running) return port;
        IOException last = null;
        for (int p = preferredPort; p < preferredPort + 10; p++) {
            try {
                ServerSocket ss = new ServerSocket(p, 50);
                ss.setReuseAddress(true);
                serverSocket = ss;
                port = p;
                break;
            } catch (IOException e) { last = e; }
        }
        if (serverSocket == null) throw last != null ? last : new IOException("no port");
        running = true;
        pool = Executors.newCachedThreadPool();
        final ServerSocket ss = serverSocket;
        Thread t = new Thread(() -> {
            while (running) {
                try {
                    final Socket s = ss.accept();
                    pool.execute(() -> handle(s));
                } catch (IOException e) {
                    if (!running) break;
                }
            }
        }, "bo-accept");
        t.setDaemon(true);
        t.start();
        return port;
    }

    public synchronized void stop() {
        running = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (IOException ignored) { }
        serverSocket = null;
        if (pool != null) pool.shutdownNow();
    }

    public void setHook(Hook h) { this.hook = h; }
    public boolean isRunning() { return running; }
    public int getPort() { return port; }

    // ------------------------------------------------------------------ request handling

    private static class Req {
        String method, path, query;
        java.util.Map<String, String> headers = new java.util.HashMap<>();
        boolean loopback;
        InputStream in;
        long contentLength = 0;
        String header(String k) { return headers.get(k.toLowerCase(Locale.ROOT)); }
    }

    private void handle(Socket s) {
        try {
            s.setSoTimeout(60000);
            InputStream in = new BufferedInputStream(s.getInputStream(), 16384);
            OutputStream out = s.getOutputStream();
            Req r = parseRequest(in, s.getInetAddress());
            if (r == null) return;
            try {
                route(r, out);
            } catch (HttpError e) {
                sendJson(out, e.status, "{\"ok\":false,\"error\":" + q(e.getMessage()) + "}");
            } catch (Exception e) {
                sendJson(out, 500, "{\"ok\":false,\"error\":" + q(String.valueOf(e)) + "}");
            }
            out.flush();
        } catch (IOException ignored) {
        } finally {
            try { s.close(); } catch (IOException ignored) { }
        }
    }

    private static class HttpError extends RuntimeException {
        final int status;
        HttpError(int status, String msg) { super(msg); this.status = status; }
    }

    private Req parseRequest(InputStream in, InetAddress remote) throws IOException {
        ByteArrayOutputStream head = new ByteArrayOutputStream();
        int state = 0, b;
        while ((b = in.read()) != -1) {
            head.write(b);
            if (head.size() > 16384) return null;
            if ((state == 0 || state == 2) && b == '\r') state++;
            else if ((state == 1 || state == 3) && b == '\n') { state++; if (state == 4) break; }
            else state = 0;
        }
        if (state != 4) return null;
        String[] lines = new String(head.toByteArray(), StandardCharsets.ISO_8859_1).split("\r\n");
        String[] rl = lines[0].split(" ");
        if (rl.length < 2) return null;
        Req r = new Req();
        r.method = rl[0].toUpperCase(Locale.ROOT);
        String target = rl[1];
        int qi = target.indexOf('?');
        r.path = qi >= 0 ? target.substring(0, qi) : target;
        r.query = qi >= 0 ? target.substring(qi + 1) : "";
        for (int i = 1; i < lines.length; i++) {
            int c = lines[i].indexOf(':');
            if (c > 0) r.headers.put(lines[i].substring(0, c).trim().toLowerCase(Locale.ROOT), lines[i].substring(c + 1).trim());
        }
        String cl = r.header("content-length");
        if (cl != null) { try { r.contentLength = Long.parseLong(cl); } catch (NumberFormatException e) { return null; } }
        r.loopback = remote != null && remote.isLoopbackAddress();
        r.in = in;
        return r;
    }

    private void route(Req r, OutputStream out) throws IOException {
        String p = r.path;
        if (r.method.equals("OPTIONS")) { sendBytes(out, 204, "text/plain", new byte[0], null); return; }

        // ---------- API
        if (p.startsWith("/api/")) { api(r, out); return; }

        // ---------- media
        if (p.startsWith("/media/")) { serveMedia(r, out); return; }

        // ---------- halaman
        if (!r.method.equals("GET") && !r.method.equals("HEAD")) throw new HttpError(405, "method");
        if (p.equals("/") || p.equals("")) p = r.loopback ? "/display.html" : "/bo.html";
        else if (p.equals("/bo")) p = "/bo.html";
        else if (p.equals("/tv")) p = "/display.html";
        serveAsset(out, p);
    }

    private void serveAsset(OutputStream out, String p) throws IOException {
        if (!p.matches("/[A-Za-z0-9_./-]+") || p.contains("..")) throw new HttpError(404, "not found");
        InputStream is;
        try { is = assets.open("web" + p); } catch (IOException e) { throw new HttpError(404, "not found"); }
        try {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
            sendBytes(out, 200, mime(p), bo.toByteArray(), "Cache-Control: no-cache\r\n");
        } finally { is.close(); }
    }

    private void serveMedia(Req r, OutputStream out) throws IOException {
        String name = r.path.substring("/media/".length());
        if (!name.matches("[A-Za-z0-9_-]+\\.[A-Za-z0-9]{2,5}")) throw new HttpError(404, "not found");
        File f = new File(mediaDir, name);
        if (!f.isFile()) throw new HttpError(404, "not found");
        long len = f.length();
        long start = 0, end = len - 1;
        int status = 200;
        String range = r.header("range");
        if (range != null && range.startsWith("bytes=")) {
            try {
                String[] pr = range.substring(6).split("-", 2);
                if (!pr[0].isEmpty()) {
                    start = Long.parseLong(pr[0]);
                    if (pr.length > 1 && !pr[1].isEmpty()) end = Math.min(end, Long.parseLong(pr[1]));
                } else if (pr.length > 1 && !pr[1].isEmpty()) {
                    start = Math.max(0, len - Long.parseLong(pr[1]));
                }
                if (start > end || start >= len) {
                    writeHead(out, 416, "text/plain", 0, "Content-Range: bytes */" + len + "\r\n");
                    return;
                }
                status = 206;
            } catch (NumberFormatException ignored) { start = 0; end = len - 1; }
        }
        long count = end - start + 1;
        String extra = "Accept-Ranges: bytes\r\nCache-Control: public, max-age=86400\r\n";
        if (status == 206) extra += "Content-Range: bytes " + start + "-" + end + "/" + len + "\r\n";
        writeHead(out, status, mime(name), count, extra);
        if (r.method.equals("HEAD")) return;
        try (FileInputStream fis = new FileInputStream(f)) {
            long skipped = 0;
            while (skipped < start) { long s = fis.skip(start - skipped); if (s <= 0) break; skipped += s; }
            byte[] buf = new byte[32768];
            long left = count;
            while (left > 0) {
                int n = fis.read(buf, 0, (int) Math.min(buf.length, left));
                if (n < 0) break;
                out.write(buf, 0, n);
                left -= n;
            }
        }
    }

    // ------------------------------------------------------------------ API

    private void api(Req r, OutputStream out) throws IOException {
        String p = r.path;
        boolean get = r.method.equals("GET");
        boolean post = r.method.equals("POST");

        if (get && p.equals("/api/ping")) {
            sendJson(out, 200, "{\"ok\":true,\"app\":\"JadwalShalat\",\"version\":\"8.0\",\"ip\":" + q(ipProvider.getIp())
                    + ",\"port\":" + port + ",\"configured\":" + configFile.isFile()
                    + ",\"defaultPassword\":" + passwordIsDefault
                    + ",\"sleep\":" + (hook == null ? "null" : hook.status())
                    + ",\"cloud\":{\"linked\":" + (cloudCreds() != null) + "}}");
            return;
        }
        // sambungan Remote Cloud: kredensial hanya boleh dibaca layar TV sendiri (loopback)
        if (get && p.equals("/api/cloud")) {
            if (!r.loopback) throw new HttpError(403, "Hanya dari layar TV");
            String[] c = cloudCreds();
            if (c == null) { sendJson(out, 200, "{\"linked\":false}"); return; }
            sendJson(out, 200, "{\"linked\":true,\"server\":" + q(c[0]) + ",\"id\":" + q(c[1]) + ",\"secret\":" + q(c[2]) + ",\"token\":" + q(token()) + "}");
            return;
        }
        // dari layar TV sendiri (loopback) saja: tidurkan layar / minta izin admin perangkat
        if (post && (p.equals("/api/sleepnow") || p.equals("/api/sleepperm"))) {
            if (!r.loopback) throw new HttpError(403, "Hanya dari layar TV");
            Hook h = hook;
            if (h != null) h.act(p.equals("/api/sleepnow") ? "lock" : "perm");
            sendJson(out, 200, "{\"ok\":true}");
            return;
        }
        if (get && p.equals("/api/state")) {
            String c = lastCmd;
            sendJson(out, 200, "{\"rev\":" + rev.get() + ",\"cmd\":" + (c == null ? "null" : c) + "}");
            return;
        }
        if (get && p.equals("/api/config")) {
            String s = readText(configFile);
            sendJson(out, 200, s == null ? "{}" : s);
            return;
        }
        if (post && p.equals("/api/login")) {
            String pass = jsonField(readBody(r, 4096), "password");
            if (pass != null && checkPassword(pass)) {
                sendJson(out, 200, "{\"ok\":true,\"token\":" + q(token()) + ",\"defaultPassword\":" + passwordIsDefault + "}");
            } else {
                try { Thread.sleep(900); } catch (InterruptedException ignored) { }
                throw new HttpError(401, "Password salah");
            }
            return;
        }

        // ----- di bawah ini wajib login (token) -----
        requireAuth(r);

        if (get && p.equals("/api/me")) { sendJson(out, 200, "{\"ok\":true}"); return; }
        if (post && p.equals("/api/cloud")) {
            String body = readBody(r, 4096);
            if ("true".equals(jsonRaw(body, "unlink"))) {
                synchronized (this) { if (cloudFile.exists()) cloudFile.delete(); }
                sendJson(out, 200, "{\"ok\":true,\"linked\":false}");
                return;
            }
            String server = jsonField(body, "server"), id = jsonField(body, "id"), secret = jsonField(body, "secret");
            if (server == null || id == null || secret == null || !id.matches("[A-Za-z0-9_-]{8,64}") || !secret.matches("[A-Za-z0-9_-]{20,128}"))
                throw new HttpError(400, "Data sambungan tidak valid");
            server = server.trim().replaceAll("/+$", "");
            if (!server.matches("https://[A-Za-z0-9.-]+(:[0-9]+)?") && !server.matches("http://(127\\.0\\.0\\.1|localhost|192\\.168\\.[0-9.]+|10\\.[0-9.]+)(:[0-9]+)?"))
                throw new HttpError(400, "Alamat server harus https://");
            synchronized (this) {
                writeText(cloudFile, "{\"server\":" + q(server) + ",\"id\":" + q(id) + ",\"secret\":" + q(secret) + "}");
            }
            sendJson(out, 200, "{\"ok\":true,\"linked\":true}");
            return;
        }
        if (post && p.equals("/api/config")) {
            String body = readBody(r, MAX_CONFIG_BYTES);
            if (!JsonCheck.isObject(body)) throw new HttpError(400, "JSON tidak valid");
            synchronized (this) {
                writeText(configFile, body);
                rev.incrementAndGet();
            }
            collectGarbage(body);
            if (listener != null) { try { listener.onConfigSaved(body); } catch (Exception ignored) { } }
            sendJson(out, 200, "{\"ok\":true,\"rev\":" + rev.get() + "}");
            return;
        }
        if (post && p.equals("/api/upload")) {
            String name = queryParam(r.query, "name");
            String ext = extOf(name);
            if (ext == null) throw new HttpError(415, "Tipe file tidak didukung");
            if (r.contentLength <= 0) throw new HttpError(400, "File kosong");
            if (r.contentLength > MAX_UPLOAD_BYTES) throw new HttpError(413, "File terlalu besar (maks 120 MB)");
            String fname = Long.toString(System.currentTimeMillis(), 36) + Integer.toString(random.nextInt(46656), 36) + "." + ext;
            File tmp = new File(mediaDir, fname + ".part");
            long left = r.contentLength;
            try (FileOutputStream fos = new FileOutputStream(tmp)) {
                byte[] buf = new byte[32768];
                while (left > 0) {
                    int n = r.in.read(buf, 0, (int) Math.min(buf.length, left));
                    if (n < 0) break;
                    fos.write(buf, 0, n);
                    left -= n;
                }
            }
            if (left > 0) { //noinspection ResultOfMethodCallIgnored
                tmp.delete(); throw new HttpError(400, "Upload terputus"); }
            File dest = new File(mediaDir, fname);
            if (!tmp.renameTo(dest)) { //noinspection ResultOfMethodCallIgnored
                tmp.delete(); throw new HttpError(500, "Gagal menyimpan"); }
            sendJson(out, 200, "{\"ok\":true,\"url\":" + q("/media/" + fname) + ",\"size\":" + dest.length() + "}");
            return;
        }
        if (post && p.equals("/api/password")) {
            String body = readBody(r, 4096);
            String oldP = jsonField(body, "old"), newP = jsonField(body, "new");
            if (oldP == null || !checkPassword(oldP)) throw new HttpError(403, "Password lama salah");
            if (newP == null || newP.length() < 4) throw new HttpError(400, "Password baru minimal 4 karakter");
            setPassword(newP);
            sendJson(out, 200, "{\"ok\":true,\"token\":" + q(token()) + "}");
            return;
        }
        if (post && p.equals("/api/command")) {
            String body = readBody(r, 8192);
            if (!JsonCheck.isObject(body)) throw new HttpError(400, "JSON tidak valid");
            long id = cmdSeq.incrementAndGet() + System.currentTimeMillis();
            String rest = body.trim();
            rest = rest.substring(1, rest.length() - 1).trim();
            lastCmd = "{\"id\":" + id + (rest.isEmpty() ? "" : "," + rest) + "}";
            rev.incrementAndGet();
            sendJson(out, 200, "{\"ok\":true}");
            return;
        }
        if (post && p.equals("/api/reset")) {
            synchronized (this) {
                //noinspection ResultOfMethodCallIgnored
                configFile.delete();
                File[] fs = mediaDir.listFiles();
                if (fs != null) for (File f : fs) //noinspection ResultOfMethodCallIgnored
                    f.delete();
                rev.incrementAndGet();
            }
            sendJson(out, 200, "{\"ok\":true}");
            return;
        }
        if (get && p.equals("/api/media")) {
            StringBuilder sb = new StringBuilder("[");
            File[] fs = mediaDir.listFiles();
            boolean first = true;
            if (fs != null) for (File f : fs) {
                if (f.getName().endsWith(".part")) continue;
                if (!first) sb.append(',');
                first = false;
                sb.append("{\"url\":").append(q("/media/" + f.getName())).append(",\"size\":").append(f.length()).append('}');
            }
            sendJson(out, 200, sb.append(']').toString());
            return;
        }
        throw new HttpError(404, "endpoint tidak ada");
    }

    // ------------------------------------------------------------------ auth

    private synchronized void loadAuth() {
        String s = readText(authFile);
        if (s != null) {
            salt = jsonField(s, "salt");
            hash = jsonField(s, "hash");
            secret = jsonField(s, "secret");
            passwordIsDefault = s.contains("\"isDefault\":true");
        }
        if (salt == null || hash == null || secret == null) {
            secret = randomHex(24);
            salt = randomHex(8);
            hash = sha256(salt + DEFAULT_PASSWORD);
            passwordIsDefault = true;
            saveAuth();
        }
    }

    private void saveAuth() {
        writeText(authFile, "{\"salt\":" + q(salt) + ",\"hash\":" + q(hash) + ",\"secret\":" + q(secret)
                + ",\"isDefault\":" + passwordIsDefault + "}");
    }

    private synchronized boolean checkPassword(String pass) {
        return constEq(sha256(salt + pass), hash);
    }

    private synchronized void setPassword(String pass) {
        salt = randomHex(8);
        hash = sha256(salt + pass);
        secret = randomHex(24); // token lama otomatis tidak berlaku
        passwordIsDefault = pass.equals(DEFAULT_PASSWORD);
        saveAuth();
    }

    private synchronized String token() { return sha256(secret + ":" + hash); }

    private void requireAuth(Req r) {
        String t = r.header("x-token");
        if (t == null || !constEq(t, token())) throw new HttpError(401, "Belum login / sesi habis");
    }

    private static boolean constEq(String a, String b) {
        if (a == null || b == null || a.length() != b.length()) return false;
        int d = 0;
        for (int i = 0; i < a.length(); i++) d |= a.charAt(i) ^ b.charAt(i);
        return d == 0;
    }

    private String randomHex(int bytes) {
        byte[] b = new byte[bytes];
        random.nextBytes(b);
        return hex(b);
    }

    private static String sha256(String s) {
        try {
            return hex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) { throw new RuntimeException(e); }
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    // ------------------------------------------------------------------ media GC

    /** Hapus file media yang tidak lagi dipakai konfigurasi (dan sudah lebih tua dari 30 menit). */
    private void collectGarbage(String configJson) {
        java.util.Set<String> used = new java.util.HashSet<>();
        Matcher m = Pattern.compile("/media/([A-Za-z0-9_-]+\\.[A-Za-z0-9]{2,5})").matcher(configJson);
        while (m.find()) used.add(m.group(1));
        File[] fs = mediaDir.listFiles();
        if (fs == null) return;
        long now = System.currentTimeMillis();
        for (File f : fs) {
            boolean stalePart = f.getName().endsWith(".part") && now - f.lastModified() > 3600_000L;
            if (stalePart || (!used.contains(f.getName()) && now - f.lastModified() > 30 * 60_000L)) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    // ------------------------------------------------------------------ util

    private String readBody(Req r, int max) throws IOException {
        if (r.contentLength > max) throw new HttpError(413, "Data terlalu besar");
        byte[] b = new byte[(int) r.contentLength];
        int off = 0;
        while (off < b.length) {
            int n = r.in.read(b, off, b.length - off);
            if (n < 0) throw new HttpError(400, "Body terputus");
            off += n;
        }
        return new String(b, StandardCharsets.UTF_8);
    }

    private static String queryParam(String query, String key) {
        for (String kv : query.split("&")) {
            int e = kv.indexOf('=');
            if (e > 0 && kv.substring(0, e).equals(key)) {
                try { return java.net.URLDecoder.decode(kv.substring(e + 1), "UTF-8"); } catch (Exception ex) { return ""; }
            }
        }
        return "";
    }

    private static String extOf(String name) {
        if (name == null) return null;
        int d = name.lastIndexOf('.');
        if (d < 0) return null;
        String e = name.substring(d + 1).toLowerCase(Locale.ROOT);
        switch (e) {
            case "jpg": case "jpeg": case "png": case "webp": case "gif": case "svg":
            case "mp3": case "m4a": case "aac": case "ogg": case "wav": case "mp4": case "webm":
                return e;
            default: return null;
        }
    }

    private static String mime(String path) {
        String l = path.toLowerCase(Locale.ROOT);
        if (l.endsWith(".html")) return "text/html; charset=utf-8";
        if (l.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (l.endsWith(".css")) return "text/css; charset=utf-8";
        if (l.endsWith(".json")) return "application/json; charset=utf-8";
        if (l.endsWith(".png")) return "image/png";
        if (l.endsWith(".jpg") || l.endsWith(".jpeg")) return "image/jpeg";
        if (l.endsWith(".webp")) return "image/webp";
        if (l.endsWith(".gif")) return "image/gif";
        if (l.endsWith(".svg")) return "image/svg+xml";
        if (l.endsWith(".mp3")) return "audio/mpeg";
        if (l.endsWith(".m4a") || l.endsWith(".aac")) return "audio/mp4";
        if (l.endsWith(".ogg")) return "audio/ogg";
        if (l.endsWith(".wav")) return "audio/wav";
        if (l.endsWith(".mp4")) return "video/mp4";
        if (l.endsWith(".webm")) return "video/webm";
        return "application/octet-stream";
    }

    private static String readText(File f) {
        if (!f.isFile()) return null;
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return new String(bo.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) { return null; }
    }

    /** Tulis atomik: file sementara lalu rename, supaya aman jika listrik padam. */
    private static void writeText(File f, String s) {
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(s.getBytes(StandardCharsets.UTF_8));
            fos.getFD().sync();
        } catch (IOException e) { throw new HttpError(500, "Gagal menulis file: " + e.getMessage()); }
        if (!tmp.renameTo(f)) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            if (!tmp.renameTo(f)) throw new HttpError(500, "Gagal menyimpan file");
        }
    }

    /** Ambil nilai string sederhana dari JSON datar. */
    /** nilai mentah (true/false/angka) dari field JSON sederhana */
    static String jsonRaw(String json, String key) {
        if (json == null) return null;
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*(true|false|-?[0-9.]+)").matcher(json);
        return m.find() ? m.group(1) : null;
    }

    private synchronized String[] cloudCreds() {
        String s = readText(cloudFile);
        if (s == null) return null;
        String sv = jsonField(s, "server"), id = jsonField(s, "id"), sec = jsonField(s, "secret");
        return (sv == null || id == null || sec == null) ? null : new String[]{sv, id, sec};
    }

    static String jsonField(String json, String key) {
        if (json == null) return null;
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(json);
        if (!m.find()) return null;
        String v = m.group(1);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < v.length(); i++) {
            char c = v.charAt(i);
            if (c == '\\' && i + 1 < v.length()) {
                char n = v.charAt(++i);
                switch (n) {
                    case 'n': sb.append('\n'); break;
                    case 't': sb.append('\t'); break;
                    case 'r': sb.append('\r'); break;
                    case 'u':
                        if (i + 4 < v.length()) { sb.append((char) Integer.parseInt(v.substring(i + 1, i + 5), 16)); i += 4; }
                        break;
                    default: sb.append(n);
                }
            } else sb.append(c);
        }
        return sb.toString();
    }

    static String q(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c)); else sb.append(c);
            }
        }
        return sb.append('"').toString();
    }

    private void sendJson(OutputStream out, int status, String json) throws IOException {
        sendBytes(out, status, "application/json; charset=utf-8", json.getBytes(StandardCharsets.UTF_8), "Cache-Control: no-store\r\n");
    }

    private void sendBytes(OutputStream out, int status, String type, byte[] body, String extra) throws IOException {
        writeHead(out, status, type, body.length, extra);
        out.write(body);
    }

    private void writeHead(OutputStream out, int status, String type, long len, String extra) throws IOException {
        String text;
        switch (status) {
            case 200: text = "OK"; break;
            case 204: text = "No Content"; break;
            case 206: text = "Partial Content"; break;
            case 400: text = "Bad Request"; break;
            case 401: text = "Unauthorized"; break;
            case 403: text = "Forbidden"; break;
            case 404: text = "Not Found"; break;
            case 405: text = "Method Not Allowed"; break;
            case 413: text = "Payload Too Large"; break;
            case 415: text = "Unsupported Media Type"; break;
            case 416: text = "Range Not Satisfiable"; break;
            default: text = "Error";
        }
        String h = "HTTP/1.1 " + status + " " + text + "\r\nContent-Type: " + type + "\r\nContent-Length: " + len
                + "\r\nConnection: close\r\n" + (extra == null ? "" : extra) + "\r\n";
        out.write(h.getBytes(StandardCharsets.ISO_8859_1));
    }

    // ------------------------------------------------------------------ validator JSON kecil

    static final class JsonCheck {
        private final String s;
        private int i = 0;
        private JsonCheck(String s) { this.s = s; }

        static boolean isObject(String s) {
            if (s == null) return false;
            JsonCheck c = new JsonCheck(s);
            try {
                c.ws();
                if (c.i >= s.length() || s.charAt(c.i) != '{') return false;
                c.value(0);
                c.ws();
                return c.i == s.length();
            } catch (RuntimeException e) { return false; }
        }

        private void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }
        private char peek() { if (i >= s.length()) throw new IllegalStateException(); return s.charAt(i); }
        private void expect(char c) { if (peek() != c) throw new IllegalStateException(); i++; }

        private void value(int depth) {
            if (depth > 40) throw new IllegalStateException();
            ws();
            char c = peek();
            if (c == '{') {
                i++; ws();
                if (peek() == '}') { i++; return; }
                while (true) {
                    ws(); string(); ws(); expect(':'); value(depth + 1); ws();
                    if (peek() == ',') { i++; continue; }
                    expect('}'); return;
                }
            } else if (c == '[') {
                i++; ws();
                if (peek() == ']') { i++; return; }
                while (true) {
                    value(depth + 1); ws();
                    if (peek() == ',') { i++; continue; }
                    expect(']'); return;
                }
            } else if (c == '"') string();
            else if (s.startsWith("true", i)) i += 4;
            else if (s.startsWith("false", i)) i += 5;
            else if (s.startsWith("null", i)) i += 4;
            else {
                int st = i;
                while (i < s.length() && "+-0123456789.eE".indexOf(s.charAt(i)) >= 0) i++;
                if (st == i) throw new IllegalStateException();
                Double.parseDouble(s.substring(st, i));
            }
        }

        private void string() {
            expect('"');
            while (true) {
                char c = peek();
                i++;
                if (c == '"') return;
                if (c == '\\') i++;
            }
        }
    }
}
