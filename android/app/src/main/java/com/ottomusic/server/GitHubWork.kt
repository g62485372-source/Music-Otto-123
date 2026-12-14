package com.ottomusic.server

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/** Мастерская бота: записывает файлы в репозиторий GitHub, запускает сборку или код и забирает результат. */
class GitHubWork(private val token: String, repoName: String) {
    private val repo = repoName.trim().removePrefix("https://github.com/").trim('/')

    class Reply(val code: Int, val body: String)
    class Asset(val id: Long, val name: String, val size: Long)
    class RunResult(val conclusion: String, val url: String)

    private fun open(method: String, url: String, accept: String): HttpURLConnection {
        val c = URL(url).openConnection() as HttpURLConnection
        c.requestMethod = method
        c.connectTimeout = 15000
        c.readTimeout = 40000
        c.setRequestProperty("Authorization", "Bearer $token")
        c.setRequestProperty("Accept", accept)
        c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
        c.setRequestProperty("User-Agent", "MusicOtto")
        return c
    }

    private fun req(method: String, path: String, body: JSONObject? = null): Reply {
        val c = open(method, "https://api.github.com/repos/$repo$path", "application/vnd.github+json")
        try {
            if (body != null) {
                c.doOutput = true
                c.setRequestProperty("Content-Type", "application/json")
                c.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            val code = c.responseCode
            val s = if (code in 200..299) c.inputStream else (c.errorStream ?: c.inputStream)
            return Reply(code, s?.bufferedReader()?.use { it.readText() }.orEmpty())
        } finally {
            c.disconnect()
        }
    }

    private fun enc(path: String) = path.split("/").joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }

    private fun fail(r: Reply, what: String): Nothing {
        val msg = try { JSONObject(r.body).optString("message") } catch (_: Exception) { r.body.take(120) }
        val hint = when (r.code) {
            401 -> "ключ GitHub не подошёл"
            403, 404 -> "нет доступа к репозиторию $repo (проверь права ключа: Contents и Actions, чтение и запись)"
            else -> msg
        }
        throw IOException("GitHub, $what: ошибка ${r.code}, $hint")
    }

    /** Проверка ключа и доступа. */
    fun check(): String {
        val r = req("GET", "")
        if (r.code != 200) fail(r, "проверка")
        val o = JSONObject(r.body)
        return o.optString("full_name") + if (o.optBoolean("private")) " (закрытый)" else " (открытый)"
    }

    fun putFile(path: String, text: String) {
        val p = enc(path)
        for (attempt in 0..1) {
            val cur = req("GET", "/contents/$p?ref=main")
            if (cur.code != 200 && cur.code != 404) fail(cur, "чтение $path")
            val b = JSONObject()
                .put("message", "Otto-tyan: $path")
                .put("content", Base64.encodeToString(text.toByteArray(), Base64.NO_WRAP))
                .put("branch", "main")
            if (cur.code == 200) b.put("sha", JSONObject(cur.body).optString("sha"))
            val r = req("PUT", "/contents/$p", b)
            if (r.code in 200..201) return
            if (r.code == 409 && attempt == 0) { Thread.sleep(1500); continue }
            fail(r, "запись $path")
        }
    }

    fun readFile(path: String): String? {
        val r = req("GET", "/contents/${enc(path)}?ref=main")
        if (r.code == 404) return null
        if (r.code != 200) fail(r, "чтение $path")
        val o = JSONObject(r.body)
        return String(Base64.decode(o.optString("content"), Base64.DEFAULT), Charsets.UTF_8)
    }

    fun listDir(path: String): List<String> {
        val r = req("GET", "/contents/${enc(path)}?ref=main")
        if (r.code == 404) return emptyList()
        if (r.code != 200) fail(r, "список $path")
        val a = JSONArray(r.body)
        return (0 until a.length()).map { a.getJSONObject(it).optString("name") }.filter { !it.startsWith(".") }
    }

    fun dispatch(workflow: String, inputs: Map<String, String>) {
        val i = JSONObject()
        inputs.forEach { (k, v) -> i.put(k, v) }
        val r = req("POST", "/actions/workflows/$workflow/dispatches", JSONObject().put("ref", "main").put("inputs", i))
        if (r.code != 204) fail(r, "запуск $workflow")
    }

    /** Ждёт окончания запуска с таким номером задания (он же название запуска). */
    fun waitRun(job: String, maxMs: Long = 20 * 60 * 1000L, onProgress: (Int) -> Unit = {}): RunResult {
        val started = System.currentTimeMillis()
        var runId = 0L
        while (System.currentTimeMillis() - started < maxMs) {
            if (runId == 0L) {
                val r = req("GET", "/actions/runs?event=workflow_dispatch&per_page=10")
                if (r.code == 200) {
                    val a = JSONObject(r.body).getJSONArray("workflow_runs")
                    for (i in 0 until a.length()) {
                        val o = a.getJSONObject(i)
                        if (o.optString("display_title") == job) { runId = o.getLong("id"); break }
                    }
                }
                if (runId == 0L && System.currentTimeMillis() - started > 3 * 60 * 1000L) {
                    throw IOException("GitHub не запустил задание $job")
                }
            } else {
                val r = req("GET", "/actions/runs/$runId")
                if (r.code == 200) {
                    val o = JSONObject(r.body)
                    if (o.optString("status") == "completed") return RunResult(o.optString("conclusion"), o.optString("html_url"))
                    // Доля готовности: сколько шагов заданий уже выполнено.
                    try {
                        val jr = req("GET", "/actions/runs/$runId/jobs")
                        if (jr.code == 200) {
                            val jobs = JSONObject(jr.body).getJSONArray("jobs")
                            var total = 0
                            var done = 0
                            for (i in 0 until jobs.length()) {
                                val steps = jobs.getJSONObject(i).optJSONArray("steps") ?: continue
                                for (k in 0 until steps.length()) {
                                    total++
                                    if (steps.getJSONObject(k).optString("status") == "completed") done++
                                }
                            }
                            if (total > 0) onProgress(done * 100 / total)
                        }
                    } catch (_: Exception) {}
                }
            }
            Thread.sleep(8000)
        }
        throw IOException("слишком долго жду GitHub (больше ${maxMs / 60000} минут)")
    }

    /** Вливает ветку агента в main. Возвращает пояснение для пользователя. */
    fun merge(branch: String): String {
        val r = req("POST", "/merges", JSONObject().put("base", "main").put("head", branch).put("commit_message", "Принято: $branch"))
        return when (r.code) {
            201 -> "влито"
            204 -> "уже было влито"
            409 -> "конфликт: изменения не сошлись с main"
            404 -> "ветка $branch не найдена"
            else -> fail(r, "слияние")
        }
    }

    /** Файлы результата этого задания из релиза results. */
    fun assets(job: String): List<Asset> {
        val r = req("GET", "/releases/tags/results")
        if (r.code != 200) return emptyList()
        val a = JSONObject(r.body).getJSONArray("assets")
        val out = ArrayList<Asset>()
        for (i in 0 until a.length()) {
            val o = a.getJSONObject(i)
            if (o.optString("name").startsWith(job + "__")) out.add(Asset(o.getLong("id"), o.optString("name"), o.optLong("size")))
        }
        return out
    }

    fun download(id: Long): ByteArray {
        val c = open("GET", "https://api.github.com/repos/$repo/releases/assets/$id", "application/octet-stream")
        c.instanceFollowRedirects = false
        try {
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location") ?: throw IOException("нет адреса файла")
                val c2 = URL(loc).openConnection() as HttpURLConnection
                c2.connectTimeout = 15000
                c2.readTimeout = 120000
                try {
                    if (c2.responseCode !in 200..299) throw IOException("скачивание: ${c2.responseCode}")
                    return c2.inputStream.readBytes()
                } finally {
                    c2.disconnect()
                }
            }
            if (code in 200..299) return c.inputStream.readBytes()
            throw IOException("скачивание: ошибка $code")
        } finally {
            c.disconnect()
        }
    }
}
