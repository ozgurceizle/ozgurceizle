package com.ozgurceizle.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.webkit.WebView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner

/**
 * Az bellekli cihazlarda sistem, sayfayı çizen süreci kapatabilir; karşılanmazsa Android
 * bütün uygulamayı çökertir. Uygulama bunun yerine baştan açılır. Yerel oynatıcı öndeyken
 * video kesilmez, ana ekrana dönülünce yenilenir.
 */
object WebViewRecovery {
  private const val PREFS = "webview_recovery"
  private const val LAST = "last"
  private const val MIN_GAP_MS = 60_000L

  @Volatile private var isPending = false

  /** `false`: sistemin olağan davranışı (kapanma). Açılır açılmaz yeniden çökerse döngüye girilmez. */
  fun onRendererGone(view: WebView): Boolean {
    val activity = view.context as? Activity ?: return false
    val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val now = System.currentTimeMillis()
    if (now - prefs.getLong(LAST, 0L) in 0 until MIN_GAP_MS) return false
    prefs.edit().putLong(LAST, now).commit()
    val isInFront = (activity as? LifecycleOwner)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) ?: true
    if (isInFront) restart(activity) else isPending = true
    return true
  }

  fun onResume(activity: Activity) {
    if (isPending) restart(activity)
  }

  private fun restart(activity: Activity) {
    isPending = false
    val intent = activity.packageManager.getLaunchIntentForPackage(activity.packageName)
      ?: activity.packageManager.getLeanbackLaunchIntentForPackage(activity.packageName)
      ?: return
    activity.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
    Runtime.getRuntime().exit(0)
  }
}
