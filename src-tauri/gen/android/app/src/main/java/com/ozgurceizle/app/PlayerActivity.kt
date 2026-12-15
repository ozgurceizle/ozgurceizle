package com.ozgurceizle.app

import android.app.Activity
import android.app.ActivityManager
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
import android.graphics.drawable.Icon
import android.net.Uri
import android.media.AudioManager
import android.media.audiofx.DynamicsProcessing
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Rational
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.ImageButton
import android.widget.ProgressBar
import android.widget.TextView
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
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native player for Android phones and TVs (Media3 / ExoPlayer). The web
 * layer hands over every source of the chosen title (already routed through
 * the app's local proxy); when one fails, the next one takes over at the same
 * position, so a broken source never ends playback with an error screen.
 *
 * Uses the custom Netflix-style `exo_player_control_view.xml` overlay with
 * DPAD focusable highlights, progressive accelerated seeking when holding
 * DPAD Left/Right, a source switcher, subtitle/PiP buttons, and auto-next
 * countdown for series.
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

  private var titleView: TextView? = null
  private var subtitleView: TextView? = null
  private var sourceButton: Button? = null
  private var nextButton: Button? = null
  private var pipButton: ImageButton? = null
  private var seekBadge: TextView? = null
  private var playPauseButton: View? = null

  /** True while the user is holding DPAD_LEFT / DPAD_RIGHT for progressive seek. */
  private var isHoldingSeek = false
  // Matches res/layout-television. Phones keep their touch controls.
  private val tvControls: Boolean by lazy {
    (resources.configuration.uiMode and Configuration.UI_MODE_TYPE_MASK) == Configuration.UI_MODE_TYPE_TELEVISION
  }
  private var pendingSeekMs: Long? = null
  private val commitSeek = Runnable {
    pendingSeekMs?.let { player?.seekTo(it) }
    pendingSeekMs = null
    isHoldingSeek = false
  }
  private val hideSeekBadge = Runnable {
    seekBadge?.visibility = View.GONE
  }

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
      !tvControls && !packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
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
    nightMode = payload.optBoolean("night", false)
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
      if (tvControls) setControllerAnimationEnabled(false)
      findViewById<ProgressBar>(androidx.media3.ui.R.id.exo_buffering)?.apply {
        indeterminateTintList = null
        indeterminateDrawable = ContextCompat.getDrawable(context, R.drawable.ticket_loading)
      }
      setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
      setShowSubtitleButton(true)
      setShowNextButton(false)
      setShowPreviousButton(false)
      controllerShowTimeoutMs = CONTROLLER_TIMEOUT_MS
      controllerAutoShow = true
      keepScreenOn = true
      setBackgroundColor(Color.BLACK)
    }
    setContentView(playerView)
    bindCustomControls()

    createPlayer()
    if (supportsPip) {
      ContextCompat.registerReceiver(this, pipReceiver, IntentFilter(ACTION_PIP_TOGGLE), ContextCompat.RECEIVER_NOT_EXPORTED)
      pipReceiverRegistered = true
    }
    play(index, startMs = (payload.optDouble("startAt", 0.0) * 1000).toLong())
    updatePip()
  }

  /** Wires the custom views defined in `res/layout/exo_player_control_view.xml`. */
  private fun bindCustomControls() {
    titleView = playerView.findViewById<TextView>(R.id.player_title)?.apply {
      text = title
    }
    subtitleView = playerView.findViewById<TextView>(R.id.player_subtitle)?.apply {
      text = sources.getOrNull(index)?.label.orEmpty()
    }
    playerView.findViewById<ImageButton>(R.id.player_back_btn)?.setOnClickListener {
      finish()
    }
    seekBadge = playerView.findViewById(R.id.player_seek_badge)
    playPauseButton = playerView.findViewById(androidx.media3.ui.R.id.exo_play_pause)

    sourceButton = playerView.findViewById<Button>(R.id.player_source_btn)?.apply {
      if (sources.size > 1) {
        visibility = View.VISIBLE
        text = sourceLabel()
        setOnClickListener { showSourceMenu() }
      } else {
        visibility = View.GONE
      }
    }

    nextButton = playerView.findViewById<Button>(R.id.player_next_btn)?.apply {
      if (nextTitle != null) {
        visibility = View.VISIBLE
        text = "Sonraki bölüm"
        setOnClickListener { goNext() }
      } else {
        visibility = View.GONE
      }
    }

    // Görüntü: sığdır ↔ doldur. Geniş ekranlı (20:9, 21:9) cihazlarda siyah bantlı
    // filmler "doldur" ile tam ekran olur. Seçim hatırlanır.
    applyFit(fitPrefs().getBoolean(PREF_FILL, false), announce = false)
    playerView.findViewById<ImageButton>(R.id.player_fit_btn)?.setOnClickListener {
      val fill = !fitPrefs().getBoolean(PREF_FILL, false)
      fitPrefs().edit().putBoolean(PREF_FILL, fill).apply()
      applyFit(fill, announce = true)
    }

    pipButton = playerView.findViewById<ImageButton>(R.id.player_pip_btn)?.apply {
      if (supportsPip) {
        visibility = View.VISIBLE
        setOnClickListener { enterPipNow() }
      } else {
        visibility = View.GONE
      }
    }
  }

  private fun fitPrefs() = getSharedPreferences("player", MODE_PRIVATE)

  private fun applyFit(fill: Boolean, announce: Boolean) {
    playerView.resizeMode =
      if (fill) AspectRatioFrameLayout.RESIZE_MODE_ZOOM else AspectRatioFrameLayout.RESIZE_MODE_FIT
    if (announce) {
      val text = if (fill) "Görüntü: Doldur (ekranı kaplar, kenarlar kesilir)" else "Görüntü: Sığdır (görüntünün tamamı)"
      Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
    }
  }

  private fun enterPipNow() {
    if (!supportsPip || Build.VERSION.SDK_INT < Build.VERSION_CODES.O || counting) return
    runCatching { enterPictureInPictureMode(pipParams()) }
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
    } else {
      hideSystemBars()
    }
  }

  override fun onResume() {
    super.onResume()
    // Back to full screen: the PiP window was expanded, not closed.
    leftPip = false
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
    playerView.controllerShowTimeoutMs = CONTROLLER_TIMEOUT_MS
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
    playerView.controllerShowTimeoutMs = 0
    playerView.showController()
    button.visibility = View.VISIBLE
    button.requestFocus()
    handler.post(autoNext)
  }

  private fun cancelAutoNext(): Boolean {
    if (!counting) return false
    handler.removeCallbacks(autoNext)
    counting = false
    countdown = 0
    playerView.controllerShowTimeoutMs = CONTROLLER_TIMEOUT_MS
    nextButton?.text = "Sonraki bölüm"
    return true
  }

  /** Progressive seek acceleration when holding DPAD_LEFT / DPAD_RIGHT: 10s -> 20s -> 30s -> 60s. */
  private fun seekStepMs(repeatCount: Int): Long = when {
    repeatCount < 3 -> 10_000L
    repeatCount < 6 -> 20_000L
    repeatCount < 10 -> 30_000L
    else -> 60_000L
  }

  private fun performAcceleratedSeek(forward: Boolean, repeatCount: Int) {
    val exo = player ?: return
    if (tvControls && !exo.isCurrentMediaItemSeekable) {
      isHoldingSeek = false
      playerView.showController()
      return
    }
    val stepMs = seekStepMs(repeatCount)
    val delta = if (forward) stepMs else -stepMs
    val duration = exo.duration
    val target = ((pendingSeekMs ?: exo.currentPosition) + delta).let { pos ->
      if (duration != C.TIME_UNSET && duration > 0) pos.coerceIn(0L, duration) else pos.coerceAtLeast(0L)
    }
    // One decoder flush and one HLS request on release, even on a long hold.
    // A timeout covers remotes that drop ACTION_UP.
    if (tvControls) {
      pendingSeekMs = target
      handler.removeCallbacks(commitSeek)
      handler.postDelayed(commitSeek, 650L)
    } else {
      exo.seekTo(target)
    }

    val stepSec = stepMs / 1_000L
    seekBadge?.apply {
      text = when {
        tvControls -> android.text.format.DateUtils.formatElapsedTime(target / 1000L)
        forward -> "+${stepSec} sn »"
        else -> "« -${stepSec} sn"
      }
      visibility = View.VISIBLE
    }
    handler.removeCallbacks(hideSeekBadge)
    handler.postDelayed(hideSeekBadge, SEEK_BADGE_HIDE_MS)
    playerView.showController()
    if (tvControls) playPauseButton?.requestFocus()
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

  private var nightMode = false
  private var nightFx: DynamicsProcessing? = null

  /**
   * Gece modu: tek bantlı sıkıştırıcı yüksek sesleri kısar, kazanç konuşmaları
   * öne çıkarır, sınırlayıcı patlamaları keser (web oynatıcısındaki gibi).
   * Android 9 öncesinde yok; bir cihaz desteklemezse sessizce atlanır.
   */
  private fun attachNightMode(sessionId: Int) {
    if (!nightMode || Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
    nightFx = runCatching {
      val config = DynamicsProcessing.Config.Builder(
        DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
        2, false, 0, true, 1, false, 0, true,
      ).build()
      // inUse, cutoff Hz, attack ms, release ms, ratio, threshold dB, knee dB,
      // noise gate dB, expander ratio, pre gain dB, post gain dB
      config.setMbcBandAllChannelsTo(0, DynamicsProcessing.MbcBand(true, 20_000f, 5f, 250f, 4f, -30f, 6f, -90f, 1f, 0f, 9f))
      // inUse, enabled, link group, attack ms, release ms, ratio, threshold dB, post gain dB
      config.setLimiterAllChannelsTo(DynamicsProcessing.Limiter(true, true, 0, 1f, 60f, 10f, -3f, 0f))
      DynamicsProcessing(0, sessionId, config).apply { enabled = true }
    }.getOrNull()
  }

  private fun createPlayer() {
    // The buffer lives in the app's Java heap, next to the proxy's own read-ahead. Two minutes
    // of 1080p is over 100 MB: TV boxes and sticks (128–256 MB heap) spent their time in
    // garbage collection, which shows as a picture that freezes while the sound goes on.
    val activityManager = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    val smallHeap = tvControls || activityManager == null || activityManager.isLowRamDevice || activityManager.memoryClass <= SMALL_HEAP_MB ||
      packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    val targetBytes = when {
      tvControls -> ((activityManager?.memoryClass ?: 128) / 5).coerceIn(16, 32) * 1024 * 1024
      smallHeap -> SMALL_HEAP_BUFFER_BYTES
      else -> C.LENGTH_UNSET
    }
    val loadControl = DefaultLoadControl.Builder()
      .setBufferDurationsMs(
        if (smallHeap) 15_000 else 30_000,
        if (smallHeap) 50_000 else 120_000,
        // Start a little later and, after a stall, wait for a real cushion: a short buffer
        // on a slow connection meant play two seconds, stall, play two seconds, stall.
        2_500,
        8_000,
      )
      .setTargetBufferBytes(targetBytes)
      .setPrioritizeTimeOverSizeThresholds(false)
      .build()
    // A hardware decoder that fails to start hands over to the next one instead of ending playback.
    val renderers = DefaultRenderersFactory(this).setEnableDecoderFallback(true)
    val http = DefaultHttpDataSource.Factory()
      .setAllowCrossProtocolRedirects(true)
      .setConnectTimeoutMs(15_000)
      .setReadTimeoutMs(30_000)
    val exo = ExoPlayer.Builder(this, renderers)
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
    else if (tvControls && (activityManager?.isLowRamDevice == true || (activityManager?.memoryClass ?: 128) <= SMALL_HEAP_MB)) {
      params.setMaxVideoSize(1920, 1080)
    }
    exo.trackSelectionParameters = params.build()
    if (nightMode && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      // Our own session id, so the effect is attached before the first sound.
      val session = (getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.generateAudioSessionId()
      if (session != null && session > 0) {
        exo.setAudioSessionId(session)
        attachNightMode(session)
      }
    }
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
    handler.removeCallbacks(commitSeek)
    pendingSeekMs = null
    isHoldingSeek = false
    val exo = player ?: return
    index = i
    retriedSame = false
    sourceButton?.text = sourceLabel()
    subtitleView?.text = sources.getOrNull(i)?.label.orEmpty()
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
    if (event.action == KeyEvent.ACTION_UP &&
      (event.keyCode == KeyEvent.KEYCODE_DPAD_LEFT || event.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) &&
      isHoldingSeek
    ) {
      handler.removeCallbacks(commitSeek)
      commitSeek.run()
      return true
    }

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
      if (tvControls) {
        when (event.keyCode) {
          KeyEvent.KEYCODE_BACK -> if (playerView.isControllerFullyVisible) {
            playerView.hideController()
            return true
          }
          KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> if (!playerView.isControllerFullyVisible) {
            playerView.showController()
            playPauseButton?.requestFocus()
            if (event.repeatCount == 0) playPauseButton?.performClick()
            return true
          }
        }
      }
      // Holding DPAD Left/Right while watching (or continuing a hold) accelerates seeking:
      // 10s -> 20s -> 30s -> 60s.
      if ((!playerView.isControllerFullyVisible || isHoldingSeek || (tvControls && playPauseButton?.hasFocus() == true)) &&
        (event.keyCode == KeyEvent.KEYCODE_DPAD_LEFT || event.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT)
      ) {
        isHoldingSeek = true
        performAcceleratedSeek(forward = event.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT, repeatCount = event.repeatCount)
        return true
      }
      // Remote: OK / Up / Down bring up the controls and focus Play/Pause.
      if (!playerView.isControllerFullyVisible) {
        when (event.keyCode) {
          KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_DPAD_UP,
          KeyEvent.KEYCODE_DPAD_DOWN -> {
            playerView.showController()
            playPauseButton?.requestFocus()
            return true
          }
        }
      }
    }
    // The activity already routes keys through the focused PlayerView.
    return if (tvControls) super.dispatchKeyEvent(event)
    else playerView.dispatchKeyEvent(event) || super.dispatchKeyEvent(event)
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
    handler.removeCallbacks(commitSeek)
    pendingSeekMs = null
    isHoldingSeek = false
    cancelAutoNext()
    player?.pause()
    handler.removeCallbacks(reporter)
    handler.removeCallbacks(hideSeekBadge)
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
    handler.removeCallbacks(hideSeekBadge)
    if (pipReceiverRegistered) {
      runCatching { unregisterReceiver(pipReceiver) }
      pipReceiverRegistered = false
    }
    player?.release()
    player = null
    nightFx?.release()
    nightFx = null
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
    private const val PREF_FILL = "fill"
    /** Heap limit (MB) at or under which the player keeps a small buffer. */
    private const val SMALL_HEAP_MB = 192
    private const val SMALL_HEAP_BUFFER_BYTES = 48 * 1024 * 1024
    private const val ACTION_PIP_TOGGLE = "com.ozgurceizle.app.PIP_TOGGLE"
    private const val REPORT_INTERVAL_MS = 5_000L
    private const val REFRESH_AFTER_MS = 60_000L
    private const val AUTO_NEXT_SECONDS = 8
    private const val CONTROLLER_TIMEOUT_MS = 5_000
    private const val SEEK_BADGE_HIDE_MS = 1_200L
    private val RETRYABLE = setOf(
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW,
    )
  }
}
