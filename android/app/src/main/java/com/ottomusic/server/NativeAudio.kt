package com.ottomusic.server

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink

/** Настоящий плеер Android для звука на телефоне: не хрипит в фоне, держит звук при сворачивании. */
object NativeAudio {
    private val main = Handler(Looper.getMainLooper())
    private var player: ExoPlayer? = null
    private val dsp = DspProcessor()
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
        val rf = object : DefaultRenderersFactory(ctx.applicationContext) {
            override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioTrackPlaybackParams: Boolean): AudioSink =
                DefaultAudioSink.Builder(context)
                    .setEnableFloatOutput(enableFloatOutput)
                    .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                    .setAudioProcessors(arrayOf(dsp))
                    .build()
        }
        val pl = ExoPlayer.Builder(ctx.applicationContext, rf)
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
        })
        pl.volume = vol
        pl.playbackParameters = PlaybackParameters(rateV, if (keepV) 1f else rateV)
        player = pl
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

    /** Эквалайзер из настроек (бас, середина, верха в дБ) — работает в своём тракте DspProcessor. */
    fun eq(low: Float, mid: Float, high: Float, limiter: Boolean) { dsp.setLimiter(limiter); dsp.setGains(low, mid, high) }

    fun spectrum(): String = android.util.Base64.encodeToString(dsp.spectrum(), android.util.Base64.NO_WRAP)
}
