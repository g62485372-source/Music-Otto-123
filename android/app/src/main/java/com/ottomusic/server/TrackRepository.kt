package com.ottomusic.server

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.provider.MediaStore

data class Track(
    val id: Long,
    val title: String,
    val artist: String,
    val album: String,
    val durationMs: Long,
    val size: Long,
    val mime: String,
) {
    val uri: Uri
        get() = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, id)
}

/** Читает все музыкальные файлы телефона из MediaStore. */
class TrackRepository(private val context: Context) {

    @Volatile
    private var cache: List<Track> = emptyList()

    fun tracks(): List<Track> = cache

    fun find(id: Long): Track? = cache.firstOrNull { it.id == id }

    fun refresh(): List<Track> {
        val result = ArrayList<Track>()
        val projection = arrayOf(
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.TITLE,
            MediaStore.Audio.Media.ARTIST,
            MediaStore.Audio.Media.ALBUM,
            MediaStore.Audio.Media.DURATION,
            MediaStore.Audio.Media.SIZE,
            MediaStore.Audio.Media.MIME_TYPE,
        )
        // Исключаем рингтоны/уведомления и короткие записи (голосовые из мессенджеров).
        val selection = "${MediaStore.Audio.Media.IS_RINGTONE} = 0 AND " +
            "${MediaStore.Audio.Media.IS_NOTIFICATION} = 0 AND " +
            "${MediaStore.Audio.Media.IS_ALARM} = 0 AND " +
            "(${MediaStore.Audio.Media.DURATION} >= 30000 OR " +
            "${MediaStore.Audio.Media.RELATIVE_PATH} LIKE 'Music/SoundCloud Otto%' OR " +
            "${MediaStore.Audio.Media.RELATIVE_PATH} LIKE 'Music/Telegram Otto%') AND " +
            "${MediaStore.Audio.Media.IS_PENDING} = 0"
        val sort = "${MediaStore.Audio.Media.TITLE} COLLATE NOCASE ASC"

        context.contentResolver.query(
            MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, projection, selection, null, sort,
        )?.use { c ->
            val iId = c.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
            val iTitle = c.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE)
            val iArtist = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ARTIST)
            val iAlbum = c.getColumnIndexOrThrow(MediaStore.Audio.Media.ALBUM)
            val iDur = c.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION)
            val iSize = c.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE)
            val iMime = c.getColumnIndexOrThrow(MediaStore.Audio.Media.MIME_TYPE)
            while (c.moveToNext()) {
                val artist = c.getString(iArtist).orEmpty()
                result.add(
                    Track(
                        id = c.getLong(iId),
                        title = c.getString(iTitle).orEmpty().ifBlank { "Без названия" },
                        artist = if (artist == "<unknown>") "" else artist,
                        album = c.getString(iAlbum).orEmpty(),
                        durationMs = c.getLong(iDur),
                        size = c.getLong(iSize),
                        mime = c.getString(iMime).orEmpty().ifBlank { "audio/mpeg" },
                    ),
                )
            }
        }
        cache = result
        return result
    }
}
