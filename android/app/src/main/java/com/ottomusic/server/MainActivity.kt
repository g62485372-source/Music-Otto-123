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
import android.text.InputType
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ScrollView
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var status: TextView
    private lateinit var address: TextView
    private lateinit var code: TextView
    private lateinit var count: TextView
    private lateinit var button: Button
    private lateinit var botStatus: TextView
    private lateinit var botToken: EditText
    private lateinit var aiKey: EditText
    private lateinit var aiStatus: TextView
    private lateinit var aiUrl: EditText
    private lateinit var aiModel: EditText
    private lateinit var proHours: EditText
    private lateinit var proBox: CheckBox
    private lateinit var ghToken: EditText
    private lateinit var ghRepo: EditText
    private lateinit var ghStatus: TextView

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
        val playerBtn = Button(this).apply {
            textSize = 18f
            text = "Открыть плеер"
            setOnClickListener { startActivity(Intent(this@MainActivity, PlayerActivity::class.java)) }
        }
        root.addView(playerBtn, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(64),
        ))
        root.addView(space(12))
        root.addView(button, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(56),
        ))
        val botTitle = label(16f, "#FFFFFF", true).apply { text = "Telegram-бот Otto-тян" }
        val botHelp = label(12f, "#8888A0").apply {
            text = "Создай бота у @BotFather (/newbot), вставь сюда его ключ и нажми «Подключить». " +
                "Потом открой бота, нажми «Начать» и пересылай ему песни. Они сохранятся в Музыку на телефоне. " +
                "Если Telegram у тебя работает через VPN, VPN должен быть включён на весь телефон."
        }
        botToken = EditText(this).apply {
            setHint("Ключ бота")
            setHintTextColor(Color.parseColor("#6C6C80"))
            setTextColor(Color.WHITE)
            textSize = 14f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        val botConnect = Button(this).apply {
            text = "Подключить бота"
            setOnClickListener { onBotConnect() }
        }
        val botOff = Button(this).apply {
            text = "Отключить бота"
            setOnClickListener { onBotDisconnect() }
        }
        botStatus = label(13f, "#B8B8C8")
        val aiTitle = label(14f, "#FFFFFF", true).apply { text = "Разговор с ботом (по желанию)" }
        val aiHelp = label(12f, "#8888A0").apply {
            text = "Ключ ИИ позволит боту отвечать на обычные сообщения. По умолчанию это DeepSeek. Если у тебя ключ другого сервиса, укажи его адрес и название модели ниже (поля можно оставить пустыми)."
        }
        aiKey = EditText(this).apply {
            setHint("Ключ ИИ")
            setHintTextColor(Color.parseColor("#6C6C80"))
            setTextColor(Color.WHITE)
            textSize = 14f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        aiUrl = EditText(this).apply {
            setHint("Адрес сервиса (необязательно)")
            setHintTextColor(Color.parseColor("#6C6C80"))
            setTextColor(Color.WHITE)
            textSize = 14f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(getSharedPreferences("otto", MODE_PRIVATE).getString("ai_url", ""))
        }
        aiModel = EditText(this).apply {
            setHint("Модель (необязательно)")
            setHintTextColor(Color.parseColor("#6C6C80"))
            setTextColor(Color.WHITE)
            textSize = 14f
            setSingleLine(true)
            setText(getSharedPreferences("otto", MODE_PRIVATE).getString("ai_model", ""))
        }
        aiStatus = label(13f, "#B8B8C8")
        val aiSave = Button(this).apply {
            text = "Сохранить ключ ИИ"
            setOnClickListener {
                val k = Regex("[A-Za-z0-9._-]{16,}").find(aiKey.text.toString().trim())?.value
                val p0 = getSharedPreferences("otto", MODE_PRIVATE)
                p0.edit().putString("ai_url", aiUrl.text.toString().trim()).putString("ai_model", aiModel.text.toString().trim()).apply()
                if (k == null) {
                    aiStatus.text = "Не похоже на ключ. Вставь его целиком."
                } else {
                    getSharedPreferences("otto", MODE_PRIVATE).edit().putString("ai_key", k).apply()
                    aiKey.setText("")
                    aiStatus.text = "Ключ ИИ сохранён. Напиши боту любое сообщение."
                }
            }
        }
        val aiOff = Button(this).apply {
            text = "Убрать ключ ИИ"
            setOnClickListener {
                getSharedPreferences("otto", MODE_PRIVATE).edit().remove("ai_key").apply()
                aiStatus.text = "Ключ ИИ удалён."
            }
        }
        val ghTitle = label(14f, "#FFFFFF", true).apply { text = "Мастерская бота (по желанию)" }
        val ghHelp = label(12f, "#8888A0").apply {
            text = "Чтобы бот мог собирать игры в APK и запускать код, нужен ключ GitHub (fine-grained token) только на репозиторий мастерской, права Contents и Actions: Read and write. Вставляй его только сюда."
        }
        ghToken = EditText(this).apply {
            setHint("Ключ GitHub")
            setHintTextColor(Color.parseColor("#6C6C80"))
            setTextColor(Color.WHITE)
            textSize = 14f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        ghRepo = EditText(this).apply {
            setHint("Репозиторий (владелец/имя)")
            setHintTextColor(Color.parseColor("#6C6C80"))
            setTextColor(Color.WHITE)
            textSize = 14f
            setSingleLine(true)
            setText(getSharedPreferences("otto", MODE_PRIVATE).getString("gh_repo", "").orEmpty().ifEmpty { "g62485372-source/Otto-tyan-work" })
        }
        ghStatus = label(13f, "#B8B8C8")
        val ghSave = Button(this).apply {
            text = "Сохранить ключ GitHub"
            setOnClickListener {
                val k = Regex("github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}").find(ghToken.text.toString())?.value
                if (k == null) {
                    ghStatus.text = "Не похоже на ключ GitHub. Вставь его целиком (начинается с github_pat_ или ghp_)."
                } else {
                    val repo = ghRepo.text.toString().trim()
                    getSharedPreferences("otto", MODE_PRIVATE).edit().putString("gh_token", k).putString("gh_repo", repo).apply()
                    ghToken.setText("")
                    ghStatus.text = "Проверяю доступ…"
                    Thread {
                        val res = try { "Подключено: " + GitHubWork(k, repo).check() } catch (e: Exception) { "Ключ сохранён, но проверка не прошла: " + e.message }
                        runOnUiThread { ghStatus.text = res }
                    }.start()
                }
            }
        }
        val ghOff = Button(this).apply {
            text = "Убрать ключ GitHub"
            setOnClickListener {
                getSharedPreferences("otto", MODE_PRIVATE).edit().remove("gh_token").apply()
                ghStatus.text = "Ключ GitHub удалён."
            }
        }
        ghStatus.text = if (getSharedPreferences("otto", MODE_PRIVATE).getString("gh_token", "").isNullOrEmpty()) "Не подключена." else "Ключ GitHub сохранён."

        val proTitle = label(14f, "#FFFFFF", true).apply { text = "Бот пишет сам (по желанию)" }
        val proHelp = label(12f, "#8888A0").apply {
            text = "Раз в несколько часов, только днём (с 9 до 23), бот сам напишет тебе: предложит песню, расскажет новость или спросит, как дела."
        }
        val proPrefs = getSharedPreferences("otto", MODE_PRIVATE)
        proBox = CheckBox(this).apply {
            text = "Бот пишет первым"
            setTextColor(Color.WHITE)
            isChecked = proPrefs.getBoolean("pro_on", false)
        }
        proHours = EditText(this).apply {
            setHint("Раз в сколько часов (по умолчанию 6)")
            setHintTextColor(Color.parseColor("#6C6C80"))
            setTextColor(Color.WHITE)
            textSize = 14f
            setSingleLine(true)
            inputType = InputType.TYPE_CLASS_NUMBER
            setText(proPrefs.getInt("pro_hours", 6).toString())
        }
        val proStatus = label(13f, "#B8B8C8")
        val proSave = Button(this).apply {
            text = "Сохранить"
            setOnClickListener {
                val h = (proHours.text.toString().trim().toIntOrNull() ?: 6).coerceIn(1, 48)
                getSharedPreferences("otto", MODE_PRIVATE).edit()
                    .putBoolean("pro_on", proBox.isChecked).putInt("pro_hours", h).putLong("pro_next", 0L).apply()
                proStatus.text = if (proBox.isChecked) "Сохранено: бот будет писать примерно раз в $h ч." else "Сохранено: бот сам не пишет."
            }
        }
        val botBg = Button(this).apply {
            text = "Работа в фоне (батарея)"
            setOnClickListener {
                try {
                    startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                } catch (_: Exception) {
                    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                }
            }
        }

        root.addView(space(32))
        root.addView(botTitle)
        root.addView(space(8))
        root.addView(botHelp)
        root.addView(space(8))
        root.addView(botToken, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(botConnect, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(botOff, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(botBg, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(space(8))
        root.addView(botStatus)
        root.addView(space(24))
        root.addView(aiTitle)
        root.addView(space(8))
        root.addView(aiHelp)
        root.addView(space(8))
        root.addView(aiKey, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(aiUrl, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(aiModel, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(aiSave, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(aiOff, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(space(8))
        root.addView(aiStatus)
        root.addView(space(24))
        root.addView(ghTitle)
        root.addView(space(8))
        root.addView(ghHelp)
        root.addView(space(8))
        root.addView(ghToken, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(ghRepo, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(ghSave, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(ghOff, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(space(8))
        root.addView(ghStatus)
        root.addView(space(24))
        root.addView(proTitle)
        root.addView(space(8))
        root.addView(proHelp)
        root.addView(proBox)
        root.addView(proHours, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        root.addView(proSave, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, dp(52),
        ))
        root.addView(space(8))
        root.addView(proStatus)
        root.addView(space(24))
        root.addView(hint)

        val scroll = ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.parseColor("#121218"))
            addView(root)
        }
        setContentView(scroll)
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

        botStatus.text = when {
            BotState.message.isNotEmpty() -> {
                val who = if (BotState.username.isNotEmpty()) "@${BotState.username}: " else ""
                val pair = if (BotState.running && !BotState.paired && BotState.message == "Жду песни…") "\nОткрой бота в Telegram и нажми «Начать»." else ""
                "$who${BotState.message}$pair" + if (BotState.saved > 0) "\nСохранено за сеанс: ${BotState.saved}" else ""
            }
            !getSharedPreferences("otto", MODE_PRIVATE).getString("tg_token", "").isNullOrEmpty() -> "Бот подключён, запусти сервер кнопкой выше."
            else -> ""
        }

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

    private fun onBotConnect() {
        val tk = TelegramBot.extractToken(botToken.text.toString())
        if (tk == null) {
            BotState.message = "Это не похоже на ключ. Он выглядит как 123456789:AAH… (его дал @BotFather)."
            return
        }
        val prefs = getSharedPreferences("otto", MODE_PRIVATE)
        if (prefs.getString("tg_token", "") != tk) {
            prefs.edit().putString("tg_token", tk).putLong("tg_owner", 0L).putLong("tg_offset", 0L).apply()
            BotState.paired = false
            BotState.username = ""
            BotState.saved = 0
        }
        botToken.setText("")
        BotState.message = "Подключаюсь…"
        prefs.edit().putBoolean("asked_battery", false).apply()
        if (ServerState.running) {
            startService(Intent(this, MusicServerService::class.java).setAction(MusicServerService.ACTION_BOT))
        } else {
            onButton()
        }
        askBatteryExemption()
    }

    private fun onBotDisconnect() {
        getSharedPreferences("otto", MODE_PRIVATE).edit()
            .putString("tg_token", "").putLong("tg_owner", 0L).putLong("tg_offset", 0L).apply()
        BotState.running = false
        BotState.message = ""
        BotState.username = ""
        BotState.paired = false
        if (ServerState.running) {
            startService(Intent(this, MusicServerService::class.java).setAction(MusicServerService.ACTION_BOT))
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
