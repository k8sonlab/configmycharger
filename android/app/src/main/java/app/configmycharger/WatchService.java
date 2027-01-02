package app.configmycharger;

import android.app.Notification;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;
import android.os.PowerManager;

/** Keeps the app running, and the phone's processor awake, while the page watches a charger. */
public final class WatchService extends Service {
    private PowerManager.WakeLock awake;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Notification notification = new Notification.Builder(this, Alerts.WATCHING)
                .setSmallIcon(R.drawable.ic_status)
                .setContentTitle("Watching the charger")
                .setContentText("You are alerted when a program finishes or fails")
                .setContentIntent(Alerts.openApp(this))
                .setOngoing(true)
                .build();
        startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        if (awake == null) {
            awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "configmycharger:watch");
            awake.acquire(24 * 60 * 60 * 1000L);
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent root) {
        stopSelf(); // swiped away: the page is gone, so nothing is watched
    }

    @Override
    public void onDestroy() {
        if (awake != null && awake.isHeld()) awake.release();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
