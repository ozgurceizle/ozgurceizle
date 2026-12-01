package com.ozgurceizle.app

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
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
 *
 * With the controls up, a "Kaynak" button lists the sources to switch by hand
 * and, for a series, "Sonraki bölüm" asks the page to open the next episode;
 * at the end of an episode that happens on its own after a short countdown.
 *
 * On phones and tablets (Android 8+) leaving the app while a video plays
 * shrinks it into a picture-in-picture window with a play / pause button.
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
  /** Title of the next episode, when there is one. */
  private var nextTitle: String? = null

  private lateinit var overlay: LinearLayout
  private var sourceButton: Button? = null
  private var nextButton: Button? = null
  private var countdown = 0
  private var counting = false
  private val autoNext = object : Runnable {
    override fun run() {
      if (countdown <= 0) {
        counting = false
        goNext()
        return
      }
      nextButton?.text = "Sonraki bölüm: $countdown"
      countdown--
      handler.postDelayed(this, 1_000)
    }
  }

  /** In the picture-in-picture window right now. */
  private var inPip = false
  /** The PiP window went away; if the activity stops next, the user closed it (rather than expanded it). */
  private var leftPip = false
  /** Between onStop and onStart: nothing of the activity is on screen. */
  private var stopped = false
  /** Shape of the PiP window: the video's own, within the limits Android accepts. */
  private var videoAspect: Rational? = null
  private var pipReceiverRegistered = false
  /** The play / pause button inside the PiP window. */
  private val pipReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action != ACTION_PIP_TOGGLE) return
      val exo = player ?: return
      if (wantsToPlay()) exo.pause() else exo.play()
    }
  }

  /**
   * Playing, or about to (buffering with play requested). `isPlaying` alone is
   * false while buffering, which would turn the PiP button into a second "play".
   */
  private fun wantsToPlay(): Boolean {
    val exo = player ?: return false
    return exo.playWhenReady && exo.playbackState != Player.STATE_ENDED && exo.playbackState != Player.STATE_IDLE
  }
  /** Phones and tablets only: a TV has no other app to put the window over. */
  private val supportsPip: Boolean by lazy {
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) &&
      !packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
  }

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
    nextTitle = payload.optString("next").takeIf { it.isNotBlank() && it != "null" }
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
    overlay = buildOverlay()
    playerView.setControllerVisibilityListener(
      PlayerView.ControllerVisibilityListener { visibility ->
        if (!counting) overlay.visibility = visibility
      },
    )
    setContentView(
      FrameLayout(this).apply {
        addView(playerView, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        // `this@PlayerActivity`: inside apply, plain `overlay` is the FrameLayout's own ViewOverlay.
        addView(
          this@PlayerActivity.overlay,
          FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP or Gravity.END)
            .apply { setMargins(dp(16), dp(16), dp(16), dp(16)) },
        )
      },
    )
    createPlayer()
    if (supportsPip) {
      ContextCompat.registerReceiver(this, pipReceiver, IntentFilter(ACTION_PIP_TOGGLE), ContextCompat.RECEIVER_NOT_EXPORTED)
      pipReceiverRegistered = true
    }
    play(index, startMs = (payload.optDouble("startAt", 0.0) * 1000).toLong())
    updatePip()
  }

  /** Window shape, the play / pause button and (Android 12+) entering by itself on Home. */
  @RequiresApi(Build.VERSION_CODES.O)
  private fun pipParams(): PictureInPictureParams {
    val playing = wantsToPlay()
    val toggle = PendingIntent.getBroadcast(
      this,
      0,
      Intent(ACTION_PIP_TOGGLE).setPackage(packageName),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val label = if (playing) "Duraklat" else "Oynat"
    val icon = Icon.createWithResource(this, if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play)
    val builder = PictureInPictureParams.Builder().setActions(listOf(RemoteAction(icon, label, label, toggle)))
    videoAspect?.let { builder.setAspectRatio(it) }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      // Only a playing video follows the user out of the app; a paused one just stays behind.
      builder.setAutoEnterEnabled(playing && !counting)
      builder.setSeamlessResizeEnabled(true)
    }
    return builder.build()
  }

  private fun updatePip() {
    if (!supportsPip || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    runCatching { setPictureInPictureParams(pipParams()) }
  }

  /** Home / recents while playing: Android 12+ enters PiP by itself (see pipParams), older versions here. */
  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    if (!supportsPip || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && wantsToPlay() && !counting) {
      runCatching { enterPictureInPictureMode(pipParams()) }
    }
  }

  override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    inPip = isInPictureInPictureMode
    // Closed with its X. Android may report this after onStop (handled here) or before it (handled there).
    if (!isInPictureInPictureMode && stopped) {
      finish()
      return
    }
    leftPip = !isInPictureInPictureMode
    // The small window shows the video only; its own buttons come from the system.
    playerView.useController = !isInPictureInPictureMode
    if (isInPictureInPictureMode) {
      playerView.hideController()
      overlay.visibility = View.GONE
    } else {
      hideSystemBars()
    }
  }

  override fun onResume() {
    super.onResume()
    // Back to full screen: the PiP window was expanded, not closed.
    leftPip = false
  }

  private fun dp(v: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

  private fun overlayButton(text: String, onClick: () -> Unit): Button =
    Button(this).apply {
      this.text = text
      isAllCaps = false
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      setPadding(dp(16), dp(8), dp(16), dp(8))
      minHeight = 0
      minimumHeight = 0
      isFocusable = true
      background = GradientDrawable().apply {
        cornerRadius = dp(20).toFloat()
        setColor(Color.argb(170, 0, 0, 0))
        setStroke(dp(1), Color.argb(90, 255, 255, 255))
      }
      setOnFocusChangeListener { v, focused ->
        (v.background as? GradientDrawable)?.setColor(if (focused) Color.argb(230, 22, 95, 167) else Color.argb(170, 0, 0, 0))
      }
      setOnClickListener { onClick() }
    }

  /** Top-right buttons, shown together with the player controls. */
  private fun buildOverlay(): LinearLayout {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      visibility = View.GONE
    }
    if (sources.size > 1) {
      sourceButton = overlayButton(sourceLabel()) { showSourceMenu() }.also { row.addView(it) }
    }
    nextTitle?.let {
      nextButton = overlayButton("Sonraki bölüm ▶") { goNext() }.also { b ->
        b.layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
          .apply { marginStart = dp(8) }
        row.addView(b)
      }
    }
    return row
  }

  private fun sourceLabel(): String = "Kaynak: ${sources.getOrNull(index)?.label ?: ""}  ▾"

  /** Lets the user pick another source; playback continues from the same second. */
  private fun showSourceMenu() {
    val exo = player ?: return
    val labels = sources.mapIndexed { i, s -> s.label.ifBlank { "Kaynak ${i + 1}" } }.toTypedArray()
    AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
      .setTitle("Kaynak seç")
      .setSingleChoiceItems(labels, index) { dialog, which ->
        dialog.dismiss()
        if (which != index) {
          startIndexForRefresh = which
          play(which, exo.currentPosition)
        }
      }
      .setNegativeButton("Kapat", null)
      .show()
  }

  /** Hands over to the page, which opens the next episode in a new player. */
  private fun goNext() {
    if (nextTitle == null) return
    handler.removeCallbacks(autoNext)
    counting = false
    countdown = 0
    reportProgress()
    Toast.makeText(this, "Sonraki bölüm açılıyor: $nextTitle", Toast.LENGTH_SHORT).show()
    MainActivity.requestNext()
    finish()
  }

  /** Episode over: count down on the next button, then go on (Back or any other key cancels). */
  private fun startAutoNext() {
    val button = nextButton ?: return
    // In the PiP window the next episode would open full screen over another app.
    if (counting || inPip) return
    countdown = AUTO_NEXT_SECONDS
    counting = true
    overlay.visibility = View.VISIBLE
    button.requestFocus()
    handler.post(autoNext)
  }

  private fun cancelAutoNext(): Boolean {
    if (!counting) return false
    handler.removeCallbacks(autoNext)
    counting = false
    countdown = 0
    nextButton?.text = "Sonraki bölüm ▶"
    return true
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
      override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) = updatePip()
      override fun onVideoSizeChanged(videoSize: VideoSize) {
        if (videoSize.width <= 0 || videoSize.height <= 0) return
        // Android refuses windows wider than 2.39:1 or taller than 1:2.39.
        val ratio = videoSize.width.toFloat() / videoSize.height
        videoAspect = when {
          ratio > 2.39f -> Rational(239, 100)
          ratio < 1f / 2.39f -> Rational(100, 239)
          else -> Rational(videoSize.width, videoSize.height)
        }
        updatePip()
      }
      override fun onPlaybackStateChanged(playbackState: Int) {
        updatePip()
        if (playbackState == Player.STATE_ENDED) {
          reportProgress()
          startAutoNext()
        }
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
    sourceButton?.text = sourceLabel()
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
    if (event.action == KeyEvent.ACTION_DOWN) {
      // While counting down to the next episode, OK goes on and anything else stops the countdown.
      if (counting) {
        if (event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || event.keyCode == KeyEvent.KEYCODE_ENTER) {
          goNext()
        } else {
          cancelAutoNext()
        }
        return true
      }
      when (event.keyCode) {
        KeyEvent.KEYCODE_MEDIA_NEXT -> { goNext(); return true }
        KeyEvent.KEYCODE_MENU -> { if (sources.size > 1) showSourceMenu(); return true }
      }
    }
    // Controls up: Up from the bar reaches the source / next buttons.
    if (event.action == KeyEvent.ACTION_DOWN && event.keyCode == KeyEvent.KEYCODE_DPAD_UP &&
      playerView.isControllerFullyVisible && overlay.visibility == View.VISIBLE && !overlay.hasFocus()
    ) {
      (sourceButton ?: nextButton)?.requestFocus()
      return true
    }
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
    stopped = false
    handler.postDelayed(reporter, REPORT_INTERVAL_MS)
  }

  override fun onStop() {
    super.onStop()
    stopped = true
    cancelAutoNext()
    player?.pause()
    handler.removeCallbacks(reporter)
    reportProgress()
    // The PiP window was closed with its X: nothing is on screen any more, so the player goes too.
    if (leftPip) {
      leftPip = false
      finish()
    }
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
    if (pipReceiverRegistered) {
      runCatching { unregisterReceiver(pipReceiver) }
      pipReceiverRegistered = false
    }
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
    private const val ACTION_PIP_TOGGLE = "com.ozgurceizle.app.PIP_TOGGLE"
    private const val REPORT_INTERVAL_MS = 5_000L
    private const val REFRESH_AFTER_MS = 60_000L
    private const val AUTO_NEXT_SECONDS = 8
    private val RETRYABLE = setOf(
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW,
    )
  }
}
