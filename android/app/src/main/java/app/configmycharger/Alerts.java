package app.configmycharger;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;

/** Notifications. Sound and vibration belong to their channels, which the person can change in Android's settings. */
final class Alerts {
    static final String WATCHING = "watching";

    static void channels(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(WATCHING, "Watching the charger", NotificationManager.IMPORTANCE_LOW));
        channel(manager, "finished", "Program finished", new long[] { 0, 200, 100, 200 });
        channel(manager, "error", "Charger error", new long[] { 0, 500, 150, 500, 150, 500 });
        channel(manager, "lost", "Connection lost", new long[] { 0, 500, 200, 500 });
    }

    private static void channel(NotificationManager manager, String id, String name, long[] vibration) {
        NotificationChannel channel = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        channel.setVibrationPattern(vibration);
        channel.enableVibration(true);
        manager.createNotificationChannel(channel);
    }

    static PendingIntent openApp(Context context) {
        Intent intent = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    /** A new alert with the same tag takes the old one's place. */
    static void show(Context context, String kind, String title, String body, String tag) {
        String channel = kind.equals("finished") || kind.equals("error") ? kind : "lost";
        Notification notification = new Notification.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_status)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setContentIntent(openApp(context))
                .setAutoCancel(true)
                .build();
        context.getSystemService(NotificationManager.class).notify(tag, 1, notification);
    }
}
