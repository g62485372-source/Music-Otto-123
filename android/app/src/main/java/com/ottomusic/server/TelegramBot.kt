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
        // Telegram принимает до 4096 знаков: длинное режем по строкам.
        var rest = text
        while (rest.isNotEmpty()) {
            var part = rest.take(4000)
            if (rest.length > 4000) { val cut = part.lastIndexOf('\n'); if (cut > 1500) part = part.take(cut) }
            rest = rest.drop(part.length).trimStart('\n')
            try {
                call(token, "sendMessage", JSONObject().put("chat_id", chat).put("text", part).put("disable_web_page_preview", true))
            } catch (_: Exception) {
            }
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
                "research" to "Изучить тему в интернете со ссылками",
                "anime" to "Аниме: избранное, история, хочу посмотреть",
                "help" to "Список команд",
                "ping" to "Проверка связи",
                "memory" to "Что я помню о тебе",
                "forget" to "Забыть всё",
                "task" to "Поручить задачу агенту-программисту",
                "accept" to "Принять правки агента",
                "test" to "Проверить мастерскую и отправку файлов",
            )) cmds.put(JSONObject().put("command", c).put("description", d))
            call(tk, "setMyCommands", JSONObject().put("commands", cmds))
        } catch (_: Exception) {
        }

        var owner = prefs.getLong("tg_owner", 0L)
        BotState.paired = owner != 0L
        var offset = prefs.getLong("tg_offset", 0L)
        if (owner != 0L) try { resumeJobs(tk, owner) } catch (_: Exception) {}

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
                maybeProactive(tk, owner)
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
            guestEntry(tk, chat, from, m, owner)
            return owner
        }
        if (audio != null) {
            takeAudio(gen, tk, audio)
        } else if (m.has("photo")) {
            photoChat(tk, owner, m)
        } else if (m.has("text")) {
            command(tk, owner, m.optString("text").trim())
        }
        return owner
    }

    // ───────── Гости: люди, которым хозяин разрешил пользоваться ботом ─────────

    private fun idSet(key: String): MutableSet<Long> =
        prefs.getString(key, "").orEmpty().split(",").mapNotNull { it.trim().toLongOrNull() }.toMutableSet()

    private fun idSave(key: String, s: Set<Long>) {
        prefs.edit().putString(key, s.joinToString(",")).apply()
    }

    /** Одноразовые приглашения для друзей: ссылка вида t.me/бот?start=код, живёт сутки. */
    private fun makeInvite(): String {
        val chars = "abcdefghijklmnopqrstuvwxyz0123456789"
        val rnd = java.security.SecureRandom()
        val code = (1..10).map { chars[rnd.nextInt(chars.length)] }.joinToString("")
        val now = System.currentTimeMillis()
        val keep = prefs.getString("tg_invites", "").orEmpty().split(",")
            .filter { it.contains("@") && (it.substringAfter("@").toLongOrNull() ?: 0L) > now }.toMutableList()
        keep.add("$code@${now + 24 * 3600_000L}")
        prefs.edit().putString("tg_invites", keep.joinToString(",")).apply()
        return code
    }

    private fun takeInvite(code: String): Boolean {
        val now = System.currentTimeMillis()
        var ok = false
        val keep = ArrayList<String>()
        for (e in prefs.getString("tg_invites", "").orEmpty().split(",").filter { it.contains("@") }) {
            val t = e.substringAfter("@").toLongOrNull() ?: 0L
            if (t < now) continue
            if (!ok && e.substringBefore("@") == code) { ok = true; continue }
            keep.add(e)
        }
        prefs.edit().putString("tg_invites", keep.joinToString(",")).apply()
        return ok
    }

    /** Чужой написал боту: незнакомому — запрос хозяину, одобренному — разговор. */
    private fun guestEntry(tk: String, chat: Long, from: Long, m: JSONObject, owner: Long) {
        if (from in idSet("tg_denied")) return
        val txt0 = m.optString("text").trim()
        if (from !in idSet("tg_guests") && txt0.startsWith("/start ") && takeInvite(txt0.substringAfter(' ').trim())) {
            val g = idSet("tg_guests"); g.add(from); idSave("tg_guests", g)
            val pnd = idSet("tg_pending"); pnd.remove(from); idSave("tg_pending", pnd)
            val u = m.optJSONObject("from")
            val nm = (u?.optString("first_name").orEmpty() + " " + u?.optString("last_name").orEmpty()).trim()
            send(tk, owner, "Друг пришёл по твоей ссылке: $nm, номер $from. Он уже может писать. Убрать: /remove $from")
            send(tk, chat, "Привет! Я Otto-тян. Просто пиши мне: можно поболтать, спросить что угодно, найти новости в интернете или прислать фото.")
            return
        }
        if (from !in idSet("tg_guests")) {
            val pend = idSet("tg_pending")
            if (from in pend) return
            pend.add(from)
            idSave("tg_pending", pend)
            val u = m.optJSONObject("from")
            val name = (u?.optString("first_name").orEmpty() + " " + u?.optString("last_name").orEmpty()).trim()
            val un = u?.optString("username").orEmpty()
            send(tk, owner, "Кто-то просит доступ к боту: $name" + (if (un.isNotEmpty()) " (@$un)" else "") + ", номер $from.\\nРазрешить: /allow $from\\nОтказать: /deny $from")
            send(tk, chat, "Привет! Это личный бот. Я спросила разрешение у хозяина. Если он разрешит, я сразу напишу тебе.")
            return
        }
        guestChat(tk, chat, from, m)
    }

    private val guestHist = HashMap<Long, ArrayList<Pair<String, String>>>()

    private fun photoB64(tk: String, m: JSONObject): String {
        val arr = m.getJSONArray("photo")
        var pick: JSONObject? = null
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            if (o.optInt("width") <= 1280) pick = o
        }
        val o = pick ?: arr.getJSONObject(0)
        val info = call(tk, "getFile", JSONObject().put("file_id", o.getString("file_id"))) as JSONObject
        val conn = URL("https://api.telegram.org/file/bot$tk/" + info.getString("file_path")).openConnection() as HttpURLConnection
        val bytes = try {
            conn.connectTimeout = 15000
            conn.readTimeout = 30000
            conn.inputStream.readBytes()
        } finally {
            conn.disconnect()
        }
        return android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
    }

    /** Гость: разговор, поиск, чтение страниц, фото. Без песен, библиотеки хозяина, мастерской и памяти хозяина. */
    private fun guestChat(tk: String, chat: Long, uid: Long, m: JSONObject) {
        if (m.has("audio") || m.has("document") || m.has("voice") || m.has("video")) {
            send(tk, chat, "Песни и файлы я принимаю только от хозяина.")
            return
        }
        var text = m.optString("text").trim()
        var image: String? = null
        if (m.has("photo")) {
            image = try { photoB64(tk, m) } catch (_: Exception) { null }
            text = m.optString("caption").ifBlank { "Посмотри на это фото и расскажи, что на нём." }
        }
        if (text.isEmpty()) return
        if (text.startsWith("/")) {
            when (text.substringBefore(' ').substringBefore('@').lowercase()) {
                "/start", "/help" -> send(tk, chat, "Привет! Я Otto-тян. Просто пиши мне: можно поболтать, спросить что угодно, найти новости в интернете или прислать фото. Песни и файлы принимает только хозяин.")
                "/ping" -> send(tk, chat, "На связи ✓")
                else -> send(tk, chat, "Эта команда только для хозяина.")
            }
            return
        }
        val key = prefs.getString("ai_key", "").orEmpty()
        if (key.isEmpty()) {
            send(tk, chat, "Разговор пока не подключён у хозяина.")
            return
        }
        val day = java.text.SimpleDateFormat("yyyyMMdd", java.util.Locale.US).format(java.util.Date())
        val ck = "g_cnt_${uid}_$day"
        val n = prefs.getInt(ck, 0)
        val lim = prefs.getInt("guest_limit", 40)
        if (n >= lim) {
            send(tk, chat, "На сегодня лимит сообщений закончился ($lim). Приходи завтра.")
            return
        }
        prefs.edit().putInt(ck, n + 1).apply()
        try { call(tk, "sendChatAction", JSONObject().put("chat_id", chat).put("action", "typing")) } catch (_: Exception) {}
        try {
            val own = prefs.getString("ai_model", "").orEmpty().trim()
            val models = if (own.isNotEmpty()) listOf(own) else listOf("deepseek-flash", "deepseek-chat")
            val sys = StringBuilder()
            sys.append("Ты Otto-тян, дружелюбный бот-помощник. Отвечай по-русски, коротко и тепло, без лишнего форматирования.\\n")
            sys.append("Сейчас " + java.text.SimpleDateFormat("d MMMM yyyy, EEEE, HH:mm", java.util.Locale("ru")).format(java.util.Date()) + ".\\n")
            sys.append("Ты разговариваешь с гостем, которого пустил хозяин бота. У тебя нет доступа к музыке, файлам, памяти и личным данным хозяина, не рассказывай о них и не придумывай. Ты умеешь болтать, отвечать на вопросы, искать в интернете и смотреть фото.\\n")
            sys.append("Чтобы найти свежие факты, ответь ОДНОЙ строкой «ПОИСК: короткий запрос»; чтобы прочитать страницу, «ОТКРОЙ: ссылка». Я выполню и вернусь с результатом. Никогда не показывай эти служебные строки пользователю. Отвечай по найденному, называя источник и дату, не выдумывай.\\n")
            val msgs = org.json.JSONArray().put(JSONObject().put("role", "system").put("content", sys.toString()))
            val hist = guestHist.getOrPut(uid) { ArrayList() }
            for ((r, c) in hist.takeLast(12)) msgs.put(JSONObject().put("role", r).put("content", c))
            if (image != null) {
                val parts = org.json.JSONArray()
                    .put(JSONObject().put("type", "text").put("text", text))
                    .put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:image/jpeg;base64,$image")))
                msgs.put(JSONObject().put("role", "user").put("content", parts))
            } else {
                msgs.put(JSONObject().put("role", "user").put("content", text))
            }
            var answer = askAi(key, models, msgs)
            var rounds = 0
            while (rounds < 3) {
                val acts = actRe.findAll(answer).map { it.groupValues[1] to it.groupValues[2].trim() }
                    .filter { it.first == "ПОИСК" || it.first == "ОТКРОЙ" }.toList().take(3)
                if (acts.isEmpty()) break
                rounds++
                val res = StringBuilder()
                for ((name, arg) in acts) res.append("[$name: $arg]\n").append(if (name == "ПОИСК") webSearch(arg) else openPage(arg)).append("\n\n")
                msgs.put(JSONObject().put("role", "assistant").put("content", answer))
                msgs.put(JSONObject().put("role", "user").put("content", "Результаты:\\n$res\\nТеперь ответь пользователю по-русски, коротко и тепло. Не упоминай служебные слова."))
                answer = askAi(key, models, msgs)
            }
            answer = answer.replace(actRe, "").trim()
            if (answer.isEmpty()) answer = "Не смогла ответить, попробуй спросить иначе."
            hist.add("user" to (if (image != null) "[прислал фото] $text" else text))
            hist.add("assistant" to answer)
            while (hist.size > 16) hist.removeAt(0)
            send(tk, chat, answer.take(3500))
        } catch (e: Exception) {
            send(tk, chat, "Сейчас не получается ответить. Попробуй чуть позже.")
        }
    }

    /** Фото от пользователя: отдаём модели вместе с подписью (если модель умеет смотреть картинки). */
    private fun photoChat(tk: String, owner: Long, m: JSONObject) {
        try {
            val b64 = photoB64(tk, m)
            val cap = m.optString("caption").ifBlank { "Посмотри на это фото и расскажи, что на нём." }
            chat(tk, owner, cap, false, b64)
        } catch (e: Exception) {
            send(tk, owner, "Не получилось получить фото: ${e.message}")
        }
    }

    /** Бот иногда пишет сам: раз в несколько часов, днём. Включается в приложении. */
    private fun maybeProactive(tk: String, owner: Long) {
        if (owner == 0L || !prefs.getBoolean("pro_on", false)) return
        if (prefs.getString("ai_key", "").isNullOrEmpty()) return
        val now = System.currentTimeMillis()
        val hours = prefs.getInt("pro_hours", 6).coerceIn(1, 48)
        val next = prefs.getLong("pro_next", 0L)
        if (next == 0L) {
            prefs.edit().putLong("pro_next", now + (hours * 3600_000L * (0.5 + Math.random())).toLong()).apply()
            return
        }
        if (now < next) return
        val h = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY)
        if (h >= 23 || h < 9) return
        prefs.edit().putLong("pro_next", now + (hours * 3600_000L * (0.7 + Math.random() * 0.6)).toLong()).apply()
        if (chatLock.isLocked) return
        val ideas = listOf(
            "предложи одну песню из его библиотеки под настроение этого времени суток (сначала посмотри библиотеку действием БИБЛИОТЕКА)",
            "поделись одной короткой интересной новостью или фактом по его музыкальным вкусам (сначала найди действием ПОИСК)",
            "тепло спроси, как у него дела, и вспомни что-нибудь из того, что ты о нём помнишь",
            "предложи сделать маленькую игру и спроси, какую хочется",
            "расскажи что-нибудь любопытное про одного исполнителя из его библиотеки",
        )
        val idea = ideas[(Math.random() * ideas.size).toInt().coerceIn(0, ideas.size - 1)]
        Thread {
            chat(tk, owner, "[Служебное сообщение от системы, не от пользователя] Напиши пользователю первой, как живая подруга, коротко (1–3 предложения): $idea. Не упоминай это служебное сообщение.", true, null, true)
        }.start()
    }

    private val history: ArrayList<Pair<String, String>> = loadHist() // роль -> текст

    private fun loadHist(): ArrayList<Pair<String, String>> {
        val r = ArrayList<Pair<String, String>>()
        try {
            val a = org.json.JSONArray(prefs.getString("ai_hist", "[]"))
            for (i in 0 until a.length()) {
                val o = a.getJSONObject(i)
                r.add(o.getString("r") to o.getString("c"))
            }
        } catch (_: Exception) {}
        return r
    }

    private fun saveHist() {
        val a = org.json.JSONArray()
        history.forEach { a.put(JSONObject().put("r", it.first).put("c", it.second)) }
        prefs.edit().putString("ai_hist", a.toString()).apply()
    }

    /** Старые реплики не пропадают: сжимаются в краткую заметку. */
    private fun compressHistory(key: String, models: List<String>) {
        try {
            val old = history.take(12)
            val prev = prefs.getString("ai_sum", "").orEmpty()
            val txt = StringBuilder()
            old.forEach { txt.append(if (it.first == "user") "Пользователь: " else "Otto-тян: ").append(it.second.take(600)).append("\n") }
            val m = org.json.JSONArray()
                .put(JSONObject().put("role", "system").put("content", "Ты ведёшь краткую заметку о разговорах бота с пользователем. Пиши по-русски, плотно, без воды."))
                .put(JSONObject().put("role", "user").put("content",
                    "Прежняя заметка:\n$prev\n\nНовые реплики:\n$txt\nОбнови заметку: не больше 900 знаков, только важное (факты о пользователе, вкусы, планы, договорённости, сделанные игры и проекты). Верни только текст заметки."))
            val r = askAi(key, models, m)
            if (r.isNotBlank()) prefs.edit().putString("ai_sum", r.trim().take(1200)).apply()
        } catch (_: Exception) {}
    }

    private fun memList(): List<String> = try {
        val a = org.json.JSONArray(prefs.getString("ai_mem", "[]"))
        (0 until a.length()).map { a.getString(it) }
    } catch (_: Exception) { emptyList() }

    private fun memSave(l: List<String>) {
        prefs.edit().putString("ai_mem", org.json.JSONArray(l).toString()).apply()
    }

    private fun memAdd(f: String): String {
        val fact = f.trim().take(200)
        if (fact.isEmpty()) return "пусто, нечего запоминать"
        val l = memList().toMutableList()
        if (l.any { it.equals(fact, true) }) return "это уже запомнено"
        l.add(fact)
        while (l.size > 80) l.removeAt(0)
        memSave(l)
        return "запомнено"
    }

    private fun memForget(a: String): String {
        val x = a.trim().lowercase()
        if (x.isEmpty()) return "не указано, что забыть"
        val l = memList()
        if (x == "всё" || x == "все" || x == "*") { memSave(emptyList()); return "забыто всё" }
        val keep = l.filter { !it.lowercase().contains(x) }
        memSave(keep)
        return "забыто записей: ${l.size - keep.size}"
    }

    private val actRe = Regex("(?m)^[ \\t*_>#`-]*(ПОИСК|БИБЛИОТЕКА|ПЕСНЯ|ПОМНИ|ЗАБУДЬ|ДУБЛИКАТЫ|СОБЕРИ|ЗАПУСТИ|ЧИТАЙ|ПРОЕКТЫ|ОТКРОЙ|ВИКИ|ЗАДАЧА|ИГРА)[ \\t*_]*:[ \\t*_]*(.*)$")

    private fun lineOf(t: Track): String {
        val s = t.durationMs / 1000
        return (if (t.artist.isNotEmpty()) t.artist + " — " else "") + t.title + " (" + (s / 60) + ":" + (s % 60).toString().padStart(2, '0') + ")"
    }

    private fun words(s: String) = s.lowercase().split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() }

    private fun libraryInfo(arg: String): String {
        val list = tracks()
        val w = words(arg)
        if (w.isEmpty()) {
            val hours = list.sumOf { it.durationMs } / 3600000.0
            val hoursText = String.format(java.util.Locale.US, "%.1f", hours)
            val top = list.filter { it.artist.isNotEmpty() && !it.artist.startsWith("<") }
                .groupingBy { it.artist }.eachCount().entries.sortedByDescending { it.value }.take(10)
            val longest = list.sortedByDescending { it.durationMs }.take(5)
            return "Всего песен: ${list.size}, примерно $hoursText ч.\nЧаще всего встречаются исполнители: " +
                top.joinToString("; ") { it.key + " (" + it.value + ")" } +
                "\nСамые длинные:\n" + longest.joinToString("\n") { "- " + lineOf(it) }
        }
        val hit = list.filter { t ->
            val hay = (t.title + " " + t.artist + " " + t.album).lowercase()
            w.all { hay.contains(it) }
        }
        if (hit.isEmpty()) return "Ничего не нашлось по «$arg»."
        return "Нашлось ${hit.size}" + (if (hit.size > 60) ", показаны первые 60" else "") + ":\n" +
            hit.take(60).joinToString("\n") { "- " + lineOf(it) }
    }

    private fun dupInfo(): String {
        val groups = tracks().groupBy { words(it.artist + " " + it.title).joinToString(" ") }
            .filter { it.key.isNotEmpty() && it.value.size > 1 }.values.toList()
        if (groups.isEmpty()) return "Дубликатов не найдено."
        return "Групп повторов: ${groups.size}. Первые:\n" +
            groups.take(15).joinToString("\n") { g -> "- " + lineOf(g[0]) + " ×" + g.size }
    }

    private fun sendSong(tk: String, owner: Long, arg: String): String {
        val w = words(arg)
        if (w.isEmpty()) return "Не указано, какую песню прислать."
        val hit = tracks().filter { t ->
            val hay = (t.title + " " + t.artist).lowercase()
            w.all { hay.contains(it) }
        }
        if (hit.isEmpty()) return "В библиотеке нет песни по «$arg»."
        val q = arg.lowercase().trim()
        val best = hit.firstOrNull { it.title.lowercase() == q } ?: hit.first()
        if (best.size > 49L * 1024 * 1024) return "Файл «${best.title}» больше 50 МБ, Telegram такой не принимает."
        return try {
            uploadAudio(tk, owner, best)
            "Отправлено: " + lineOf(best) + "." +
                (if (hit.size > 1) " Другие совпадения: " + hit.filter { it.id != best.id }.take(5).joinToString("; ") { it.title } else "")
        } catch (e: Exception) {
            "Не получилось отправить: ${e.message}"
        }
    }

    private fun uploadAudio(tk: String, owner: Long, t: Track) {
        val boundary = "----otto" + System.currentTimeMillis()
        val conn = URL("https://api.telegram.org/bot$tk/sendAudio").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15000
            conn.readTimeout = 120000
            conn.doOutput = true
            conn.setChunkedStreamingMode(64 * 1024)
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            val ext = when {
                t.mime.contains("mpeg") -> "mp3"
                t.mime.contains("flac") -> "flac"
                t.mime.contains("ogg") -> "ogg"
                t.mime.contains("wav") -> "wav"
                else -> "m4a"
            }
            val fname = (t.artist + " - " + t.title).replace(Regex("[\\\\/:*?\"<>|]"), "_") + "." + ext
            conn.outputStream.use { out ->
                fun field(n: String, v: String) {
                    out.write(("--$boundary\r\nContent-Disposition: form-data; name=\"$n\"\r\n\r\n$v\r\n").toByteArray())
                }
                field("chat_id", owner.toString())
                field("title", t.title)
                if (t.artist.isNotEmpty()) field("performer", t.artist)
                field("duration", (t.durationMs / 1000).toString())
                out.write(("--$boundary\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"$fname\"\r\nContent-Type: ${t.mime}\r\n\r\n").toByteArray())
                context.contentResolver.openInputStream(t.uri)?.use { it.copyTo(out) } ?: throw IOException("файл не открылся")
                out.write("\r\n--$boundary--\r\n".toByteArray())
            }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)).bufferedReader().use { it.readText() }
            val json = JSONObject(text)
            if (!json.optBoolean("ok")) throw IOException(json.optString("description", "ошибка $code"))
        } finally {
            conn.disconnect()
        }
    }

    private fun runAction(tk: String, owner: Long, name: String, arg: String, files: MutableMap<String, String>): String = when (name) {
        "ПОИСК" -> webSearch(arg)
        "БИБЛИОТЕКА" -> libraryInfo(arg)
        "ПЕСНЯ" -> sendSong(tk, owner, arg)
        "ПОМНИ" -> memAdd(arg)
        "ЗАБУДЬ" -> memForget(arg)
        "ДУБЛИКАТЫ" -> dupInfo()
        "СОБЕРИ" -> buildApk(tk, owner, arg, files)
        "ЗАПУСТИ" -> runCode(tk, owner, arg, files)
        "ЧИТАЙ" -> readRepo(arg)
        "ПРОЕКТЫ" -> listProjects()
        "ОТКРОЙ" -> openPage(arg)
        "ВИКИ" -> wikiPage(arg)
        "ЗАДАЧА" -> startTask(tk, owner, arg)
        "ИГРА" -> startGame(tk, owner, arg)
        else -> "неизвестное действие"
    }

    // ───────── Мастерская: сборка игр в APK и запуск кода через GitHub ─────────

    private val chatLock = java.util.concurrent.locks.ReentrantLock()
    private val fixTries = java.util.concurrent.ConcurrentHashMap<String, Int>()
    private val fileRe = Regex("^[ \\t*_#>]*ФАЙЛ:[ \\t*_`]*(\\S+?)[ \\t*_`]*\\r?\\n+[ \\t]*```[^\\n]*\\n(.*?)\\r?\\n[ \\t]*```[ \\t]*$", setOf(RegexOption.MULTILINE, RegexOption.DOT_MATCHES_ALL))
    private val htmlRe = Regex("```html[ \\t]*\\r?\\n(.*?)\\r?\\n```", RegexOption.DOT_MATCHES_ALL)

    private fun gh(): GitHubWork? {
        val t = prefs.getString("gh_token", "").orEmpty()
        if (t.isEmpty()) return null
        return GitHubWork(t, prefs.getString("gh_repo", "").orEmpty().ifEmpty { "g62485372-source/Otto-tyan-work" })
    }

    private fun newJob() = "j" + System.currentTimeMillis() / 1000

    private fun sanitizeName(s: String): String {
        val n = s.lowercase().replace(Regex("[^a-z0-9_-]+"), "-").trim('-').take(30)
        return n.ifEmpty { "game" }
    }

    /** Путь файла относительно папки проекта. Лишние «projects/имя/» отрезаем. */
    private fun normPath(p0: String): String? {
        var p = p0.trim().trimStart('/')
        if (p.startsWith("projects/") || p.startsWith("runs/")) p = p.split("/").drop(2).joinToString("/")
        if (p.isEmpty() || p.length > 80 || p.contains("..") || p.endsWith("/")) return null
        if (!Regex("^[A-Za-z0-9_][A-Za-z0-9_./-]*$").matches(p)) return null
        return p
    }

    private fun pushFiles(g: GitHubWork, dir: String, files: Map<String, String>): String? {
        if (files.values.sumOf { it.length } > 600_000) return "Файлы слишком большие (больше 600 тысяч знаков)."
        for ((raw, content) in files) {
            val p = normPath(raw) ?: return "Недопустимое имя файла: $raw"
            g.putFile("$dir/$p", content)
        }
        return null
    }

    private fun buildApk(tk: String, owner: Long, arg: String, files: MutableMap<String, String>): String {
        val g = gh() ?: return "Ключ GitHub не задан в приложении Music Otto, собрать нельзя. Скажи пользователю добавить его в приложении."
        val parts = arg.split("|")
        val name = sanitizeName(parts[0].trim())
        val title = parts.getOrNull(1)?.trim().orEmpty().ifEmpty { name }
        return try {
            if (files.isNotEmpty()) {
                val err = pushFiles(g, "projects/$name", files)
                if (err != null) return err
                files.clear()
            }
            val has = try { g.listDir("projects/$name").contains("index.html") } catch (_: Exception) { false }
            if (!has) return "Файлов игры «$name» в мастерской нет, собирать нечего. Пришли код блоком «ФАЙЛ: index.html» (в тройных кавычках ```html) и потом строку СОБЕРИ."
            val job = newJob()
            g.dispatch("build-apk.yml", mapOf("job" to job, "project" to name, "title" to title))
            watch(tk, owner, "apk", job, name, title)
            "Сборка «$title» запущена (задание $job), занимает 2–5 минут. APK придёт в чат сам. Скажи пользователю это коротко."
        } catch (e: Exception) {
            "Не получилось запустить сборку: ${e.message}"
        }
    }

    private fun runCode(tk: String, owner: Long, arg: String, files: MutableMap<String, String>): String {
        val g = gh() ?: return "Ключ GitHub не задан в приложении Music Otto, запустить код нельзя."
        val lang = when (arg.trim().lowercase()) {
            "python", "python3", "py" -> "python"
            "node", "nodejs", "js" -> "node"
            "bash", "sh" -> "bash"
            else -> return "Язык «$arg» не поддерживается: используй python, node или bash."
        }
        val main = mapOf("python" to "main.py", "node" to "main.js", "bash" to "main.sh").getValue(lang)
        if (files.keys.none { normPath(it) == main }) return "Не хватает файла $main. Пришли код блоком «ФАЙЛ: $main»."
        return try {
            val job = newJob()
            val err = pushFiles(g, "runs/$job", files)
            if (err != null) return err
            files.clear()
            g.dispatch("run-code.yml", mapOf("job" to job, "lang" to lang))
            watch(tk, owner, "code", job, job, job)
            "Код запущен в облаке (задание $job), до 10 минут. Результат придёт тебе сообщением. Скажи пользователю это коротко."
        } catch (e: Exception) {
            "Не получилось запустить код: ${e.message}"
        }
    }

    private fun readRepo(path: String): String {
        val g = gh() ?: return "Ключ GitHub не задан."
        val p = path.trim().trimStart('/')
        if (!(p.startsWith("projects/") || p.startsWith("runs/")) || p.contains("..")) return "Читать можно только файлы из projects/ и runs/."
        return try {
            val t = g.readFile(p) ?: return "Такого файла нет."
            if (t.length > 14000) t.take(14000) + "\n…(файл длиннее, показаны первые 14000 знаков)" else t
        } catch (e: Exception) { "Не получилось прочитать: ${e.message}" }
    }

    private fun listProjects(): String {
        val g = gh() ?: return "Ключ GitHub не задан."
        return try {
            val l = g.listDir("projects")
            if (l.isEmpty()) "Проектов пока нет." else "Проекты: " + l.joinToString(", ")
        } catch (e: Exception) { "Не получилось: ${e.message}" }
    }

    private fun uploadBytes(tk: String, owner: Long, name: String, mime: String, data: ByteArray, caption: String) {
        val boundary = "----otto" + System.currentTimeMillis()
        val conn = URL("https://api.telegram.org/bot$tk/sendDocument").openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15000
            conn.readTimeout = 120000
            conn.doOutput = true
            conn.setChunkedStreamingMode(64 * 1024)
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
            conn.outputStream.use { out ->
                fun field(n: String, v: String) {
                    out.write(("--$boundary\r\nContent-Disposition: form-data; name=\"$n\"\r\n\r\n$v\r\n").toByteArray())
                }
                field("chat_id", owner.toString())
                field("caption", caption.take(900))
                out.write(("--$boundary\r\nContent-Disposition: form-data; name=\"document\"; filename=\"$name\"\r\nContent-Type: $mime\r\n\r\n").toByteArray())
                out.write(data)
                out.write("\r\n--$boundary--\r\n".toByteArray())
            }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)).bufferedReader().use { it.readText() }
            if (!JSONObject(text).optBoolean("ok")) throw IOException(JSONObject(text).optString("description", "ошибка $code"))
        } finally {
            conn.disconnect()
        }
    }

    // ───────── Агент-программист: задача уходит в облако, отчёт и правки приходят в чат ─────────

    private fun startTask(tk: String, owner: Long, task: String): String {
        val g = gh() ?: return "Ключ GitHub не задан в приложении Music Otto, агента запустить нельзя."
        if (task.trim().length < 5) return "Опиши задачу подробнее."
        return try {
            val job = newJob()
            g.dispatch("agent.yml", mapOf("job" to job, "task" to task.trim().take(3000), "mode" to "run"))
            prefs.edit().putString("last_task", job).apply()
            watchAgent(tk, owner, job, task.trim())
            "Агент взялся за задачу (задание $job). Обычно это от 1 до 20 минут, отчёт придёт в чат сам. Скажи пользователю это коротко."
        } catch (e: Exception) {
            "Не получилось запустить агента: ${e.message}"
        }
    }

    private val watching = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    @Synchronized private fun jobsLoad(): org.json.JSONArray =
        try { org.json.JSONArray(prefs.getString("jobs_pending", "[]")) } catch (_: Exception) { org.json.JSONArray() }

    @Synchronized private fun jobAdd(kind: String, job: String, project: String, title: String) {
        val a = jobsLoad()
        for (i in 0 until a.length()) if (a.getJSONObject(i).optString("job") == job) return
        a.put(JSONObject().put("kind", kind).put("job", job).put("project", project).put("title", title).put("t", System.currentTimeMillis()))
        prefs.edit().putString("jobs_pending", a.toString()).apply()
    }

    @Synchronized private fun jobDone(job: String) {
        val a = jobsLoad()
        val n = org.json.JSONArray()
        for (i in 0 until a.length()) if (a.getJSONObject(i).optString("job") != job) n.put(a.getJSONObject(i))
        prefs.edit().putString("jobs_pending", n.toString()).apply()
    }

    /** После перезапуска бота (например, прошивка убила сервис) продолжаем ждать начатые задания. */
    private fun resumeJobs(tk: String, owner: Long) {
        val a = jobsLoad()
        val now = System.currentTimeMillis()
        for (i in 0 until a.length()) {
            val o = a.getJSONObject(i)
            val job = o.optString("job")
            if (now - o.optLong("t") > 2 * 3600_000L) { jobDone(job); continue }
            if (watching.contains(job)) continue
            val kind = o.optString("kind")
            if (kind == "game") watchGame(tk, owner, job, o.optString("project"), o.optString("title"))
            else if (kind == "agent") watchAgent(tk, owner, job, o.optString("project"))
            else watch(tk, owner, kind, job, o.optString("project"), o.optString("title"))
        }
    }

    /** Проверка всей цепочки без ИИ: ключ GitHub, запись файла, облако, получение результата, отправка файла в чат. */
    /** Команды /anime: данные лежат в anime.json (их же читает страница каталога). */
    private fun animeCmd(arg: String): String {
        val f = java.io.File(context.filesDir, "anime.json")
        val o = try { if (f.exists()) org.json.JSONObject(f.readText(Charsets.UTF_8)) else org.json.JSONObject() } catch (_: Exception) { org.json.JSONObject() }
        val fav = o.optJSONArray("fav") ?: org.json.JSONArray()
        val hist = o.optJSONArray("hist") ?: org.json.JSONArray()
        val want = o.optJSONArray("want") ?: org.json.JSONArray()
        val a = arg.trim()
        if (a.startsWith("add ") || a.startsWith("добавь ")) {
            val name = a.substringAfter(' ').trim()
            if (name.isEmpty()) return "Напиши так: /anime add название"
            want.put(name); o.put("want", want)
            f.writeText(o.toString(), Charsets.UTF_8)
            return "Добавила в «Хочу посмотреть»: $name"
        }
        if (a == "want" || a == "хочу") {
            if (want.length() == 0) return "Список «Хочу посмотреть» пуст. Добавь: /anime add название"
            return "Хочу посмотреть:\n" + (0 until want.length()).joinToString("\n") { "• " + want.getString(it) }
        }
        val sb = StringBuilder()
        if (hist.length() > 0) {
            val h = hist.getJSONObject(hist.length() - 1)
            sb.append("Остановился: ${h.optString("title")}, серия ${h.optInt("ep")}\n\n")
        }
        sb.append(if (fav.length() == 0) "Избранное пусто." else "Избранное:\n" + (0 until fav.length()).joinToString("\n") { "• " + fav.getJSONObject(it).optString("title") })
        sb.append("\n\nСмотреть: в приложении Music Otto → плеер → Настройки → «Аниме». Добавить в список: /anime add название")
        return sb.toString()
    }

    private fun selfTest(tk: String, owner: Long) {
        Thread {
            try {
                val g = gh()
                if (g == null) {
                    send(tk, owner, "Ключ GitHub не задан в приложении Music Otto (блок «Мастерская бота»). Поэтому мастерская и агент не работали. Вставь ключ там и повтори /test.")
                    return@Thread
                }
                send(tk, owner, "1/4 Проверяю ключ GitHub…")
                send(tk, owner, "Ключ подошёл: " + g.check())
                val job = newJob()
                g.putFile("runs/$job/main.py", "import os\nos.makedirs('out', exist_ok=True)\nopen('out/hello.txt', 'w').write('ok')\nprint('Связь с мастерской работает')\n")
                send(tk, owner, "2/4 Файл записан в репозиторий, запускаю в облаке (около минуты)…")
                g.dispatch("run-code.yml", mapOf("job" to job, "lang" to "python"))
                val run = g.waitRun(job, 8 * 60 * 1000L)
                send(tk, owner, "3/4 Облако отработало: ${run.conclusion}")
                val out = g.assets(job).firstOrNull { it.name.endsWith("output.txt") }
                    ?.let { String(g.download(it.id), Charsets.UTF_8) } ?: "(вывода нет)"
                send(tk, owner, "4/4 Результат: ${out.take(300)}\nСейчас пришлю тестовый файл.")
                uploadBytes(tk, owner, "test.txt", "text/plain", "проверка отправки файла".toByteArray(), "Файл дошёл ✓ Вся цепочка работает.")
            } catch (e: Exception) {
                send(tk, owner, "Сломалось здесь: ${e.message ?: e.javaClass.simpleName}")
            }
        }.start()
    }

    private fun startGame(tk: String, owner: Long, arg: String): String {
        val g = gh() ?: return "Ключ GitHub не задан в приложении Music Otto, игру сделать нельзя."
        val parts = arg.split("|", limit = 3).map { it.trim() }
        val (name, title, desc) = when {
            parts.size >= 3 -> Triple(sanitizeName(parts[0]), parts[1].ifEmpty { "Игра" }, parts[2])
            parts.size == 2 -> Triple(sanitizeName(parts[0]), parts[1].ifEmpty { "Игра" }, parts[1])
            else -> Triple("game" + (System.currentTimeMillis() / 1000 % 100000), parts[0].split(" ").take(3).joinToString(" ").take(30), parts[0])
        }
        if (desc.length < 3) return "Опиши игру подробнее."
        return try {
            val job = newJob()
            val big = GameTask.isBig(desc)
            g.dispatch("agent.yml", mapOf("job" to job, "task" to GameTask.make(name, title, desc.take(3000), big), "mode" to "run", "kind" to if (big) "biggame" else "game"))
            watchGame(tk, owner, job, name, title)
            (if (big) "Сложная игра «$title» запущена (задание $job): агент спроектирует её по этапам, проверит логику и интерфейс и соберёт APK. Это 20–60 минут и заметный расход токенов, файл придёт сам. Скажи пользователю это коротко." else "Игра «$title» запущена через агента (задание $job): он напишет её, проверит в настоящем браузере и соберёт APK. Это 5–25 минут, готовый файл придёт сам. Скажи пользователю это коротко.")
        } catch (e: Exception) {
            "Не получилось запустить игру: ${e.message}"
        }
    }

    private fun watchGame(tk: String, owner: Long, job: String, name: String, title: String) {
        if (!watching.add(job)) return
        jobAdd("game", job, name, title)
        val prog = Progress(tk, owner)
        Thread {
            try {
                val g = gh() ?: return@Thread
                prog.set(3, "Пишу и проверяю игру…")
                val run = g.waitRun(job, 110 * 60 * 1000L) { p -> prog.set(3 + p * 65 / 100, "Пишу и проверяю игру…") }
                prog.set(68, "Забираю результат…")
                val assets = g.assets(job)
                val rep = assets.firstOrNull { it.name.endsWith("report.md") }
                    ?.let { String(g.download(it.id), Charsets.UTF_8) }
                    ?: "Отчёта нет, итог запуска: ${run.conclusion}. Лог: ${run.url}"
                val patch = assets.firstOrNull { it.name.endsWith("changes.patch") }
                if (patch == null || patch.size == 0L) {
                    prog.remove()
                    send(tk, owner, "Игру «$title» агент не сделал.\n\n${rep.take(3000)}")
                    return@Thread
                }
                prog.set(70, "Собираю APK…")
                val bj = job + "b"
                g.dispatch("build-apk.yml", mapOf("job" to bj, "project" to name, "title" to title, "ref" to "agent/$job"))
                val run2 = g.waitRun(bj) { p -> prog.set(70 + p * 27 / 100, "Собираю APK…") }
                val a2 = g.assets(bj)
                val apk = a2.firstOrNull { it.name.endsWith(".apk") }
                if (apk == null) {
                    val err = a2.firstOrNull { it.name.endsWith("error.txt") }?.let { String(g.download(it.id), Charsets.UTF_8) }
                        ?: "Сборка закончилась с результатом «${run2.conclusion}». Лог: ${run2.url}"
                    prog.remove()
                    send(tk, owner, "Игра «$title» написана и проверена, но APK не собрался.\n${err.take(1500)}")
                    return@Thread
                }
                if (apk.size > 49L * 1024 * 1024) {
                    prog.remove()
                    send(tk, owner, "Игра «$title» собралась, но файл больше 50 МБ, Telegram такой не принимает.")
                    return@Thread
                }
                prog.set(98, "Отправляю…")
                send(tk, owner, rep.substringBefore("\n---").replace("# Отчёт агента", "").trim().take(1800))
                uploadBytes(tk, owner, "$name.apk", "application/vnd.android.package-archive", g.download(apk.id), "«$title» готова ✓ Установи файл и открой.")
                prog.finish("Готово ✓")
                try { g.merge("agent/$job") } catch (_: Exception) {}
                memAdd("Агент сделал игру «$title» (проект $name)")
                chatLock.lock()
                try {
                    history.add("assistant" to "[Игра «$title» (проект $name) сделана агентом и проверена в браузере, APK отправлен пользователю. Для доработки используй ИГРА с тем же именем проекта.]")
                    while (history.size > 24) history.removeAt(0)
                    saveHist()
                } finally { chatLock.unlock() }
            } catch (e: Exception) {
                prog.remove()
                send(tk, owner, "Не получилось дождаться игры: ${e.message}")
            } finally {
                watching.remove(job)
                jobDone(job)
            }
        }.start()
    }

    private fun watchAgent(tk: String, owner: Long, job: String, task: String) {
        if (!watching.add(job)) return
        jobAdd("agent", job, task, task)
        val prog = Progress(tk, owner)
        Thread {
            try {
                val g = gh() ?: return@Thread
                prog.set(5, "Агент работает…")
                val run = g.waitRun(job, 55 * 60 * 1000L) { p -> prog.set(5 + p * 90 / 100, "Агент работает…") }
                prog.set(97, "Забираю отчёт…")
                val assets = g.assets(job)
                val rep = assets.firstOrNull { it.name.endsWith("report.md") }
                    ?.let { String(g.download(it.id), Charsets.UTF_8) }
                    ?: "Отчёта нет, итог запуска: ${run.conclusion}. Лог: ${run.url}"
                val patch = assets.firstOrNull { it.name.endsWith("changes.patch") }
                prog.finish("Агент закончил ✓")
                val changed = patch != null && patch.size > 0
                send(tk, owner, "Задача: ${task.take(200)}\n\n${rep.take(3300)}\n\n" +
                    if (changed) "Правки лежат в ветке agent/$job, в основную ветку они пока не попали.\nПринять: /accept $job\nОтклонить: просто ничего не делай." else "Файлы агент не менял.")
                if (changed && patch!!.size <= 49L * 1024 * 1024) {
                    uploadBytes(tk, owner, "$job.patch", "text/plain", g.download(patch.id), "Правки агента (патч)")
                }
                chatLock.lock()
                try {
                    history.add("assistant" to "[Агент выполнил задачу «${task.take(120)}» (задание $job). Отчёт отправлен пользователю.]")
                    while (history.size > 24) history.removeAt(0)
                    saveHist()
                } finally { chatLock.unlock() }
            } catch (e: Exception) {
                prog.remove()
                send(tk, owner, "Не получилось дождаться агента: ${e.message}")
            } finally {
                watching.remove(job)
                jobDone(job)
            }
        }.start()
    }

    private fun acceptTask(arg: String): String {
        val g = gh() ?: return "Ключ GitHub не задан в приложении."
        val job = arg.trim().ifEmpty { prefs.getString("last_task", "").orEmpty() }
        if (!Regex("^j\\d+$").matches(job)) return "Напиши так: /accept номер_задания"
        return try { "Ветка agent/$job: ${g.merge("agent/$job")}." } catch (e: Exception) { "Не получилось принять: ${e.message}" }
    }

    /** Ждёт задание в фоне; готовый файл или результат присылает сам, ошибки сборки отдаёт ИИ на исправление. */
    private fun watch(tk: String, owner: Long, kind: String, job: String, project: String, title: String) {
        if (!watching.add(job)) return
        jobAdd(kind, job, project, title)
        val prog = Progress(tk, owner)
        Thread {
            try {
                val g = gh() ?: return@Thread
                prog.set(50, if (kind == "apk") "Собираю игру…" else "Выполняю код…")
                val run = g.waitRun(job) { p -> prog.set(50 + p * 45 / 100, if (kind == "apk") "Собираю игру…" else "Выполняю код…") }
                prog.set(97, "Забираю результат…")
                val assets = g.assets(job)
                if (kind == "apk") {
                    val apk = assets.firstOrNull { it.name.endsWith(".apk") }
                    if (apk != null) {
                        if (apk.size > 49L * 1024 * 1024) {
                            send(tk, owner, "Игра «$title» собралась, но файл больше 50 МБ, Telegram такой не принимает.")
                            return@Thread
                        }
                        uploadBytes(tk, owner, "$project.apk", "application/vnd.android.package-archive", g.download(apk.id), "«$title» готова ✓ Установи файл и открой.")
                        prog.finish("Готово ✓")
                        fixTries.remove(project)
                        memAdd("Собрана игра «$title» (проект $project)")
                        chatLock.lock()
                        try {
                            history.add("assistant" to "[Игра «$title» (проект $project) собрана, APK отправлен пользователю.]")
                            while (history.size > 24) history.removeAt(0)
                            saveHist()
                        } finally { chatLock.unlock() }
                    } else {
                        val err = assets.firstOrNull { it.name.endsWith("error.txt") }
                            ?.let { String(g.download(it.id), Charsets.UTF_8) }
                            ?: "Сборка закончилась с результатом «${run.conclusion}». Лог: ${run.url}"
                        prog.remove()
                        val n = (fixTries[project] ?: 0) + 1
                        fixTries[project] = n
                        if (n <= 2) {
                            send(tk, owner, "Сборка «$title» не удалась, пробую исправить (попытка $n)…")
                            chat(tk, owner, "[Служебное сообщение от системы, не от пользователя] Сборка проекта «$project» не удалась. Ошибки:\n${err.take(3500)}\nЧтобы исправить, сначала прочитай код строкой «ЧИТАЙ: projects/$project/index.html», затем пришли ПОЛНЫЕ исправленные файлы блоками «ФАЙЛ:» и строку «СОБЕРИ: $project | $title». Если не можешь исправить, честно объясни пользователю коротко.", true)
                        } else {
                            fixTries.remove(project)
                            send(tk, owner, "Не получилось собрать «$title» после нескольких попыток. Последняя ошибка:\n${err.take(1500)}")
                        }
                    }
                } else {
                    val out = assets.firstOrNull { it.name.endsWith("output.txt") }
                        ?.let { String(g.download(it.id), Charsets.UTF_8) }
                        ?: "(вывода нет, результат запуска: ${run.conclusion}, лог: ${run.url})"
                    val zip = assets.firstOrNull { it.name.endsWith("out.zip") }
                    if (zip != null && zip.size <= 49L * 1024 * 1024) {
                        uploadBytes(tk, owner, "result.zip", "application/zip", g.download(zip.id), "Файлы после запуска кода")
                    }
                    prog.finish("Готово ✓")
                    chat(tk, owner, "[Служебное сообщение от системы, не от пользователя] Результат запуска твоего кода (задание $job):\n${out.take(3500)}\nОтветь пользователю по результату, коротко и по делу. Если код сломался, можешь исправить и запустить снова.", true)
                }
            } catch (e: Exception) {
                prog.remove()
                send(tk, owner, "Не получилось дождаться результата: ${e.message}")
            } finally {
                watching.remove(job)
                jobDone(job)
            }
        }.start()
    }

    /** Обычный разговор: отвечает ИИ, если сохранён его ключ. */
    /** Одно сообщение «Работаю… 30%», которое бот сам обновляет по ходу дела. */
    private inner class Progress(val tk: String, val owner: Long) {
        private var id = 0L
        private var last = ""
        private var closed = false

        @Synchronized
        fun set(pct: Int, text: String = "Работаю…") {
            if (closed) return
            val p = pct.coerceIn(0, 100)
            val bar = "▓".repeat(p / 10) + "░".repeat(10 - p / 10)
            val t = "$text $p%\n$bar"
            if (t == last) return
            try {
                if (id == 0L) {
                    val r = call(tk, "sendMessage", JSONObject().put("chat_id", owner).put("text", t)) as? JSONObject
                    id = r?.optLong("message_id") ?: 0L
                } else {
                    call(tk, "editMessageText", JSONObject().put("chat_id", owner).put("message_id", id).put("text", t))
                }
                last = t
            } catch (_: Exception) {}
        }

        @Synchronized
        fun remove() {
            closed = true
            if (id != 0L) {
                try { call(tk, "deleteMessage", JSONObject().put("chat_id", owner).put("message_id", id)) } catch (_: Exception) {}
                id = 0L
            }
        }

        @Synchronized
        fun finish(text: String) {
            set(100, text)
            closed = true
        }
    }

    private fun chat(tk: String, owner: Long, text: String, synthetic: Boolean = false, image: String? = null, silent: Boolean = false) {
        if (!synthetic) fixTries.clear()
        val scLink = if (!synthetic && image == null) SoundCloud.findLink(text) else null
        if (scLink != null) {
            Thread {
                try {
                    send(tk, owner, "Качаю из SoundCloud…")
                    val r = SoundCloud.download(context, scLink) { }
                    onSaved()
                    send(tk, owner, r.summary() + ". Через минуту всё будет в плеере.")
                } catch (e: Exception) {
                    send(tk, owner, "Не получилось скачать: ${e.message}")
                }
            }.start()
            return
        }
        chatLock.lock()
        try { chatLocked(tk, owner, text, image, silent) } finally { chatLock.unlock() }
    }

    private fun chatLocked(tk: String, owner: Long, text: String, image: String?, silent: Boolean) {
        val key = prefs.getString("ai_key", "").orEmpty()
        if (key.isEmpty()) {
            send(tk, owner, "Пришли мне песню (или перешли из канала) файлом-аудио. Команды: /help\nЧтобы я умел болтать, в приложении на телефоне можно сохранить ключ ИИ.")
            return
        }
        try { call(tk, "sendChatAction", JSONObject().put("chat_id", owner).put("action", "typing")) } catch (_: Exception) {}
        val prog = Progress(tk, owner)
        val timer = Thread {
            try { Thread.sleep(8000) } catch (_: InterruptedException) { return@Thread }
            prog.set(10)
        }
        timer.isDaemon = true
        if (!silent) timer.start()
        try {
            val list = tracks()
            val w = words(text).filter { it.length >= 3 }
            val hits = if (w.isEmpty()) emptyList() else list.filter { t ->
                val hay = (t.title + " " + t.artist).lowercase()
                w.any { hay.contains(it) }
            }.take(30)
            val ctx = StringBuilder()
            ctx.append("Песен на телефоне: ${list.size}. Принято ботом за сеанс: ${BotState.saved}. ")
            ctx.append("Сервер для ПК: ${if (ServerState.running) "работает" else "остановлен"}. ")
            if (hits.isNotEmpty()) {
                ctx.append("Песни из библиотеки, похожие на слова в сообщении:\n")
                hits.forEach { ctx.append("- ${if (it.artist.isNotEmpty()) it.artist + " — " else ""}${it.title}\n") }
            }
            val own = prefs.getString("ai_model", "").orEmpty().trim()
            val modelName = if (own.isNotEmpty()) own else "deepseek-flash"
            val host = try { URL(aiEndpoint()).host } catch (_: Exception) { "неизвестно" }
            val ver = try { context.packageManager.getPackageInfo(context.packageName, 0).versionName } catch (_: Exception) { "?" }
            val mem = memList()

            val sys = StringBuilder()
            sys.append("Ты Otto-тян, дружелюбный бот-помощник личного музыкального приложения Music Otto. ")
            sys.append("Отвечай по-русски, коротко и тепло, без лишнего форматирования.\n")
            sys.append("О себе: ты работаешь на языковой модели «$modelName» (так она указана в настройках приложения) через сервис $host. ")
            sys.append("Приложение Music Otto версии $ver живёт на телефоне пользователя и раздаёт музыку его Windows-плееру. ")
            sys.append("Если спросят, какая ты модель, назови «$modelName» и сервис. Не выдавай себя за другую модель (GPT, Claude и т.п.); ")
            sys.append("если не уверена, что именно стоит за названием на стороне сервиса, так и скажи.\n")
            sys.append("Сейчас " + java.text.SimpleDateFormat("d MMMM yyyy, EEEE, HH:mm", java.util.Locale("ru")).format(java.util.Date()) + " (время на телефоне пользователя).\n")
            sys.append("Ты не можешь управлять плеером на ПК и удалять файлы. Не выдумывай песни, которых нет в данных библиотеки.\n")
            sys.append("ДЕЙСТВИЯ. Чтобы что-то сделать, ответь строками вида «НАЗВАНИЕ: аргумент» (каждое действие с новой строки, до 3 за раз; кроме файловых блоков другого текста не пиши). Я выполню и вернусь с результатом:\n")
            sys.append("ПОИСК: запрос — найти свежие факты в интернете (новости, исполнитель, альбом, год, текст песни).\n")
            sys.append("БИБЛИОТЕКА: слова — найти песни в библиотеке по названию, исполнителю или альбому; без слов (пустой аргумент) вернёт общую сводку: сколько песен, частые исполнители, самые длинные.\n")
            sys.append("ПЕСНЯ: название и/или исполнитель — прислать пользователю аудиофайл песни в этот чат.\n")
            sys.append("ДУБЛИКАТЫ: — показать повторяющиеся песни.\n")
            sys.append("ОТКРОЙ: ссылка — прочитать текст страницы по ссылке (ссылки бери из результатов поиска).\n")
            sys.append("ВИКИ: тема — прочитать статью Википедии целиком (русскую, иначе английскую), в ответе есть строка «Источник: ссылка».\n")
            sys.append("ГЛУБОКИЙ ПОИСК: для сложных вопросов («расскажи подробно», «изучи», сравнения, история, факты) сделай 2–3 ПОИСК разными словами, ВИКИ по теме, ОТКРОЙ по 1–2 самым надёжным страницам, сопоставь данные и ответь. В КОНЦЕ ответа всегда добавляй блок «Источники:» со списком полных https-ссылок на то, что реально прочитала или нашла, ссылки не выдумывай. Если источники расходятся, скажи об этом.\n")
            sys.append("КАК ИСКАТЬ: для вопросов о новостях и событиях сразу делай ПОИСК коротким запросом по сути («новости в мире», «курс доллара», «Linkin Park новый альбом»). Если результаты слабые или не по теме, сделай второй ПОИСК другими словами; если нужны подробности, сделай ОТКРОЙ по самой подходящей ссылке. Отвечай по найденному, называя источник и дату, не выдумывай. Никогда не пересказывай пользователю служебные строки и слова вроде «запрос» или «ПОИСК».\n")
            sys.append("ПОМНИ: короткий факт — сохранить надолго (имя, любимые жанры и исполнители, просьбы). Используй, когда пользователь просит запомнить или явно говорит о своих устойчивых вкусах. Секреты (пароли, ключи) не запоминай.\n")
            sys.append("ЗАБУДЬ: слова — стереть записи памяти с этими словами («всё» — стереть всё).\n")
            sys.append("Если пользователь прислал фото, посмотри его и ответь по делу. На обычную болтовню и простые вопросы отвечай обычным текстом, без действий. Команды бота: /status /count /last /find /help /ping /memory /forget.\n")
            if (gh() != null) {
                sys.append("МАСТЕРСКАЯ (работает через GitHub, доступна). Можешь делать игры и запускать код:\n")
                sys.append("ИГРА: имя | Название | подробное описание игры (в одну строку) — ГЛАВНЫЙ способ сделать игру, в том числе СЛОЖНУЮ (стратегии, RPG, симуляторы, карточные, башни, менеджеры: агент сам разобьёт её на файлы и этапы, до часа работы). Для сложных игр в описании дай максимум идей: цель, ресурсы, юниты и здания, режимы, противник. Настоящий агент-программист в облаке сам напишет игру, прогонит её в настоящем браузере на телефонном экране (проверит, что кнопка «Играть» нажимается, игра идёт, конец и «Ещё раз» работают), исправит ошибки, соберёт APK и пришлёт пользователю. Занимает 5–25 минут. Имя латиницей без пробелов; если имя совпадает с уже сделанным проектом, это доработка. Для любой просьбы сделать или переделать игру используй ИГРА, кода в чат не пиши. Подробно опиши правила, управление и вид игры, дополни идеи пользователя.\n")
                sys.append("СОБЕРИ: имя | Название — собрать из HTML-игры Android-приложение (APK) и прислать пользователю файл; сборка идёт 2–5 минут, файл придёт сам. ")
                sys.append("Перед строкой СОБЕРИ напиши файлы игры блоками такого вида (каждый файл отдельным блоком, полностью, без сокращений и без пропусков вроде «остальное как раньше»):\n")
                sys.append("ФАЙЛ: index.html\n```html\n(здесь код)\n```\n")
                sys.append("ВАЖНО: код игры никогда не присылай пользователю обычным текстом в чат, только блоками «ФАЙЛ:» и строкой СОБЕРИ, иначе APK не соберётся и не придёт. ")
                sys.append("Правила игры: имя латиницей без пробелов; обязательный файл index.html (можно добавить js/css-файлы блоками ФАЙЛ:); никаких внешних библиотек и CDN, всё должно работать без интернета; ")
                sys.append("игра для телефона: <meta name=viewport>, адаптивный размер на весь экран, управление касанием (крупные кнопки или свайпы), без наведения мыши; рекорд храни в localStorage; ")
                sys.append("внутри кода не пиши тройные обратные кавычки; картинок-файлов нет, рисуй на canvas или SVG/эмодзи. Если пользователь просит приложение, которое не сделать на HTML (например, глубоко системное), честно скажи об ограничении.\n")
                sys.append("ЗАПУСТИ: python — выполнить скрипт в облаке (python, node или bash; до 10 минут; есть интернет). Код пришли блоком «ФАЙЛ: main.py» (для node main.js, для bash main.sh), можно добавить другие файлы и requirements.txt. ")
                sys.append("Всё, что скрипт сохранит в папку out/, придёт пользователю архивом, а вывод программы вернётся тебе сообщением.\n")
                sys.append("ЧИТАЙ: projects/имя/index.html — прочитать файл из мастерской (чтобы изменить уже сделанную игру, сначала прочитай её, потом пришли исправленные файлы целиком).\n")
                sys.append("ПРОЕКТЫ: — список сделанных игр.\n")
                sys.append("ЗАДАЧА: подробное описание в одну строку — поручить настоящему агенту-программисту в облаке (он сам читает и правит файлы репозитория, запускает код и тесты, ищет в интернете, работает до 20 минут). Используй для серьёзной работы с кодом: многофайловые программы, исправление и проверка, исследования с запуском. Простые игры собирай через СОБЕРИ, короткие скрипты запускай через ЗАПУСТИ. Отчёт придёт пользователю сам; правки попадают в отдельную ветку, а в основную только после команды пользователя /accept.\n")
                sys.append("После СОБЕРИ или ЗАПУСТИ не выдумывай результат: скажи, что запущено и что файл или ответ придёт сам. Сообщения «[Служебное сообщение от системы…]» приходят не от пользователя, это итог твоей работы.\n")
            }
            val summ = prefs.getString("ai_sum", "").orEmpty()
            if (summ.isNotEmpty()) sys.append("Краткое содержание ваших прошлых разговоров: $summ\n")
            if (mem.isNotEmpty()) {
                sys.append("Что ты помнишь о пользователе:\n")
                mem.forEach { sys.append("- $it\n") }
            }
            sys.append(ctx)

            val msgs = org.json.JSONArray().put(JSONObject().put("role", "system").put("content", sys.toString()))
            for ((r, c) in history.takeLast(12)) msgs.put(JSONObject().put("role", r).put("content", c))
            if (image != null) {
                val parts = org.json.JSONArray()
                    .put(JSONObject().put("type", "text").put("text", text))
                    .put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", "data:image/jpeg;base64,$image")))
                msgs.put(JSONObject().put("role", "user").put("content", parts))
            } else {
                msgs.put(JSONObject().put("role", "user").put("content", text))
            }

            val models = if (own.isNotEmpty()) listOf(own) else listOf("deepseek-flash", "deepseek-chat")
            val files = LinkedHashMap<String, String>()
            val startedAt = System.currentTimeMillis()
            var lastTick = 0L
            var answer = askAi(key, models, msgs) { n ->
                val now = System.currentTimeMillis()
                if (!silent && now - startedAt > 6000 && now - lastTick > 3000) {
                    lastTick = now
                    prog.set(10 + minOf(30, n * 30 / 9000), "Пишу…")
                }
            }
            // Модель иногда просто присылает код в чат вместо протокола: собираем игру за неё.
            if (gh() != null && !actRe.containsMatchIn(answer) && fileRe.find(answer) == null) {
                val h = htmlRe.find(answer)
                if (h != null && h.groupValues[1].contains("<html", true) && Regex("(?i)apk|апк|игр|приложен|собер|сделай|змейк").containsMatchIn(text)) {
                    val nm = "game" + (System.currentTimeMillis() / 1000 % 100000)
                    files["index.html"] = h.groupValues[1]
                    answer = answer.replace(htmlRe, "").trim() + "\nСОБЕРИ: $nm | Игра"
                }
            }
            var rounds = 0
            while (rounds < 6) {
                fileRe.findAll(answer).forEach { files[it.groupValues[1]] = it.groupValues[2] }
                val plain = answer.replace(fileRe, "")
                val acts = actRe.findAll(plain).map { it.groupValues[1] to it.groupValues[2].trim() }.toList().take(4)
                if (acts.isEmpty()) break
                if (files.isEmpty() && acts.any { it.first == "СОБЕРИ" }) htmlRe.find(answer)?.let { files["index.html"] = it.groupValues[1] }
                rounds++
                try { call(tk, "sendChatAction", JSONObject().put("chat_id", owner).put("action", "typing")) } catch (_: Exception) {}
                val res = StringBuilder()
                if (acts.any { it.first == "СОБЕРИ" || it.first == "ЗАПУСТИ" }) prog.set(45, "Отправляю в мастерскую…")
                for ((name, arg) in acts) res.append("[$name: $arg]\n").append(runAction(tk, owner, name, arg, files)).append("\n\n")
                msgs.put(JSONObject().put("role", "assistant").put("content", answer))
                msgs.put(JSONObject().put("role", "user").put("content",
                    "Результаты действий:\n$res\nТеперь ответь пользователю по-русски, коротко и тепло. Если нужно ещё действие, можешь его выполнить. Не упоминай служебные слова вроде ПОИСК."))
                answer = askAi(key, models, msgs)
            }
            answer = answer.replace(fileRe, "").replace(actRe, "").trim()
            if (files.isNotEmpty()) answer += "\n(Файлы я не отправила в сборку: забыла запустить. Напиши «собери».)"
            if (answer.isEmpty()) answer = "Готово."
            history.add("user" to (if (image != null) "[прислал фото] $text" else text))
            history.add("assistant" to answer)
            if (history.size > 24) {
                compressHistory(key, models)
                while (history.size > 24) history.removeAt(0)
            }
            saveHist()
            send(tk, owner, answer.take(3500))
        } catch (e: AiException) {
            send(tk, owner, (e.message ?: "ИИ не ответил.") + (if (image != null) "\n(Возможно, эта модель не умеет смотреть картинки. Выбери в приложении модель, которая понимает изображения.)" else ""))
        } catch (e: Exception) {
            send(tk, owner, "ИИ сейчас недоступен (нет связи или сервис занят). Попробуй позже.\n(Причина: ${e.javaClass.simpleName}: ${(e.message ?: "").take(150)})")
        } finally {
            timer.interrupt()
            prog.remove()
        }
    }

    private class AiException(msg: String) : Exception(msg)

    /** Адрес из настроек: можно указать любой OpenAI-совместимый сервис. */
    private fun aiEndpoint(): String {
        var u = prefs.getString("ai_url", "").orEmpty().trim().trimEnd('/')
        if (u.isEmpty()) u = "https://api.deepseek.com"
        if (!u.startsWith("http")) u = "https://$u"
        return if (u.endsWith("/chat/completions")) u else "$u/chat/completions"
    }

    private fun clean(s: String): String = s.replace(Regex("<[^>]*>"), "")
        .replace("&amp;", "&").replace("&quot;", "\"").replace("&#x27;", "'").replace("&#39;", "'")
        .replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ")
        .replace(Regex("\\s+"), " ").trim()

    private fun httpGet(url: String, maxChars: Int = 2_000_000): String {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.connectTimeout = 12000
            conn.readTimeout = 20000
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36")
            conn.setRequestProperty("Accept-Language", "ru,en;q=0.8")
            if (conn.responseCode !in 200..299) throw IOException("HTTP ${conn.responseCode}")
            val sb = StringBuilder()
            conn.inputStream.bufferedReader().use { r ->
                val buf = CharArray(8192)
                while (sb.length < maxChars) {
                    val n = r.read(buf)
                    if (n < 0) break
                    sb.append(buf, 0, n)
                }
            }
            return sb.toString()
        } finally {
            conn.disconnect()
        }
    }

    private fun cleanRss(s: String): String {
        var t = s.replace("<![CDATA[", "").replace("]]>", "")
        repeat(2) {
            t = t.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&nbsp;", " ").replace("&amp;", "&")
        }
        return t.replace(Regex("<[^>]*>"), " ").replace(Regex("\\s+"), " ").trim()
    }

    private fun rssTag(b: String, n: String): String {
        val v = Regex("<$n[^>]*>(.*?)</$n>", RegexOption.DOT_MATCHES_ALL).find(b)?.groupValues?.get(1) ?: return ""
        return cleanRss(v)
    }

    private fun rssLines(url: String, max: Int, withLink: Boolean): List<String> {
        val xml = httpGet(url)
        val out = ArrayList<String>()
        for (m in Regex("<item>(.*?)</item>", RegexOption.DOT_MATCHES_ALL).findAll(xml)) {
            val b = m.groupValues[1]
            val title = rssTag(b, "title")
            if (title.isEmpty()) continue
            val date = rssTag(b, "pubDate").take(22)
            val desc = rssTag(b, "description").take(240)
            val link = rssTag(b, "link")
            val sb = StringBuilder("- ")
            if (date.isNotEmpty()) sb.append("[").append(date).append("] ")
            sb.append(title)
            if (desc.isNotEmpty() && !desc.startsWith(title.take(20))) sb.append(": ").append(desc)
            if (withLink && link.startsWith("http")) sb.append(" <").append(link).append(">")
            out.add(sb.toString())
            if (out.size >= max) break
        }
        return out
    }

    private fun ddgLines(enc: String): List<String> {
        val html = httpGet("https://html.duckduckgo.com/html/?q=$enc")
        val titles = Regex("class=\"result__a\"[^>]*>(.*?)</a>", RegexOption.DOT_MATCHES_ALL).findAll(html).map { clean(it.groupValues[1]) }.toList()
        val snips = Regex("class=\"result__snippet\"[^>]*>(.*?)</a>", RegexOption.DOT_MATCHES_ALL).findAll(html).map { clean(it.groupValues[1]) }.toList()
        val out = ArrayList<String>()
        for (i in 0 until minOf(6, titles.size)) out.add("- " + titles[i] + (if (i < snips.size) ": " + snips[i] else ""))
        return out
    }

    private fun wikiLines(enc: String): List<String> {
        val j = JSONObject(httpGet("https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=$enc&format=json&srlimit=4"))
        val arr = j.getJSONObject("query").getJSONArray("search")
        return (0 until arr.length()).map { val o = arr.getJSONObject(it); val t = o.optString("title"); "- " + t + ": " + clean(o.optString("snippet")) + " (https://ru.wikipedia.org/wiki/" + java.net.URLEncoder.encode(t.replace(' ', '_'), "UTF-8") + ")" }
    }

    private val newsStop = setOf("новости", "новость", "последние", "последняя", "свежие", "свежая", "главные", "сегодня", "сейчас", "что", "происходит", "случилось", "нового", "в", "мире", "мир", "мировые", "про", "за", "день", "сегодняшние", "news", "latest", "today", "world")

    /** Поиск без ключей: новости (Google News), сайты (Bing RSS), запасные — DuckDuckGo и Википедия. */
    private fun webSearch(q: String): String {
        val enc = java.net.URLEncoder.encode(q, "UTF-8")
        val low = q.lowercase()
        val out = ArrayList<String>()
        fun add(f: () -> List<String>) {
            if (out.size >= 7) return
            try { out.addAll(f()) } catch (_: Exception) {}
        }
        val newsy = Regex("новост|происход|случил|сегодня|последн|свеж|news|latest|событи").containsMatchIn(low)
        if (newsy) {
            val rest = words(low).filter { it !in newsStop }
            val world = Regex("в мире|миров|world").containsMatchIn(low)
            add {
                when {
                    rest.isEmpty() && world -> rssLines("https://news.google.com/rss/headlines/section/topic/WORLD?hl=ru&gl=RU&ceid=RU:ru", 8, false)
                    rest.isEmpty() -> rssLines("https://news.google.com/rss?hl=ru&gl=RU&ceid=RU:ru", 8, false)
                    else -> rssLines("https://news.google.com/rss/search?q=$enc&hl=ru&gl=RU&ceid=RU:ru", 8, false)
                }
            }
            add { rssLines("https://www.bing.com/news/search?q=$enc&format=RSS&setlang=ru", 5, true) }
        }
        add { rssLines("https://www.bing.com/search?q=$enc&format=rss&setlang=ru", 6, true) }
        add { ddgLines(enc) }
        add { wikiLines(enc) }
        val df = java.text.SimpleDateFormat("d MMMM yyyy, HH:mm", java.util.Locale("ru"))
        return if (out.isEmpty()) "(поиск ничего не вернул или нет связи)"
        else ("Результаты поиска на " + df.format(java.util.Date()) + ":\n" + out.joinToString("\n")).take(5000)
    }

    /** Статья Википедии целиком (русская, при неудаче английская) со ссылкой-источником. */
    private fun wikiPage(topic: String): String {
        val t = topic.trim()
        if (t.isEmpty()) return "Нужна тема, например «ВИКИ: Linkin Park»."
        for (lang in listOf("ru", "en")) {
            try {
                val enc = java.net.URLEncoder.encode(t, "UTF-8")
                val os = org.json.JSONArray(httpGet("https://$lang.wikipedia.org/w/api.php?action=opensearch&search=$enc&limit=1&format=json"))
                val title = os.getJSONArray(1).optString(0)
                if (title.isEmpty()) continue
                val e = java.net.URLEncoder.encode(title, "UTF-8")
                val j = JSONObject(httpGet("https://$lang.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&titles=$e&format=json"))
                val pages = j.getJSONObject("query").getJSONObject("pages")
                val pg = pages.getJSONObject(pages.keys().next())
                val text = pg.optString("extract").trim()
                if (text.isEmpty()) continue
                return "Википедия ($lang): $title\nИсточник: https://$lang.wikipedia.org/wiki/" + java.net.URLEncoder.encode(title.replace(' ', '_'), "UTF-8") + "\n" + text.take(9000)
            } catch (_: Exception) { }
        }
        return "В Википедии по теме «$t» ничего не нашлось."
    }

    /** Открыть страницу по ссылке и вернуть её текст. */
    private fun openPage(url: String): String {
        val u = url.trim().trim('<', '>', '"', ' ')
        if (!u.startsWith("http")) return "Нужна ссылка, которая начинается с http."
        return try {
            var html = httpGet(u, 700_000)
            html = html.replace(Regex("(?is)<(script|style|noscript|svg|head)[^>]*>.*?</\\1>"), " ")
            val text = cleanRss(html)
            if (text.isEmpty()) "Страница пустая или закрыта." else "Текст страницы (источник: $u):\n" + text.take(9000)
        } catch (e: Exception) {
            "Не получилось открыть страницу: ${e.message}"
        }
    }

    private fun brief(t: String): String = t.replace(Regex("\\s+"), " ").take(160)

    /** Текст из delta/message: content бывает строкой или списком частей. */
    private fun aiText(o: JSONObject?): String {
        val c = o?.opt("content") ?: return ""
        return when (c) {
            is String -> if (c == "null") "" else c
            is org.json.JSONArray -> (0 until c.length()).joinToString("") { i ->
                val e = c.opt(i)
                if (e is JSONObject) e.optString("text") else e?.toString().orEmpty()
            }
            else -> ""
        }
    }

    private fun askAi(key: String, models: List<String>, msgs: org.json.JSONArray, onChars: ((Int) -> Unit)? = null): String {
        var last: String? = null
        val host = try { URL(aiEndpoint()).host } catch (_: Exception) { "ИИ" }
        for (model in models) for (streaming in listOf(true, false)) {
            val conn = URL(aiEndpoint()).openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = 15000
                conn.readTimeout = if (streaming) 90000 else 200000
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.setRequestProperty("Authorization", "Bearer $key")
                val body = JSONObject().put("model", model).put("messages", msgs).put("max_tokens", 6000).put("stream", streaming)
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
                val code = conn.responseCode
                if (code in 200..299) {
                    val sb = StringBuilder()
                    val raw = StringBuilder()
                    var think = 0
                    var fin = ""
                    conn.inputStream.bufferedReader().use { r ->
                        while (true) {
                            val line = r.readLine() ?: break
                            val t = line.trim()
                            if (t.startsWith("data:")) {
                                val d = t.removePrefix("data:").trim()
                                if (d == "[DONE]") break
                                try {
                                    val ch = JSONObject(d).optJSONArray("choices")?.optJSONObject(0)
                                    val dl = ch?.optJSONObject("delta")
                                    think += (dl?.optString("reasoning_content").orEmpty() + dl?.optString("reasoning").orEmpty()).replace("null", "").length
                                    val fr = ch?.optString("finish_reason").orEmpty()
                                    if (fr.isNotEmpty() && fr != "null") fin = fr
                                    var piece = aiText(dl)
                                    if (piece.isEmpty()) piece = aiText(ch?.optJSONObject("message"))
                                    if (piece.isEmpty()) piece = ch?.optString("text").orEmpty().let { if (it == "null") "" else it }
                                    if (piece.isNotEmpty()) {
                                        sb.append(piece)
                                        onChars?.invoke(sb.length)
                                    }
                                } catch (_: Exception) {}
                            } else if (t.isNotEmpty() && !t.startsWith(":") && !t.startsWith("event:")) {
                                raw.append(t)
                            }
                        }
                    }
                    var out = sb.toString().trim()
                    if (out.isEmpty() && raw.isNotEmpty()) {
                        out = try {
                            val ch0 = JSONObject(raw.toString()).getJSONArray("choices").getJSONObject(0)
                            fin = ch0.optString("finish_reason")
                            val m = ch0.optJSONObject("message")
                            think += (m?.optString("reasoning_content").orEmpty()).replace("null", "").length
                            aiText(m).trim()
                        } catch (_: Exception) { "" }
                    }
                    if (out.isNotEmpty()) return out
                    last = "ИИ вернул пустой ответ (модель «$model», ${if (streaming) "потоком" else "обычным способом"}, рассуждал $think знаков, остановка: ${fin.ifEmpty { "нет данных" }}" +
                        (if (raw.isNotEmpty()) ", начало ответа: ${raw.toString().take(160)}" else "") + ")." +
                        (if (think > 0 && fin == "length") "\nМодель потратила все токены на размышления. Выбери в приложении модель без «размышлений» (например, deepseek-flash)." else "")
                    continue
                }
                val text = (conn.errorStream ?: conn.inputStream).bufferedReader().use { it.readText() }
                when {
                    code == 401 || code == 403 -> throw AiException("Сервис $host не принял ключ (ошибка $code). Ответ: ${brief(text)}\nПроверь, что ключ и адрес сервиса от одного и того же места.")
                    code == 402 -> throw AiException("Сервис $host пишет, что на счёте нет денег (402). Ответ: ${brief(text)}")
                    code == 429 -> throw AiException("Сервис $host просит подождать (429). Попробуй через минуту.")
                    code == 400 || code == 404 -> last = "Сервис $host не принял запрос (ошибка $code, модель «$model»). Ответ: ${brief(text)}"
                    else -> last = "Сервис $host ответил ошибкой $code. Ответ: ${brief(text)}"
                }
            } finally {
                conn.disconnect()
            }
        }
        throw AiException(last ?: "ИИ не ответил.")
    }

    private fun command(tk: String, owner: Long, text: String) {
        if (!text.startsWith("/")) {
            chat(tk, owner, text)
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
                    "/last: последние принятые\n/find название: найти песню\n/ping: проверка связи\n/memory: что я о тебе помню\n/forget: забыть всё, что помню\n/guests: кому разрешено писать мне\n/invite: ссылка для друга\n/task описание: поручить задачу агенту-программисту\n/accept: принять правки агента\n/game описание: сделать игру (агент проверит её и соберёт APK)\n/test: проверить мастерскую и отправку файлов\n/research тема: изучить в интернете и дать ссылки на источники\n/anime: избранное и история аниме\n/anime add название: добавить в «Хочу посмотреть»\n/anime want: что в списке «Хочу посмотреть»",
            )
            "/task" -> send(tk, owner, startTask(tk, owner, arg).let { if (it.startsWith("Агент взялся")) "Агент взялся за дело, отчёт придёт сам." else it })
            "/accept" -> send(tk, owner, acceptTask(arg))
            "/game" -> send(tk, owner, startGame(tk, owner, arg).let { if (it.startsWith("Игра «") || it.startsWith("Сложная игра")) "Взялась за игру: напишу, проверю и соберу APK. Простая займёт 5–25 минут, сложная до часа. Пришлю сама." else it })
            "/test" -> { send(tk, owner, "Проверяю мастерскую и отправку файлов, пришлю по шагам."); selfTest(tk, owner) }
            "/anime" -> send(tk, owner, animeCmd(arg))
            "/research", "/изучи" -> if (arg.isBlank()) send(tk, owner, "Напиши так: /research вопрос или тема") else chat(tk, owner, "Изучи подробно (несколько источников, Википедия, если уместно) и ответь со списком ссылок на источники: $arg")
            "/ping" -> send(tk, owner, "На связи ✓")
            "/invite" -> {
                val code = makeInvite()
                val un = BotState.username
                send(tk, owner, if (un.isNotEmpty())
                    "Перешли другу эту ссылку: https://t.me/$un?start=$code\nОна одноразовая и работает сутки. Для каждого друга делай новую: /invite"
                else "Пусть друг найдёт бота и отправит ему: /start $code\nКод одноразовый и работает сутки.")
            }
            "/allow" -> {
                val id = arg.toLongOrNull()
                if (id == null) send(tk, owner, "Напиши так: /allow номер") else {
                    val g = idSet("tg_guests"); g.add(id); idSave("tg_guests", g)
                    val pnd = idSet("tg_pending"); pnd.remove(id); idSave("tg_pending", pnd)
                    val dn = idSet("tg_denied"); dn.remove(id); idSave("tg_denied", dn)
                    send(tk, owner, "Разрешила: $id. Гости могут болтать, искать в интернете и присылать фото. Песни, твою библиотеку и мастерскую они не видят.")
                    send(tk, id, "Хозяин разрешил! Можешь писать мне что угодно.")
                }
            }
            "/deny" -> {
                val id = arg.toLongOrNull()
                if (id == null) send(tk, owner, "Напиши так: /deny номер") else {
                    val dn = idSet("tg_denied"); dn.add(id); idSave("tg_denied", dn)
                    val pnd = idSet("tg_pending"); pnd.remove(id); idSave("tg_pending", pnd)
                    val g = idSet("tg_guests"); g.remove(id); idSave("tg_guests", g)
                    send(tk, owner, "Отказала: $id. Больше он мне не напишет.")
                }
            }
            "/remove" -> {
                val id = arg.toLongOrNull()
                if (id == null) send(tk, owner, "Напиши так: /remove номер") else {
                    val g = idSet("tg_guests"); g.remove(id); idSave("tg_guests", g)
                    guestHist.remove(id)
                    send(tk, owner, "Убрала из гостей: $id.")
                }
            }
            "/guests" -> {
                val g = idSet("tg_guests")
                send(tk, owner, if (g.isEmpty()) "Гостей пока нет. Пусть человек напишет боту, я спрошу у тебя разрешение." else "Гости: " + g.joinToString(", ") + "\nУбрать: /remove номер\nЛимит сообщений в день на гостя: " + prefs.getInt("guest_limit", 40) + " (изменить: /limit число)")
            }
            "/limit" -> {
                val n = arg.toIntOrNull()
                if (n == null || n < 1 || n > 1000) send(tk, owner, "Напиши так: /limit 40 (сколько сообщений в день можно каждому гостю)") else {
                    prefs.edit().putInt("guest_limit", n).apply()
                    send(tk, owner, "Теперь каждому гостю можно писать до $n сообщений в день.")
                }
            }
            "/memory" -> {
                val m = memList()
                val sm = prefs.getString("ai_sum", "").orEmpty()
                send(tk, owner, if (m.isEmpty() && sm.isEmpty()) "Пока я ничего о тебе не запомнила. Скажи «запомни, что …»." else
                    "Я помню:\n" + m.joinToString("\n") { "• $it" } + (if (sm.isNotEmpty()) "\n\nКратко о наших разговорах: $sm" else ""))
            }
            "/forget" -> {
                memSave(emptyList()); history.clear(); saveHist(); prefs.edit().remove("ai_sum").apply()
                send(tk, owner, "Всё забыла: и память, и разговор.")
            }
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
                        "Разговор с ИИ: " + (if (prefs.getString("ai_key", "").isNullOrEmpty()) "не подключён" else "подключён") + "\n" +
                        "Мастерская GitHub: " + (if (prefs.getString("gh_token", "").isNullOrEmpty()) "не подключена" else "подключена") + "\n" +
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
