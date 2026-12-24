package com.masjid.jadwalstb;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Layar penuh: WebView yang menampilkan http://127.0.0.1:8080/display.html */
public class MainActivity extends Activity {

    private WebView webView;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean loadedOk = false;

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true); }
        else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);
        ServerHolder.ensureStarted(this);
        try { startService(new Intent(this, BoService.class)); } catch (Exception ignored) { }
        buildWebView();
        askOverlayPermissionOnce();
    }

    private String url() { return "http://127.0.0.1:" + ServerHolder.port() + "/display.html"; }

    private void buildWebView() {
        webView = new WebView(this);
        webView.setBackgroundColor(Color.BLACK);
        webView.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);   // audio adzan/murottal bisa jalan otomatis
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        // Tampilan harus selalu 1:1 dengan layar: matikan zoom, "wide viewport" dan pembesaran teks sistem
        s.setUseWideViewPort(false);
        s.setLoadWithOverviewMode(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        webView.setInitialScale(0);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView v, String u) { loadedOk = true; }

            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                // hanya halaman utama; kegagalan API cuaca dsb. ditangani oleh JavaScript
                if (r.isForMainFrame()) {
                    loadedOk = false;
                    handler.postDelayed(() -> { if (!loadedOk && webView != null) webView.loadUrl(url()); }, 2000);
                }
            }

            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                // WebView mati karena memori: bangun ulang tanpa menutup aplikasi
                handler.post(() -> { try { recreate(); } catch (Exception ignored) { } });
                return true;
            }
        });
        setContentView(webView);
        webView.loadUrl(url());
    }

    private void askOverlayPermissionOnce() {
        // Android 10+ melarang aplikasi membuka layar sendiri saat boot, kecuali punya izin "tampil di atas aplikasi lain".
        if (Build.VERSION.SDK_INT < 23) return;
        SharedPreferences sp = getSharedPreferences("jadwal", Context.MODE_PRIVATE);
        if (sp.getBoolean("overlayAsked", false) || Settings.canDrawOverlays(this)) return;
        sp.edit().putBoolean("overlayAsked", true).apply();
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())));
        } catch (Exception ignored) { /* beberapa STB tidak punya layar ini */ }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (webView != null && !loadedOk) webView.loadUrl(url());
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemUi();
    }

    @Override protected void onResume() {
        super.onResume();
        hideSystemUi();
        if (webView != null) webView.onResume();
    }

    @Override protected void onPause() {
        super.onPause();
        // WebView sengaja tidak di-pause supaya jam & audio tetap jalan
    }

    @SuppressWarnings("deprecation")
    private void hideSystemUi() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }

    @Override public boolean onKeyDown(int keyCode, KeyEvent event) {
        // Tombol Back diabaikan supaya layar masjid tidak tertutup tidak sengaja.
        if (keyCode == KeyEvent.KEYCODE_BACK) return true;
        return super.onKeyDown(keyCode, event);
    }

    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (webView != null) {
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) parent.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
