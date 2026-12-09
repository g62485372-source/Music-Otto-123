package com.ottomusic.server

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var address: TextView
    private lateinit var code: TextView
    private lateinit var count: TextView
    private lateinit var button: Button

    private val ticker = object : Runnable {
        override fun run() {
            refreshUi()
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(Color.parseColor("#121218"))
            val pad = dp(24)
            setPadding(pad, pad, pad, pad)
            setOnApplyWindowInsetsListener { v, insets ->
                val b = insets.getInsets(WindowInsets.Type.systemBars())
                v.setPadding(pad, pad + b.top, pad, pad + b.bottom)
                insets
            }
        }

        fun label(size: Float, color: String, bold: Boolean = false) = TextView(this).apply {
            textSize = size
            setTextColor(Color.parseColor(color))
            gravity = Gravity.CENTER
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }

        val title = label(28f, "#FFFFFF", true).apply { text = "Music Otto" }
        status = label(16f, "#B8B8C8")
        address = label(20f, "#FFFFFF", true)
        val codeHint = label(14f, "#8888A0").apply { text = "Код для подключения с ПК" }
        code = label(44f, "#9D87FF", true).apply { letterSpacing = 0.15f }
        count = label(14f, "#8888A0")
        button = Button(this).apply {
            textSize = 18f
            setOnClickListener { onButton() }
        }
        val hint = label(13f, "#6C6C80").apply {
            text = "Приложение можно закрыть: музыка продолжит раздаваться, пока горит уведомление. " +
                "Остановить можно кнопкой здесь или в уведомлении.\n\n" +
                "Телефон и ПК должны быть в одной сети (общий Wi‑Fi или раздача с телефона). " +
                "Если адресов несколько, пробуй по очереди. " +
                "Показываются песни из памяти телефона (папка Music, Download, Telegram)."
        }

        fun space(h: Int) = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(1, dp(h))
        }

        root.addView(space(32))
        root.addView(title)
        root.addView(space(24))
        root.addView(status)
        root.addView(space(8))
        root.addView(address)
        root.addView(space(32))
        root.addView(codeHint)
        root.addView(code)
        root.addView(space(8))
        root.addView(count)
        root.addView(space(32))
        root.addView(button, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(56),
        ))
        root.addView(space(24))
        root.addView(hint)

        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        handler.post(ticker)
    }

    override fun onPause() {
        handler.removeCallbacks(ticker)
        super.onPause()
    }

    private fun refreshUi() {
        val running = ServerState.running
        val ips = if (running) ServerState.localAddresses() else emptyList()
        code.text = ServerState.key(this)
        count.text = if (running) "Песен доступно: ${ServerState.trackCount}" else ""
        button.text = if (running) "Остановить" else "Запустить"

        val err = ServerState.error
        status.text = when {
            err != null -> "Ошибка: $err"
            running -> "Сервер работает"
            else -> "Сервер остановлен"
        }
        address.text = when {
            !running -> ""
            ips.isEmpty() -> "Нет локальной сети. Подключись к Wi‑Fi или включи раздачу"
            else -> ips.joinToString("\n") { "$it:${ServerState.PORT}" }
        }
    }

    private fun onButton() {
        if (ServerState.running) {
            startService(
                Intent(this, MusicServerService::class.java)
                    .setAction(MusicServerService.ACTION_STOP),
            )
            return
        }
        val need = listOf(Manifest.permission.READ_MEDIA_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
            .filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (need.isEmpty()) startServer() else requestPermissions(need.toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int, permissions: Array<out String>, grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        // Без доступа к музыке сервер бесполезен; уведомления можно и отклонить.
        if (checkSelfPermission(Manifest.permission.READ_MEDIA_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            startServer()
        } else {
            ServerState.error = "нужен доступ к музыке"
        }
    }

    private fun startServer() {
        ServerState.error = null
        startForegroundService(
            Intent(this, MusicServerService::class.java)
                .setAction(MusicServerService.ACTION_START),
        )
        askBatteryExemption()
    }

    /** Без этого некоторые прошивки убивают сервис в фоне. Спрашиваем один раз. */
    private fun askBatteryExemption() {
        try {
            val prefs = getSharedPreferences("otto", MODE_PRIVATE)
            if (prefs.getBoolean("asked_battery", false)) return
            val pm = getSystemService(PowerManager::class.java)
            if (pm.isIgnoringBatteryOptimizations(packageName)) return
            prefs.edit().putBoolean("asked_battery", true).apply()
            startActivity(
                Intent(
                    Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:$packageName"),
                ),
            )
        } catch (_: Exception) {
        }
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
}
