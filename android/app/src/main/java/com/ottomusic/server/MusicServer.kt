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
