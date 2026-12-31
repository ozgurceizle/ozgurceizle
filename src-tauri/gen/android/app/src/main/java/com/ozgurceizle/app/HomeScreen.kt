package com.ozgurceizle.app

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.tv.TvContract.WatchNextPrograms
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The "Devam et" (Watch Next) row of the Android TV home screen. The page sends the whole
 * list (web/src/tvapp/data/homeScreen.ts); this brings the system's copy in line with it.
 */
@RequiresApi(Build.VERSION_CODES.O)
class HomeScreen(private val context: Context) {
  private val worker = Executors.newSingleThreadExecutor()

  private class Row(val id: Long, val engagedAt: Long, val browsable: Boolean, val link: String)

  /** Boxes without the TV provider (plain Android) throw here; the app goes on without the row. */
  fun sync(json: String) = worker.execute {
    runCatching { apply(JSONArray(json)) }.onFailure { Log.w("HomeScreen", "ana ekran satırı güncellenemedi", it) }
  }

  private fun apply(items: JSONArray) {
    val resolver = context.contentResolver
    val old = rows()
    val kept = mutableSetOf<Long>()
    for (i in 0 until items.length()) {
      val item = items.getJSONObject(i)
      val link = item.getString("link")
      if (!link.startsWith(LINK_PREFIX)) continue
      val row = old.firstOrNull { it.link == link && it.id !in kept }
      val engagedAt = item.getLong("updatedAt")
      if (row != null) {
        kept += row.id
        // Kullanıcının ana ekrandan kaldırdığı kart, içerik yeniden izlenene dek geri gelmez.
        if (engagedAt <= row.engagedAt && !row.browsable) continue
        if (row.browsable) {
          resolver.update(uri(row.id), values(item, link), null, null)
          continue
        }
        resolver.delete(uri(row.id), null, null)
      }
      resolver.insert(WatchNextPrograms.CONTENT_URI, values(item, link))
    }
    // Kaldırılmış kartın gizli satırı, kaldırıldığının tek kaydıdır: başka profilin listesi gelince silinmez.
    val (visible, removed) = old.filter { it.id !in kept }.partition { it.browsable }
    val stale = removed.sortedByDescending { it.engagedAt }.drop(MAX_REMOVED)
    (visible + stale).forEach { resolver.delete(uri(it.id), null, null) }
  }

  private fun uri(id: Long) = ContentUris.withAppendedId(WatchNextPrograms.CONTENT_URI, id)

  /** The provider returns only this app's own rows. */
  private fun rows(): List<Row> {
    val columns = arrayOf(
      WatchNextPrograms._ID,
      WatchNextPrograms.COLUMN_LAST_ENGAGEMENT_TIME_UTC_MILLIS,
      WatchNextPrograms.COLUMN_BROWSABLE,
      WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID,
    )
    val found = mutableListOf<Row>()
    context.contentResolver.query(WatchNextPrograms.CONTENT_URI, columns, null, null, null)?.use {
      while (it.moveToNext()) found += Row(it.getLong(0), it.getLong(1), it.getInt(2) != 0, it.getString(3).orEmpty())
    }
    return found
  }

  private fun values(item: JSONObject, link: String) = ContentValues().apply {
    val series = item.getBoolean("series")
    val open = Intent(Intent.ACTION_VIEW, Uri.parse(link), context, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    put(WatchNextPrograms.COLUMN_INTERNAL_PROVIDER_ID, link)
    put(WatchNextPrograms.COLUMN_INTENT_URI, open.toUri(Intent.URI_INTENT_SCHEME))
    put(WatchNextPrograms.COLUMN_TYPE, if (series) WatchNextPrograms.TYPE_TV_EPISODE else WatchNextPrograms.TYPE_MOVIE)
    put(
      WatchNextPrograms.COLUMN_WATCH_NEXT_TYPE,
      if (item.getBoolean("next")) WatchNextPrograms.WATCH_NEXT_TYPE_NEXT else WatchNextPrograms.WATCH_NEXT_TYPE_CONTINUE,
    )
    put(WatchNextPrograms.COLUMN_LAST_ENGAGEMENT_TIME_UTC_MILLIS, item.getLong("updatedAt"))
    put(WatchNextPrograms.COLUMN_TITLE, item.getString("title"))
    // Güncellemede önceki bölümün bilgisi kalmasın diye boş alanlar da yazılır.
    put(WatchNextPrograms.COLUMN_EPISODE_TITLE, item.optString("episodeTitle"))
    put(WatchNextPrograms.COLUMN_SEASON_DISPLAY_NUMBER, item.optString("season"))
    put(WatchNextPrograms.COLUMN_EPISODE_DISPLAY_NUMBER, item.optString("episode"))
    put(WatchNextPrograms.COLUMN_LAST_PLAYBACK_POSITION_MILLIS, item.optInt("position"))
    put(WatchNextPrograms.COLUMN_DURATION_MILLIS, item.optInt("duration"))
    val image = item.optString("image").ifEmpty { "android.resource://${context.packageName}/drawable/tv_banner" }
    put(WatchNextPrograms.COLUMN_POSTER_ART_URI, image)
    put(
      WatchNextPrograms.COLUMN_POSTER_ART_ASPECT_RATIO,
      if (item.optBoolean("tall")) WatchNextPrograms.ASPECT_RATIO_2_3 else WatchNextPrograms.ASPECT_RATIO_16_9,
    )
  }

  companion object {
    private const val MAX_REMOVED = 50
    const val LINK_PREFIX = "ozgurceizle://izle?"
  }
}
