package com.masjid.jadwalstb;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Handler;
import android.os.Looper;

import java.io.File;
import java.io.IOException;

/** Satu-satunya instance server per proses. Aman dipanggil berulang kali. */
public final class ServerHolder {
    private static BoServer server;

    private ServerHolder() { }

    public static synchronized BoServer ensureStarted(final Context ctx) {
        final Context app = ctx.getApplicationContext();
        if (server != null && server.isRunning()) return server;
        server = new BoServer(
                new File(app.getFilesDir(), "data"),
                path -> app.getAssets().open(path),
                json -> { applyLauncherSetting(app, json); SleepController.reschedule(app); },
                () -> NetUtil.getLocalIp(app));
        server.setHook(new BoServer.Hook() {
            @Override public String status() { return SleepController.status(app); }
            @Override public void act(final String what) {
                new Handler(Looper.getMainLooper()).post(new Runnable() {
                    @Override public void run() {
                        if ("lock".equals(what)) SleepController.lock(app); else SleepController.requestAdmin(app);
                    }
                });
            }
        });
        SleepController.reschedule(app);
        try {
            server.start(8080);
        } catch (IOException e) {
            e.printStackTrace();
        }
        return server;
    }

    public static synchronized int port() { return server != null ? server.getPort() : 8080; }

    /** Opsi "Jadikan launcher" dari BO: aktif/nonaktifkan alias HOME. */
    static void applyLauncherSetting(Context app, String json) {
        boolean on = json != null && json.replace(" ", "").contains("\"launcherHome\":true");
        try {
            ComponentName cn = new ComponentName(app, app.getPackageName() + ".HomeAlias");
            app.getPackageManager().setComponentEnabledSetting(cn,
                    on ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED : PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                    PackageManager.DONT_KILL_APP);
        } catch (Exception ignored) { }
    }
}
