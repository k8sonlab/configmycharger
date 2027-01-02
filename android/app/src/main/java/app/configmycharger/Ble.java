package app.configmycharger;

import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;
import android.util.Base64;
import android.webkit.WebView;
import android.widget.ArrayAdapter;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The Bluetooth steps the page asks for, one at a time, and what comes back. Everything here runs on the main thread.
 * Nothing is known about what is in the messages: that stays in web/ble.ts. The permissions are checked in choose().
 */
@SuppressLint("MissingPermission")
@SuppressWarnings("deprecation")
final class Ble {
    private static final UUID NOTIFY = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");
    private static final long PATIENCE_MS = 90_000; // a write can wait for the person to type the PIN

    private final MainActivity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private BluetoothDevice device;
    private BluetoothGatt gatt;
    private boolean ready; // connected, and the services are known
    private int waiting; // the id of the step under way, 0 when none
    private final Runnable tooLong = () -> fail("The bridge did not answer");

    Ble(MainActivity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    void handle(JSONObject m) throws Exception {
        String op = m.getString("op");
        if (op.equals("disconnect")) {
            close();
            return;
        }
        if (waiting != 0) fail("Another step was started");
        waiting = m.getInt("id");
        if (op.equals("choose")) {
            UUID service = UUID.fromString(m.getString("service"));
            int id = waiting;
            activity.ask(MainActivity.wantedPermissions(), () -> {
                if (waiting == id) choose(service);
            });
            return;
        }
        main.postDelayed(tooLong, PATIENCE_MS);
        if (op.equals("connect")) connect();
        else {
            BluetoothGattCharacteristic c = characteristic(m.getString("service"), m.getString("uuid"));
            if (c == null) fail("Not a bridge: a part of its service is missing");
            else if (op.equals("notify")) notify(c);
            else write(c, Base64.decode(m.getString("data"), Base64.DEFAULT));
        }
    }

    // ---------- the list to pick from ----------
    private void choose(UUID service) {
        drop(); // not close(): the step under way is this one, and it still gets its answer
        BluetoothAdapter adapter = activity.getSystemService(BluetoothManager.class).getAdapter();
        if (adapter == null) {
            fail("This phone has no Bluetooth");
            return;
        }
        for (String p : MainActivity.wantedPermissions()) {
            if (!p.endsWith("POST_NOTIFICATIONS") && activity.checkSelfPermission(p) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                fail("The app may not use Bluetooth. Allow \u201cNearby devices\u201d (on older phones, location) for it in Android\u2019s settings");
                return;
            }
        }
        if (!adapter.isEnabled()) {
            activity.startActivity(new Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE));
            fail("Bluetooth was off. Switch it on and connect again");
            return;
        }
        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        List<BluetoothDevice> found = new ArrayList<>();
        ArrayAdapter<String> names = new ArrayAdapter<>(activity, android.R.layout.simple_list_item_1);
        ScanCallback scan = new ScanCallback() {
            @Override
            public void onScanResult(int type, ScanResult result) {
                BluetoothDevice d = result.getDevice();
                if (found.contains(d)) return;
                found.add(d);
                String name = result.getScanRecord() == null ? null : result.getScanRecord().getDeviceName();
                names.add(name == null ? d.getAddress() : name);
            }

            @Override
            public void onScanFailed(int code) {
                fail("The search did not start (error " + code + ")");
            }
        };
        int id = waiting;
        boolean[] picked = { false };
        AlertDialog dialog = new AlertDialog.Builder(activity)
                .setTitle(Build.VERSION.SDK_INT >= 31 ? "Bridges nearby" : "Bridges nearby (location must be on)")
                .setAdapter(names, (d, which) -> {
                    picked[0] = true;
                    device = found.get(which);
                    done(names.getItem(which));
                })
                .setNegativeButton("Cancel", null)
                .create();
        dialog.setOnDismissListener(d -> {
            scanner.stopScan(scan);
            if (!picked[0] && waiting == id) finish(failure("NotFoundError", "User cancelled the choice"), "");
        });
        dialog.show();
        scanner.startScan(List.of(new ScanFilter.Builder().setServiceUuid(new ParcelUuid(service)).build()),
                new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), scan);
    }

    // ---------- the connection ----------
    private void connect() {
        if (ready) {
            done("");
        } else if (device == null) {
            fail("No bridge was picked");
        } else {
            if (gatt != null) gatt.close();
            gatt = device.connectGatt(activity, false, callback, BluetoothDevice.TRANSPORT_LE);
        }
    }

    boolean connected() {
        return gatt != null;
    }

    private void drop() {
        ready = false;
        if (gatt != null) {
            gatt.disconnect();
            gatt.close();
            gatt = null;
        }
    }

    void close() {
        drop();
        main.removeCallbacks(tooLong);
        waiting = 0;
    }

    private BluetoothGattCharacteristic characteristic(String service, String uuid) {
        if (!ready) return null;
        BluetoothGattService s = gatt.getService(UUID.fromString(service));
        return s == null ? null : s.getCharacteristic(UUID.fromString(uuid));
    }

    private void notify(BluetoothGattCharacteristic c) {
        BluetoothGattDescriptor d = c.getDescriptor(NOTIFY);
        if (d == null || !gatt.setCharacteristicNotification(c, true)) {
            fail("The bridge cannot send answers");
            return;
        }
        boolean started;
        if (Build.VERSION.SDK_INT >= 33) {
            started = gatt.writeDescriptor(d, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) == BluetoothStatusCodes.SUCCESS;
        } else {
            d.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
            started = gatt.writeDescriptor(d);
        }
        if (!started) fail("Could not ask for answers");
    }

    private void write(BluetoothGattCharacteristic c, byte[] data) {
        boolean started;
        if (Build.VERSION.SDK_INT >= 33) {
            started = gatt.writeCharacteristic(c, data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothStatusCodes.SUCCESS;
        } else {
            c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
            c.setValue(data);
            started = gatt.writeCharacteristic(c);
        }
        if (!started) fail("Could not send to the bridge");
    }

    private final BluetoothGattCallback callback = new BluetoothGattCallback() {
        /** Callbacks come on another thread, and late ones of a closed connection are dropped. */
        private void on(BluetoothGatt from, Runnable what) {
            main.post(() -> {
                if (from == gatt) what.run();
            });
        }

        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int state) {
            on(g, () -> {
                if (state == BluetoothProfile.STATE_CONNECTED) {
                    if (!gatt.requestMtu(247)) gatt.discoverServices(); // a report has to fit into one message
                } else if (state == BluetoothProfile.STATE_DISCONNECTED) {
                    boolean was = ready;
                    ready = false;
                    gatt.close();
                    gatt = null;
                    if (was) {
                        main.removeCallbacks(tooLong);
                        waiting = 0;
                        web.evaluateJavascript("window.chargerApp?.disconnected()", null);
                    } else fail("Could not connect (status " + status + ")");
                }
            });
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
            on(g, () -> {
                if (!ready) gatt.discoverServices();
            });
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            on(g, () -> {
                if (status != BluetoothGatt.GATT_SUCCESS) fail("Could not read the bridge\u2019s services (status " + status + ")");
                else {
                    ready = true;
                    done("");
                }
            });
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            on(g, () -> answer(status));
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            on(g, () -> answer(status));
        }

        @Override // before Android 13
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (Build.VERSION.SDK_INT < 33) changed(g, c.getUuid(), c.getValue().clone());
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            changed(g, c.getUuid(), value.clone());
        }

        private void changed(BluetoothGatt g, UUID uuid, byte[] value) {
            on(g, () -> web.evaluateJavascript("window.chargerApp?.value(" + JSONObject.quote(uuid.toString()) + ","
                    + JSONObject.quote(Base64.encodeToString(value, Base64.NO_WRAP)) + ")", null));
        }
    };

    // ---------- the answer to a step ----------
    private void answer(int status) {
        if (status == BluetoothGatt.GATT_SUCCESS) done("");
        else fail("Bluetooth error " + status);
    }

    private void done(String value) {
        finish("null", value);
    }

    private void fail(String why) {
        finish(failure("NetworkError", why), "");
    }

    private static String failure(String name, String message) {
        return "{\"name\":" + JSONObject.quote(name) + ",\"message\":" + JSONObject.quote(message) + "}";
    }

    private void finish(String error, String value) {
        if (waiting == 0) return;
        main.removeCallbacks(tooLong);
        int id = waiting;
        waiting = 0;
        web.evaluateJavascript("window.chargerApp?.done(" + id + "," + error + "," + JSONObject.quote(value == null ? "" : value) + ")", null);
    }
}
