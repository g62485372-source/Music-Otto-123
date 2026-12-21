package com.ottomusic.server

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowInsets
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import org.json.JSONObject
import java.net.URL

/**
 * Плеер на телефоне: тот же интерфейс, что и на ПК (windows/renderer), внутри WebView.
 * Музыку отдаёт локальный сервер приложения (127.0.0.1), поэтому всё работает без сети.
 * Кнопки в шторке и на экране блокировки — через MediaSession, звук идёт, пока приложение живо.
 */
class PlayerActivity : Activity() {

    companion object {
        private const val CMD = "com.ottomusic.server.PLAYER_CMD"
        private const val CHANNEL = "otto_player"
        private const val NOTIF_ID = 2
    }

    private lateinit var web: WebView
    private lateinit var info: TextView
    private val main = Handler(Looper.getMainLooper())
    private var session: MediaSession? = null
    private var playing = false
    private var title = ""
    private var artist = ""
    private var posMs = 0L
    private var durMs = 0L
    private var art: Bitmap? = null
    private var artUrl = ""
    private var loaded = false
    private var waited = 0

    private val cmdReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context?, i: Intent?) {
            js("window.__nativeCmd && __nativeCmd('${i?.getStringExtra("c").orEmpty()}')")
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.BLACK
        window.navigationBarColor = Color.BLACK

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            setOnApplyWindowInsetsListener { v, insets ->
                val b = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                val ime = insets.getInsets(WindowInsets.Type.ime())
                v.setPadding(b.left, b.top, b.right, maxOf(b.bottom, ime.bottom))
                insets
            }
        }
        web = WebView(this).apply {
            setBackgroundColor(Color.BLACK)
            overScrollMode = View.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                mediaPlaybackRequiresUserGesture = false
                allowFileAccess = false
                allowContentAccess = false
                cacheMode = WebSettings.LOAD_DEFAULT
                textZoom = 100
            }
            webViewClient = object : WebViewClient() {
                override fun onReceivedError(v: WebView, r: WebResourceRequest, e: android.webkit.WebResourceError) {
                    fails.add("${r.url.path} → ${e.errorCode} ${e.description}")
                }
                override fun onReceivedHttpError(v: WebView, r: WebResourceRequest, e: android.webkit.WebResourceResponse) {
                    if (!r.url.path.orEmpty().contains("/art")) fails.add("${r.url.path} → HTTP ${e.statusCode}")
                }
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                    val u = r.url.toString()
                    if (u.startsWith("http://127.0.0.1:${ServerState.PORT}/")) return false
                    try { startActivity(Intent(Intent.ACTION_VIEW, r.url)) } catch (_: Exception) { /* нет браузера */ }
                    return true
                }
            }
            webChromeClient = object : WebChromeClient() {
                override fun onConsoleMessage(m: android.webkit.ConsoleMessage): Boolean {
                    if (m.messageLevel() == android.webkit.ConsoleMessage.MessageLevel.ERROR) {
                        fails.add("JS: ${m.message()} (${m.sourceId().substringAfterLast('/')}:${m.lineNumber()})")
                    }
                    return true
                }
            }
            addJavascriptInterface(Bridge(), "OttoNative")
            NativeAudio.onEvent = { js("window.__aPoll && __aPoll()") }
        }
        info = TextView(this).apply {
            setTextColor(Color.parseColor("#bbbbbb"))
            textSize = 15f
            gravity = android.view.Gravity.CENTER
            setPadding(48, 48, 48, 48)
            text = "Запускаю плеер…"
        }
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        root.addView(info, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)

        val f = IntentFilter(CMD)
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(cmdReceiver, f, Context.RECEIVER_NOT_EXPORTED)
        else registerReceiver(cmdReceiver, f)

        setupSession()
        ensureServer()
    }

    private fun ensureServer() {
        val need = listOf(Manifest.permission.READ_MEDIA_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
            .filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (need.isNotEmpty()) {
            requestPermissions(need.toTypedArray(), 7)
            return
        }
        if (!ServerState.running) {
            startForegroundService(Intent(this, MusicServerService::class.java).setAction(MusicServerService.ACTION_START))
        }
        waitServer()
    }

    override fun onRequestPermissionsResult(code: Int, p: Array<out String>, r: IntArray) {
        super.onRequestPermissionsResult(code, p, r)
        if (checkSelfPermission(Manifest.permission.READ_MEDIA_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            ensureServer()
        } else {
            info.text = "Для плеера нужен доступ к музыке на телефоне. Разреши его в настройках приложения."
        }
    }

    private fun waitServer() {
        if (loaded) return
        if (ServerState.running) {
            loaded = true
            info.visibility = View.GONE
            web.clearCache(true)
            web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
            web.loadUrl("http://127.0.0.1:${ServerState.PORT}/app/index.html")
            // строка диагностики отключена (0.13.10)
            return
        }
        waited++
        if (waited > 40) {
            info.text = "Сервер музыки не запустился${ServerState.error?.let { ": $it" } ?: ""}. Открой главный экран приложения и нажми «Запустить»."
            return
        }
        main.postDelayed({ waitServer() }, 250)
    }

    private val fails = ArrayList<String>()

    // Если через 7 секунд оформление не появилось — показываем, что именно не загрузилось.
    private fun checkPage() {
        if (!::web.isInitialized) return
        web.evaluateJavascript("(function(){try{var r=document.querySelector('#libList,.rows,.list');return document.styleSheets.length+'|'+getComputedStyle(document.body).display+'|'+(document.body.className||'')+'|rows='+document.querySelectorAll('.row').length+'|'+innerWidth+'x'+innerHeight}catch(e){return 'err '+e}})()") { r ->
            // Всегда показываем короткую строку состояния: по ней видно, где ломается.
            info.visibility = View.VISIBLE
            info.gravity = android.view.Gravity.BOTTOM
            info.setBackgroundColor(Color.parseColor("#cc000000"))
            info.text = "v0.11.2 · страница: $r\nСбои: " + (fails.take(8).joinToString("; ").ifEmpty { "нет" }) + "\n(нажми, чтобы скрыть)"
            info.setOnClickListener { info.visibility = View.GONE }
        }
    }

    private fun js(code: String) {
        main.post { if (::web.isInitialized) web.evaluateJavascript(code, null) }
    }

    // ───────── Мост из страницы ─────────

    inner class Bridge {
        // Звук: настоящий плеер Android (NativeAudio), страница лишь управляет им.
        @JavascriptInterface fun aSet(url: String) = NativeAudio.set(applicationContext, url)
        @JavascriptInterface fun aPlay() = NativeAudio.play(applicationContext)
        @JavascriptInterface fun aPause() = NativeAudio.pause()
        @JavascriptInterface fun aStop() = NativeAudio.stop()
        @JavascriptInterface fun aSeek(ms: Double) = NativeAudio.seek(ms.toLong())
        @JavascriptInterface fun aVol(v: Double) = NativeAudio.volume(v.toFloat())
        @JavascriptInterface fun aRate(r: Double, keepPitch: Boolean) = NativeAudio.rate(r.toFloat(), keepPitch)
        @JavascriptInterface fun aEq(l: Double, m: Double, h: Double, k: Double, lim: Boolean) = NativeAudio.eq(l.toFloat(), m.toFloat(), h.toFloat(), lim)
        @JavascriptInterface fun aState(): String = NativeAudio.state()
        @JavascriptInterface fun aSpec(): String = NativeAudio.spectrum()

        @JavascriptInterface
        fun now(json: String) {
            try {
                val o = JSONObject(json)
                val t = o.optString("title")
                val a = o.optString("artist")
                val pl = o.optBoolean("playing")
                val pos = o.optLong("pos")
                val dur = o.optLong("dur")
                val au = o.optString("art")
                main.post { update(t, a, pl, pos, dur, au) }
            } catch (_: Exception) { /* игнорируем мусор */ }
        }

        // Выбор своего файла (фон, обложка, картинка кнопки): открываем системный выбор файлов.
        @JavascriptInterface
        fun pick(id: Int, kind: String, mimes: String) {
            main.post {
                pickId = id
                pickKind = kind
                try {
                    val i = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    val list = mimes.split(",").map { it.trim() }.filter { it.isNotEmpty() }
                    i.type = if (list.size == 1) list[0] else "*/*"
                    if (list.size > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, list.toTypedArray())
                    startActivityForResult(i, 91)
                } catch (e: Exception) {
                    js("window.__picked && __picked($id, ${JSONObject().put("error", "Не открылся выбор файла").toString()})")
                }
            }
        }

        // Скачивание из SoundCloud по ссылке (интернет идёт через телефон, VPN работает).
        @JavascriptInterface
        fun scDownload(link: String) {
            Thread {
                fun say(t: String) { js("window.__scStatus && __scStatus(${JSONObject.quote(t)}, false)") }
                try {
                    val url = SoundCloud.findLink(link) ?: throw RuntimeException("Вставь ссылку на SoundCloud")
                    val r = SoundCloud.download(applicationContext, url) { say(it) }
                    js("window.__scStatus && __scStatus(${JSONObject.quote(r.summary())}, true)")
                } catch (e: Exception) {
                    js("window.__scStatus && __scStatus(${JSONObject.quote("Не получилось: " + (e.message ?: "ошибка"))}, true)")
                }
            }.start()
        }

        @JavascriptInterface
        fun keepScreen(on: Boolean) {
            main.post {
                if (on) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }
    }

    private var pickId = 0
    private var pickKind = "bg"

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(req: Int, res: Int, data: Intent?) {
        super.onActivityResult(req, res, data)
        if (req != 91) return
        val id = pickId
        val uri = data?.data
        if (res != RESULT_OK || uri == null) { js("window.__picked && __picked($id, null)"); return }
        val kind = pickKind
        Thread {
            val out = JSONObject()
            try {
                val mime = contentResolver.getType(uri).orEmpty()
                val ext = when {
                    mime.contains("webm") -> "webm"
                    mime.startsWith("video/") -> "mp4"
                    mime.contains("png") -> "png"
                    mime.contains("webp") -> "webp"
                    mime.contains("gif") -> "gif"
                    else -> "jpg"
                }
                val isVideo = mime.startsWith("video/")
                val dir = java.io.File(filesDir, "media").also { it.mkdirs() }
                val name = "$kind-${System.currentTimeMillis().toString(36)}.$ext"
                val dst = java.io.File(dir, name)
                var total = 0L
                contentResolver.openInputStream(uri)!!.use { ins ->
                    dst.outputStream().use { o ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = ins.read(buf)
                            if (n < 0) break
                            total += n
                            if (total > 400L * 1024 * 1024) throw RuntimeException("Файл больше 400 МБ")
                            o.write(buf, 0, n)
                        }
                    }
                }
                out.put("path", "/app/media/$name").put("kind", if (isVideo) "video" else "image")
            } catch (e: Exception) {
                out.put("error", "Не получилось скопировать файл: " + (e.message ?: "ошибка"))
            }
            js("window.__picked && __picked($id, ${out})")
        }.start()
    }

    // ───────── Шторка и экран блокировки ─────────

    private fun setupSession() {
        val s = MediaSession(this, "MusicOtto")
        s.setCallback(object : MediaSession.Callback() {
            override fun onPlay() = js("window.__nativeCmd && __nativeCmd('play')")
            override fun onPause() = js("window.__nativeCmd && __nativeCmd('pause')")
            override fun onSkipToNext() = js("window.__nativeCmd && __nativeCmd('next')")
            override fun onSkipToPrevious() = js("window.__nativeCmd && __nativeCmd('prev')")
            override fun onSeekTo(pos: Long) = js("window.__nativeCmd && __nativeCmd('seek', $pos)")
        })
        s.isActive = true
        session = s
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, "Плеер", NotificationManager.IMPORTANCE_LOW))
    }

    private fun update(t: String, a: String, pl: Boolean, pos: Long, dur: Long, artSrc: String) {
        title = t; artist = a; playing = pl; posMs = pos; durMs = dur
        if (artSrc != artUrl) {
            artUrl = artSrc
            art = null
            if (artSrc.startsWith("http://127.0.0.1:")) {
                Thread {
                    val bmp = try {
                        URL(artSrc).openStream().use { BitmapFactory.decodeStream(it) }
                    } catch (_: Exception) { null }
                    main.post { if (artUrl == artSrc) { art = bmp; publish() } }
                }.start()
            }
        }
        publish()
    }

    private fun publish() {
        val s = session ?: return
        if (title.isEmpty()) return
        s.setMetadata(
            MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, durMs)
                .apply { art?.let { putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) } }
                .build(),
        )
        s.setPlaybackState(
            PlaybackState.Builder()
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_SKIP_TO_NEXT or PlaybackState.ACTION_SKIP_TO_PREVIOUS or PlaybackState.ACTION_SEEK_TO,
                )
                .setState(if (playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED, posMs, if (playing) 1f else 0f)
                .build(),
        )

        fun act(icon: Int, label: String, cmd: String, req: Int) = Notification.Action.Builder(
            android.graphics.drawable.Icon.createWithResource(this, icon), label,
            PendingIntent.getBroadcast(
                this, req, Intent(CMD).setPackage(packageName).putExtra("c", cmd),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            ),
        ).build()

        val open = PendingIntent.getActivity(
            this, 0, Intent(this, PlayerActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(title)
            .setContentText(artist)
            .setLargeIcon(art)
            .setContentIntent(open)
            .setOngoing(playing)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(act(android.R.drawable.ic_media_previous, "Назад", "prev", 1))
            .addAction(
                if (playing) act(android.R.drawable.ic_media_pause, "Пауза", "pause", 2)
                else act(android.R.drawable.ic_media_play, "Играть", "play", 3),
            )
            .addAction(act(android.R.drawable.ic_media_next, "Дальше", "next", 4))
            .setStyle(Notification.MediaStyle().setMediaSession(s.sessionToken).setShowActionsInCompactView(0, 1, 2))
            .build()
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, n)
    }

    // ───────── Жизненный цикл и «назад» ─────────

    private fun goBack() {
        web.evaluateJavascript("(window.__back && window.__back()) ? 'yes' : 'no'") { r ->
            if (r == null || !r.contains("yes")) moveTaskToBack(true)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goBack()

    override fun onKeyDown(keyCode: Int, event: android.view.KeyEvent): Boolean {
        if (keyCode == android.view.KeyEvent.KEYCODE_BACK) { goBack(); return true }
        return super.onKeyDown(keyCode, event)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
    }

    override fun onStop() {
        super.onStop()
        js("window.__bg && __bg(true)")
    }

    override fun onStart() {
        super.onStart()
        js("window.__bg && __bg(false)")
    }

    override fun onDestroy() {
        try { unregisterReceiver(cmdReceiver) } catch (_: Exception) { /* уже снят */ }
        getSystemService(NotificationManager::class.java).cancel(NOTIF_ID)
        session?.release()
        NativeAudio.onEvent = null
        web.removeJavascriptInterface("OttoNative")
        web.destroy()
        super.onDestroy()
    }
}
