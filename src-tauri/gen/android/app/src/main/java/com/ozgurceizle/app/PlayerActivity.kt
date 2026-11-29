package com.ozgurceizle.app

import android.app.Activity
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native player for Android phones and TVs (Media3 / ExoPlayer). The web
 * layer hands over every source of the chosen title (already routed through
 * the app's local proxy); when one fails, the next one takes over at the same
 * position, so a broken source never ends playback with an error screen.
 */
@OptIn(UnstableApi::class)
class PlayerActivity : Activity() {
  private lateinit var playerView: PlayerView
  private var player: ExoPlayer? = null
  private var sources: List<Source> = emptyList()
  private var index = 0
  private var retriedSame = false
  /** The page can refresh the stream (false for live TV and after too many refreshes). */
  private var canRefresh = false
  /** Source the user was on when playback started, reused after a refresh. */
  private var startIndexForRefresh = 0
  private var title = ""
  /** Highest video height to pick (720 = up to 720p); 0 = no limit. Set from the app's quality setting. */
  private var maxHeight = 0

  /** Every few seconds while on screen, the position goes back to the app's watch history. */
  private val handler = Handler(Looper.getMainLooper())
  private val reporter = object : Runnable {
    override fun run() {
      reportProgress()
      handler.postDelayed(this, REPORT_INTERVAL_MS)
    }
  }

  private data class Subtitle(val url: String, val label: String, val language: String, val isDefault: Boolean)
  private data class Source(val label: String, val url: String, val isHls: Boolean, val subtitles: List<Subtitle>)

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    window.decorView.setBackgroundColor(Color.BLACK)
    hideSystemBars()

    val payload = intent.getStringExtra(EXTRA_PAYLOAD)?.let { runCatching { JSONObject(it) }.getOrNull() }
    if (payload == null) {
      finish()
      return
    }
    title = payload.optString("title")
    maxHeight = payload.optInt("maxHeight", 0).coerceAtLeast(0)
    sources = parseSources(payload.optJSONArray("sources"))
    index = payload.optInt("startIndex", 0).coerceIn(0, (sources.size - 1).coerceAtLeast(0))
    startIndexForRefresh = index
    canRefresh = payload.optBoolean("canRefresh", false)
    if (sources.isEmpty()) {
      finish()
      return
    }

    playerView = PlayerView(this).apply {
      setShowSubtitleButton(true)
      setShowNextButton(false)
      setShowPreviousButton(false)
      controllerAutoShow = true
      keepScreenOn = true
      setBackgroundColor(Color.BLACK)
    }
    setContentView(playerView)
    createPlayer()
    play(index, startMs = (payload.optDouble("startAt", 0.0) * 1000).toLong())
  }

  private fun parseSources(arr: JSONArray?): List<Source> {
    if (arr == null) return emptyList()
    return (0 until arr.length()).mapNotNull { i ->
      val o = arr.optJSONObject(i) ?: return@mapNotNull null
      val url = o.optString("url")
      if (url.isBlank()) return@mapNotNull null
      val subs = o.optJSONArray("subtitles")?.let { s ->
        (0 until s.length()).mapNotNull { j ->
          val t = s.optJSONObject(j) ?: return@mapNotNull null
          if (t.optString("url").isBlank()) null
          else Subtitle(t.optString("url"), t.optString("label"), t.optString("language"), t.optBoolean("default"))
        }
      } ?: emptyList()
      Source(o.optString("label"), url, o.optBoolean("isHls"), subs)
    }
  }

  private fun createPlayer() {
    // Generous buffer: the proxy reads ahead too, so playback rides out slow CDN moments.
    val loadControl = DefaultLoadControl.Builder()
      .setBufferDurationsMs(30_000, 120_000, 1_500, 3_000)
      .build()
    val http = DefaultHttpDataSource.Factory()
      .setAllowCrossProtocolRedirects(true)
      .setConnectTimeoutMs(15_000)
      .setReadTimeoutMs(30_000)
    val exo = ExoPlayer.Builder(this)
      .setLoadControl(loadControl)
      .setMediaSourceFactory(DefaultMediaSourceFactory(http))
      .setSeekBackIncrementMs(10_000)
      .setSeekForwardIncrementMs(10_000)
      .build()
    // A height cap keeps weak phone connections on a lighter stream. When a
    // stream offers nothing under the cap, ExoPlayer still plays the lowest one.
    val params = exo.trackSelectionParameters.buildUpon()
      .setPreferredAudioLanguages("tr")
      .setPreferredTextLanguages("tr")
    if (maxHeight > 0) params.setMaxVideoSize(Int.MAX_VALUE, maxHeight)
    exo.trackSelectionParameters = params.build()
    exo.addListener(object : Player.Listener {
      override fun onPlayerError(error: PlaybackException) = recover(error)
      override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState == Player.STATE_ENDED) reportProgress()
      }
    })
    exo.playWhenReady = true
    playerView.player = exo
    player = exo
  }

  private fun mediaItemFor(source: Source): MediaItem {
    val subtitleConfigs = source.subtitles.map { s ->
      MediaItem.SubtitleConfiguration.Builder(Uri.parse(s.url))
        .setMimeType(MimeTypes.TEXT_VTT)
        .setLanguage(s.language.ifBlank { null })
        .setLabel(s.label.ifBlank { s.language.uppercase() })
        .setSelectionFlags(if (s.isDefault) C.SELECTION_FLAG_DEFAULT else 0)
        .build()
    }
    return MediaItem.Builder()
      .setUri(source.url)
      .setMimeType(if (source.isHls) MimeTypes.APPLICATION_M3U8 else null)
      .setSubtitleConfigurations(subtitleConfigs)
      .setMediaMetadata(MediaMetadata.Builder().setTitle(title).setSubtitle(source.label).build())
      .build()
  }

  private fun play(i: Int, startMs: Long) {
    val exo = player ?: return
    index = i
    retriedSame = false
    exo.setMediaItem(mediaItemFor(sources[i]), startMs.coerceAtLeast(0))
    exo.prepare()
    exo.play()
  }

  /** First a quiet retry of the same source (CDN hiccup), then the next source. */
  private fun recover(error: PlaybackException) {
    val exo = player ?: return
    val position = exo.currentPosition
    if (!retriedSame && error.errorCode in RETRYABLE) {
      retriedSame = true
      exo.prepare()
      exo.play()
      return
    }
    if (index + 1 < sources.size) {
      val next = sources[index + 1]
      Toast.makeText(this, "Kaynak açılamadı, “${next.label}” deneniyor…", Toast.LENGTH_SHORT).show()
      play(index + 1, position)
      return
    }
    // Long playback, then every source fails: the signed link expired (~1 h).
    // Ask the page for a fresh stream instead of giving up.
    if (position >= REFRESH_AFTER_MS && canRefresh) {
      Toast.makeText(this, "Bağlantı yenileniyor, kaldığın yerden devam edilecek…", Toast.LENGTH_SHORT).show()
      reportProgress()
      MainActivity.requestRefresh(position / 1000.0, startIndexForRefresh)
      finish()
      return
    }
    Toast.makeText(this, "Bu içerik için çalışan kaynak kalmadı.", Toast.LENGTH_LONG).show()
    finish()
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    // Remote: OK / arrows bring up the controls, media keys work directly.
    if (event.action == KeyEvent.ACTION_DOWN && !playerView.isControllerFullyVisible) {
      when (event.keyCode) {
        KeyEvent.KEYCODE_DPAD_LEFT -> { player?.seekBack(); playerView.showController(); return true }
        KeyEvent.KEYCODE_DPAD_RIGHT -> { player?.seekForward(); playerView.showController(); return true }
        KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_DPAD_UP,
        KeyEvent.KEYCODE_DPAD_DOWN -> { playerView.showController(); return true }
      }
    }
    return playerView.dispatchKeyEvent(event) || super.dispatchKeyEvent(event)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) hideSystemBars()
  }

  override fun onStart() {
    super.onStart()
    handler.postDelayed(reporter, REPORT_INTERVAL_MS)
  }

  override fun onStop() {
    super.onStop()
    player?.pause()
    handler.removeCallbacks(reporter)
    reportProgress()
  }

  /** Live streams and not-yet-loaded media have no duration and are not recorded. */
  private fun reportProgress() {
    val exo = player ?: return
    val duration = exo.duration
    if (duration == C.TIME_UNSET || duration <= 0) return
    MainActivity.reportProgress(exo.currentPosition / 1000.0, duration / 1000.0)
  }

  override fun onDestroy() {
    super.onDestroy()
    player?.release()
    player = null
  }

  private fun hideSystemBars() {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    WindowInsetsControllerCompat(window, window.decorView).apply {
      hide(WindowInsetsCompat.Type.systemBars())
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    }
  }

  companion object {
    const val EXTRA_PAYLOAD = "payload"
    private const val REPORT_INTERVAL_MS = 5_000L
    private const val REFRESH_AFTER_MS = 60_000L
    private val RETRYABLE = setOf(
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW,
    )
  }
}
