package app.configmycharger;

import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.provider.Settings;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.FutureTask;

/**
 * A newer version of the app itself, named by the site in app/version.json:
 * {"versionCode": 2, "versionName": "0.2", "apk": "https://…/app.apk", "sha256": "…"}.
 * Android installs it only if it is signed with the same key as this one, and asks the person first.
 */
final class Updates {
    private static final String WHERE = "https://" + MainActivity.SITE_HOST + "/app/version.json";

    static void check(MainActivity activity) {
        new Thread(() -> {
            try {
                JSONObject latest = new JSONObject(new String(fetch(WHERE, 10_000), "UTF-8"));
                if (latest.getInt("versionCode") <= BuildConfig.VERSION_CODE) return;
                String name = latest.getString("versionName"), apk = latest.getString("apk"), sum = latest.getString("sha256");
                if (!apk.startsWith("https://")) return;
                activity.runOnUiThread(() -> offer(activity, name, apk, sum));
            } catch (Exception e) {
                android.util.Log.i("update", "No check: " + e.getMessage()); // offline, or nothing published
            }
        }).start();
    }

    private static void offer(MainActivity activity, String name, String apk, String sum) {
        // Installing ends the app, and with it the watching.
        if (activity.isFinishing() || activity.busy()) return;
        new AlertDialog.Builder(activity)
                .setTitle("Update the app")
                .setMessage("Version " + name + " is ready. Installing closes the app, and unsaved changes are lost.")
                .setPositiveButton("Update", (d, w) -> {
                    if (!activity.getPackageManager().canRequestPackageInstalls()) {
                        Toast.makeText(activity, "Allow installs from this app, then open it again", Toast.LENGTH_LONG).show();
                        activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
                    } else new Thread(() -> install(activity, apk, sum)).start();
                })
                .setNegativeButton("Later", null)
                .show();
    }

    private static void install(MainActivity activity, String apk, String sum) {
        try {
            byte[] data = fetch(apk, 50_000_000);
            StringBuilder hex = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(data)) hex.append(String.format("%02x", b));
            if (!hex.toString().equalsIgnoreCase(sum)) throw new IOException("the file is damaged");
            PackageInstaller installer = activity.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(activity.getPackageName());
            int id = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (OutputStream out = session.openWrite("app.apk", 0, data.length)) {
                    out.write(data);
                    session.fsync(out);
                }
                // A charger may have been connected while this downloaded.
                FutureTask<Boolean> busy = new FutureTask<>(activity::busy);
                activity.runOnUiThread(busy);
                if (busy.get()) {
                    session.abandon();
                    activity.runOnUiThread(() -> Toast.makeText(activity, "Update put off while a charger is connected", Toast.LENGTH_LONG).show());
                    return;
                }
                PendingIntent result = PendingIntent.getBroadcast(activity, id, new Intent(activity, InstallReceiver.class),
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
                session.commit(result.getIntentSender());
            }
        } catch (Exception e) {
            activity.runOnUiThread(() -> Toast.makeText(activity, "Update failed: " + e.getMessage(), Toast.LENGTH_LONG).show());
        }
    }

    private static byte[] fetch(String address, int limit) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(10_000);
        connection.setReadTimeout(30_000);
        connection.setUseCaches(false);
        try (InputStream in = connection.getInputStream()) {
            if (connection.getResponseCode() != 200) throw new IOException("HTTP " + connection.getResponseCode());
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) > 0; ) {
                if (out.size() + n > limit) throw new IOException("too large");
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        } finally {
            connection.disconnect();
        }
    }
}
