package com.ottomusic.server

import android.content.Context
import android.media.audiofx.Equalizer
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer

/** Настоящий плеер Android для звука на телефоне: не хрипит в фоне, держит звук при сворачивании. */
object NativeAudio {
    private val main = Handler(Looper.getMainLooper())
    private var player: ExoPlayer? = null
    private var eq: Equalizer? = null
    private var gains = floatArrayOf(0f, 0f, 0f)
    @Volatile private var snap = "0|0|0|1|0|"
    @Volatile var onEvent: (() -> Unit)? = null
    private var err = ""
    private var ticking = false
    private var vol = 1f
    private var rateV = 1f
    private var keepV = true

    private val tick = object : Runnable {
        override fun run() {
            publish()
            main.postDelayed(this, 250)
        }
    }

    private fun p(ctx: Context): ExoPlayer {
        player?.let { return it }
        val pl = ExoPlayer.Builder(ctx.applicationContext)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build(), true
            )
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        pl.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) { publish(); if (state == Player.STATE_ENDED) onEvent?.invoke() }
            override fun onIsPlayingChanged(isPlaying: Boolean) { publish(); onEvent?.invoke() }
            override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) { publish(); onEvent?.invoke() }
            override fun onPlayerError(e: PlaybackException) { err = "${e.errorCodeName}"; publish(); onEvent?.invoke() }
            override fun onAudioSessionIdChanged(audioSessionId: Int) { rebuildEq(audioSessionId) }
        })
        pl.volume = vol
        pl.playbackParameters = PlaybackParameters(rateV, if (keepV) 1f else rateV)
        player = pl
        rebuildEq(pl.audioSessionId)
        if (!ticking) { ticking = true; main.postDelayed(tick, 250) }
        return pl
    }

    private fun publish() {
        val pl = player ?: return
        val st = pl.playbackState
        val dur = if (pl.duration == C.TIME_UNSET) 0 else pl.duration
        snap = "${pl.currentPosition}|$dur|${if (pl.playWhenReady) 1 else 0}|$st|${if (st == Player.STATE_ENDED) 1 else 0}|$err"
    }

    fun state(): String = snap

    fun set(ctx: Context, url: String) = main.post {
        val pl = p(ctx)
        err = ""
        pl.playWhenReady = false
        pl.setMediaItem(MediaItem.fromUri(url))
        pl.prepare()
        publish()
    }

    fun play(ctx: Context) = main.post {
        val pl = p(ctx)
        if (pl.playbackState == Player.STATE_ENDED) pl.seekTo(0)
        pl.playWhenReady = true
        publish()
    }

    fun pause() = main.post { player?.playWhenReady = false; publish() }
    fun stop() = main.post { player?.apply { playWhenReady = false; stop(); clearMediaItems() }; err = ""; publish() }
    fun seek(ms: Long) = main.post { player?.seekTo(ms); publish() }
    fun volume(v: Float) = main.post { vol = v.coerceIn(0f, 1f); player?.volume = vol }
    fun rate(r: Float, keepPitch: Boolean) = main.post {
        rateV = r; keepV = keepPitch
        player?.playbackParameters = PlaybackParameters(r, if (keepPitch) 1f else r)
    }

    /** Эквалайзер из настроек (бас, середина, верха в дБ). */
    fun eq(low: Float, mid: Float, high: Float) = main.post {
        gains = floatArrayOf(low, mid, high)
        applyEq()
    }

    private fun rebuildEq(session: Int) {
        try { eq?.release() } catch (_: Exception) { }
        eq = null
        if (session == C.AUDIO_SESSION_ID_UNSET || session == 0) return
        try { eq = Equalizer(0, session.toInt()); applyEq() } catch (_: Exception) { eq = null }
    }

    private fun applyEq() {
        val e = eq ?: return
        try {
            val on = gains.any { Math.abs(it) > 0.05f }
            e.enabled = on
            if (!on) return
            val lo = e.bandLevelRange[0].toInt()
            val hi = e.bandLevelRange[1].toInt()
            for (b in 0 until e.numberOfBands) {
                val hz = e.getCenterFreq(b.toShort()) / 1000
                val g = when { hz < 250 -> gains[0]; hz < 3000 -> gains[1]; else -> gains[2] }
                e.setBandLevel(b.toShort(), (g * 100).toInt().coerceIn(lo, hi).toShort())
            }
        } catch (_: Exception) { }
    }
}
