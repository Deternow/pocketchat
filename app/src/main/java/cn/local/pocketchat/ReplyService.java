package cn.local.pocketchat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.IBinder;

/** Keeps the app process eligible to receive a user-initiated reply while the task is in the background. */
public final class ReplyService extends Service {
    private static final String CHANNEL = "active_replies";
    private static final int NOTIFICATION_ID = 4103;
    // Service callbacks and these entry points all run on the main thread.
    private static boolean wanted;
    private static ReplyService foreground;

    static void start(Context context) {
        if (wanted) return;
        wanted = true;
        try {
            context.startForegroundService(new Intent(context, ReplyService.class));
        } catch (RuntimeException e) {
            wanted = false;
            throw e;
        }
    }

    static void stop() {
        wanted = false;
        if (foreground != null) foreground.finish();
        // If startForegroundService is still pending, onStartCommand promotes before stopping.
    }

    private void finish() {
        if (foreground == this) foreground = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "后台回答", NotificationManager.IMPORTANCE_LOW));
        Intent open = new Intent(this, MainActivity.class)
                .setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        PendingIntent content = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification notification = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("轻聊 AI 正在接收回答")
                .setContentText("点按返回对话，可查看进度或停止")
                .setOnlyAlertOnce(true).setOngoing(true).setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(content).build();
        startForeground(NOTIFICATION_ID, notification);
        foreground = this;
        if (!wanted) finish();
        return START_NOT_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        wanted = false;
        finish();
    }

    @Override
    public void onDestroy() {
        if (foreground == this) foreground = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
