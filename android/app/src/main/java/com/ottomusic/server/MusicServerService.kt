package com.ottomusic.server

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import java.net.Inet4Address
import java.security.SecureRandom

object ServerState {
    const val PORT = 8765

    @Volatile var running = false
    @Volatile var error: String? = null
    @Volatile var trackCount = 0

    fun key(context: Context): String {
        val prefs = context.getSharedPreferences("otto", Context.MODE_PRIVATE)
        var k = prefs.getString("key", null)
        if (k == null) {
            k = (100000 + SecureRandom().nextInt(900000)).toString()
            prefs.edit().putString("key", k).apply()
        }
        return k
    }

    fun localIp(context: Context): String? {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        val lp = cm.getLinkProperties(cm.activeNetwork) ?: return null
        return lp.linkAddresses
            .map { it.address }
            .firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
            ?.hostAddress
    }
}

class MusicServerService : Service() {

    companion object {
        const val ACTION_START = "com.ottomusic.server.START"
        const val ACTION_STOP = "com.ottomusic.server.STOP"
        private const val CHANNEL_ID = "otto_server"
        private const val NOTIFICATION_ID = 1
    }

    private var server: MusicServer? = null
    private var repo: TrackRepository? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var nsd: NsdManager? = null
    private var nsdListener: NsdManager.RegistrationListener? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopServer()
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        startInForeground()
        startServer()
        return START_STICKY
    }

    private fun startInForeground() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Сервер музыки", NotificationManager.IMPORTANCE_LOW),
        )
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 1,
            Intent(this, MusicServerService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("Music Otto работает")
            .setContentText("Музыка доступна на ПК по Wi‑Fi")
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Остановить", stop).build())
            .setOngoing(true)
            .build()
        startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    }

    private fun startServer() {
        if (server != null) return
        try {
            val r = TrackRepository(this)
            r.refresh()
            repo = r
            ServerState.trackCount = r.tracks().size

            val s = MusicServer(this, ServerState.PORT, r) { ServerState.key(this) }
            s.start(30_000, false)
            server = s

            val wm = applicationContext.getSystemService(WifiManager::class.java)
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "otto:wifi")
                .apply { setReferenceCounted(false); acquire() }
            val pm = getSystemService(PowerManager::class.java)
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "otto:cpu")
                .apply { setReferenceCounted(false); acquire() }

            registerNsd()
            ServerState.error = null
            ServerState.running = true
        } catch (e: Exception) {
            ServerState.error = e.message ?: e.javaClass.simpleName
            ServerState.running = false
            stopServer()
        }
    }

    private fun registerNsd() {
        try {
            val info = NsdServiceInfo().apply {
                serviceName = "Music Otto (${Build.MODEL})"
                serviceType = "_musicotto._tcp."
                port = ServerState.PORT
            }
            val listener = object : NsdManager.RegistrationListener {
                override fun onServiceRegistered(i: NsdServiceInfo) {}
                override fun onRegistrationFailed(i: NsdServiceInfo, code: Int) {}
                override fun onServiceUnregistered(i: NsdServiceInfo) {}
                override fun onUnregistrationFailed(i: NsdServiceInfo, code: Int) {}
            }
            val m = getSystemService(NsdManager::class.java)
            m.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
            nsd = m
            nsdListener = listener
        } catch (_: Exception) {
            // Автопоиск не критичен: на ПК можно ввести адрес вручную.
        }
    }

    private fun stopServer() {
        try { nsdListener?.let { nsd?.unregisterService(it) } } catch (_: Exception) {}
        nsdListener = null
        nsd = null
        try { server?.stop() } catch (_: Exception) {}
        server = null
        try { if (wifiLock?.isHeld == true) wifiLock?.release() } catch (_: Exception) {}
        try { if (wakeLock?.isHeld == true) wakeLock?.release() } catch (_: Exception) {}
        wifiLock = null
        wakeLock = null
        ServerState.running = false
    }

    override fun onDestroy() {
        stopServer()
        super.onDestroy()
    }
}
