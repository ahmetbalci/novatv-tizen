package local.novatv.remote;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;

import org.json.JSONObject;

public class MainActivity extends Activity {
    // Kept for the life of the process so that rotating or reopening the app keeps the TV connected
    private static RemoteServer server;

    private static RemoteServer.Screen current;

    private WebView web;
    private final RemoteServer.Screen screen = message ->
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                web.evaluateJavascript("novaMessage(" + JSONObject.quote(message) + ")", null);
            });

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        startServer();

        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(9, 10, 15));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // The page talks to the native side, so it must never be replaced by another one
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "NovaNative");
        setContentView(web);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            web.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                // A WebView ignores padding, margins do work
                ViewGroup.MarginLayoutParams layout =
                        (ViewGroup.MarginLayoutParams) view.getLayoutParams();
                layout.setMargins(bars.left, bars.top, bars.right, bars.bottom);
                view.setLayoutParams(layout);
                return WindowInsets.CONSUMED;
            });
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0, this::goBack);
        }
        web.loadUrl("file:///android_asset/index.html");
    }

    @Override
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    public void onBackPressed() {
        // Only called up to Android 12
        goBack();
    }

    @Override
    protected void onDestroy() {
        if (screen == current) server.setScreen(null);
        web.destroy();
        super.onDestroy();
    }

    private void goBack() {
        web.evaluateJavascript("window.novaBack()", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    private static synchronized void startServer() {
        if (server != null) return;
        server = new RemoteServer();
        server.start();
    }

    /** Address of this phone on the home network, shown in case the TV cannot find it. */
    private static String localAddress() {
        String found = "";
        try {
            for (NetworkInterface net : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!net.isUp() || net.isLoopback()) continue;
                for (InetAddress address : Collections.list(net.getInetAddresses())) {
                    if (!(address instanceof Inet4Address) || !address.isSiteLocalAddress()) continue;
                    if (net.getName().startsWith("wlan")) return address.getHostAddress();
                    found = address.getHostAddress();
                }
            }
        } catch (Exception e) {
            // Shown as "no Wi-Fi"
        }
        return found;
    }

    private class Bridge {
        /** The page is loaded and can receive messages */
        @JavascriptInterface
        public void ready() {
            runOnUiThread(() -> {
                current = screen;
                server.setScreen(screen);
            });
        }

        @JavascriptInterface
        public void send(String message) {
            server.sendToTv(message);
        }

        @JavascriptInterface
        public String address() {
            return localAddress();
        }
    }
}
