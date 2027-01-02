package app.configmycharger;

import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

/** What the page may ask of the app (web/app.ts). Calls arrive off the main thread. */
final class Bridge {
    private final MainActivity activity;
    private final WebView web;
    private final Ble ble;

    Bridge(MainActivity activity, WebView web, Ble ble) {
        this.activity = activity;
        this.web = web;
        this.ble = ble;
    }

    @JavascriptInterface
    public void ble(String message) {
        web.post(() -> {
            try {
                ble.handle(new JSONObject(message));
            } catch (Exception e) {
                android.util.Log.w("bridge", e);
            }
        });
    }

    @JavascriptInterface
    public void watch(boolean on) {
        web.post(() -> activity.watch(on));
    }

    @JavascriptInterface
    public void alert(String kind, String title, String body, String tag) {
        Alerts.show(activity, kind, title, body, tag);
    }

    @JavascriptInterface
    public void save(String name, String type, String base64) {
        byte[] data = Base64.decode(base64, Base64.DEFAULT);
        web.post(() -> activity.save(name, type, data));
    }
}
