package com.ottomusic.server

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tanh

/**
 * Свой звуковой тракт: эквалайзер из трёх фильтров (как на ПК, без потолка системного эквалайзера),
 * запас по громкости и мягкое ограничение (чтобы не «захлёбывалось»), а также данные для анализатора спектра.
 */
class DspProcessor : BaseAudioProcessor() {
    @Volatile private var gains = floatArrayOf(0f, 0f, 0f)
    @Volatile private var dirty = true
    @Volatile private var limiter = true
    private var ch = 2
    private var sr = 44100
    private var isFloat = false

    // коэффициенты: 3 фильтра × (b0,b1,b2,a1,a2)
    private val co = Array(3) { DoubleArray(5) }
    private var z = Array(3) { DoubleArray(16) }
    private var pre = 1.0
    private var flat = true

    // кольцо для спектра
    private val ring = FloatArray(4096)
    @Volatile private var wpos = 0
    @Volatile private var lastIn = 0L

    fun setLimiter(on: Boolean) { limiter = on; dirty = true }

    fun setGains(low: Float, mid: Float, high: Float) {
        gains = floatArrayOf(low.coerceIn(-24f, 24f), mid.coerceIn(-24f, 24f), high.coerceIn(-24f, 24f))
        dirty = true
    }

    override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
        if (inputAudioFormat.encoding != C.ENCODING_PCM_16BIT && inputAudioFormat.encoding != C.ENCODING_PCM_FLOAT) {
            throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
        }
        ch = inputAudioFormat.channelCount.coerceIn(1, 8)
        sr = inputAudioFormat.sampleRate
        isFloat = inputAudioFormat.encoding == C.ENCODING_PCM_FLOAT
        z = Array(3) { DoubleArray(16) }
        dirty = true
        return inputAudioFormat
    }

    private fun recompute() {
        val g = gains
        flat = g.all { abs(it) < 0.05f }
        fun shelf(i: Int, db: Double, f: Double, high: Boolean) {
            val a = 10.0.pow(db / 40.0)
            val w = 2 * PI * f / sr
            val c = cos(w); val s = sin(w)
            val al = s / 2 * sqrt(2.0)
            val ta = 2 * sqrt(a) * al
            val b0: Double; val b1: Double; val b2: Double; val a0: Double; val a1: Double; val a2: Double
            if (!high) {
                b0 = a * ((a + 1) - (a - 1) * c + ta); b1 = 2 * a * ((a - 1) - (a + 1) * c); b2 = a * ((a + 1) - (a - 1) * c - ta)
                a0 = (a + 1) + (a - 1) * c + ta; a1 = -2 * ((a - 1) + (a + 1) * c); a2 = (a + 1) + (a - 1) * c - ta
            } else {
                b0 = a * ((a + 1) + (a - 1) * c + ta); b1 = -2 * a * ((a - 1) + (a + 1) * c); b2 = a * ((a + 1) + (a - 1) * c - ta)
                a0 = (a + 1) - (a - 1) * c + ta; a1 = 2 * ((a - 1) - (a + 1) * c); a2 = (a + 1) - (a - 1) * c - ta
            }
            co[i][0] = b0 / a0; co[i][1] = b1 / a0; co[i][2] = b2 / a0; co[i][3] = a1 / a0; co[i][4] = a2 / a0
        }
        shelf(0, g[0].toDouble(), 200.0, false)
        // середина: peaking 1000 Гц, Q = 0.9
        run {
            val a = 10.0.pow(g[1] / 40.0)
            val w = 2 * PI * 1000.0 / sr
            val c = cos(w); val al = sin(w) / (2 * 0.9)
            val a0 = 1 + al / a
            co[1][0] = (1 + al * a) / a0; co[1][1] = (-2 * c) / a0; co[1][2] = (1 - al * a) / a0
            co[1][3] = (-2 * c) / a0; co[1][4] = (1 - al / a) / a0
        }
        shelf(2, g[2].toDouble(), 4000.0, true)
        // запас: чем сильнее подъём, тем тише общий уровень (иначе будет перегруз)
        val maxPos = max(0f, g.max())
        pre = if (limiter) 10.0.pow(-(0.6 * maxPos) / 20.0) else 1.0
        dirty = false
    }

    private fun soft(x: Double): Double {
        if (!limiter) return x.coerceIn(-1.0, 1.0)
        val t = 0.7
        val ax = abs(x)
        if (ax <= t) return x
        val y = t + (1 - t) * tanh((ax - t) / (1 - t))
        return if (x < 0) -y else y
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        val size = inputBuffer.remaining()
        if (size == 0) return
        if (dirty) recompute()
        val out = replaceOutputBuffer(size).order(ByteOrder.nativeOrder())
        val inb = inputBuffer.order(ByteOrder.nativeOrder())
        val step = if (isFloat) 4 else 2
        val frames = size / (step * ch)
        var wp = wpos
        for (f in 0 until frames) {
            var mono = 0f
            for (c in 0 until ch) {
                var x = if (isFloat) inb.getFloat().toDouble() else inb.getShort() / 32768.0
                if (!flat) {
                    x *= pre
                    for (i in 0 until 3) {
                        val k = co[i]
                        val zz = z[i]
                        val y = k[0] * x + zz[c * 2]
                        zz[c * 2] = k[1] * x - k[3] * y + zz[c * 2 + 1]
                        zz[c * 2 + 1] = k[2] * x - k[4] * y
                        x = y
                    }
                    x = soft(x)
                }
                mono += x.toFloat()
                if (isFloat) out.putFloat(x.toFloat()) else out.putShort((x * 32767.0).coerceIn(-32768.0, 32767.0).toInt().toShort())
            }
            ring[wp] = mono / ch
            wp = (wp + 1) and 4095
        }
        // хвост, если размер не кратен кадру
        val rest = size - frames * step * ch
        for (i in 0 until rest) out.put(inb.get())
        wpos = wp
        lastIn = System.nanoTime()
        out.flip()
    }

    /** 1024 значения 0..255 (как у AnalyserNode.getByteFrequencyData при fftSize=2048). */
    fun spectrum(): ByteArray {
        val res = ByteArray(1024)
        if (System.nanoTime() - lastIn > 400_000_000L) return res
        val n = 2048
        val re = DoubleArray(n); val im = DoubleArray(n)
        val end = wpos
        for (i in 0 until n) {
            val w = 0.42 - 0.5 * cos(2 * PI * i / (n - 1)) + 0.08 * cos(4 * PI * i / (n - 1))
            re[i] = ring[(end - n + i) and 4095] * w
        }
        fft(re, im)
        for (k in 0 until 1024) {
            val m = sqrt(re[k] * re[k] + im[k] * im[k]) / n
            val db = 20 * log10(m + 1e-9)
            res[k] = ((db + 100.0) / 70.0 * 255.0).coerceIn(0.0, 255.0).toInt().toByte()
        }
        return res
    }

    private fun fft(re: DoubleArray, im: DoubleArray) {
        val n = re.size
        var j = 0
        for (i in 1 until n) {
            var bit = n shr 1
            while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
            j = j xor bit
            if (i < j) { val tr = re[i]; re[i] = re[j]; re[j] = tr; val ti = im[i]; im[i] = im[j]; im[j] = ti }
        }
        var len = 2
        while (len <= n) {
            val ang = -2 * PI / len
            val wr = cos(ang); val wi = sin(ang)
            var i = 0
            while (i < n) {
                var cr = 1.0; var ci = 0.0
                for (k in 0 until len / 2) {
                    val ur = re[i + k]; val ui = im[i + k]
                    val vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci
                    val vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr
                    re[i + k] = ur + vr; im[i + k] = ui + vi
                    re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi
                    val nr = cr * wr - ci * wi
                    ci = cr * wi + ci * wr; cr = nr
                }
                i += len
            }
            len = len shl 1
        }
    }
}
