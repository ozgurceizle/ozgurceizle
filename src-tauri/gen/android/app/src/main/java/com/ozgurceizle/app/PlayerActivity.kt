package com.ozgurceizle.app

import android.app.Activity
import android.app.ActivityManager
import android.app.Dialog
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.Icon
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.media.AudioManager
import android.media.MediaCodecList
import android.media.audiofx.DynamicsProcessing
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.util.Rational
import android.util.TypedValue
import android.view.GestureDetector
import android.view.Gravity
import android.view.KeyEvent
import android.view.LayoutInflater
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowManager
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ImageButton
import android.widget.ListView
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import java.util.Locale
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.ForwardingRenderer
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.text.TextOutput
import androidx.media3.exoplayer.upstream.DefaultBandwidthMeter
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit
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
 *
 * Devices are split into three tiers (see [Tier]): a weak stick, a regular
 * Android TV and a phone each get their own buffer and resolution limits, and
 * a dropped-frame guard lowers the resolution when the decoder cannot keep up.
 * On a TV remote, Up opens the audio / subtitle chooser, Down the episode list
 * (or the source menu) and INFO a small statistics overlay. Log tag `OzPlayer`
 * carries the tier, time to first frame and seek timings for `adb logcat -s OzPlayer`.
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
  /** Every episode of the series in play order (empty for films); the page opens the one picked. */
  private var episodes: List<Episode> = emptyList()
  /** Position of the playing episode in [episodes], or -1. */
  private var episodeIndex = -1

  /** Device class, chosen once in [createPlayer]. */
  private var tier = Tier.PHONE
  /** Height limit from the tier, the hardware decoders and the user's setting (0 = none). */
  private var baseCapHeight = 0
  /** Extra height limit set by the dropped-frame guard (0 = none). */
  private var guardCapHeight = 0

  /** The chooser or menu on screen, dismissed when the activity goes away. */
  private var activeDialog: Dialog? = null
  private var statsView: TextView? = null

  // Network recovery: the same source is retried with backoff before the next one takes over.
  private var connectivity: ConnectivityManager? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var networkRetries = 0
  private var waitingForNetwork = false
  private var retryScheduled = false
  private var retryPositionMs = 0L
  private var toldWaitingForNetwork = false
  private val retrySame = Runnable {
    retryScheduled = false
    waitingForNetwork = false
    val exo = player ?: return@Runnable
    exo.prepare()
    if (exo.isCurrentMediaItemLive || retryPositionMs <= 0L) exo.seekToDefaultPosition() else exo.seekTo(retryPositionMs)
    // In the background the player stays paused (onStop); it resumes with the activity.
    if (!stopped) exo.play()
  }

  // Timings for `adb logcat -s OzPlayer`.
  private var ttffStartedAt = 0L
  private var seekStartedAt = 0L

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
    pendingSeekMs?.let { target ->
      player?.let { exo ->
        seekStartedAt = SystemClock.elapsedRealtime()
        exo.seekTo(target)
      }
    }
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
  private data class Episode(val title: String, val season: Int)

  /**
   * Device classes. A weak stick (Mi TV Stick and the like: little memory, a 720p or
   * 1080p panel) keeps a short buffer and at most 1080p; other TVs get a roomier buffer.
   */
  private enum class Tier(val label: String) { MISTICK("mistick"), ANDROID_TV("androidtv"), PHONE("phone") }

  /** One row of a chooser: a section title (not selectable) or an item. */
  private sealed class Row {
    class Header(val text: String) : Row()
    /** [keepOpen]: the list stays up after the pick and is rebuilt (steppers such as subtitle timing). */
    class Item(val text: String, val isChecked: Boolean, val keepOpen: Boolean = false, val onPick: () -> Unit) : Row()
  }

  // Dropped-frame guard: decoder counters sampled every GUARD_TICK_MS while playing.
  private data class FrameSample(val at: Long, val rendered: Int, val dropped: Int)
  private val frameSamples = ArrayDeque<FrameSample>()
  /** When the counters were first read for the current window (elapsedRealtime). */
  private var frameWindowStartedAt = 0L
  private var lastRendered = -1
  private var lastDropped = -1
  /** When the guard last saw a bad window or changed the limit (elapsedRealtime). */
  private var guardQuietSince = 0L
  private lateinit var bandwidthMeter: DefaultBandwidthMeter
  private var guardToastShown = false
  private val guardTick = object : Runnable {
    override fun run() {
      checkDroppedFrames()
      handler.postDelayed(this, GUARD_TICK_MS)
    }
  }

  // Statistics overlay: refreshed every second while shown.
  private var statsRenderedAt = 0L
  private var statsRenderedCount = -1
  private var statsFps = 0f
  private val statsTick = object : Runnable {
    override fun run() {
      updateStats()
      handler.postDelayed(this, STATS_TICK_MS)
    }
  }

  /** Controls hide after this long: longer on a TV, where they are read from the sofa. */
  private val controllerTimeoutMs: Int by lazy { if (tvControls) CONTROLLER_TIMEOUT_TV_MS else CONTROLLER_TIMEOUT_PHONE_MS }

  // Subtitle timing: read by the text renderers on the playback thread.
  private val subtitleDelay = SubtitleDelay()

  // Sleep timer: a deadline (elapsedRealtime, 0 = none) or "stop when this title ends".
  private var sleepDeadline = 0L
  private var sleepMinutesChosen = 0
  private var sleepAtEnd = false
  private var sleepFadeStep = 0
  private var sleepFadeFrom = 1f
  private val sleepExpire = Runnable { startSleepFade() }
  private val sleepFade = object : Runnable {
    override fun run() {
      val exo = player ?: return
      sleepFadeStep++
      if (sleepFadeStep >= SLEEP_FADE_STEPS) {
        finishSleep()
        return
      }
      exo.volume = sleepFadeFrom * (1f - sleepFadeStep.toFloat() / SLEEP_FADE_STEPS)
      handler.postDelayed(this, SLEEP_FADE_MS / SLEEP_FADE_STEPS)
    }
  }

  // Intro / credits marks from the page (ms, C.TIME_UNSET = unknown).
  private var introStartMs = C.TIME_UNSET
  private var introEndMs = C.TIME_UNSET
  private var creditsStartMs = C.TIME_UNSET
  /** The credits already started the countdown (or the sleep stop) once; a seek back before them re-arms it. */
  private var creditsHandled = false
  private var skipIntroButton: Button? = null
  /** The next episode's stream was asked for (at 90 %), once per player. */
  private var prefetchRequested = false
  /** Twice a second while on screen: skip-intro button, credits, next-episode prefetch. */
  private val positionTick = object : Runnable {
    override fun run() {
      checkPosition()
      handler.postDelayed(this, POSITION_TICK_MS)
    }
  }

  // Phone gestures (never on a TV).
  private var gestureDetector: GestureDetector? = null
  private var seekLeftView: TextView? = null
  private var seekRightView: TextView? = null
  private var levelBox: View? = null
  private var levelIcon: ImageView? = null
  private var levelFill: View? = null
  private var levelTrack: View? = null
  private var levelText: TextView? = null
  private var speedPill: View? = null
  private var unlockButton: ImageButton? = null
  /** Double-tap seek streak: taps within [DOUBLE_TAP_STREAK_MS] keep adding 10 s in one direction. */
  private var seekStreakForward = false
  private var seekStreakSeconds = 0
  private var seekStreakUntil = 0L
  /** The current touch was already used (a streak tap, a swipe, a long press). */
  private var touchConsumed = false
  /** Vertical swipe in progress: 1 = brightness (left half), 2 = volume (right half), 0 = none. */
  private var swipeMode = SWIPE_NONE
  private var swipeStartLevel = 0f
  private var volumeLevel = 0f
  private var audioManager: AudioManager? = null
  /** Speed to go back to when a long press (2×) ends; null while not held. */
  private var speedBeforeHold: Float? = null
  /** Screen lock: gestures and controls off until unlocked. */
  private var locked = false
  /** Rotated to portrait with the rotate button (this session only). */
  private var portrait = false
  private val hideSeekRipple = Runnable {
    seekLeftView?.visibility = View.GONE
    seekRightView?.visibility = View.GONE
    seekStreakSeconds = 0
  }
  private val hideLevel = Runnable { levelBox?.visibility = View.GONE }
  private val hideUnlock = Runnable { unlockButton?.visibility = View.GONE }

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
    episodes = parseEpisodes(payload.optJSONArray("episodes"))
    episodeIndex = payload.optInt("episodeIndex", -1).takeIf { it in episodes.indices } ?: -1
    introStartMs = secondsToMs(payload, "introStart")
    introEndMs = secondsToMs(payload, "introEnd")
    if (introStartMs == C.TIME_UNSET || introEndMs == C.TIME_UNSET || introEndMs - introStartMs < MIN_INTRO_MS) {
      introStartMs = C.TIME_UNSET
      introEndMs = C.TIME_UNSET
    }
    creditsStartMs = secondsToMs(payload, "creditsStart")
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
      controllerShowTimeoutMs = controllerTimeoutMs
      controllerAutoShow = true
      keepScreenOn = true
      setBackgroundColor(Color.BLACK)
    }
    setContentView(playerView)
    bindCustomControls()
    bindOverlay()
    if (!tvControls) setUpGestures()
    if (tvControls) {
      // Back hides the controls first; on Android 16+ that goes through a back callback, not a key event.
      playerView.setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { visibility ->
        tvControllerShown = visibility == View.VISIBLE
        updateBackCallback()
      })
    }

    createPlayer()
    if (supportsPip) {
      ContextCompat.registerReceiver(this, pipReceiver, IntentFilter(ACTION_PIP_TOGGLE), ContextCompat.RECEIVER_NOT_EXPORTED)
      pipReceiverRegistered = true
    }
    registerNetworkCallback()
    play(index, startMs = (payload.optDouble("startAt", 0.0) * 1000).toLong())
    updatePip()
    // Sleep timer carried over from the app (minutes left, or stop at the end).
    val sleepMinutes = payload.optDouble("sleepMinutes", 0.0)
    if (payload.optBoolean("sleepAtEnd", false)) {
      sleepAtEnd = true
    } else if (!sleepMinutes.isNaN() && sleepMinutes > 0.0) {
      armSleep((sleepMinutes * 60_000).toLong(), sleepMinutes.toInt().coerceAtLeast(1))
    }
  }

  /** Optional "seconds" field of the payload in ms; C.TIME_UNSET when missing or not positive. */
  private fun secondsToMs(payload: JSONObject, key: String): Long {
    if (!payload.has(key) || payload.isNull(key)) return C.TIME_UNSET
    val seconds = payload.optDouble(key, Double.NaN)
    return if (seconds.isNaN() || seconds < 0.0) C.TIME_UNSET else (seconds * 1000).toLong()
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

    // Menu (sleep timer, subtitle timing, sources, statistics): the only way in on remotes without MENU.
    playerView.findViewById<ImageButton>(R.id.player_menu_btn)?.setOnClickListener { showSourceMenu() }

    // Phone layout only (the TV layout has neither).
    playerView.findViewById<ImageButton>(R.id.player_lock_btn)?.setOnClickListener { setLocked(true) }
    playerView.findViewById<ImageButton>(R.id.player_rotate_btn)?.setOnClickListener { togglePortrait() }
  }

  /** Feedback layer over the video (`player_gesture_overlay.xml`), under the controls. */
  private fun bindOverlay() {
    val overlay = playerView.overlayFrameLayout ?: return
    val layer = LayoutInflater.from(this).inflate(R.layout.player_gesture_overlay, overlay, false)
    overlay.addView(layer)
    seekLeftView = layer.findViewById(R.id.gesture_seek_left)
    seekRightView = layer.findViewById(R.id.gesture_seek_right)
    levelBox = layer.findViewById(R.id.gesture_level_box)
    levelIcon = layer.findViewById(R.id.gesture_level_icon)
    levelTrack = layer.findViewById(R.id.gesture_level_track)
    levelFill = layer.findViewById(R.id.gesture_level_fill)
    levelText = layer.findViewById(R.id.gesture_level_text)
    speedPill = layer.findViewById(R.id.gesture_speed_pill)
    unlockButton = layer.findViewById<ImageButton>(R.id.gesture_unlock_btn)?.apply {
      setOnClickListener { setLocked(false) }
    }
    skipIntroButton = layer.findViewById<Button>(R.id.player_skip_intro_btn)?.apply {
      setOnClickListener { skipIntro() }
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
    playerView.useController = !isInPictureInPictureMode && !locked
    if (isInPictureInPictureMode) {
      playerView.hideController()
      dismissActiveDialog()
      if (statsView != null) toggleStats()
      endTouchGesture()
      handler.removeCallbacks(hideSeekRipple)
      hideSeekRipple.run()
      handler.removeCallbacks(hideUnlock)
      hideUnlock.run()
      skipIntroButton?.visibility = View.GONE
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

  /**
   * Source switcher (playback continues from the same second) plus the statistics
   * overlay toggle. Opened by the source button, MENU, and Down for films.
   */
  private fun showSourceMenu() {
    val rows = mutableListOf<Row>()
    if (sources.size > 1) {
      rows += Row.Header("Kaynak")
      sources.forEachIndexed { i, s ->
        rows += Row.Item(s.label.ifBlank { "Kaynak ${i + 1}" }, i == index) {
          val exo = player
          if (i != index && exo != null) {
            startIndexForRefresh = i
            play(i, exo.currentPosition)
          }
        }
      }
    }
    rows += Row.Header("Oynatma")
    rows += Row.Item("Uyku zamanlayıcısı · ${sleepStateLabel()}", false) { showSleepMenu() }
    rows += Row.Item("Altyazı zamanlaması · ${subtitleDelayLabel()}", false) { showSubtitleDelayMenu() }
    rows += Row.Header("Diğer")
    rows += Row.Item("Yayın istatistikleri", statsView != null) { toggleStats() }
    showChoices("Menü", rows)
  }

  // ---------------------------------------------------------------- sleep timer

  private fun sleepStateLabel(): String = when {
    sleepAtEnd -> if (episodes.isNotEmpty() || nextTitle != null) "bölüm bitince" else "film bitince"
    sleepDeadline > 0L -> {
      val left = ((sleepDeadline - SystemClock.elapsedRealtime()).coerceAtLeast(0L) + 59_999L) / 60_000L
      "$left dk kaldı"
    }
    else -> "kapalı"
  }

  /** Same choices as the web player's sleep menu (web `sleep.ts`). */
  private fun showSleepMenu() {
    val rows = mutableListOf<Row>()
    val timed = sleepDeadline > 0L
    rows += Row.Item("Kapalı", !timed && !sleepAtEnd) {
      if (timed || sleepAtEnd) {
        cancelSleep()
        MainActivity.reportSleep("off", 0.0)
        Toast.makeText(this, "Uyku zamanlayıcısı kapatıldı", Toast.LENGTH_SHORT).show()
      }
    }
    for (minutes in SLEEP_MINUTES) {
      rows += Row.Item("$minutes dakika sonra durdur", timed && sleepMinutesChosen == minutes) {
        cancelSleep()
        armSleep(minutes * 60_000L, minutes)
        MainActivity.reportSleep("time", minutes.toDouble())
        Toast.makeText(this, "Uyku zamanlayıcısı: $minutes dakika", Toast.LENGTH_SHORT).show()
      }
    }
    val endLabel = if (episodes.isNotEmpty() || nextTitle != null) "Bu bölüm bitince durdur" else "Film bitince durdur"
    rows += Row.Item(endLabel, sleepAtEnd) {
      cancelSleep()
      sleepAtEnd = true
      MainActivity.reportSleep("end", 0.0)
      Toast.makeText(this, "Uyku zamanlayıcısı: bitince durur", Toast.LENGTH_SHORT).show()
    }
    showChoices("Uyku zamanlayıcısı · ${sleepStateLabel()}", rows)
  }

  private fun armSleep(delayMs: Long, minutes: Int) {
    handler.removeCallbacks(sleepExpire)
    sleepAtEnd = false
    sleepMinutesChosen = minutes
    sleepDeadline = SystemClock.elapsedRealtime() + delayMs.coerceAtLeast(0L)
    handler.postDelayed(sleepExpire, delayMs.coerceAtLeast(0L))
  }

  /** Turns the timer off; a fade in progress stops and the volume comes back. */
  private fun cancelSleep() {
    handler.removeCallbacks(sleepExpire)
    if (sleepFadeStep > 0) {
      handler.removeCallbacks(sleepFade)
      sleepFadeStep = 0
      player?.volume = sleepFadeFrom
    }
    sleepDeadline = 0L
    sleepMinutesChosen = 0
    sleepAtEnd = false
  }

  /** Time is up (or the credits began with "stop at the end"): fade out over 10 s, then pause. */
  private fun startSleepFade() {
    val exo = player ?: return
    if (sleepFadeStep > 0) return
    sleepDeadline = 0L
    if (!exo.playWhenReady) {
      finishSleep()
      return
    }
    sleepFadeFrom = exo.volume
    sleepFadeStep = 0
    handler.removeCallbacks(sleepFade)
    // The first step runs at once; sleepFadeStep > 0 from then on marks a fade in progress.
    sleepFade.run()
  }

  private fun finishSleep() {
    handler.removeCallbacks(sleepFade)
    handler.removeCallbacks(sleepExpire)
    val exo = player
    exo?.pause()
    // Full volume again for whoever presses play next.
    if (sleepFadeStep > 0) exo?.volume = sleepFadeFrom
    sleepFadeStep = 0
    sleepDeadline = 0L
    sleepMinutesChosen = 0
    sleepAtEnd = false
    cancelAutoNext()
    reportProgress()
    MainActivity.reportSleep("off", 0.0)
    if (!isFinishing) Toast.makeText(this, "Uyku zamanlayıcısı: oynatma durduruldu", Toast.LENGTH_LONG).show()
    if (!inPip) playerView.showController()
  }

  // ---------------------------------------------------------------- subtitle timing

  private fun subtitleDelayLabel(): String {
    val us = subtitleDelay.us
    if (us == 0L) return "0 sn"
    return String.format(TURKISH, "%+.2f sn", us / 1_000_000.0)
  }

  /** −/+ 0.25 s steps, applied live by [DelayedTextRenderer]; the panel stays open between steps. */
  private fun showSubtitleDelayMenu() {
    showChoices({ "Altyazı zamanlaması: ${subtitleDelayLabel()}" }) {
      listOf(
        Row.Header("Altyazı sesten önce geliyorsa geciktir"),
        Row.Item("Geciktir  (+0,25 sn)", false, keepOpen = true) { stepSubtitleDelay(SUBTITLE_STEP_US) },
        Row.Item("Öne al  (−0,25 sn)", false, keepOpen = true) { stepSubtitleDelay(-SUBTITLE_STEP_US) },
        Row.Item("Sıfırla", subtitleDelay.us == 0L, keepOpen = true) { subtitleDelay.us = 0L },
      )
    }
  }

  private fun stepSubtitleDelay(deltaUs: Long) {
    subtitleDelay.us = (subtitleDelay.us + deltaUs).coerceIn(-MAX_SUBTITLE_DELAY_US, MAX_SUBTITLE_DELAY_US)
  }

  // ---------------------------------------------------------------- intro, credits, prefetch

  /** Twice a second: the skip-intro button, the credits countdown and the next-episode prefetch. */
  private fun checkPosition() {
    val exo = player ?: return
    val position = exo.currentPosition
    val duration = exo.duration
    // Skip intro: shown while inside the marked intro (not in its last second).
    val inIntro = introStartMs != C.TIME_UNSET && !inPip && !counting && !locked &&
      position >= introStartMs && position < introEndMs - 1_000L
    skipIntroButton?.let { button ->
      if (inIntro && button.visibility != View.VISIBLE) {
        button.visibility = View.VISIBLE
        // On a TV it takes the focus, so OK skips; the controls stay as they are.
        if (tvControls && !playerView.isControllerFullyVisible && activeDialog == null) button.requestFocus()
      } else if (!inIntro && button.visibility == View.VISIBLE) {
        val hadFocus = button.hasFocus()
        button.visibility = View.GONE
        if (hadFocus && playerView.isControllerFullyVisible) playPauseButton?.requestFocus()
      }
    }
    if (duration == C.TIME_UNSET || duration <= 0L) return
    // Credits: start the next-episode countdown (or the sleep stop) here instead of at the end.
    if (creditsStartMs != C.TIME_UNSET && creditsStartMs < duration) {
      if (position < creditsStartMs - CREDITS_REARM_MS) {
        creditsHandled = false
      } else if (!creditsHandled && position >= creditsStartMs && exo.isPlaying) {
        creditsHandled = true
        when {
          sleepAtEnd -> startSleepFade()
          nextTitle != null -> startAutoNext()
        }
      }
    }
    // Next episode: let the page resolve its stream ahead of time.
    if (!prefetchRequested && nextTitle != null && position * 100 >= duration * PREFETCH_AT_PERCENT) {
      prefetchRequested = true
      MainActivity.requestPrefetchNext()
    }
  }

  private fun skipIntro() {
    val exo = player ?: return
    if (introEndMs == C.TIME_UNSET) return
    seekStartedAt = SystemClock.elapsedRealtime()
    exo.seekTo(introEndMs)
    skipIntroButton?.visibility = View.GONE
    if (tvControls && playerView.isControllerFullyVisible) playPauseButton?.requestFocus()
  }

  /** Down on the remote: the series' episodes, or the source menu for a film. */
  private fun showEpisodesOrMenu() {
    if (episodes.size < 2) {
      showSourceMenu()
      return
    }
    val rows = mutableListOf<Row>()
    val seasons = episodes.map { it.season }.distinct().size
    var lastSeason = Int.MIN_VALUE
    episodes.forEachIndexed { i, ep ->
      if (seasons > 1 && ep.season != lastSeason) {
        rows += Row.Header("${ep.season}. Sezon")
        lastSeason = ep.season
      }
      rows += Row.Item(ep.title, i == episodeIndex) { if (i != episodeIndex) openEpisode(i) }
    }
    showChoices("Bölümler", rows)
  }

  /** Hands the picked episode over to the page, which opens it in a new player (like [goNext]). */
  private fun openEpisode(i: Int) {
    val episode = episodes.getOrNull(i) ?: return
    cancelAutoNext()
    reportProgress()
    Toast.makeText(this, "Bölüm açılıyor: ${episode.title}", Toast.LENGTH_SHORT).show()
    MainActivity.requestEpisode(i)
    finish()
  }

  /** Up on the remote: audio and subtitle tracks of the current source. The video keeps playing. */
  private fun showTrackChooser() {
    val exo = player ?: return
    val rows = mutableListOf<Row>()
    val audio = mutableListOf<Row.Item>()
    val text = mutableListOf<Row.Item>()
    var textSelected = false
    for (group in exo.currentTracks.groups) {
      val type = group.type
      if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT) continue
      for (t in 0 until group.length) {
        if (!group.isTrackSupported(t)) continue
        val format = group.getTrackFormat(t)
        val selected = group.isTrackSelected(t)
        val override = TrackSelectionOverride(group.mediaTrackGroup, t)
        if (type == C.TRACK_TYPE_AUDIO) {
          audio += Row.Item(trackLabel(format, "Ses ${audio.size + 1}", audio = true), selected) {
            player?.let { p ->
              p.trackSelectionParameters = p.trackSelectionParameters.buildUpon().setOverrideForType(override).build()
            }
          }
        } else {
          if (selected) textSelected = true
          text += Row.Item(trackLabel(format, "Altyazı ${text.size + 1}", audio = false), selected) {
            player?.let { p ->
              p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                .setOverrideForType(override)
                .build()
            }
          }
        }
      }
    }
    if (audio.isNotEmpty()) {
      rows += Row.Header("Ses")
      rows += audio
    }
    rows += Row.Header("Altyazı")
    rows += Row.Item("Kapalı", !textSelected) {
      player?.let { p ->
        p.trackSelectionParameters = p.trackSelectionParameters.buildUpon()
          .clearOverridesOfType(C.TRACK_TYPE_TEXT)
          .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
          .build()
      }
    }
    rows += text
    rows += Row.Item("Altyazı zamanlaması · ${subtitleDelayLabel()}", false) { showSubtitleDelayMenu() }
    showChoices("Ses ve altyazı", rows)
  }

  /** "Türkçe · 5.1" style name of an audio or subtitle track. */
  private fun trackLabel(format: Format, fallback: String, audio: Boolean): String {
    val language = format.language?.takeIf { it.isNotBlank() && it != C.LANGUAGE_UNDETERMINED }?.let { tag ->
      Locale.forLanguageTag(tag).getDisplayLanguage(TURKISH).takeIf { it.isNotBlank() && it != tag }
        ?.replaceFirstChar { it.titlecase(TURKISH) }
    }
    val name = format.label?.takeIf { it.isNotBlank() } ?: language ?: fallback
    val extra = mutableListOf<String>()
    if (language != null && name != language) extra += language
    if (audio) {
      when (format.channelCount) {
        1 -> extra += "Mono"
        2 -> extra += "Stereo"
        6 -> extra += "5.1"
        8 -> extra += "7.1"
      }
    } else if (format.selectionFlags and C.SELECTION_FLAG_FORCED != 0) {
      extra += "zorunlu"
    }
    return if (extra.isEmpty()) name else "$name · ${extra.joinToString(" · ")}"
  }

  /**
   * A big-row list over the video, built for the remote: a side panel on TVs, a
   * centred box on phones. Picking a row runs it and closes the list.
   */
  private fun showChoices(title: String, rows: List<Row>) = showChoices({ title }) { rows }

  /** Like the above; [titleOf] and [rowsOf] are read again after a [Row.Item.keepOpen] pick. */
  private fun showChoices(titleOf: () -> String, rowsOf: () -> List<Row>) {
    if (isFinishing || inPip || locked) return
    dismissActiveDialog()
    var rows = rowsOf()
    val dialog = Dialog(this)
    dialog.requestWindowFeature(Window.FEATURE_NO_TITLE)
    dialog.setContentView(R.layout.player_choice_dialog)
    val titleView = dialog.findViewById<TextView>(R.id.choice_title)
    titleView.text = titleOf()
    val list = dialog.findViewById<ListView>(R.id.choice_list)
    val inflater = LayoutInflater.from(this)
    val adapter = object : BaseAdapter() {
      override fun getCount() = rows.size
      override fun getItem(position: Int) = rows[position]
      override fun getItemId(position: Int) = position.toLong()
      override fun getViewTypeCount() = 2
      override fun getItemViewType(position: Int) = if (rows[position] is Row.Header) 0 else 1
      override fun areAllItemsEnabled() = false
      override fun isEnabled(position: Int) = rows[position] is Row.Item
      override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
        val row = rows[position]
        val layout = if (row is Row.Header) R.layout.player_choice_header else R.layout.player_choice_row
        val view = (convertView ?: inflater.inflate(layout, parent, false)) as TextView
        when (row) {
          is Row.Header -> view.text = row.text
          is Row.Item -> {
            view.text = if (row.isChecked) "✓  ${row.text}" else "    ${row.text}"
            view.setTypeface(null, if (row.isChecked) Typeface.BOLD else Typeface.NORMAL)
          }
        }
        return view
      }
    }
    list.adapter = adapter
    list.setOnItemClickListener { _, _, position, _ ->
      val row = rows.getOrNull(position) as? Row.Item ?: return@setOnItemClickListener
      if (row.keepOpen) {
        row.onPick()
        rows = rowsOf()
        titleView.text = titleOf()
        adapter.notifyDataSetChanged()
        if (position < rows.size) list.setSelection(position)
        return@setOnItemClickListener
      }
      dialog.dismiss()
      row.onPick()
    }
    dialog.setOnDismissListener {
      if (activeDialog === dialog) activeDialog = null
      hideSystemBars()
    }
    dialog.window?.apply {
      setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
      val metrics = resources.displayMetrics
      val margin = dp(24f)
      if (tvControls) {
        setLayout((metrics.widthPixels * 0.38f).toInt().coerceAtLeast(dp(320f)), metrics.heightPixels - 2 * margin)
        setGravity(Gravity.END or Gravity.CENTER_VERTICAL)
        attributes = attributes.apply { x = margin }
      } else {
        setLayout(minOf(metrics.widthPixels - 2 * margin, dp(480f)), (metrics.heightPixels * 0.8f).toInt())
        setGravity(Gravity.CENTER)
      }
      setDimAmount(0.35f)
    }
    activeDialog = dialog
    dialog.show()
    val checked = rows.indexOfFirst { it is Row.Item && it.isChecked }
      .takeIf { it >= 0 } ?: rows.indexOfFirst { it is Row.Item }
    if (checked >= 0) list.setSelection(checked)
    list.requestFocus()
  }

  private fun dismissActiveDialog() {
    val dialog = activeDialog ?: return
    activeDialog = null
    runCatching { dialog.dismiss() }
  }

  private fun dp(value: Float): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, resources.displayMetrics).toInt()

  /** Hands over to the page, which opens the next episode in a new player. */
  private fun goNext() {
    if (nextTitle == null) return
    handler.removeCallbacks(autoNext)
    counting = false
    countdown = 0
    playerView.controllerShowTimeoutMs = controllerTimeoutMs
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
    updateBackCallback()
  }

  private fun cancelAutoNext(): Boolean {
    if (!counting) return false
    handler.removeCallbacks(autoNext)
    counting = false
    countdown = 0
    playerView.controllerShowTimeoutMs = controllerTimeoutMs
    nextButton?.text = "Sonraki bölüm"
    updateBackCallback()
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
      seekStartedAt = SystemClock.elapsedRealtime()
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

  private fun parseEpisodes(arr: JSONArray?): List<Episode> {
    if (arr == null) return emptyList()
    return (0 until arr.length()).mapNotNull { i ->
      val o = arr.optJSONObject(i) ?: return@mapNotNull null
      Episode(o.optString("title").ifBlank { "${i + 1}. Bölüm" }, o.optInt("season", 1))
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

  /**
   * Weak stick, other TV or phone. A stick is a TV with little memory (low-RAM flag, a
   * heap of 192 MB or less, 2 GB of RAM or less) or a panel no wider than 1280 px.
   */
  private fun detectTier(activityManager: ActivityManager?): Tier {
    val isTv = tvControls || packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    if (!isTv) return Tier.PHONE
    if (activityManager == null) return Tier.MISTICK
    val memory = ActivityManager.MemoryInfo().also { activityManager.getMemoryInfo(it) }
    return if (activityManager.isLowRamDevice || activityManager.memoryClass <= SMALL_HEAP_MB ||
      memory.totalMem <= MISTICK_TOTAL_MEM_BYTES || displayWidthPx() <= MISTICK_DISPLAY_WIDTH_PX
    ) Tier.MISTICK else Tier.ANDROID_TV
  }

  /** Long side of the panel in physical pixels (the UI may be scaled down from it). */
  private fun displayWidthPx(): Int {
    @Suppress("DEPRECATION")
    val display = windowManager.defaultDisplay
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      val mode = display.mode
      return maxOf(mode.physicalWidth, mode.physicalHeight)
    }
    val metrics = android.util.DisplayMetrics()
    @Suppress("DEPRECATION")
    display.getRealMetrics(metrics)
    return maxOf(metrics.widthPixels, metrics.heightPixels)
  }

  private fun createPlayer() {
    // The buffer lives in the app's Java heap, next to the proxy's own read-ahead. Two minutes
    // of 1080p is over 100 MB: TV boxes and sticks (128–256 MB heap) spent their time in
    // garbage collection, which shows as a picture that freezes while the sound goes on.
    val activityManager = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    tier = detectTier(activityManager)
    val (minBufferMs, maxBufferMs, targetMb, backBufferMs) = when (tier) {
      // 24 MiB holds ~33 s at 6 Mbps. Spend it ahead of playback on 1 GB sticks.
      Tier.MISTICK -> listOf(30_000, 60_000, 24, 0)
      // Larger TVs can retain a short rewind window. Phones keep their heap budget.
      Tier.ANDROID_TV -> listOf(40_000, 75_000, 48, 5_000)
      Tier.PHONE -> listOf(30_000, 60_000, 35, 5_000)
    }
    val loadControl = DefaultLoadControl.Builder()
      .setBufferDurationsMs(
        minBufferMs,
        maxBufferMs,
        // Start a little later and, after a stall, wait for a real cushion: a short buffer
        // on a slow connection meant play two seconds, stall, play two seconds, stall.
        // Kept for every tier until device measurements (docs/perf) show a lower value holds.
        2_500,
        8_000,
      )
      .setTargetBufferBytes(targetMb * 1024 * 1024)
      .setPrioritizeTimeOverSizeThresholds(false)
      .setBackBuffer(backBufferMs, backBufferMs > 0)
      .build()
    val codecs = hardwareCodecs()
    // Resolution limit: the tier (a stick stays at 1080p), the hardware decoders and the user's setting.
    baseCapHeight = listOf(
      maxHeight,
      if (tier == Tier.MISTICK) 1080 else 0,
      codecs.maxHeight,
    ).filter { it > 0 }.minOrNull() ?: 0
    Log.i(
      LOG_TAG,
      "tier=${tier.label} memoryClass=${activityManager?.memoryClass} lowRam=${activityManager?.isLowRamDevice} " +
        "displayPx=${displayWidthPx()} hwMaxHeight=${codecs.maxHeight} hevcHw=${codecs.hevc} av1Hw=${codecs.av1} " +
        "cap=$baseCapHeight buffer=$minBufferMs/$maxBufferMs ms ${targetMb} MB back=$backBufferMs ms",
    )
    // A hardware decoder that fails to start hands over to the next one instead of ending playback.
    // Text renderers are wrapped so the subtitle timing setting shifts cues live.
    val delay = subtitleDelay
    val renderers = object : DefaultRenderersFactory(this) {
      override fun buildTextRenderers(
        context: Context,
        output: TextOutput,
        outputLooper: Looper,
        extensionRendererMode: Int,
        out: ArrayList<Renderer>,
      ) {
        val first = out.size
        super.buildTextRenderers(context, output, outputLooper, extensionRendererMode, out)
        for (i in first until out.size) out[i] = DelayedTextRenderer(out[i], delay)
      }
    }.setEnableDecoderFallback(true)
    val http = OkHttpDataSource.Factory(playbackClient)
    val retries = object : DefaultLoadErrorHandlingPolicy() {
      override fun getMinimumLoadableRetryCount(dataType: Int): Int =
        if (dataType == C.DATA_TYPE_MEDIA) 5 else super.getMinimumLoadableRetryCount(dataType)
    }
    bandwidthMeter = DefaultBandwidthMeter.Builder(this)
      .setInitialBitrateEstimate(if (tier == Tier.MISTICK) 4_000_000L else 6_000_000L)
      .build()
    val exo = ExoPlayer.Builder(this, renderers)
      .setLoadControl(loadControl)
      .setBandwidthMeter(bandwidthMeter)
      .setMediaSourceFactory(DefaultMediaSourceFactory(http).setLoadErrorHandlingPolicy(retries))
      .setSeekBackIncrementMs(10_000)
      .setSeekForwardIncrementMs(10_000)
      .build()
    // A height cap keeps weak phone connections on a lighter stream. When a
    // stream offers nothing under the cap, ExoPlayer still plays the lowest one.
    val params = exo.trackSelectionParameters.buildUpon()
      .setPreferredAudioLanguages("tr")
      .setPreferredTextLanguages("tr")
    if (baseCapHeight > 0) params.setMaxVideoSize(Int.MAX_VALUE, baseCapHeight)
    // HEVC / AV1 without a hardware decoder would fall to a software one, too slow for video:
    // prefer the formats the hardware plays. A preference, so a stream offering nothing else still plays.
    if (codecs.avc && (!codecs.hevc || !codecs.av1)) {
      val preferred = mutableListOf(MimeTypes.VIDEO_H264)
      if (codecs.hevc) preferred += MimeTypes.VIDEO_H265
      if (codecs.vp9) preferred += MimeTypes.VIDEO_VP9
      if (codecs.av1) preferred += MimeTypes.VIDEO_AV1
      params.setPreferredVideoMimeTypes(*preferred.toTypedArray())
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
        if (playbackState == Player.STATE_READY) {
          // Playing again: the next network failure gets its full set of retries.
          networkRetries = 0
          toldWaitingForNetwork = false
        }
        if (playbackState == Player.STATE_ENDED) {
          reportProgress()
          if (sleepAtEnd) {
            // "Stop at the end": no next episode.
            finishSleep()
          } else {
            startAutoNext()
          }
        }
      }
      override fun onRenderedFirstFrame() {
        val now = SystemClock.elapsedRealtime()
        if (ttffStartedAt > 0L) {
          Log.i(LOG_TAG, "ttff_ms=${now - ttffStartedAt} source=$index tier=${tier.label}")
          ttffStartedAt = 0L
        } else if (seekStartedAt > 0L) {
          Log.i(LOG_TAG, "seek_ms=${now - seekStartedAt}")
          seekStartedAt = 0L
        }
      }
    })
    exo.addAnalyticsListener(object : AnalyticsListener {
      override fun onVideoDecoderInitialized(
        eventTime: AnalyticsListener.EventTime,
        decoderName: String,
        initializedTimestampMs: Long,
        initializationDurationMs: Long,
      ) {
        // A new decoder starts its counters from zero: the guard starts a fresh window.
        resetFrameWindow()
        Log.i(LOG_TAG, "decoder=$decoderName init_ms=$initializationDurationMs")
      }
      override fun onDroppedVideoFrames(eventTime: AnalyticsListener.EventTime, droppedFrames: Int, elapsedMs: Long) {
        // Reported in bursts (or when playback stops): check now instead of waiting for the next tick.
        checkDroppedFrames()
      }
    })
    exo.playWhenReady = true
    playerView.player = exo
    player = exo
  }

  /** Applies the tier / codec / user limit together with the dropped-frame guard's. */
  private fun applyVideoCap() {
    val exo = player ?: return
    val cap = listOf(baseCapHeight, guardCapHeight).filter { it > 0 }.minOrNull() ?: 0
    val builder = exo.trackSelectionParameters.buildUpon()
    if (cap > 0) builder.setMaxVideoSize(Int.MAX_VALUE, cap) else builder.clearVideoSizeConstraints()
    exo.trackSelectionParameters = builder.build()
  }

  private fun resetFrameWindow() {
    // Time paused, buffering or switching decoders cannot qualify for an upshift.
    guardQuietSince = 0L
    frameSamples.clear()
    lastRendered = -1
    lastDropped = -1
  }

  /**
   * Dropped-frame guard: more than 5% of the frames of the last 10 s dropped lowers the
   * height limit one step (2160 → 1440 → 1080 → 720 → 480); a minute without trouble
   * lifts it one step again, never above the tier / codec limit.
   */
  private fun checkDroppedFrames() {
    val exo = player ?: return
    val now = SystemClock.elapsedRealtime()
    val counters = exo.videoDecoderCounters
    if (counters == null || !exo.isPlaying) {
      // Paused, buffering or seeking: those frames say nothing about the decoder.
      resetFrameWindow()
      return
    }
    counters.ensureUpdated()
    val rendered = counters.renderedOutputBufferCount
    val dropped = counters.droppedBufferCount
    if (lastRendered < 0 || rendered < lastRendered || dropped < lastDropped) {
      lastRendered = rendered
      lastDropped = dropped
      frameWindowStartedAt = now
      return
    }
    frameSamples.addLast(FrameSample(now, rendered - lastRendered, dropped - lastDropped))
    lastRendered = rendered
    lastDropped = dropped
    while (frameSamples.isNotEmpty() && now - frameSamples.first().at > GUARD_WINDOW_MS) frameSamples.removeFirst()
    val windowRendered = frameSamples.sumOf { it.rendered }
    val windowDropped = frameSamples.sumOf { it.dropped }
    val total = windowRendered + windowDropped
    // Judged by time covered, not by sample count: dropped-frame bursts add samples between ticks.
    val windowFull = now - frameWindowStartedAt >= GUARD_WINDOW_MS - GUARD_TICK_MS
    if (guardQuietSince == 0L) guardQuietSince = now
    if (windowFull && total >= GUARD_MIN_FRAMES && windowDropped * 100 > total * GUARD_DROP_PERCENT) {
      guardQuietSince = now
      val playing = exo.videoFormat?.height?.takeIf { it > 0 } ?: return
      val current = listOf(baseCapHeight, guardCapHeight, playing).filter { it > 0 }.minOrNull() ?: playing
      val lower = HEIGHT_STEPS.firstOrNull { it < current } ?: return
      guardCapHeight = lower
      resetFrameWindow()
      Log.i(LOG_TAG, "quality_guard down to ${lower}p dropped=$windowDropped/$total")
      applyVideoCap()
      if (!guardToastShown) {
        guardToastShown = true
        Toast.makeText(this, "Akıcı oynatma için kalite düşürüldü", Toast.LENGTH_SHORT).show()
      }
      return
    }
    if (guardCapHeight > 0 && windowFull && total >= GUARD_MIN_FRAMES &&
      now - guardQuietSince >= GUARD_RECOVER_MS) {
      guardQuietSince = now
      val higher = HEIGHT_STEPS.lastOrNull { it > guardCapHeight }
      guardCapHeight = if (higher == null || (baseCapHeight in 1..higher)) 0 else higher
      Log.i(LOG_TAG, "quality_guard up to ${if (guardCapHeight > 0) "${guardCapHeight}p" else "tier limit"}")
      applyVideoCap()
    }
  }

  /** What the device's hardware video decoders can do, read once per process. */
  private data class HardwareCodecs(val avc: Boolean, val hevc: Boolean, val vp9: Boolean, val av1: Boolean, val maxHeight: Int)

  private fun hardwareCodecs(): HardwareCodecs = cachedCodecs ?: scanHardwareCodecs().also { cachedCodecs = it }

  private fun scanHardwareCodecs(): HardwareCodecs {
    val found = mutableSetOf<String>()
    var maxHeight = 0
    val infos = runCatching { MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos }.getOrNull()
      ?: return HardwareCodecs(avc = false, hevc = false, vp9 = false, av1 = false, maxHeight = 0)
    for (info in infos) {
      if (info.isEncoder || !isHardware(info)) continue
      for (type in info.supportedTypes) {
        val mime = type.lowercase(Locale.ROOT)
        if (mime !in HW_VIDEO_MIMES) continue
        found += mime
        if (mime != MimeTypes.VIDEO_H264 && mime != MimeTypes.VIDEO_H265) continue
        val video = runCatching { info.getCapabilitiesForType(type).videoCapabilities }.getOrNull() ?: continue
        val best = SIZE_STEPS.firstOrNull { (w, h) -> runCatching { video.isSizeSupported(w, h) }.getOrDefault(false) }
        if (best != null) maxHeight = maxOf(maxHeight, best.second)
      }
    }
    return HardwareCodecs(
      avc = MimeTypes.VIDEO_H264 in found,
      hevc = MimeTypes.VIDEO_H265 in found,
      vp9 = MimeTypes.VIDEO_VP9 in found,
      av1 = MimeTypes.VIDEO_AV1 in found,
      maxHeight = maxHeight,
    )
  }

  private fun isHardware(info: android.media.MediaCodecInfo): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return info.isHardwareAccelerated
    val name = info.name.lowercase(Locale.ROOT)
    return !(name.startsWith("omx.google.") || name.startsWith("c2.android.") || name.startsWith("c2.google.") ||
      name.startsWith("omx.ffmpeg.") || name.contains(".sw.") || name.endsWith(".sw"))
  }

  /** INFO key or the menu item: a small overlay with what is playing and how well. */
  private fun toggleStats() {
    val shown = statsView
    if (shown != null) {
      handler.removeCallbacks(statsTick)
      (shown.parent as? ViewGroup)?.removeView(shown)
      statsView = null
      return
    }
    val overlay = playerView.overlayFrameLayout ?: return
    val view = TextView(this).apply {
      setBackgroundResource(R.drawable.player_stats_bg)
      setTextColor(Color.WHITE)
      typeface = Typeface.MONOSPACE
      setTextSize(TypedValue.COMPLEX_UNIT_SP, if (tvControls) 14f else 12f)
      val pad = dp(12f)
      setPadding(pad, pad, pad, pad)
      layoutParams = FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.WRAP_CONTENT,
        FrameLayout.LayoutParams.WRAP_CONTENT,
        Gravity.TOP or Gravity.START,
      ).apply { setMargins(dp(24f), dp(24f), 0, 0) }
    }
    overlay.addView(view)
    statsView = view
    statsRenderedCount = -1
    statsFps = 0f
    updateStats()
    handler.postDelayed(statsTick, STATS_TICK_MS)
  }

  private fun updateStats() {
    val view = statsView ?: return
    val exo = player ?: return
    val now = SystemClock.elapsedRealtime()
    val format = exo.videoFormat
    val counters = exo.videoDecoderCounters?.also { it.ensureUpdated() }
    val rendered = counters?.renderedOutputBufferCount ?: 0
    val dropped = counters?.droppedBufferCount ?: 0
    if (statsRenderedCount in 0..rendered && now > statsRenderedAt) {
      statsFps = (rendered - statsRenderedCount) * 1000f / (now - statsRenderedAt)
    }
    statsRenderedCount = rendered
    statsRenderedAt = now
    val resolution = if (format != null && format.width > 0) "${format.width}×${format.height}" else "—"
    val sourceFps = format?.frameRate?.takeIf { it > 0f }?.let { String.format(Locale.ROOT, "%.2f", it) } ?: "—"
    val videoBitrate = format?.bitrate?.takeIf { it != Format.NO_VALUE }?.let { mbps(it.toLong()) } ?: "—"
    val network = bandwidthMeter.bitrateEstimate.let { mbps(it) }
    val droppedPercent = if (rendered + dropped > 0) dropped * 100f / (rendered + dropped) else 0f
    val ahead = ((exo.bufferedPosition - exo.currentPosition).coerceAtLeast(0L)) / 1000f
    val cap = listOf(baseCapHeight, guardCapHeight).filter { it > 0 }.minOrNull()?.let { "${it}p" } ?: "yok"
    view.text = buildString {
      append("Çözünürlük  ").append(resolution).append('\n')
      append("Kare hızı   ").append(String.format(Locale.ROOT, "%.1f", statsFps)).append(" fps (kaynak ").append(sourceFps).append(")\n")
      append("Bit hızı    ").append(videoBitrate).append(" · ağ ").append(network).append('\n')
      append("Düşen kare  ").append(dropped).append(String.format(Locale.ROOT, " (%.1f%%)", droppedPercent)).append('\n')
      append("Tampon      ").append(String.format(Locale.ROOT, "%.1f", ahead)).append(" sn\n")
      append("Cihaz       ").append(tier.label).append(" · sınır ").append(cap)
    }
  }

  private fun mbps(bitsPerSecond: Long): String = String.format(Locale.ROOT, "%.1f Mb/s", bitsPerSecond / 1_000_000f)

  /** Watches the default network so a lost connection resumes the same source when it comes back. */
  private fun registerNetworkCallback() {
    val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        handler.post { onNetworkBack() }
      }
    }
    if (runCatching { cm.registerDefaultNetworkCallback(callback) }.isSuccess) {
      connectivity = cm
      networkCallback = callback
    }
  }

  private fun unregisterNetworkCallback() {
    val cm = connectivity ?: return
    val callback = networkCallback ?: return
    runCatching { cm.unregisterNetworkCallback(callback) }
    connectivity = null
    networkCallback = null
  }

  /** Connection back after a failure: pick up the same source at the same second right away. */
  private fun onNetworkBack() {
    if (player == null || (!waitingForNetwork && !retryScheduled)) return
    Log.i(LOG_TAG, "network back, resuming source=$index at ${retryPositionMs / 1000} s")
    networkRetries = 0
    handler.removeCallbacks(retrySame)
    retrySame.run()
  }

  private fun hasNetwork(): Boolean {
    val cm = connectivity ?: return true
    return runCatching {
      val network = cm.activeNetwork ?: return@runCatching false
      cm.getNetworkCapabilities(network)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    }.getOrDefault(true)
  }

  /** Connection-level failures: no network, a timeout, or the proxy reporting the host unreachable (5xx). */
  private fun isNetworkError(error: PlaybackException): Boolean {
    if (error.errorCode in NETWORK_ERRORS) return true
    if (error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS) {
      val status = (error.cause as? HttpDataSource.InvalidResponseCodeException)?.responseCode ?: 0
      if (status >= 500) return true
    }
    return !hasNetwork()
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
    networkRetries = 0
    waitingForNetwork = false
    retryScheduled = false
    handler.removeCallbacks(retrySame)
    resetFrameWindow()
    sourceButton?.text = sourceLabel()
    subtitleView?.text = sources.getOrNull(i)?.label.orEmpty()
    ttffStartedAt = SystemClock.elapsedRealtime()
    seekStartedAt = 0L
    exo.setMediaItem(mediaItemFor(sources[i]), startMs.coerceAtLeast(0))
    exo.prepare()
    exo.play()
  }

  /**
   * Connection failures retry the same source (after 1, 2 and 4 s, or as soon as the
   * network is back) before anything else. Other errors get one quiet retry (CDN
   * hiccup), then the next source takes over.
   */
  private fun recover(error: PlaybackException) {
    val exo = player ?: return
    val position = exo.currentPosition
    if (isNetworkError(error)) {
      retryPositionMs = position
      if (!hasNetwork()) {
        // Nothing to retry over: wait for the network callback instead of burning the other sources.
        waitingForNetwork = true
        handler.removeCallbacks(retrySame)
        retryScheduled = false
        if (!toldWaitingForNetwork) {
          toldWaitingForNetwork = true
          Toast.makeText(this, "İnternet bağlantısı bekleniyor…", Toast.LENGTH_LONG).show()
        }
        Log.i(LOG_TAG, "network lost, waiting (source=$index at ${position / 1000} s)")
        return
      }
      if (networkRetries < NETWORK_RETRY_LIMIT) {
        val delay = NETWORK_RETRY_BASE_MS shl networkRetries
        networkRetries++
        Log.i(LOG_TAG, "network error ${error.errorCodeName}, retry $networkRetries in $delay ms")
        handler.removeCallbacks(retrySame)
        retryScheduled = true
        handler.postDelayed(retrySame, delay)
        return
      }
    } else if (!retriedSame && error.errorCode in RETRYABLE) {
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
    if (locked) {
      // Locked screen: the volume keys still work; Back (and anything else) only shows the unlock button.
      when (event.keyCode) {
        KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_VOLUME_MUTE ->
          return super.dispatchKeyEvent(event)
      }
      if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) showUnlockButton()
      return true
    }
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
        KeyEvent.KEYCODE_MENU -> { if (event.repeatCount == 0) showSourceMenu(); return true }
        KeyEvent.KEYCODE_INFO -> { if (event.repeatCount == 0) toggleStats(); return true }
      }
      // Skip intro on screen and the controls hidden: OK skips (the button has the focus).
      if (tvControls && !playerView.isControllerFullyVisible && skipIntroButton?.visibility == View.VISIBLE &&
        (event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || event.keyCode == KeyEvent.KEYCODE_ENTER)
      ) {
        if (event.repeatCount == 0) skipIntro()
        return true
      }
      if (tvControls) {
        when (event.keyCode) {
          KeyEvent.KEYCODE_BACK -> if (playerView.isControllerFullyVisible) {
            playerView.hideController()
            return true
          }
          KeyEvent.KEYCODE_CAPTIONS -> { if (event.repeatCount == 0) showTrackChooser(); return true }
          // While watching: Up = audio and subtitles, Down = episodes (or the source menu).
          KeyEvent.KEYCODE_DPAD_UP -> if (!playerView.isControllerFullyVisible) {
            if (event.repeatCount == 0) showTrackChooser()
            return true
          }
          KeyEvent.KEYCODE_DPAD_DOWN -> if (!playerView.isControllerFullyVisible) {
            if (event.repeatCount == 0) showEpisodesOrMenu()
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
    resetFrameWindow()
    handler.postDelayed(guardTick, GUARD_TICK_MS)
    handler.postDelayed(positionTick, POSITION_TICK_MS)
    if (statsView != null) handler.postDelayed(statsTick, STATS_TICK_MS)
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
    handler.removeCallbacks(guardTick)
    handler.removeCallbacks(statsTick)
    handler.removeCallbacks(positionTick)
    endTouchGesture()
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
    handler.removeCallbacks(retrySame)
    handler.removeCallbacks(guardTick)
    handler.removeCallbacks(statsTick)
    handler.removeCallbacks(commitSeek)
    handler.removeCallbacks(autoNext)
    handler.removeCallbacks(reporter)
    handler.removeCallbacks(positionTick)
    handler.removeCallbacks(sleepExpire)
    handler.removeCallbacks(sleepFade)
    handler.removeCallbacks(hideSeekRipple)
    handler.removeCallbacks(hideLevel)
    handler.removeCallbacks(hideUnlock)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) unregisterBackCallback()
    retryScheduled = false
    waitingForNetwork = false
    unregisterNetworkCallback()
    dismissActiveDialog()
    if (pipReceiverRegistered) {
      runCatching { unregisterReceiver(pipReceiver) }
      pipReceiverRegistered = false
    }
    player?.release()
    player = null
    nightFx?.release()
    nightFx = null
  }

  // ---------------------------------------------------------------- phone gestures

  /**
   * Touch gestures on the video (phones only): double-tap the left / right third to seek
   * 10 s (more taps keep adding), swipe up / down on the left half for brightness and on
   * the right half for volume, long-press for 2× speed while held. A single tap still
   * shows / hides the controls (after the double-tap window, as in other players).
   */
  private fun setUpGestures() {
    audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    val edge = dp(SWIPE_EDGE_DP)
    val detector = GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
      override fun onDown(e: MotionEvent): Boolean {
        touchConsumed = false
        return true
      }

      override fun onSingleTapUp(e: MotionEvent): Boolean {
        if (locked) {
          touchConsumed = true
          showUnlockButton()
          return true
        }
        // Inside a double-tap streak a single tap on the same side counts at once.
        val side = sideOf(e.x)
        if (side != 0 && SystemClock.uptimeMillis() < seekStreakUntil && (side > 0) == seekStreakForward) {
          touchConsumed = true
          doubleTapSeek(side > 0)
          return true
        }
        return false
      }

      override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
        if (locked || touchConsumed) return true
        // A tap during the next-episode countdown stops it (the button itself still goes on).
        if (!cancelAutoNext()) playerView.performClick()
        return true
      }

      override fun onDoubleTap(e: MotionEvent): Boolean {
        touchConsumed = true
        if (locked) return true
        when (val side = sideOf(e.x)) {
          0 -> togglePlayPause()
          else -> doubleTapSeek(side > 0)
        }
        return true
      }

      override fun onLongPress(e: MotionEvent) {
        if (locked || swipeMode != SWIPE_NONE) return
        touchConsumed = true
        startSpeedHold()
      }

      override fun onScroll(e1: MotionEvent?, e2: MotionEvent, distanceX: Float, distanceY: Float): Boolean {
        if (locked || speedBeforeHold != null || e1 == null) return false
        val height = playerView.height.toFloat()
        if (height <= 0f) return false
        if (swipeMode == SWIPE_NONE) {
          val dx = e2.x - e1.x
          val dy = e2.y - e1.y
          // Mostly vertical, and not from the screen edges (system bar swipes).
          if (kotlin.math.abs(dy) < kotlin.math.abs(dx) * 1.5f) return false
          if (e1.y < edge || e1.y > height - edge) return false
          startSwipe(if (e1.x < playerView.width / 2f) SWIPE_BRIGHTNESS else SWIPE_VOLUME)
        }
        touchConsumed = true
        applySwipeLevel((swipeStartLevel + (e1.y - e2.y) / (height * SWIPE_FULL_RANGE)).coerceIn(0f, 1f))
        return true
      }
    })
    gestureDetector = detector
    playerView.setOnTouchListener { _, event ->
      // The PiP window keeps the default behaviour (no controls there anyway).
      if (inPip) return@setOnTouchListener false
      detector.onTouchEvent(event)
      val action = event.actionMasked
      if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) endTouchGesture()
      true
    }
  }

  /** -1 = left third, 1 = right third, 0 = middle. */
  private fun sideOf(x: Float): Int {
    val width = playerView.width.toFloat()
    return when {
      width <= 0f -> 0
      x < width / 3f -> -1
      x > width * 2f / 3f -> 1
      else -> 0
    }
  }

  private fun togglePlayPause() {
    val exo = player ?: return
    androidx.media3.common.util.Util.handlePlayPauseButtonAction(exo)
    playerView.showController()
  }

  /** One 10 s step; taps in a row on the same side add up ("+30 sn »"). */
  private fun doubleTapSeek(forward: Boolean) {
    val exo = player ?: return
    if (!exo.isCurrentMediaItemSeekable) return
    val now = SystemClock.uptimeMillis()
    if (now >= seekStreakUntil || forward != seekStreakForward) seekStreakSeconds = 0
    seekStreakForward = forward
    seekStreakSeconds += DOUBLE_TAP_STEP_S
    seekStreakUntil = now + DOUBLE_TAP_STREAK_MS
    val duration = exo.duration
    val target = (exo.currentPosition + (if (forward) 1 else -1) * DOUBLE_TAP_STEP_S * 1_000L).let { pos ->
      if (duration != C.TIME_UNSET && duration > 0) pos.coerceIn(0L, duration) else pos.coerceAtLeast(0L)
    }
    seekStartedAt = SystemClock.elapsedRealtime()
    exo.seekTo(target)
    val shown = if (forward) seekRightView else seekLeftView
    val other = if (forward) seekLeftView else seekRightView
    other?.visibility = View.GONE
    shown?.apply {
      text = if (forward) "+$seekStreakSeconds sn  »" else "«  −$seekStreakSeconds sn"
      // A small pop on every tap: the ripple of the gesture.
      animate().cancel()
      alpha = 0.6f
      scaleX = 0.85f
      scaleY = 0.85f
      visibility = View.VISIBLE
      animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(160L).start()
    }
    handler.removeCallbacks(hideSeekRipple)
    handler.postDelayed(hideSeekRipple, DOUBLE_TAP_STREAK_MS)
  }

  private fun startSwipe(mode: Int) {
    swipeMode = mode
    swipeStartLevel = if (mode == SWIPE_BRIGHTNESS) currentBrightness() else currentVolume()
    levelIcon?.setImageResource(if (mode == SWIPE_BRIGHTNESS) R.drawable.ic_player_brightness else R.drawable.ic_player_volume)
    handler.removeCallbacks(hideLevel)
    levelBox?.visibility = View.VISIBLE
    showLevel(swipeStartLevel)
  }

  /** The window's own brightness (not the system setting); until changed, the system's value. */
  private fun currentBrightness(): Float {
    val own = window.attributes.screenBrightness
    if (own >= 0f) return own
    val system = runCatching { Settings.System.getInt(contentResolver, Settings.System.SCREEN_BRIGHTNESS) }.getOrDefault(128)
    return (system / 255f).coerceIn(0f, 1f)
  }

  private fun currentVolume(): Float {
    val am = audioManager ?: return 0f
    val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
    volumeLevel = am.getStreamVolume(AudioManager.STREAM_MUSIC).toFloat() / max
    return volumeLevel
  }

  private fun applySwipeLevel(level: Float) {
    when (swipeMode) {
      SWIPE_BRIGHTNESS -> window.attributes = window.attributes.apply {
        // 0 would turn some panels fully off.
        screenBrightness = level.coerceAtLeast(MIN_BRIGHTNESS)
      }
      SWIPE_VOLUME -> {
        val am = audioManager ?: return
        val max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val before = (volumeLevel * max).roundToIntSafe()
        val after = (level * max).roundToIntSafe()
        volumeLevel = level
        if (after != before) runCatching { am.setStreamVolume(AudioManager.STREAM_MUSIC, after, 0) }
      }
      else -> return
    }
    showLevel(level)
  }

  private fun Float.roundToIntSafe(): Int = kotlin.math.round(this).toInt()

  private fun showLevel(level: Float) {
    levelFill?.let { fill ->
      fill.layoutParams = fill.layoutParams.apply { height = (dp(LEVEL_TRACK_DP) * level).toInt() }
    }
    // Turkish writes the percent sign first: "%60".
    levelText?.text = "%${kotlin.math.round(level * 100).toInt()}"
  }

  /** Long press: 2× while held, back to the previous speed on release. */
  private fun startSpeedHold() {
    val exo = player ?: return
    if (!exo.isPlaying || speedBeforeHold != null) return
    speedBeforeHold = exo.playbackParameters.speed
    exo.setPlaybackSpeed(HOLD_SPEED)
    speedPill?.visibility = View.VISIBLE
    playerView.performHapticFeedback(android.view.HapticFeedbackConstants.LONG_PRESS)
  }

  /** Finger lifted (or the gesture cancelled): ends the 2× hold and the level swipe. */
  private fun endTouchGesture() {
    speedBeforeHold?.let { previous ->
      speedBeforeHold = null
      player?.setPlaybackSpeed(previous)
      speedPill?.visibility = View.GONE
    }
    if (swipeMode != SWIPE_NONE) {
      swipeMode = SWIPE_NONE
      handler.removeCallbacks(hideLevel)
      handler.postDelayed(hideLevel, LEVEL_HIDE_MS)
    }
  }

  // ---------------------------------------------------------------- screen lock, rotation, back

  /** Locked: no controls, no gestures; a tap or Back shows only the unlock button for 3 s. */
  private fun setLocked(lock: Boolean) {
    if (tvControls || locked == lock) return
    locked = lock
    endTouchGesture()
    if (lock) {
      dismissActiveDialog()
      playerView.hideController()
      playerView.useController = false
      skipIntroButton?.visibility = View.GONE
      showUnlockButton()
      Toast.makeText(this, "Ekran kilitlendi", Toast.LENGTH_SHORT).show()
    } else {
      handler.removeCallbacks(hideUnlock)
      unlockButton?.visibility = View.GONE
      playerView.useController = !inPip
      playerView.showController()
    }
    updateBackCallback()
  }

  private fun showUnlockButton() {
    if (!locked || inPip) return
    unlockButton?.visibility = View.VISIBLE
    handler.removeCallbacks(hideUnlock)
    handler.postDelayed(hideUnlock, UNLOCK_SHOWN_MS)
  }

  /** The rotate button: portrait with the video at the top, and back to landscape. Not remembered. */
  private fun togglePortrait() {
    portrait = !portrait
    requestedOrientation =
      if (portrait) ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT else ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
    applyOrientationLayout()
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    if (!::playerView.isInitialized) return
    applyOrientationLayout()
    // The cutout inset follows the new orientation only after the next layout pass.
    playerView.post { if (!isDestroyed) applyOrientationLayout() }
  }

  private fun applyOrientationLayout() {
    val atTop = portrait && resources.configuration.orientation == Configuration.ORIENTATION_PORTRAIT
    playerView.findViewById<View>(androidx.media3.ui.R.id.exo_content_frame)?.let { frame ->
      (frame.layoutParams as? FrameLayout.LayoutParams)?.let { params ->
        params.gravity = if (atTop) Gravity.TOP or Gravity.CENTER_HORIZONTAL else Gravity.CENTER
        params.topMargin = if (atTop) safeTopInset() else 0
        frame.layoutParams = params
      }
    }
    // Upright, the whole picture fits the width; back in landscape the saved fit / fill returns.
    if (atTop) playerView.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
    else applyFit(fitPrefs().getBoolean(PREF_FILL, false), announce = false)
  }

  /** Camera cutout at the top of the screen, kept clear of the picture in portrait. */
  private fun safeTopInset(): Int {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return 0
    return window.decorView.rootWindowInsets?.displayCutout?.safeInsetTop ?: 0
  }

  /** TV controls on screen (from the PlayerView listener). */
  private var tvControllerShown = false
  /** The registered `OnBackInvokedCallback` (Android 13+), kept as Any so older versions never load the type. */
  private var backCallback: Any? = null

  /**
   * Back must be caught while locked (phones), during the next-episode countdown and while
   * the TV controls are up. Up to
   * Android 15 that arrives as KEYCODE_BACK in [dispatchKeyEvent]; on Android 16+ (this
   * app targets it) only a registered back callback sees it.
   */
  private fun updateBackCallback() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    val wanted = locked || counting || (tvControls && tvControllerShown)
    if (wanted == (backCallback != null)) return
    if (wanted) registerBackCallback() else unregisterBackCallback()
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private fun registerBackCallback() {
    val callback = android.window.OnBackInvokedCallback {
      when {
        locked -> showUnlockButton()
        counting -> cancelAutoNext()
        tvControls && playerView.isControllerFullyVisible -> playerView.hideController()
      }
      updateBackCallback()
    }
    runCatching {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
      backCallback = callback
    }
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private fun unregisterBackCallback() {
    val callback = backCallback as? android.window.OnBackInvokedCallback ?: return
    backCallback = null
    runCatching { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(callback) }
  }

  private fun hideSystemBars() {
    WindowCompat.setDecorFitsSystemWindows(window, false)
    WindowInsetsControllerCompat(window, window.decorView).apply {
      hide(WindowInsetsCompat.Type.systemBars())
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    }
  }

  /** Subtitle timing in µs (positive = later), shared with the playback thread. */
  private class SubtitleDelay {
    @Volatile var us = 0L
  }

  /**
   * Text renderer run at a shifted clock: with a delay of +0.5 s it renders the cues of
   * half a second ago, so subtitles appear later (and earlier for a negative delay). The
   * player itself never seeks, so a change applies live. Media3 1.5 has no subtitle offset of its own.
   */
  @OptIn(UnstableApi::class)
  private class DelayedTextRenderer(renderer: Renderer, private val delay: SubtitleDelay) : ForwardingRenderer(renderer) {
    override fun render(positionUs: Long, elapsedRealtimeUs: Long) {
      super.render(positionUs - delay.us, elapsedRealtimeUs)
    }
  }

  companion object {
    // Reuse sockets across sources and activities. Defaults negotiate HTTP/2 over
    // TLS and keep HTTP/1.1 for loopback. Bound idle reads, not the entire movie.
    private val playbackClient by lazy {
      OkHttpClient.Builder()
        .connectionPool(ConnectionPool(5, 2, TimeUnit.MINUTES))
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()
    }

    const val EXTRA_PAYLOAD = "payload"
    private const val PREF_FILL = "fill"
    /** Heap limit (MB) at or under which the player keeps a small buffer. */
    private const val SMALL_HEAP_MB = 192
    /** 2 GB of RAM or less (a "2 GB" device reports a little under) marks a stick. */
    private const val MISTICK_TOTAL_MEM_BYTES = 2L * 1024 * 1024 * 1024
    private const val MISTICK_DISPLAY_WIDTH_PX = 1280
    private const val LOG_TAG = "OzPlayer"
    private val TURKISH: Locale = Locale.forLanguageTag("tr")
    /** Dropped-frame guard: sample every 2 s, judge 10 s windows, step back up after a clean minute. */
    private const val GUARD_TICK_MS = 2_000L
    private const val GUARD_WINDOW_MS = 10_000L
    private const val GUARD_RECOVER_MS = 60_000L
    private const val GUARD_DROP_PERCENT = 5
    private const val GUARD_MIN_FRAMES = 100
    private val HEIGHT_STEPS = intArrayOf(2160, 1440, 1080, 720, 480)
    /** Probe sizes for the hardware decoders, largest first. */
    private val SIZE_STEPS = listOf(3840 to 2160, 2560 to 1440, 1920 to 1080, 1280 to 720, 640 to 480)
    private val HW_VIDEO_MIMES = setOf(MimeTypes.VIDEO_H264, MimeTypes.VIDEO_H265, MimeTypes.VIDEO_VP9, MimeTypes.VIDEO_AV1)
    @Volatile private var cachedCodecs: HardwareCodecs? = null
    private const val STATS_TICK_MS = 1_000L
    /** The same source is retried after 1, 2 and 4 s on a connection failure. */
    private const val NETWORK_RETRY_LIMIT = 3
    private const val NETWORK_RETRY_BASE_MS = 1_000L
    private val NETWORK_ERRORS = setOf(
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
    )
    private const val ACTION_PIP_TOGGLE = "com.ozgurceizle.app.PIP_TOGGLE"
    private const val REPORT_INTERVAL_MS = 5_000L
    private const val REFRESH_AFTER_MS = 60_000L
    private const val AUTO_NEXT_SECONDS = 8
    private const val CONTROLLER_TIMEOUT_TV_MS = 5_000
    private const val CONTROLLER_TIMEOUT_PHONE_MS = 3_000
    private val SLEEP_MINUTES = intArrayOf(15, 30, 45, 60, 90)
    private const val SLEEP_FADE_MS = 10_000L
    private const val SLEEP_FADE_STEPS = 40
    private const val SUBTITLE_STEP_US = 250_000L
    private const val MAX_SUBTITLE_DELAY_US = 30_000_000L
    private const val MIN_INTRO_MS = 5_000L
    /** Seeking this far back before the credits arms their countdown again. */
    private const val CREDITS_REARM_MS = 5_000L
    private const val PREFETCH_AT_PERCENT = 90
    private const val POSITION_TICK_MS = 500L
    /** Taps this close after a double-tap seek keep adding 10 s. */
    private const val DOUBLE_TAP_STREAK_MS = 700L
    private const val SWIPE_NONE = 0
    private const val SWIPE_BRIGHTNESS = 1
    private const val SWIPE_VOLUME = 2
    /** How long the unlock button stays up after a tap on the locked screen. */
    private const val UNLOCK_SHOWN_MS = 3_000L
    private const val DOUBLE_TAP_STEP_S = 10
    /** Vertical swipes starting this close to the top / bottom edge belong to the system bars. */
    private const val SWIPE_EDGE_DP = 48f
    /** A swipe over this share of the screen height goes from 0 to 100 %. */
    private const val SWIPE_FULL_RANGE = 0.75f
    private const val MIN_BRIGHTNESS = 0.01f
    /** Height of the level bar's track in `player_gesture_overlay.xml`. */
    private const val LEVEL_TRACK_DP = 120f
    private const val LEVEL_HIDE_MS = 600L
    private const val HOLD_SPEED = 2f
    private const val SEEK_BADGE_HIDE_MS = 1_200L
    private val RETRYABLE = setOf(
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
      PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
      PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
      PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW,
    )
  }
}
