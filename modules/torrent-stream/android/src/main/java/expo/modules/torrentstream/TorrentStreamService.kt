package expo.modules.torrentstream

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder

/**
 * Servicio en primer plano (tipo dataSync) que mantiene vivo el proceso
 * mientras mpv/VLC reproduce. El trabajo real (libtorrent + HTTP) vive en
 * TorrentStreamManager; este servicio solo aporta la notificacion y la
 * proteccion contra que Android mate la app en segundo plano.
 */
class TorrentStreamService : Service() {

    override fun onCreate() {
        super.onCreate()
        running = true
        ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val title = intent?.getStringExtra(EXTRA_TITLE)
            ?.takeIf { it.isNotBlank() }
            ?: "Torrent"
        startForeground(
            NOTIFICATION_ID,
            buildNotification(this, title, "Preparando descarga..."),
        )
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL_ID = "kujira_torrent_stream"
        private const val NOTIFICATION_ID = 0x4B55
        private const val EXTRA_TITLE = "title"

        @Volatile
        private var running = false

        fun start(context: Context, title: String) {
            val intent = Intent(context, TorrentStreamService::class.java)
                .putExtra(EXTRA_TITLE, title)
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            }
        }

        fun stop(context: Context) {
            running = false
            runCatching {
                context.stopService(
                    Intent(context, TorrentStreamService::class.java),
                )
            }
        }

        fun update(context: Context, title: String, text: String) {
            if (!running) return
            runCatching {
                val manager = context.getSystemService(
                    Context.NOTIFICATION_SERVICE,
                ) as NotificationManager
                manager.notify(
                    NOTIFICATION_ID,
                    buildNotification(context, title, text),
                )
            }
        }

        private fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val manager = context.getSystemService(
                Context.NOTIFICATION_SERVICE,
            ) as NotificationManager
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return

            val channel = NotificationChannel(
                CHANNEL_ID,
                "Descarga de torrents",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description =
                    "Mantiene la descarga activa mientras el reproductor está abierto"
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }

        private fun buildNotification(
            context: Context,
            title: String,
            text: String,
        ): Notification {
            val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Notification.Builder(context, CHANNEL_ID)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(context)
            }

            builder
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title)
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)

            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                @Suppress("DEPRECATION")
                builder.setPriority(Notification.PRIORITY_LOW)
            }

            context.packageManager
                .getLaunchIntentForPackage(context.packageName)
                ?.let { launch ->
                    val pending = PendingIntent.getActivity(
                        context,
                        0,
                        launch,
                        PendingIntent.FLAG_UPDATE_CURRENT or
                            PendingIntent.FLAG_IMMUTABLE,
                    )
                    builder.setContentIntent(pending)
                }

            return builder.build()
        }
    }
}
