package com.masjid.jadwalstb;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

/** Menjaga server Back Office tetap hidup selama proses aplikasi berjalan. */
public class BoService extends Service {
    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        ServerHolder.ensureStarted(this);
        return START_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
