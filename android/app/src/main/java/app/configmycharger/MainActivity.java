package app.configmycharger;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.provider.MediaStore;
import android.view.View;
import android.webkit.MimeTypeMap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebBackForwardList;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/** The site in a web view, with what a web view lacks (see Bridge). */
public final class MainActivity extends Activity {
    static final String SITE_HOST = "configmycharger.app";
    private static final String START = "https://" + SITE_HOST + "/manage.html";
    private static final int PICK_FILE = 1, PERMISSIONS = 2;

    private ChargerWebView web;
    private FrameLayout frame;
    private WebView side; // another page of the site, shown over the one that holds the connection
    private Ble ble;
    private ValueCallback<Uri[]> pickedFile;
    private Runnable afterPermissions;
    private boolean serviceStarted;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Alerts.channels(this);
        open();
        Updates.check(this);
    }

    private void open() {
        web = new ChargerWebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(true);
        // The Manage page may reach a bridge on the own network over ws://.
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        // Kept at work while hidden, as long as there is something to watch.
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        ble = new Ble(this, web);
        web.addJavascriptInterface(new Bridge(this, web, ble), "ChargerNative");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, agent, disposition, type, length) -> browse(Uri.parse(url)));
        // The frame keeps the page clear of the status and navigation bars, which a web view does not do by itself.
        frame = new FrameLayout(this);
        frame.setFitsSystemWindows(true);
        frame.addView(web);
        setContentView(frame);
        web.loadUrl(START);
    }

    /** Runs `then` once the permissions were asked for; it checks itself what was given. */
    void ask(List<String> wanted, Runnable then) {
        List<String> missing = new ArrayList<>();
        for (String p : wanted) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        if (missing.isEmpty()) {
            then.run();
            return;
        }
        afterPermissions = then;
        requestPermissions(missing.toArray(new String[0]), PERMISSIONS);
    }

    static List<String> wantedPermissions() {
        List<String> wanted = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 31) {
            wanted.add(Manifest.permission.BLUETOOTH_SCAN);
            wanted.add(Manifest.permission.BLUETOOTH_CONNECT);
        } else wanted.add(Manifest.permission.ACCESS_FINE_LOCATION);
        if (Build.VERSION.SDK_INT >= 33) wanted.add(Manifest.permission.POST_NOTIFICATIONS);
        return wanted;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        Runnable then = afterPermissions;
        afterPermissions = null;
        if (code == PERMISSIONS && then != null) then.run();
        sayAlerts();
    }

    /** While true the page keeps running as if it were on screen, and the service keeps the phone awake for it. */
    void watch(boolean on) {
        if (web.keepVisible == on) return;
        web.keep(on);
        if (on) {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ask(List.of(Manifest.permission.POST_NOTIFICATIONS), () -> {});
            }
            startWatching();
        } else {
            serviceStarted = false;
            stopService(new Intent(this, WatchService.class));
        }
    }

    /** Android refuses this while the app is in the background; it is then tried again when the app is back. */
    private void startWatching() {
        try {
            startForegroundService(new Intent(this, WatchService.class));
            serviceStarted = true;
        } catch (IllegalStateException e) {
            Toast.makeText(this, "Open the app once to keep watching with the screen off", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (watching() && !serviceStarted) startWatching();
        sayAlerts();
    }

    private void sayAlerts() {
        web.evaluateJavascript("window.chargerAlertsChanged?.()", null);
    }

    /** True while an update would cut something off. */
    boolean busy() {
        return watching() || ble.connected();
    }

    boolean watching() {
        return web.keepVisible;
    }

    /** Into the Downloads folder. Android gives a second file of the same name a new one, so nothing is written over. */
    boolean save(String name, String type, byte[] data) {
        String why = null;
        Uri uri = null;
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            // The type the page names, unless Android would then add another ending to the name.
            String mime = type.split(";")[0];
            String known = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(name.lastIndexOf('.') + 1));
            values.put(MediaStore.Downloads.MIME_TYPE, mime.equals(known) ? mime : "application/octet-stream");
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                out.write(data);
            }
        } catch (Exception e) {
            why = String.valueOf(e.getMessage());
            if (uri != null) getContentResolver().delete(uri, null, null); // no half-written file is left
        }
        String say = why == null ? "Saved to Downloads: " + name : "Not saved: " + why;
        runOnUiThread(() -> Toast.makeText(this, say, Toast.LENGTH_LONG).show());
        return why == null;
    }

    private void browse(Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme) && !"mailto".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception e) {
            Toast.makeText(this, "No app opens this link", Toast.LENGTH_SHORT).show();
        }
    }

    /** Leaves an open file, as its button does (and asks first about unsaved changes). A connection is not ended. */
    private static final String CLOSE_FILE = "(() => { const b = document.getElementById('close');"
            + " if (b && b.textContent === 'Close file') b.click(); })()";

    /**
     * A link that asks for a new window: the page does that while it holds a file or a connection, so as not to be
     * left. The site's other pages are shown over it, the Manage page is it, and everything else goes to the browser.
     */
    private void openWindow(Uri uri) {
        if (!ours(uri)) browse(uri);
        else if (manage(uri)) {
            if (side != null) closeSide();
            else web.evaluateJavascript(CLOSE_FILE, null);
        }
        else {
            if (side == null) {
                side = new WebView(this);
                side.getSettings().setJavaScriptEnabled(true);
                side.getSettings().setDomStorageEnabled(true);
                side.getSettings().setAllowFileAccess(false);
                side.getSettings().setAllowContentAccess(false);
                side.getSettings().setSupportMultipleWindows(true);
                side.setWebViewClient(new SideClient());
                side.setWebChromeClient(new Chrome());
                // A file the site offers for download is left to the browser.
                side.setDownloadListener((url, agent, disposition, type, length) -> browse(Uri.parse(url)));
                // A screen reader gets only what is on top.
                web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
                frame.addView(side); // without the app's interface: only the Manage page has a use for it
            }
            side.loadUrl(uri.toString());
        }
    }

    private void closeSide() {
        if (side == null) return;
        frame.removeView(side);
        side.destroy();
        side = null;
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    }

    private static boolean manage(Uri uri) {
        String path = uri.getPath();
        return "/manage.html".equals(path) || "/manage".equals(path);
    }

    /** Only the site itself is shown here: the page can use the app, so nothing else may get into it. */
    private static boolean ours(Uri uri) {
        return "https".equals(uri.getScheme()) && SITE_HOST.equals(uri.getHost());
    }

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (ours(request.getUrl())) return false;
            browse(request.getUrl());
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            view.loadDataWithBaseURL(null, "<meta name=viewport content='width=device-width'><body style='font:18px sans-serif;padding:24px'>"
                    + "<p>The app could not load its pages. Open it once with internet; after that it also works without.</p>"
                    + "<p><a href='" + START + "'>Try again</a></p>", "text/html", "utf-8", null);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (watching()) Alerts.show(MainActivity.this, "lost", "Stopped watching", "The app\u2019s page stopped. Open it and connect again.", "gone");
            watch(false);
            ble.close();
            closeSide();
            ((android.view.ViewGroup) view.getParent()).removeView(view);
            view.destroy();
            serviceStarted = false;
            open();
            return true;
        }
    }

    private final class SideClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (ours(uri) && !manage(uri)) return false;
            // Not from inside the view's own callback, which closing it would pull away.
            web.post(() -> openWindow(uri));
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == side) closeSide();
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        /** Links that open a new window, see openWindow(). */
        @Override
        public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, Message result) {
            WebView catcher = new WebView(MainActivity.this);
            catcher.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    Uri uri = request.getUrl();
                    web.post(() -> {
                        v.destroy();
                        openWindow(uri);
                    });
                    return true;
                }
            });
            ((WebView.WebViewTransport) result.obj).setWebView(catcher);
            result.sendToTarget();
            return true;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (pickedFile != null) pickedFile.onReceiveValue(null);
            pickedFile = callback;
            // Any file: Android knows no type for .bak, and would grey them out.
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
            startActivityForResult(pick, PICK_FILE);
            return true;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code != PICK_FILE || pickedFile == null) return;
        pickedFile.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        pickedFile = null;
    }

    /** Back never reloads the page that holds the connection; from there it only puts the app away. */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (side != null) {
            if (side.canGoBack()) side.goBack();
            else closeSide();
            return;
        }
        WebBackForwardList list = web.copyBackForwardList();
        int at = list.getCurrentIndex();
        if (at > 0) {
            String now = list.getItemAtIndex(at).getUrl(), before = list.getItemAtIndex(at - 1).getUrl();
            boolean samePage = now.split("#")[0].equals(before.split("#")[0]);
            if (samePage || !now.contains("/manage")) {
                web.goBack();
                return;
            }
        }
        moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        watch(false);
        ble.close();
        closeSide();
        web.destroy();
        super.onDestroy();
    }

    /** A web view that can tell its page it is still on screen, so that the page's timers are not slowed down. */
    static final class ChargerWebView extends WebView {
        boolean keepVisible;
        private int visibility = View.VISIBLE;

        ChargerWebView(Activity context) {
            super(context);
        }

        @Override
        protected void onWindowVisibilityChanged(int now) {
            visibility = now;
            super.onWindowVisibilityChanged(keepVisible ? View.VISIBLE : now);
        }

        void keep(boolean on) {
            keepVisible = on;
            super.onWindowVisibilityChanged(on ? View.VISIBLE : visibility);
        }
    }
}
