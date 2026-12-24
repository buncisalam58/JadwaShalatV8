package com.masjid.jadwalstb;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.Calendar;
import java.util.SimpleTimeZone;
import java.util.TimeZone;

/**
 * Jadwal tidur otomatis: mematikan layar (STB tidur, TV ikut standby bila HDMI-CEC aktif)
 * pada jam tertentu dan menyalakannya kembali pada jam bangun. Dijadwalkan dengan AlarmManager.setAlarmClock
 * (tepat waktu, tidak butuh izin khusus, membangunkan perangkat).
 */
public final class SleepController {
    static final String ACT_OFF = "com.masjid.jadwalstb.SLEEP_OFF";
    static final String ACT_ON = "com.masjid.jadwalstb.SLEEP_ON";
    static final String ACT_RETRY = "com.masjid.jadwalstb.SLEEP_RETRY";
    private static final long CLOCK_OK_MS = 1700000000000L;   // jam perangkat sebelum ini = belum sinkron

    private SleepController() { }

    static final class Plan {
        boolean enabled, lock;
        int offMin = -1, onMin = -1;
        TimeZone tz = TimeZone.getDefault();
        boolean valid() { return enabled && offMin >= 0 && onMin >= 0 && offMin != onMin; }
    }

    static Plan plan(Context c) {
        Plan p = new Plan();
        try {
            File f = new File(new File(c.getFilesDir(), "data"), "config.json");
            if (!f.isFile()) return p;
            InputStream in = new FileInputStream(f);
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] b = new byte[8192]; int n;
            while ((n = in.read(b)) > 0) bo.write(b, 0, n);
            in.close();
            JSONObject cfg = new JSONObject(bo.toString("UTF-8"));
            JSONObject s = cfg.optJSONObject("sleep");
            if (s == null) return p;
            p.enabled = s.optBoolean("enabled", false);
            p.lock = !"black".equals(s.optString("mode", "lock"));
            p.offMin = toMin(s.optString("off", "21:00"));
            p.onMin = toMin(s.optString("on", "03:00"));
            if (!"device".equals(cfg.optString("tzMode", "fixed")))
                p.tz = new SimpleTimeZone(cfg.optInt("tzOffsetMin", 420) * 60000, "cfg");
        } catch (Exception ignored) { }
        return p;
    }

    static int toMin(String t) {
        try {
            String[] a = t.trim().split(":");
            int h = Integer.parseInt(a[0].trim()), m = Integer.parseInt(a[1].trim());
            if (h < 0 || h > 23 || m < 0 || m > 59) return -1;
            return h * 60 + m;
        } catch (Exception e) { return -1; }
    }

    static long nextOccurrence(int minOfDay, TimeZone tz, long now) {
        Calendar cal = Calendar.getInstance(tz);
        cal.setTimeInMillis(now);
        cal.set(Calendar.HOUR_OF_DAY, minOfDay / 60);
        cal.set(Calendar.MINUTE, minOfDay % 60);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        if (cal.getTimeInMillis() <= now + 1000) cal.add(Calendar.DAY_OF_YEAR, 1);
        return cal.getTimeInMillis();
    }

    static boolean inWindow(Plan p, long now) {
        Calendar cal = Calendar.getInstance(p.tz);
        cal.setTimeInMillis(now);
        int m = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE);
        return p.offMin < p.onMin ? (m >= p.offMin && m < p.onMin) : (m >= p.offMin || m < p.onMin);
    }

    private static PendingIntent pi(Context c, int code, String action) {
        Intent i = new Intent(c, SleepReceiver.class).setAction(action);
        int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getBroadcast(c, code, i, fl);
    }

    /** Pasang ulang alarm sesuai pengaturan terbaru. Aman dipanggil kapan saja. */
    public static void reschedule(Context c) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            PendingIntent off = pi(c, 1, ACT_OFF), on = pi(c, 2, ACT_ON), retry = pi(c, 3, ACT_RETRY);
            am.cancel(off); am.cancel(on); am.cancel(retry);
            Plan p = plan(c);
            if (!p.valid()) return;
            long now = System.currentTimeMillis();
            if (now < CLOCK_OK_MS) {   // jam belum sinkron dari internet: coba lagi 1 menit lagi
                am.set(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + 60000, retry);
                return;
            }
            if (!p.lock) return;       // mode "layar hitam saja" ditangani JavaScript, tanpa alarm
            int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent show = PendingIntent.getActivity(c, 9, new Intent(c, MainActivity.class), fl);
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(nextOccurrence(p.offMin, p.tz, now), show), off);
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(nextOccurrence(p.onMin, p.tz, now), show), on);
        } catch (Exception ignored) { }
    }

    static void onAlarm(Context c, String action) {
        try {
            Plan p = plan(c);
            if (p.valid() && p.lock) {
                if (ACT_OFF.equals(action) && inWindow(p, System.currentTimeMillis())) lock(c);
                else if (ACT_ON.equals(action)) wake(c);
            }
        } catch (Exception ignored) { }
        reschedule(c);
    }

    static ComponentName admin(Context c) { return new ComponentName(c, SleepAdminReceiver.class); }

    static boolean isAdmin(Context c) {
        try {
            DevicePolicyManager d = (DevicePolicyManager) c.getSystemService(Context.DEVICE_POLICY_SERVICE);
            return d != null && d.isAdminActive(admin(c));
        } catch (Exception e) { return false; }
    }

    /** Matikan layar (perangkat tidur). false bila izin belum diberikan. */
    public static boolean lock(Context c) {
        try {
            DevicePolicyManager d = (DevicePolicyManager) c.getSystemService(Context.DEVICE_POLICY_SERVICE);
            if (d != null && d.isAdminActive(admin(c))) { d.lockNow(); return true; }
        } catch (Exception ignored) { }
        return false;
    }

    @SuppressWarnings("deprecation")
    static void wake(Context c) {
        try {
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK
                        | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE, "jadwal:wake");
                wl.acquire(15000);
            }
        } catch (Exception ignored) { }
        try {
            Intent i = new Intent(c, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            c.startActivity(i);
        } catch (Exception ignored) { }
    }

    /** Munculkan layar sistem untuk memberi izin admin perangkat (dikonfirmasi dengan remote TV). */
    public static void requestAdmin(Context c) {
        try {
            Intent i = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
            i.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, admin(c));
            i.putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION, "Dipakai hanya untuk mematikan layar pada jam tidur yang diatur di Back Office.");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        } catch (Exception ignored) { }
    }

    /** JSON status untuk /api/ping. */
    public static String status(Context c) {
        boolean can = c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_DEVICE_ADMIN);
        return "{\"admin\":" + isAdmin(c) + ",\"canAdmin\":" + can
                + ",\"clockOk\":" + (System.currentTimeMillis() >= CLOCK_OK_MS) + "}";
    }
}
