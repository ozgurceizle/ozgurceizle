package com.ozgurceizle.app

import android.app.DownloadManager
import android.app.UiModeManager
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.os.Bundle
import android.speech.RecognizerIntent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.FileProvider
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference

/**
 * One APK for TVs, phones and tablets. On a TV the app is landscape and
 * immersive with the remote-driven layout; on a phone it rotates freely,
 * keeps the status bar in portrait and goes immersive in landscape (video).
 * The web layer reads which one it is from the user agent marker.
 */
class MainActivity : TauriActivity() {
  private val isTv: Boolean by lazy {
    val ui = getSystemService(UI_MODE_SERVICE) as? UiModeManager
    ui?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
      packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Döndürme ve geri yükleme eski niyeti yeniden verir; bağlantı bir kez kullanılır.
    if (savedInstanceState == null) takeLink(intent)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    window.decorView.setBackgroundColor(Color.parseColor("#101010"))
    requestedOrientation =
      if (isTv) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_FULL_USER

    // Phones draw edge to edge: keep the page clear of the status and navigation bars.
    findViewById<View>(android.R.id.content)?.let { content ->
      ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
        insets
      }
    }
    applySystemBars()
    // Android drops multicast packets unless an app holds this lock; without it
    // the Chromecast search (mDNS, in the Rust side) would find nothing.
    multicastLock = (applicationContext.getSystemService(WIFI_SERVICE) as? WifiManager)
      ?.createMulticastLock("ozgurceizle-cast")
      ?.apply {
        setReferenceCounted(false)
        runCatching { acquire() }
      }
  }

  private var multicastLock: WifiManager.MulticastLock? = null

  override fun onDestroy() {
    runCatching { multicastLock?.release() }
    super.onDestroy()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val event = takeLink(intent) ?: return
    webViewRef?.get()?.let { it.post { it.evaluateJavascript("window.dispatchEvent(new Event('$event'))", null) } }
  }

  @Volatile private var pairingLink = ""

  /** The title picked on the TV's home screen: `ozgurceizle://izle?profil=…&anahtar=…`. */
  @Volatile private var titleLink = ""

  /** Keeps the link this app was opened with and returns the page event that announces it. */
  private fun takeLink(intent: Intent?): String? {
    val link = intent?.takeIf { it.action == Intent.ACTION_VIEW }?.dataString ?: return null
    // "Son uygulamalar"dan dönüş eski niyeti yeniden verir; bağlantı bir kez kullanılır.
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    return when {
      link.startsWith("ozgurceizle://esle?") && link.length <= 200 -> {
        pairingLink = link
        "ozgurceizle:esle"
      }
      link.startsWith(HomeScreen.LINK_PREFIX) && link.length <= 2_000 -> {
        titleLink = link
        "ozgurceizle:izle"
      }
      else -> null
    }
  }

  /** `window.OzgurceizleHome`: the "Devam et" row of the Android TV home screen. */
  inner class HomeBridge(private val home: HomeScreen) {
    @JavascriptInterface
    fun sync(json: String) = home.sync(json)

    /** The title the home screen opened the app with, handed over once. */
    @JavascriptInterface
    fun take(): String = titleLink.also { titleLink = "" }
  }

  /** `window.OzgurceizleLink`: the pairing link a camera app opened this app with, handed over once. */
  inner class LinkBridge {
    @JavascriptInterface
    fun take(): String = pairingLink.also { pairingLink = "" }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    val marker = if (isTv) " OzgurceizleTV" else " OzgurceizleMobile"
    webView.settings.userAgentString = webView.settings.userAgentString + marker
    webView.addJavascriptInterface(UpdateBridge(), "OzgurceizleAndroid")
    webView.addJavascriptInterface(PlayerBridge(), "OzgurceizlePlayer")
    webView.addJavascriptInterface(VoiceBridge(), "OzgurceizleVoice")
    webView.addJavascriptInterface(LinkBridge(), "OzgurceizleLink")
    if (isTv && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.addJavascriptInterface(HomeBridge(HomeScreen(applicationContext)), "OzgurceizleHome")
    }
    webViewRef = WeakReference(webView)
    if (BuildConfig.WEB_DEBUG) WebView.setWebContentsDebuggingEnabled(true)
    if (isTv) {
      // The window can gain focus before Tauri attaches the WebView, so the
      // check in onWindowFocusChanged finds nothing and the remote's keys
      // never reach the page (stuck on "Kim izliyor?"). Claim focus once attached.
      webView.isFocusable = true
      webView.isFocusableInTouchMode = true
      webView.post { focusWebView(webView) }
    }
  }

  private fun focusWebView(webView: WebView) {
    if (webView.hasFocus()) return
    if (!webView.requestFocus()) webView.post { webView.requestFocus() }
  }

  @Deprecated("Deprecated in Java")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    @Suppress("DEPRECATION")
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != REQUEST_VOICE_SEARCH || resultCode != RESULT_OK) return
    val spoken = data
      ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
      ?.firstOrNull { it.isNotBlank() }
      ?.trim()
      ?: return
    dispatchVoiceResult(spoken)
  }

  /**
   * Android / Android TV voice search bridge (`window.OzgurceizleVoice`).
   * Launches the system speech recognizer (Turkish preferred) and dispatches
   * the recognized phrase back to the WebView as an `ozgurceizle:voice` event.
   * Gracefully no-ops if no speech recognizer is installed on the device.
   */
  inner class VoiceBridge {
    @JavascriptInterface
    fun start(): Boolean {
      val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "tr-TR")
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "tr-TR")
        putExtra(RecognizerIntent.EXTRA_PROMPT, "Ne izlemek istersin?")
      }
      if (intent.resolveActivity(packageManager) == null) return false
      runOnUiThread {
        runCatching {
          @Suppress("DEPRECATION")
          startActivityForResult(intent, REQUEST_VOICE_SEARCH)
        }
      }
      return true
    }
  }

  override fun onResume() {
    super.onResume()
    WebViewRecovery.onResume(this)
    // Back from the native player: hand over its last position once more,
    // in case the page was paused while it played.
    flushProgress()
    pendingProgress = null
    flushSettings()
    pendingSettings.clear()
  }

  /** Hands a title's sources to the native player (PlayerActivity). */
  inner class PlayerBridge {
    @JavascriptInterface
    fun play(payload: String): Boolean {
      // An Intent travels through a 1 MB binder buffer at two bytes per character; past that
      // startActivity throws and takes the app down. The page falls back to its own player.
      if (payload.length > MAX_PLAYER_PAYLOAD) return false
      runOnUiThread {
        startActivity(Intent(this@MainActivity, PlayerActivity::class.java).putExtra(PlayerActivity.EXTRA_PAYLOAD, payload))
      }
      return true
    }
  }

  /**
   * Self-update for the Android build: the page finds the newest release,
   * this downloads its APK (only from this project's GitHub releases) and
   * hands it to the system installer.
   */
  inner class UpdateBridge {
    private val downloads by lazy { getSystemService(DOWNLOAD_SERVICE) as DownloadManager }
    private val dir: File? get() = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)

    @JavascriptInterface
    fun abi(): String = Build.SUPPORTED_ABIS.firstOrNull() ?: ""

    @JavascriptInterface
    fun canInstall(): Boolean =
      Build.VERSION.SDK_INT < Build.VERSION_CODES.O || packageManager.canRequestPackageInstalls()

    @JavascriptInterface
    fun openInstallSettings() {
      runOnUiThread {
        // Bazı TV'lerde uygulamaya özel izin ekranı yok: sırayla genel listeye, güvenliğe ve ayarlara düşülür.
        listOf(
          Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")),
          Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES),
          Intent(Settings.ACTION_SECURITY_SETTINGS),
          Intent(Settings.ACTION_SETTINGS),
        ).any { runCatching { startActivity(it) }.isSuccess }
      }
    }

    /** Starts the download; returns its id, or -1 when the URL is not ours. */
    @JavascriptInterface
    fun download(url: String, name: String): Long {
      if (RELEASE_PREFIXES.none { url.startsWith(it) } || name.contains('/') || !name.endsWith(".apk")) return -1
      File(dir ?: return -1, name).delete()
      val request = DownloadManager.Request(Uri.parse(url))
        .setTitle("Özgürce İzle güncellemesi")
        .setMimeType("application/vnd.android.package-archive")
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
        .setDestinationInExternalFilesDir(this@MainActivity, Environment.DIRECTORY_DOWNLOADS, name)
      return downloads.enqueue(request)
    }

    /** 0–99 while downloading, 100 when done, -1 on failure. */
    @JavascriptInterface
    fun progress(id: Long): Int {
      downloads.query(DownloadManager.Query().setFilterById(id))?.use { c ->
        if (!c.moveToFirst()) return -1
        val status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
        if (status == DownloadManager.STATUS_SUCCESSFUL) return 100
        if (status == DownloadManager.STATUS_FAILED) return -1
        val done = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
        val total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
        return if (total > 0) ((done * 99) / total).toInt() else 0
      }
      return -1
    }

    @JavascriptInterface
    fun install(name: String): Boolean {
      if (name.contains('/')) return false
      val file = File(dir ?: return false, name)
      if (!file.exists()) return false
      val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", file)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      runOnUiThread { runCatching { startActivity(intent) } }
      return true
    }
  }

  companion object {
    /**
     * Only APKs from this project's GitHub releases are downloaded. The repository moved from
     * zersjs/ozgurceizle to ozgurceizle/ozgurceizle; GitHub serves asset URLs under the current
     * owner, so the old prefix alone made every in-app update fail after the move (1.15) and
     * users had to uninstall and reinstall, losing their history. Both are accepted.
     */
    private val RELEASE_PREFIXES = listOf(
      "https://github.com/ozgurceizle/ozgurceizle/releases/download/",
      "https://github.com/zersjs/ozgurceizle/releases/download/",
    )
    private const val REQUEST_VOICE_SEARCH = 4107
    private const val MAX_PLAYER_PAYLOAD = 300_000

    private var webViewRef: WeakReference<WebView>? = null
    @Volatile private var pendingProgress: String? = null

    /** Dispatches the recognized speech text to the WebView as `ozgurceizle:voice`. */
    fun dispatchVoiceResult(text: String) {
      val webView = webViewRef?.get() ?: return
      val quoted = JSONObject.quote(text)
      val js = "window.dispatchEvent(new CustomEvent('ozgurceizle:voice',{detail:$quoted}))"
      webView.post { webView.evaluateJavascript(js, null) }
    }

    /** Called by PlayerActivity; the page records it in the watch history (nativePlayer.ts). */
    fun reportProgress(positionSec: Double, durationSec: Double) {
      pendingProgress = "window.__ozNativeProgress&&window.__ozNativeProgress($positionSec,$durationSec)"
      flushProgress()
    }

    /**
     * Called by PlayerActivity when every source failed after long playback:
     * the host's signed link has most likely expired. The page fetches a fresh
     * stream and reopens the player at the same second (nativePlayer.ts).
     */
    fun requestRefresh(positionSec: Double, sourceIndex: Int) {
      val webView = webViewRef?.get() ?: return
      val js = "window.__ozNativeRefresh&&window.__ozNativeRefresh($positionSec,$sourceIndex)"
      webView.post { webView.evaluateJavascript(js, null) }
    }

    /** Called by PlayerActivity for "next episode"; the page resolves it and reopens the player (nativePlayer.ts). */
    fun requestNext() {
      val webView = webViewRef?.get() ?: return
      webView.post { webView.evaluateJavascript("window.__ozNativeNext&&window.__ozNativeNext()", null) }
    }

    /** Called by PlayerActivity when an episode is picked from its list; `index` is into the payload's `episodes`. */
    fun requestEpisode(index: Int) {
      val webView = webViewRef?.get() ?: return
      webView.post { webView.evaluateJavascript("window.__ozNativeEpisode&&window.__ozNativeEpisode($index)", null) }
    }

    /** Called by PlayerActivity at 90 % watched: the page resolves the next episode's stream ahead of time. */
    fun requestPrefetchNext() {
      val webView = webViewRef?.get() ?: return
      webView.post { webView.evaluateJavascript("window.__ozNativePrefetchNext&&window.__ozNativePrefetchNext()", null) }
    }

    /**
     * Called by PlayerActivity when its sleep timer is set, cancelled or runs out, so the
     * app-wide timer (web `sleep.ts`) follows: `mode` is "time", "end" or "off".
     */
    fun reportSleep(mode: String, minutes: Double) {
      val webView = webViewRef?.get() ?: return
      val quoted = JSONObject.quote(mode)
      val js = "window.__ozNativeSleep&&window.__ozNativeSleep($quoted,$minutes)"
      webView.post { webView.evaluateJavascript(js, null) }
    }

    /** Setting changes of the last player, sent once more on resume in case the page was paused. */
    private val pendingSettings = mutableListOf<String>()

    /**
     * Called by PlayerActivity (main thread) when a player setting changes. `patch` is JSON with
     * only the changed fields; the page writes them to the desktop player's own records
     * (nativePlayerSettings.ts).
     */
    fun reportSettings(patch: JSONObject) {
      val js = "window.__ozNativeSettings&&window.__ozNativeSettings($patch)"
      pendingSettings += js
      val webView = webViewRef?.get() ?: return
      webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun flushSettings() {
      val webView = webViewRef?.get() ?: return
      for (js in pendingSettings.toList()) webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun flushProgress() {
      val js = pendingProgress ?: return
      val webView = webViewRef?.get() ?: return
      webView.post { webView.evaluateJavascript(js, null) }
    }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    applySystemBars()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      applySystemBars()
      // Without system focus the WebView spends the first D-pad press on
      // focusing itself, so the remote's first key would do nothing useful.
      if (isTv) findWebView(window.decorView)?.let { focusWebView(it) }
    }
  }

  private fun findWebView(view: View): WebView? {
    if (view is WebView) return view
    if (view is ViewGroup) {
      for (i in 0 until view.childCount) {
        findWebView(view.getChildAt(i))?.let { return it }
      }
    }
    return null
  }

  private fun applySystemBars() {
    val immersive = isTv || resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
    WindowCompat.setDecorFitsSystemWindows(window, false)
    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = false
      isAppearanceLightNavigationBars = false
      if (immersive) {
        hide(WindowInsetsCompat.Type.systemBars())
        systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      } else {
        show(WindowInsetsCompat.Type.systemBars())
      }
    }
  }
}
