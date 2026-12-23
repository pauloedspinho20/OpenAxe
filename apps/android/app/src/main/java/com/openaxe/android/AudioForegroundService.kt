package com.openaxe.android

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/**
 * Foreground service keeping the native AAudio engine alive when the screen
 * turns off or the user switches apps (issue #562).
 */
class AudioForegroundService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            NativeBridge.thread.execute { NativeBridge.call("openAxe.stop", "[]".toByteArray()) }
            onStopped?.invoke()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }

        ensureChannel()
        val notification = buildNotification()
        val hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        val serviceType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (hasMic) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            }
        } else {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        }

        // Refused with the microphone when the app has just left the screen, for one; what
        // is playing can still go on.
        if (!goForeground(notification, serviceType) &&
            !goForeground(notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        ) {
            stopSelf()
        }
        // Android restarting it alone would show "active" with no engine behind it.
        return START_NOT_STICKY
    }

    /** Android refuses with a different exception for each reason, and newer versions add more. */
    private fun goForeground(notification: Notification, type: Int): Boolean = try {
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
        true
    } catch (e: RuntimeException) {
        Log.w("OpenAxe", "startForeground refused", e)
        false
    }

    private fun ensureChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "OpenAxe Audio Engine",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "Keeps low-latency guitar audio running while the screen is off."
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = Intent(this, AudioForegroundService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("OpenAxe")
            .setContentText("Audio engine active")
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(contentPending)
            .addAction(0, "Stop", stopPending)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "openaxe_audio"
        private const val NOTIFICATION_ID = 1001
        private const val ACTION_STOP = "com.openaxe.android.action.STOP_AUDIO"

        /** Called on the main thread when the Stop button in the notification is used. */
        @Volatile
        var onStopped: (() -> Unit)? = null

        fun start(context: Context) {
            val intent = Intent(context, AudioForegroundService::class.java)
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: IllegalStateException) {
                // App is not in a foreground-service-eligible state.
            }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, AudioForegroundService::class.java))
        }
    }
}
