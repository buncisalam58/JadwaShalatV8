package com.masjid.jadwalstb;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Menerima alarm jam tidur / jam bangun. */
public class SleepReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        SleepController.onAlarm(context.getApplicationContext(), intent.getAction());
    }
}
