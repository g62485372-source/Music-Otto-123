package com.ottomusic.server

import android.content.Context
import android.graphics.Bitmap
import android.util.Size
import fi.iki.elonen.NanoHTTPD
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.FileInputStream

/**
 * HTTP-сервер:
 *   GET /api/info                      — без ключа, для проверки что это наш телефон
 *   GET /api/tracks?key=KEY            — список треков (JSON)
 *   GET /api/tracks/{id}/stream?key=   — аудио с поддержкой Range (перемотка)
 *   GET /api/tracks/{id}/art?key=      — обложка (JPEG)
 */
class MusicServer(
    private val context: Context,
    port: Int,
    private val repo: TrackRepository,
    private val keyProvider: () -> String,
) : NanoHTTPD(port) {

    override fun serve(session: IHTTPSession): Response {
        return try {
            cors(route(session))
        } catch (e: Exception) {
            cors(text(Response.Status.INTERNAL_ERROR, "error: ${e.message}"))
        }
    }

    private fun route(session: IHTTPSession): Response {
        if (session.method == Method.OPTIONS) {
            return newFixedLengthResponse(Response.Status.NO_CONTENT, MIME_PLAINTEXT, "")
        }
        val path = session.uri

        if (path == "/app") return redirect("/app/")
        if (path.startsWith("/app/")) return appRoute(session, path.removePrefix("/app/"))

        if (path == "/api/info") {
            val o = JSONObject()
                .put("app", "music-otto")
                .put("name", android.os.Build.MODEL)
                .put("version", 1)
                .put("count", repo.tracks().size)
            return json(o.toString())
        }

        val key = session.parameters["key"]?.firstOrNull()
        if (key == null || key != keyProvider()) {
            return text(Response.Status.UNAUTHORIZED, "bad key")
        }

        if (path == "/api/tracks") {
            if (session.parameters["refresh"]?.firstOrNull() == "1") repo.refresh()
            val arr = JSONArray()
            for (t in repo.tracks()) {
                arr.put(
                    JSONObject()
                        .put("id", t.id)
                        .put("title", t.title)
                        .put("artist", t.artist)
                        .put("album", t.album)
                        .put("duration", t.durationMs)
                        .put("size", t.size),
                )
            }
            return json(arr.toString())
        }

        val m = Regex("^/api/tracks/(\\d+)/(stream|art)$").matchEntire(path)
            ?: return text(Response.Status.NOT_FOUND, "not found")
        val track = repo.find(m.groupValues[1].toLong())
            ?: return text(Response.Status.NOT_FOUND, "no such track")

        if (m.groupValues[2] == "stream") return stream(session, track)
        val size = session.parameters["size"]?.firstOrNull()?.toIntOrNull()?.coerceIn(48, 512) ?: 512
        return art(track, size)
    }

    private fun stream(session: IHTTPSession, t: Track): Response {
        val afd = context.contentResolver.openAssetFileDescriptor(t.uri, "r")
            ?: return text(Response.Status.NOT_FOUND, "cannot open")
        val total = if (afd.length >= 0) afd.length else t.size

        var start = 0L
        var end = total - 1
        var partial = false
        val range = session.headers["range"]
        if (range != null && range.startsWith("bytes=")) {
            val spec = range.removePrefix("bytes=").substringBefore(",").trim()
            val s = spec.substringBefore("-")
            val e = spec.substringAfter("-", "")
            if (s.isEmpty()) {
                val n = e.toLongOrNull() ?: 0L
                start = (total - n).coerceAtLeast(0L)
            } else {
                start = s.toLongOrNull() ?: 0L
                if (e.isNotEmpty()) end = minOf(e.toLongOrNull() ?: end, end)
            }
            partial = true
        }

        if (start >= total || start > end) {
            afd.close()
            val r = text(Response.Status.RANGE_NOT_SATISFIABLE, "")
            r.addHeader("Content-Range", "bytes */$total")
            return r
        }

        val input: FileInputStream = afd.createInputStream()
        if (start > 0) input.channel.position(afd.startOffset + start)
        val length = end - start + 1

        val resp = newFixedLengthResponse(
            if (partial) Response.Status.PARTIAL_CONTENT else Response.Status.OK,
            t.mime,
            input,
            length,
        )
        resp.addHeader("Accept-Ranges", "bytes")
        if (partial) resp.addHeader("Content-Range", "bytes $start-$end/$total")
        return resp
    }

    private fun art(t: Track, size: Int): Response {
        return try {
            val bmp = context.contentResolver.loadThumbnail(t.uri, Size(size, size), null)
            val out = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 85, out)
            val bytes = out.toByteArray()
            val r = newFixedLengthResponse(
                Response.Status.OK, "image/jpeg", ByteArrayInputStream(bytes), bytes.size.toLong(),
            )
            r.addHeader("Cache-Control", "max-age=86400")
            r
        } catch (e: Exception) {
            text(Response.Status.NOT_FOUND, "no art")
        }
    }

    // ───────── Плеер внутри приложения: тот же интерфейс, что на ПК, отдаётся из assets ─────────

    private fun redirect(to: String): Response {
        val r = newFixedLengthResponse(Response.Status.REDIRECT, MIME_PLAINTEXT, "")
        r.addHeader("Location", to)
        return r
    }

    private fun isLoopback(session: IHTTPSession): Boolean {
        val ip = session.remoteIpAddress ?: return false
        return ip == "127.0.0.1" || ip == "::1" || ip == "0:0:0:0:0:0:0:1" || ip.startsWith("::ffff:127.")
    }

    private fun mimeOf(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "html" -> "text/html; charset=utf-8"
        "js" -> "application/javascript; charset=utf-8"
        "css" -> "text/css; charset=utf-8"
        "json" -> "application/json; charset=utf-8"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        "svg" -> "image/svg+xml"
        "woff2" -> "font/woff2"
        "woff" -> "font/woff"
        "ttf" -> "font/ttf"
        "webm" -> "video/webm"
        "gif" -> "image/gif"
        "mp4" -> "video/mp4"
        else -> "application/octet-stream"
    }

    private fun readAsset(name: String): ByteArray? {
        for (dir in listOf("player-extra", "player")) {
            try {
                return context.assets.open("$dir/$name").use { it.readBytes() }
            } catch (_: Exception) { /* пробуем следующую папку */ }
        }
        return null
    }

    private fun appRoute(session: IHTTPSession, rel: String): Response {
        if (rel.startsWith("api/")) {
            // Эти запросы умеет делать только само приложение на телефоне, не сеть.
            if (!isLoopback(session)) return text(Response.Status.FORBIDDEN, "local only")
            return appApi(session, rel.removePrefix("api/"))
        }
        if (rel.startsWith("media/")) return mediaFile(session, rel.removePrefix("media/"))
        val name = rel.ifEmpty { "index.html" }
        if (name.contains("..") || name.startsWith("/")) return text(Response.Status.NOT_FOUND, "not found")
        var bytes = readAsset(name) ?: return text(Response.Status.NOT_FOUND, "not found")
        if (name == "index.html") {
            var html = String(bytes, Charsets.UTF_8)
            // Оформление вставляем прямо в страницу: так оно применится, даже если отдельные файлы не загрузятся.
            val css1 = readAsset("style.css")?.toString(Charsets.UTF_8).orEmpty()
            val css2 = readAsset("mobile.css")?.toString(Charsets.UTF_8).orEmpty()
            html = html.replace(
                "<link rel=\"stylesheet\" href=\"style.css\">",
                "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover,user-scalable=no\">" +
                    "<style>$css1</style><style>$css2</style>",
            )
            html = html.replace(" poster=\"themes/drawing-poster.jpg\"", "")
            html = html.replace("<script src=\"app.js\"></script>", "<script src=\"android-shim.js\"></script>\n<script src=\"app.js\"></script>")
            bytes = html.toByteArray(Charsets.UTF_8)
        }
        val mime = mimeOf(name)
        val cache = if (name.endsWith(".woff2") || name.endsWith(".webm") || name.endsWith(".jpg")) "max-age=604800" else "no-cache"

        val range = session.headers["range"]
        val resp = if (range != null && range.startsWith("bytes=")) {
            val total = bytes.size.toLong()
            val spec = range.removePrefix("bytes=").substringBefore(",").trim()
            val sPart = spec.substringBefore("-")
            val ePart = spec.substringAfter("-", "")
            var start = if (sPart.isEmpty()) (total - (ePart.toLongOrNull() ?: 0L)).coerceAtLeast(0L) else (sPart.toLongOrNull() ?: 0L)
            var end = if (sPart.isEmpty() || ePart.isEmpty()) total - 1 else minOf(ePart.toLongOrNull() ?: (total - 1), total - 1)
            if (start >= total || start > end) {
                val r = text(Response.Status.RANGE_NOT_SATISFIABLE, "")
                r.addHeader("Content-Range", "bytes */$total")
                return r
            }
            val len = (end - start + 1).toInt()
            val r = newFixedLengthResponse(
                Response.Status.PARTIAL_CONTENT, mime,
                ByteArrayInputStream(bytes, start.toInt(), len), len.toLong(),
            )
            r.addHeader("Content-Range", "bytes $start-$end/$total")
            r
        } else {
            newFixedLengthResponse(Response.Status.OK, mime, ByteArrayInputStream(bytes), bytes.size.toLong())
        }
        resp.addHeader("Accept-Ranges", "bytes")
        resp.addHeader("Cache-Control", cache)
        return resp
    }

    // Свои фоны и картинки пользователя (лежат в filesDir/media), с поддержкой Range для видео.
    private fun mediaFile(session: IHTTPSession, name: String): Response {
        if (!Regex("[A-Za-z0-9._-]+").matches(name) || name.contains("..")) return text(Response.Status.NOT_FOUND, "not found")
        val f = java.io.File(java.io.File(context.filesDir, "media"), name)
        if (!f.isFile) return text(Response.Status.NOT_FOUND, "not found")
        val total = f.length()
        val mime = mimeOf(name)
        val range = session.headers["range"]
        val resp: Response
        if (range != null && range.startsWith("bytes=")) {
            val spec = range.removePrefix("bytes=").substringBefore(",").trim()
            val sPart = spec.substringBefore("-")
            val ePart = spec.substringAfter("-", "")
            val start = if (sPart.isEmpty()) (total - (ePart.toLongOrNull() ?: 0L)).coerceAtLeast(0L) else (sPart.toLongOrNull() ?: 0L)
            val end = if (sPart.isEmpty() || ePart.isEmpty()) total - 1 else minOf(ePart.toLongOrNull() ?: (total - 1), total - 1)
            if (start >= total || start > end) {
                val r = text(Response.Status.RANGE_NOT_SATISFIABLE, "")
                r.addHeader("Content-Range", "bytes */$total")
                return r
            }
            val ins = FileInputStream(f)
            ins.skip(start)
            resp = newFixedLengthResponse(Response.Status.PARTIAL_CONTENT, mime, ins, end - start + 1)
            resp.addHeader("Content-Range", "bytes $start-$end/$total")
        } else {
            resp = newFixedLengthResponse(Response.Status.OK, mime, FileInputStream(f), total)
        }
        resp.addHeader("Accept-Ranges", "bytes")
        resp.addHeader("Cache-Control", "no-cache")
        return resp
    }

    private fun appApi(session: IHTTPSession, name: String): Response {
        when (name) {
            "rm" -> {
                val n = session.parameters["name"]?.firstOrNull().orEmpty()
                if (Regex("[A-Za-z0-9._-]+").matches(n) && !n.contains("..")) {
                    java.io.File(java.io.File(context.filesDir, "media"), n).delete()
                }
                return json("{\"ok\":true}")
            }
            "self" -> return json(
                JSONObject().put("host", "127.0.0.1:${ServerState.PORT}").put("key", keyProvider())
                    .put("name", android.os.Build.MODEL).toString(),
            )
            "lib" -> {
                val f = java.io.File(context.filesDir, "library.json")
                if (session.method == Method.POST) {
                    val files = HashMap<String, String>()
                    session.parseBody(files)
                    val body = files["postData"] ?: return text(Response.Status.BAD_REQUEST, "no body")
                    JSONObject(body) // проверяем, что это JSON
                    val tmp = java.io.File(context.filesDir, "library.json.tmp")
                    tmp.writeText(body, Charsets.UTF_8)
                    if (!tmp.renameTo(f)) { f.writeText(body, Charsets.UTF_8); tmp.delete() }
                    return json("{\"ok\":true}")
                }
                return json(if (f.exists()) f.readText(Charsets.UTF_8) else "null")
            }
            "anime" -> {
                val f = java.io.File(context.filesDir, "anime.json")
                if (session.method == Method.POST) {
                    val files = HashMap<String, String>()
                    session.parseBody(files)
                    val body = files["postData"] ?: return text(Response.Status.BAD_REQUEST, "no body")
                    JSONObject(body)
                    f.writeText(body, Charsets.UTF_8)
                    return json("{\"ok\":true}")
                }
                return json(if (f.exists()) f.readText(Charsets.UTF_8) else "null")
            }
            "lyrics" -> {
                val q = session.parameters
                return json(
                    fetchLyrics(
                        q["title"]?.firstOrNull().orEmpty(), q["artist"]?.firstOrNull().orEmpty(),
                        q["duration"]?.firstOrNull()?.toDoubleOrNull() ?: 0.0,
                    ),
                )
            }
        }
        return text(Response.Status.NOT_FOUND, "not found")
    }

    /** Тексты песен с lrclib.net (как на ПК), результат хранится в папке приложения. */
    private fun fetchLyrics(title: String, artist: String, duration: Double): String {
        return try {
            val dir = java.io.File(context.filesDir, "lyrics").apply { mkdirs() }
            val id = java.security.MessageDigest.getInstance("SHA-1")
                .digest("$title|$artist|${duration.toLong()}".toByteArray()).joinToString("") { "%02x".format(it) }
            val cf = java.io.File(dir, "$id.json")
            if (cf.exists()) return cf.readText(Charsets.UTF_8)

            fun get(u: String): Pair<Int, String> {
                val c = java.net.URL(u).openConnection() as java.net.HttpURLConnection
                c.connectTimeout = 9000
                c.readTimeout = 9000
                c.setRequestProperty("User-Agent", "MusicOtto/1.0")
                return try {
                    val code = c.responseCode
                    code to (if (code in 200..299) c.inputStream.bufferedReader().readText() else "")
                } finally { c.disconnect() }
            }
            fun enc(x: String) = java.net.URLEncoder.encode(x, "UTF-8")

            var u = "https://lrclib.net/api/get?track_name=${enc(title)}&artist_name=${enc(artist)}"
            if (duration > 0) u += "&duration=${Math.round(duration)}"
            var (code, body) = get(u)
            val out: JSONObject
            if (code == 404) {
                val (c2, b2) = get("https://lrclib.net/api/search?q=${enc("$artist $title".trim())}")
                if (c2 !in 200..299) return "{\"none\":true}"
                val arr = JSONArray(b2)
                var hit: JSONObject? = null
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    if (o.optString("syncedLyrics").let { it.isNotEmpty() && it != "null" }) { hit = o; break }
                }
                if (hit == null && arr.length() > 0) hit = arr.getJSONObject(0)
                if (hit == null) return "{\"none\":true}"
                out = JSONObject().put("synced", hit.optString("syncedLyrics").replace("null", "")).put("plain", hit.optString("plainLyrics").replace("null", ""))
            } else {
                if (code !in 200..299) return "{\"none\":true}"
                val j = JSONObject(body)
                out = JSONObject().put("synced", j.optString("syncedLyrics").let { if (it == "null") "" else it })
                    .put("plain", j.optString("plainLyrics").let { if (it == "null") "" else it })
            }
            cf.writeText(out.toString(), Charsets.UTF_8)
            out.toString()
        } catch (e: Exception) {
            "{\"error\":\"Нет связи с сервисом текстов\"}"
        }
    }

    private fun json(body: String): Response =
        newFixedLengthResponse(Response.Status.OK, "application/json; charset=utf-8", body)

    private fun text(status: Response.IStatus, body: String): Response =
        newFixedLengthResponse(status, MIME_PLAINTEXT, body)

    private fun cors(r: Response): Response {
        r.addHeader("Access-Control-Allow-Origin", "*")
        r.addHeader("Access-Control-Allow-Headers", "Range")
        r.addHeader("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length")
        return r
    }
}
