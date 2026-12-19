package com.ottomusic.server

import android.content.ContentValues
import android.content.Context
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Скачивание песен из SoundCloud по ссылке — только для личного прослушивания.
 * Берём тот же поток, что играет сайт. Закрытые и «только отрывок» песни пропускаем.
 */
object SoundCloud {
    private const val FOLDER = "Music/SoundCloud Otto"
    private const val UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    private var cid: String? = null

    fun findLink(text: String): String? =
        Regex("""https?://(?:www\.|m\.|on\.)?soundcloud\.com/\S+""").find(text)?.value?.trimEnd('.', ',', ')', '>')

    private fun open(url: String): HttpURLConnection {
        val c = URL(url).openConnection() as HttpURLConnection
        c.connectTimeout = 20000
        c.readTimeout = 60000
        c.instanceFollowRedirects = true
        c.setRequestProperty("User-Agent", UA)
        c.setRequestProperty("Accept-Language", "en-US,en;q=0.8")
        return c
    }

    private fun getBytes(url: String): ByteArray {
        val c = open(url)
        try {
            val code = c.responseCode
            if (code !in 200..299) throw IOException("HTTP $code")
            return c.inputStream.use { it.readBytes() }
        } finally {
            c.disconnect()
        }
    }

    private fun getText(url: String) = String(getBytes(url), Charsets.UTF_8)

    private val idRe = Regex("""client_id["']?\s*[:=]\s*["']([0-9a-zA-Z]{32})["']""")

    private fun clientId(force: Boolean = false): String {
        if (!force) cid?.let { return it }
        val page = getText("https://soundcloud.com/")
        idRe.find(page)?.let { cid = it.groupValues[1]; return it.groupValues[1] }
        val scripts = Regex("""<script[^>]+src="([^"]+)"""").findAll(page).map { it.groupValues[1] }.toList()
        var failed = 0
        for (src in scripts.reversed()) {
            val full = if (src.startsWith("//")) "https:$src" else if (src.startsWith("/")) "https://soundcloud.com$src" else src
            val js = try { getText(full) } catch (_: Exception) { failed++; continue }
            val m = idRe.find(js)
            if (m != null) { cid = m.groupValues[1]; return m.groupValues[1] }
        }
        throw IOException("не нашёл ключ SoundCloud (страница ${page.length} зн., файлов ${scripts.size}, не открылось $failed)")
    }

    private fun api(path: String): JSONObject {
        for (attempt in 0..1) {
            val id = clientId(attempt == 1)
            val sep = if (path.contains("?")) "&" else "?"
            try {
                return JSONObject(getText("$path${sep}client_id=$id"))
            } catch (e: IOException) {
                if (attempt == 1 || e.message?.contains("40") != true) throw e
            }
        }
        throw IOException("SoundCloud не отвечает")
    }

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    /** Возвращает названия сохранённых песен. say — короткие сообщения о ходе работы. */
    fun download(ctx: Context, link: String, say: (String) -> Unit): Result {
        val problems = ArrayList<String>()
        var url = link
        if (url.contains("//on.soundcloud.com")) {
            val c = open(url)
            try { c.responseCode; url = c.url.toString() } finally { c.disconnect() }
        }
        say("Ищу на SoundCloud…")
        val root = api("https://api-v2.soundcloud.com/resolve?url=${enc(url)}")
        val tracks = ArrayList<JSONObject>()
        when (root.optString("kind")) {
            "track" -> tracks.add(root)
            "playlist" -> {
                val arr = root.optJSONArray("tracks") ?: JSONArray()
                val missing = ArrayList<Long>()
                for (i in 0 until minOf(arr.length(), 300)) {
                    val t = arr.getJSONObject(i)
                    if (t.has("media")) tracks.add(t) else missing.add(t.optLong("id"))
                }
                var i = 0
                while (i < missing.size) {
                    val part = missing.subList(i, minOf(i + 30, missing.size)).joinToString(",")
                    var ok = false
                    for (attempt in 0..1) {
                        try {
                            val res = JSONArray(getText("https://api-v2.soundcloud.com/tracks?ids=$part&client_id=${clientId(attempt == 1)}"))
                            for (k in 0 until res.length()) tracks.add(res.getJSONObject(k))
                            ok = true
                            break
                        } catch (_: Exception) { }
                    }
                    if (!ok) problems.add("не удалось получить данные о ${minOf(30, missing.size - i)} песнях")
                    i += 30
                }
            }
            else -> throw IOException("это не песня и не плейлист")
        }
        val saved = ArrayList<String>()
        for ((n, t) in tracks.withIndex()) {
            val title = t.optString("title", "Без названия")
            say("Скачиваю ${n + 1} из ${tracks.size}: $title")
            try {
                val why = saveTrack(ctx, t)
                if (why == null) saved.add(title) else problems.add("$title — $why")
            } catch (e: Exception) {
                problems.add("$title — ${e.message ?: "ошибка"}")
            }
        }
        if (saved.isEmpty() && problems.isNotEmpty()) throw IOException("не получилось скачать (песен в ссылке: ${tracks.size}): ${problems.take(3).joinToString("; ")}\n${diag(ctx)}")
        return Result(saved, problems).also { it.diag = diag(ctx) }
    }

    /** Проверка: сколько файлов в папке и сколько из них видно списку. */
    private fun diag(ctx: Context): String = try {
        var all = 0; var pending = 0; var shortOrNoDur = 0; var empty = 0; var notMusic = 0
        ctx.contentResolver.query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            arrayOf(MediaStore.Audio.Media.IS_PENDING, MediaStore.Audio.Media.DURATION, MediaStore.Audio.Media.SIZE, MediaStore.Audio.Media.IS_MUSIC),
            "${MediaStore.Audio.Media.RELATIVE_PATH} LIKE ?", arrayOf("$FOLDER%"), null,
        )?.use { c ->
            while (c.moveToNext()) {
                all++
                if (c.getInt(0) != 0) pending++
                if (c.getLong(1) < 30000) shortOrNoDur++
                if (c.getLong(2) < 10000) empty++
                if (c.getInt(3) == 0) notMusic++
            }
        }
        "В папке SoundCloud Otto файлов: $all (пустых: $empty, без длительности: $shortOrNoDur, не музыка: $notMusic, недокачанных: $pending)"
    } catch (e: Exception) { "проверка папки: ${e.message}" }

    class Result(val saved: List<String>, val problems: List<String>) {
        var diag = ""
        fun summary(): String = base() + (if (diag.isNotEmpty()) "\n$diag" else "")
        private fun base(): String {
            val head = if (saved.size == 1) "Готово: ${saved[0]}" else "Готово, песен: ${saved.size}"
            if (problems.isEmpty()) return head
            val closed = problems.count { it.contains("закрыта") || it.contains("отрывок") }
            val other = problems.size - closed
            val parts = ArrayList<String>()
            if (closed > 0) parts.add("закрытых или отрывков: $closed")
            if (other > 0) parts.add("не получилось: $other")
            return "$head. Пропущено — ${parts.joinToString(", ")}"
        }
    }

    private fun saveTrack(ctx: Context, t: JSONObject): String? {
        val policy = t.optString("policy")
        if (policy == "BLOCK") return "закрыта"
        if (policy == "SNIP") return "только отрывок"
        val title = t.optString("title", "Без названия")
        val artist = t.optJSONObject("publisher_metadata")?.optString("artist").orEmpty()
            .ifEmpty { t.optJSONObject("user")?.optString("username").orEmpty() }
        val auth = t.optString("track_authorization")
        val trans = t.optJSONObject("media")?.optJSONArray("transcodings") ?: return "нет файла"
        // Порядок: mp3 (прямой, потом hls), затем aac и opus (hls). Зашифрованные (DRM) пропускаем.
        fun kind(x: JSONObject): Int {
            val f = x.optJSONObject("format") ?: return -1
            val mime = f.optString("mime_type"); val proto = f.optString("protocol")
            val url = x.optString("url")
            if (proto.startsWith("ctr-") || proto.startsWith("cbc-") || proto.contains("encrypted") || url.contains("/encrypted")) return -1
            if (x.optString("preset").startsWith("abr")) return -1
            return when {
                mime.startsWith("audio/mpeg") && proto == "progressive" -> 0
                mime.startsWith("audio/mpeg") -> 1
                mime.startsWith("audio/mp4") -> 2
                mime.startsWith("audio/ogg") -> 3
                else -> -1
            }
        }
        val cands = ArrayList<JSONObject>()
        for (k in 0..3) for (i in 0 until trans.length()) { val x = trans.getJSONObject(i); if (kind(x) == k) cands.add(x) }
        if (cands.isEmpty()) return "нет подходящего формата"

        val clean = (if (artist.isNotEmpty()) "$artist - $title" else title)
            .replace(Regex("""[\\/:*?"<>|\u0000-\u001f]"""), "_").take(120)
        val exts = listOf("mp3", "m4a", "ogg")
        val durMs = t.optLong("full_duration", t.optLong("duration", 0L))
        val oldId = exts.firstNotNullOfOrNull { existingId(ctx, "$clean.$it") }
        if (oldId != null) {
            // Уже скачано раньше: чинимся — без длительности песня не попадает в библиотеку.
            try {
                ctx.contentResolver.update(
                    android.content.ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, oldId),
                    ContentValues().apply {
                        put(MediaStore.Audio.Media.IS_MUSIC, 1)
                        put(MediaStore.Audio.Media.TITLE, title)
                        if (artist.isNotEmpty()) put(MediaStore.Audio.Media.ARTIST, artist)
                        if (durMs > 0) put(MediaStore.Audio.Media.DURATION, durMs)
                    }, null, null)
            } catch (_: Exception) { }
            return null
        }

        var lastErr = "нет потока"
        for (tr in cands) {
            val progressive = tr.optJSONObject("format")?.optString("protocol") == "progressive"
            val k = kind(tr)
            val ext = if (k <= 1) "mp3" else if (k == 2) "m4a" else "ogg"
            val mimeOut = if (k <= 1) "audio/mpeg" else if (k == 2) "audio/mp4" else "audio/ogg"
            val display = "$clean.$ext"
            var u = ""
            try {
                val base = tr.getString("url")
                val variants = listOf(
                    { "$base?client_id=${clientId(false)}&track_authorization=${enc(auth)}" },
                    { "$base?client_id=${clientId(true)}&track_authorization=${enc(auth)}" },
                    { "$base?client_id=${clientId(false)}" },
                    { freshUrl(t, tr) },
                )
                var err: Exception? = null
                for (v in variants) {
                    try {
                        u = JSONObject(getText(v())).getString("url")
                        err = null
                        break
                    } catch (e: Exception) { err = e }
                }
                if (err != null) throw err
            } catch (e: Exception) {
                lastErr = "ссылка на файл (${tr.optJSONObject("format")?.optString("mime_type")?.substringBefore(";")} ${tr.optJSONObject("format")?.optString("protocol")}): ${e.message}"
                continue
            }
            val resolver = ctx.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Audio.Media.DISPLAY_NAME, display)
                put(MediaStore.Audio.Media.MIME_TYPE, mimeOut)
                put(MediaStore.Audio.Media.RELATIVE_PATH, FOLDER)
                put(MediaStore.Audio.Media.TITLE, title)
                if (artist.isNotEmpty()) put(MediaStore.Audio.Media.ARTIST, artist)
                put(MediaStore.Audio.Media.IS_MUSIC, 1)
                if (durMs > 0) put(MediaStore.Audio.Media.DURATION, durMs)
                put(MediaStore.Audio.Media.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values)
                ?: throw IOException("нет места для файла")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    if (progressive) {
                        val c = open(u)
                        try {
                            if (c.responseCode !in 200..299) throw IOException("HTTP ${c.responseCode}")
                            c.inputStream.use { it.copyTo(out) }
                        } finally { c.disconnect() }
                    } else {
                        val base = u.substringBeforeLast('/') + "/"
                        fun abs(l: String) = if (l.startsWith("http")) l else base + l
                        for (line in getText(u).lines()) {
                            val l = line.trim()
                            if (l.startsWith("#EXT-X-MAP")) {
                                Regex("""URI="([^"]+)"""").find(l)?.let { out.write(getBytes(abs(it.groupValues[1]))) }
                                continue
                            }
                            if (l.isEmpty() || l.startsWith("#")) continue
                            out.write(getBytes(abs(l)))
                        }
                    }
                } ?: throw IOException("не открыть файл")
                resolver.update(uri, ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }, null, null)
                return null
            } catch (e: Exception) {
                try { resolver.delete(uri, null, null) } catch (_: Exception) { }
                lastErr = "загрузка ($ext${if (progressive) "" else " hls"}): ${e.message}"
            }
        }
        throw IOException(lastErr)
    }

    /** Свежие данные о треке: ссылка на поток могла устареть. */
    private fun freshUrl(t: JSONObject, tr: JSONObject): String {
        val cid = clientId(true)
        val fresh = JSONObject(getText("https://api-v2.soundcloud.com/tracks/${t.getLong("id")}?client_id=$cid"))
        val arr = fresh.getJSONObject("media").getJSONArray("transcodings")
        val proto = tr.getJSONObject("format").optString("protocol")
        val mime0 = tr.getJSONObject("format").optString("mime_type").substringBefore(';')
        for (i in 0 until arr.length()) {
            val x = arr.getJSONObject(i)
            if (x.getJSONObject("format").optString("protocol") == proto && x.getJSONObject("format").optString("mime_type").startsWith(mime0))
                return "${x.getString("url")}?client_id=$cid&track_authorization=${enc(fresh.optString("track_authorization"))}"
        }
        throw IOException("нет потока в свежих данных")
    }

    private fun existingId(ctx: Context, display: String): Long? {
        ctx.contentResolver.query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            arrayOf(MediaStore.Audio.Media._ID),
            "${MediaStore.Audio.Media.DISPLAY_NAME} = ? AND ${MediaStore.Audio.Media.RELATIVE_PATH} LIKE ?",
            arrayOf(display, "$FOLDER%"), null,
        )?.use { return if (it.moveToFirst()) it.getLong(0) else null }
        return null
    }
}
