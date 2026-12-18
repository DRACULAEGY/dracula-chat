package com.dracula.chat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

/** Receives push messages when the app is not open and shows them as notifications. */
public class PushService extends FirebaseMessagingService {
    static final String TAG = "DChatPush";
    static final String CHANNEL = "dichat_messages";
    static final String CALL_CHANNEL = "dichat_calls";

    @Override
    public void onMessageReceived(RemoteMessage msg) {
        String title = "دي شات";
        String body = "";
        if (msg.getNotification() != null) {
            if (msg.getNotification().getTitle() != null) title = msg.getNotification().getTitle();
            if (msg.getNotification().getBody() != null) body = msg.getNotification().getBody();
        } else if (msg.getData().containsKey("body")) {
            body = msg.getData().get("body");
            if (msg.getData().get("title") != null) title = msg.getData().get("title");
        }
        Log.i(TAG, "push received: " + title + " / " + body + " kind=" + msg.getData().get("kind"));
        if ("call".equals(msg.getData().get("kind"))) showCall(title, body, msg.getData().get("callId"));
        else show(title, body);
    }

    @Override
    public void onNewToken(String token) {
        Log.i(TAG, "fcm token: " + token);
    }

    /** Incoming call: a high-importance notification that also takes over the screen. */
    private void showCall(String title, String body, String callId) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CALL_CHANNEL, "المكالمات", NotificationManager.IMPORTANCE_HIGH);
            ch.setBypassDnd(true);
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        open.putExtra("openCall", true);
        open.putExtra("callId", callId);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 1, open, flags);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CALL_CHANNEL) : new Notification.Builder(this);
        b.setContentTitle(title).setContentText(body).setSmallIcon(R.drawable.ic_launcher)
         .setAutoCancel(true).setContentIntent(pi)
         .setCategory(Notification.CATEGORY_CALL)
         .setOngoing(true)
         .setFullScreenIntent(pi, true);
        nm.notify(1001, b.build());
    }

    private void show(String title, String body) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "الرسائل", NotificationManager.IMPORTANCE_HIGH);
            nm.createNotificationChannel(ch);
        }
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE : PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, flags);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle(title).setContentText(body).setSmallIcon(R.drawable.ic_launcher)
         .setAutoCancel(true).setContentIntent(pi);
        nm.notify((int) (System.currentTimeMillis() % 100000), b.build());
    }
}
