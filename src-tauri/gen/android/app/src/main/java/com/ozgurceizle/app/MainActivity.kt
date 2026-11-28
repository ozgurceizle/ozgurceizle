package com.ozgurceizle.app

import android.app.UiModeManager
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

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
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    val marker = if (isTv) " OzgurceizleTV" else " OzgurceizleMobile"
    webView.settings.userAgentString = webView.settings.userAgentString + marker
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
      if (isTv) findWebView(window.decorView)?.let { if (!it.hasFocus()) it.requestFocus() }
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
