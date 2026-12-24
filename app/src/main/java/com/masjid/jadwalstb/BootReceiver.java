package com.masjid.jadwalstb;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;

/** Menjalankan aplikasi otomatis saat STB / TV dinyalakan. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(final Context context, Intent intent) {
        final Context app = context.getApplicationContext();
        try { app.startService(new Intent(app, BoService.class)); } catch (Exception ignored) { }
        SleepController.reschedule(app);
        launch(app);
        // percobaan ke-2: sebagian STB belum siap menampilkan UI tepat saat boot
        final PendingResult pr = goAsync();
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            try { launch(app); } finally { pr.finish(); }
        }, 8000);
    }

    private static void launch(Context app) {
        try {
            Intent i = new Intent(app, MainActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            app.startActivity(i);
        } catch (Exception ignored) { }
    }
}
