package com.ottomusic.server

import android.content.ContentValues
import android.content.Context
import android.os.BatteryManager
import android.provider.MediaStore
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Состояние бота для экрана приложения. */
object BotState {
    @Volatile var running = false
    @Volatile var message = ""
    @Volatile var username = ""
    @Volatile var paired = false
    @Volatile var saved = 0
    @Volatile var lastOk = 0L
    val recent = java.util.concurrent.ConcurrentLinkedDeque<String>()
}

private class BotAuthException : Exception()
private class BotConflictException : Exception()

/**
 * Личный бот: хозяин пересылает ему песни, бот сохраняет их в «Музыку» телефона
 * (папка Music/Telegram Otto), а ПК забирает их как обычно по Wi-Fi.
 * Работает через обычный интернет телефона (если включён VPN, то через него).
 */
class TelegramBot(
    private val context: Context,
    private val tracks: () -> List<Track>,
    private val onSaved: () -> Unit,
) {

    companion object {
        private const val MAX_BYTES = 20L * 1024 * 1024
        private const val FOLDER = "Music/Telegram Otto"
        private val TOKEN_RE = Regex("""\d{6,12}:[\w-]{30,60}""")

        fun extractToken(text: String): String? = TOKEN_RE.find(text)?.value
    }

    private val prefs = context.getSharedPreferences("otto", Context.MODE_PRIVATE)

    @Volatile private var generation = 0
    private var thread: Thread? = null

    private var got = 0
    private var failed = 0
    private var lastAudioAt = 0L

    fun token(): String = prefs.getString("tg_token", "") ?: ""

    /** Запускает (или перезапускает) бота. Без ключа просто останавливает. */
    @Synchronized
    fun restart() {
        stop()
        val tk = token()
        if (tk.isEmpty()) {
            BotState.message = ""
            return
        }
        val gen = ++generation
        BotState.running = true
        BotState.message = "Подключаюсь…"
        val t = Thread({ loop(gen, tk) }, "otto-telegram")
        t.isDaemon = true
        thread = t
        t.start()
    }

    @Synchronized
    fun stop() {
        generation++
        BotState.running = false
        thread?.interrupt()
        thread = null
    }

    /** Если связь «зависла» (смена сети, VPN), перезапускаем опрос. */
    fun poke() {
        if (BotState.running && token().isNotEmpty() && System.currentTimeMillis() - BotState.lastOk > 45000) restart()
    }

    private fun alive(gen: Int) = gen == generation

    private fun call(token: String, method: String, body: JSONObject, readTimeoutMs: Int = 20000): Any? {
        val conn = URL("https://api.telegram.org/bot$token/$method").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15000
            conn.readTimeout = readTimeoutMs
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toString().toByteArray()) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val text = stream.bufferedReader().use { it.readText() }
            val json = JSONObject(text)
            if (!json.optBoolean("ok")) {
                val ec = json.optInt("error_code", code)
                if (ec == 401 || ec == 404) throw BotAuthException()
                if (ec == 409) throw BotConflictException()
                throw IOException("Telegram: ${json.optString("description")}")
            }
            return json.opt("result")
        } finally {
            conn.disconnect()
        }
    }

    private fun send(token: String, chat: Long, text: String) {
        try {
            call(token, "sendMessage", JSONObject().put("chat_id", chat).put("text", text))
        } catch (_: Exception) {
        }
    }

    private fun loop(gen: Int, tk: String) {
        try {
            val me = call(tk, "getMe", JSONObject()) as? JSONObject
            BotState.username = me?.optString("username").orEmpty()
        } catch (e: BotAuthException) {
            BotState.running = false
            BotState.message = "Telegram не принял ключ. Проверь, что он скопирован целиком."
            return
        } catch (e: Exception) {
            BotState.message = "Нет связи с Telegram. Включи VPN на телефоне."
        }

        try {
            val cmds = org.json.JSONArray()
            for ((c, d) in listOf(
                "status" to "Что делает приложение сейчас",
                "count" to "Сколько песен на телефоне",
                "last" to "Последние принятые песни",
                "find" to "Найти песню: /find название",
                "help" to "Список команд",
                "ping" to "Проверка связи",
            )) cmds.put(JSONObject().put("command", c).put("description", d))
            call(tk, "setMyCommands", JSONObject().put("commands", cmds))
        } catch (_: Exception) {
        }

        var owner = prefs.getLong("tg_owner", 0L)
        BotState.paired = owner != 0L
        var offset = prefs.getLong("tg_offset", 0L)

        while (alive(gen)) {
            try {
                // Пока есть неподтверждённые итоги, опрашиваем быстро, чтобы вовремя их отправить.
                val pending = got > 0 || failed > 0
                val updates = call(
                    tk, "getUpdates",
                    JSONObject().put("offset", offset).put("timeout", if (pending) 2 else 15)
                        .put("allowed_updates", org.json.JSONArray().put("message")),
                    readTimeoutMs = 30000,
                ) as? org.json.JSONArray
                if (!alive(gen)) return
                BotState.lastOk = System.currentTimeMillis()
                if (BotState.message.startsWith("Нет связи") || BotState.message.startsWith("Подключаюсь")) {
                    BotState.message = "Жду песни…"
                }
                if (BotState.message.isEmpty()) BotState.message = "Жду песни…"

                if (updates != null) {
                    for (i in 0 until updates.length()) {
                        val u = updates.getJSONObject(i)
                        offset = u.getLong("update_id") + 1
                        prefs.edit().putLong("tg_offset", offset).apply()
                        val m = u.optJSONObject("message") ?: continue
                        owner = handle(gen, tk, m, owner)
                    }
                }
                if ((got > 0 || failed > 0) && System.currentTimeMillis() - lastAudioAt > 3000 && owner != 0L) {
                    val parts = ArrayList<String>()
                    if (got > 0) parts.add("Принято песен: $got")
                    if (failed > 0) parts.add("Не получилось: $failed (файл больше 20 МБ или ошибка)")
                    send(tk, owner, parts.joinToString("\n") + "\nОни уже на телефоне, ПК их заберёт.")
                    got = 0
                    failed = 0
                }
            } catch (e: BotAuthException) {
                BotState.running = false
                BotState.message = "Telegram не принял ключ. Проверь, что он скопирован целиком."
                return
            } catch (e: BotConflictException) {
                BotState.message = "Этот бот открыт ещё где-то (например, в плеере на ПК). Отключи его там."
                sleep(gen, 8000)
            } catch (e: InterruptedException) {
                return
            } catch (e: Exception) {
                if (!alive(gen)) return
                BotState.message = "Нет связи с Telegram. Включи VPN на телефоне."
                sleep(gen, 8000)
            }
        }
    }

    private fun sleep(gen: Int, ms: Long) {
        var left = ms
        while (left > 0 && alive(gen)) {
            try { Thread.sleep(500) } catch (_: InterruptedException) { return }
            left -= 500
        }
    }

    /** Возвращает (возможно, нового) хозяина. */
    private fun handle(gen: Int, tk: String, m: JSONObject, ownerIn: Long): Long {
        var owner = ownerIn
        val chat = m.getJSONObject("chat").getLong("id")
        val from = m.optJSONObject("from")?.optLong("id") ?: chat
        val audio = pickAudio(m)

        if (owner == 0L) {
            owner = from
            prefs.edit().putLong("tg_owner", owner).apply()
            BotState.paired = true
            send(tk, chat, "Привет! Я бот Music Otto. Теперь я слушаюсь только тебя. Пересылай мне песни, и они появятся на ПК.")
            if (audio == null) return owner
        }
        if (from != owner) {
            send(tk, chat, "Это личный бот.")
            return owner
        }
        if (audio != null) {
            takeAudio(gen, tk, audio)
        } else if (m.has("text")) {
            command(tk, owner, m.optString("text").trim())
        }
        return owner
    }

    private fun command(tk: String, owner: Long, text: String) {
        if (!text.startsWith("/")) {
            send(tk, owner, "Пришли мне песню (или перешли из канала) файлом-аудио. Команды: /help")
            return
        }
        val head = text.substringBefore(' ').substringBefore('@').lowercase()
        val arg = text.substringAfter(' ', "").trim()
        val list = tracks()
        when (head) {
            "/start", "/help" -> send(
                tk, owner,
                "Пересылай мне песни, я сохраню их на телефон.\n\n" +
                    "/status: что делаю сейчас\n/count: сколько песен на телефоне\n" +
                    "/last: последние принятые\n/find название: найти песню\n/ping: проверка связи",
            )
            "/ping" -> send(tk, owner, "На связи ✓")
            "/count" -> send(tk, owner, "Песен на телефоне: ${list.size}")
            "/last" -> {
                val r = BotState.recent.toList().takeLast(10).reversed()
                send(tk, owner, if (r.isEmpty()) "Пока ничего не принято за этот сеанс." else "Последние принятые:\n" + r.joinToString("\n") { "• $it" })
            }
            "/find" -> {
                if (arg.isEmpty()) {
                    send(tk, owner, "Напиши, что искать: /find название")
                } else {
                    val q = arg.lowercase()
                    val hit = list.filter { (it.title + " " + it.artist).lowercase().contains(q) }
                    send(
                        tk, owner,
                        if (hit.isEmpty()) "Ничего не нашёл по «$arg»."
                        else "Нашёл ${hit.size}:\n" + hit.take(15).joinToString("\n") { "• " + (if (it.artist.isNotEmpty()) it.artist + " — " else "") + it.title } +
                            if (hit.size > 15) "\n…и ещё ${hit.size - 15}" else "",
                    )
                }
            }
            "/status" -> {
                val bm = context.getSystemService(BatteryManager::class.java)
                val level = try { bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) } catch (_: Exception) { -1 }
                val ips = ServerState.localAddresses()
                send(
                    tk, owner,
                    "Сервер для ПК: " + (if (ServerState.running) "работает" else "остановлен") + "\n" +
                        (if (ips.isNotEmpty()) "Адрес: " + ips.joinToString(", ") { "$it:${ServerState.PORT}" } + "\n" else "") +
                        "Песен на телефоне: ${list.size}\n" +
                        "Принято за сеанс: ${BotState.saved}\n" +
                        "Я сейчас: ${BotState.message.ifEmpty { "жду песни…" }}" +
                        "\nПоследний опрос Telegram: ${if (BotState.lastOk > 0) ((System.currentTimeMillis() - BotState.lastOk) / 1000).toString() + " с назад" else "ещё не было"}" +
                        "\nБез ограничений батареи: " + (if (context.getSystemService(android.os.PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)) "да" else "НЕТ (из-за этого бот может засыпать)") +
                        (if (level >= 0) "\nЗаряд: $level%" else ""),
                )
            }
            else -> send(tk, owner, "Такой команды нет. Список: /help")
        }
    }

    private fun pickAudio(m: JSONObject): JSONObject? {
        m.optJSONObject("audio")?.let { return it }
        val d = m.optJSONObject("document") ?: return null
        val mime = d.optString("mime_type")
        val name = d.optString("file_name")
        val ok = mime.startsWith("audio/") ||
            Regex("""\.(mp3|m4a|flac|ogg|opus|wav|aac|wma)$""", RegexOption.IGNORE_CASE).containsMatchIn(name)
        return if (ok) d else null
    }

    private fun takeAudio(gen: Int, tk: String, a: JSONObject) {
        lastAudioAt = System.currentTimeMillis()
        val size = a.optLong("file_size", 0L)
        if (size > MAX_BYTES) {
            failed++
            return
        }
        BotState.message = "Скачиваю песни…"
        try {
            var artist = a.optString("performer").trim()
            var title = a.optString("title").trim()
            val fname = a.optString("file_name")
            if (title.isEmpty()) {
                val base = fname.substringBeforeLast('.', fname)
                val mm = Regex("""^(.{1,80}?)\s+[-–—]\s+(.+)$""").find(base)
                if (mm != null) {
                    if (artist.isEmpty()) artist = mm.groupValues[1].trim()
                    title = mm.groupValues[2].trim()
                } else {
                    title = base.ifBlank { "Без названия" }
                }
            }
            val mime = a.optString("mime_type").ifBlank { "audio/mpeg" }.let { if (it.startsWith("audio/")) it else "audio/mpeg" }
            val ext = fname.substringAfterLast('.', "").lowercase().ifEmpty {
                when {
                    "mp4" in mime || "m4a" in mime || "aac" in mime -> "m4a"
                    "ogg" in mime || "opus" in mime -> "ogg"
                    "flac" in mime -> "flac"
                    "wav" in mime -> "wav"
                    else -> "mp3"
                }
            }
            val clean = (if (artist.isNotEmpty()) "$artist - $title" else title)
                .replace(Regex("""[\\/:*?"<>|\u0000-\u001f]"""), "_").take(120)
            val display = "$clean.$ext"

            if (exists(display)) {
                got++ // уже было: считаем принятой, чтобы не пугать
                return
            }

            val info = call(tk, "getFile", JSONObject().put("file_id", a.getString("file_id"))) as JSONObject
            val path = info.getString("file_path")

            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Audio.Media.DISPLAY_NAME, display)
                put(MediaStore.Audio.Media.MIME_TYPE, mime)
                put(MediaStore.Audio.Media.RELATIVE_PATH, FOLDER)
                put(MediaStore.Audio.Media.TITLE, title)
                if (artist.isNotEmpty()) put(MediaStore.Audio.Media.ARTIST, artist)
                put(MediaStore.Audio.Media.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
                ?: throw IOException("нет места для файла")
            try {
                val conn = URL("https://api.telegram.org/file/bot$tk/$path").openConnection() as HttpURLConnection
                try {
                    conn.connectTimeout = 15000
                    conn.readTimeout = 60000
                    if (conn.responseCode !in 200..299) throw IOException("HTTP ${conn.responseCode}")
                    resolver.openOutputStream(uri)?.use { out -> conn.inputStream.use { it.copyTo(out) } }
                        ?: throw IOException("не открыть файл")
                } finally {
                    conn.disconnect()
                }
                val done = ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }
                resolver.update(uri, done, null, null)
            } catch (e: Exception) {
                try { resolver.delete(uri, null, null) } catch (_: Exception) {}
                throw e
            }
            got++
            BotState.saved++
            BotState.recent.addLast(clean)
            while (BotState.recent.size > 20) BotState.recent.pollFirst()
            onSaved()
        } catch (e: BotAuthException) {
            throw e
        } catch (e: Exception) {
            failed++
        } finally {
            lastAudioAt = System.currentTimeMillis()
            if (alive(gen)) BotState.message = "Жду песни…"
        }
    }

    private fun exists(display: String): Boolean {
        return try {
            context.contentResolver.query(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.Audio.Media._ID),
                "${MediaStore.Audio.Media.DISPLAY_NAME} = ? AND ${MediaStore.Audio.Media.RELATIVE_PATH} LIKE ?",
                arrayOf(display, "$FOLDER%"),
                null,
            )?.use { it.moveToFirst() } ?: false
        } catch (_: Exception) {
            false
        }
    }
}
