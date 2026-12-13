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
import android.net.Network
import android.net.NetworkRequest
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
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

    /**
     * Все локальные адреса телефона, по которым может подключиться ПК.
     * Адреса мобильной сети оператора (rmnet*, диапазон 100.64.0.0/10) пропускаем:
     * при раздаче интернета с телефона активная сеть — именно мобильная,
     * а ПК видит телефон по адресу точки доступа (ap0/swlan0).
     */
    fun localAddresses(): List<String> {
        val found = ArrayList<Pair<Int, String>>()
        val ifaces = try {
            java.net.NetworkInterface.getNetworkInterfaces()?.toList()
        } catch (e: Exception) {
            null
        } ?: return emptyList()

        for (nif in ifaces) {
            try {
                if (!nif.isUp || nif.isLoopback) continue
            } catch (e: Exception) {
                continue
            }
            val name = nif.name.lowercase()
            if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun") ||
                name.startsWith("v4-") || name.startsWith("dummy") || name.startsWith("clat")
            ) continue
            for (addr in nif.inetAddresses.toList()) {
                if (addr !is Inet4Address || addr.isLoopbackAddress || addr.isLinkLocalAddress) continue
                val ip = addr.hostAddress ?: continue
                if (isCarrierGradeNat(ip)) continue
                val rank = when {
                    name.startsWith("ap") || name.startsWith("swlan") || name.contains("softap") -> 0
                    name.startsWith("wlan") -> 1
                    else -> 2
                }
                found.add(rank to ip)
            }
        }
        return found.sortedBy { it.first }.map { it.second }.distinct()
    }

    private fun isCarrierGradeNat(ip: String): Boolean {
        val p = ip.split(".")
        if (p.size != 4) return false
        val a = p[0].toIntOrNull() ?: return false
        val b = p[1].toIntOrNull() ?: return false
        return a == 100 && b in 64..127
    }
}

class MusicServerService : Service() {

    companion object {
        const val ACTION_START = "com.ottomusic.server.START"
        const val ACTION_STOP = "com.ottomusic.server.STOP"
        const val ACTION_BOT = "com.ottomusic.server.BOT"
        private const val CHANNEL_ID = "otto_server"
        private const val NOTIFICATION_ID = 1
    }

    private var server: MusicServer? = null
    private var repo: TrackRepository? = null
    private var bot: TelegramBot? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var nsd: NsdManager? = null
    private var nsdListener: NsdManager.RegistrationListener? = null
    private var netCallback: ConnectivityManager.NetworkCallback? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val botWatch = object : Runnable {
        override fun run() {
            bot?.poke()
            if (server != null) mainHandler.postDelayed(this, 20_000)
        }
    }
    private val nsdRefresh = Runnable {
        if (server != null) {
            unregisterNsd()
            registerNsd()
        }
    }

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
        if (intent?.action == ACTION_BOT) bot?.restart()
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
            watchNetwork()
            val b = TelegramBot(this, { r.tracks() }) {
                try {
                    r.refresh()
                    ServerState.trackCount = r.tracks().size
                } catch (_: Exception) {
                }
            }
            bot = b
            if (b.token().isNotEmpty()) b.restart()
            mainHandler.removeCallbacks(botWatch)
            mainHandler.postDelayed(botWatch, 20_000)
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

    private fun unregisterNsd() {
        try { nsdListener?.let { nsd?.unregisterService(it) } } catch (_: Exception) {}
        nsdListener = null
        nsd = null
    }

    /** При смене сети (Wi-Fi, раздача, VPN) заново объявляем сервис, чтобы ПК находил телефон. */
    private fun watchNetwork() {
        if (netCallback != null) return
        try {
            val cm = getSystemService(ConnectivityManager::class.java)
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scheduleNsdRefresh()
                    bot?.poke()
                }
                override fun onLost(network: Network) = scheduleNsdRefresh()
            }
            cm.registerNetworkCallback(NetworkRequest.Builder().build(), cb)
            netCallback = cb
        } catch (_: Exception) {
        }
    }

    private fun unwatchNetwork() {
        try {
            netCallback?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
        } catch (_: Exception) {
        }
        netCallback = null
        mainHandler.removeCallbacks(nsdRefresh)
    }

    private fun scheduleNsdRefresh() {
        mainHandler.removeCallbacks(nsdRefresh)
        mainHandler.postDelayed(nsdRefresh, 2500)
    }

    private fun stopServer() {
        mainHandler.removeCallbacks(botWatch)
        try { bot?.stop() } catch (_: Exception) {}
        bot = null
        unwatchNetwork()
        unregisterNsd()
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
