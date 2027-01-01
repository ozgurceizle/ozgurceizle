package com.ozgurceizle.app

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.SystemClock
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import java.util.concurrent.atomic.AtomicLong

/**
 * Kamerayı yalnız uygulamanın kendi sayfası, yalnız kamera ekranı istediği anda alır. `ac` bir tek isteğe
 * yeter ve kendiliğinden kapanır (`window.OzgurceizleKamera`, web/src/kamera.ts). Köprüyü gömülü sayfalar
 * da görür; asıl engel kaynak denetimidir, onlar kapıyı açsa da kamera alamaz.
 */
class KameraIzni(private val saat: () -> Long = SystemClock::elapsedRealtime) {
  private val sonAn = AtomicLong(KAPALI)

  @JavascriptInterface
  fun ac() = sonAn.set(saat() + OMUR_MS)

  @JavascriptInterface
  fun kapat() = sonAn.set(KAPALI)

  fun verilir(kaynak: String?, istenen: Array<String>): Boolean {
    if (kaynak?.removeSuffix("/") !in KAYNAKLAR) return false
    if (istenen.any { it != PermissionRequest.RESOURCE_VIDEO_CAPTURE }) return false
    return saat() < sonAn.getAndSet(KAPALI)
  }

  private companion object {
    const val KAPALI = Long.MIN_VALUE
    const val OMUR_MS = 10_000L
    /** Tauri'nin Android'de uygulama sayfasını sunduğu kaynak. */
    val KAYNAKLAR = setOf("http://tauri.localhost", "https://tauri.localhost")
  }
}

/**
 * wry'nin istemcisi isteğin kaynağına bakmaz: CAMERA izni bir kez verilince her sayfanın isteğini onaylar.
 * Kamera isteği burada karara bağlanır, gerisi olduğu gibi ona geçer.
 */
class KameraKapisi(private val asil: RustWebChromeClient, private val izin: KameraIzni) : WebChromeClient() {
  override fun onPermissionRequest(request: PermissionRequest) {
    val istenen = request.resources
    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in istenen && !izin.verilir(request.origin?.toString(), istenen)) request.deny()
    else asil.onPermissionRequest(request)
  }

  /** Dosya seçtiren sayfa kamera uygulamasını açtıramaz; dosya seçici açılır. */
  override fun onShowFileChooser(
    webView: WebView,
    filePathCallback: ValueCallback<Array<Uri?>?>,
    fileChooserParams: FileChooserParams,
  ): Boolean = asil.onShowFileChooser(webView, filePathCallback, KamerasizSecim(fileChooserParams))

  private class KamerasizSecim(private val asil: FileChooserParams) : FileChooserParams() {
    override fun isCaptureEnabled() = false
    override fun getMode(): Int = asil.mode
    override fun getAcceptTypes(): Array<String> = asil.acceptTypes
    override fun getTitle(): CharSequence? = asil.title
    override fun getFilenameHint(): String? = asil.filenameHint
    override fun createIntent(): Intent = asil.createIntent()
  }

  override fun onShowCustomView(view: View, callback: CustomViewCallback) = asil.onShowCustomView(view, callback)
  override fun onHideCustomView() = asil.onHideCustomView()
  override fun getDefaultVideoPoster(): Bitmap = asil.defaultVideoPoster
  override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult) = asil.onJsAlert(view, url, message, result)
  override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult) = asil.onJsConfirm(view, url, message, result)
  override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String, result: JsPromptResult) =
    asil.onJsPrompt(view, url, message, defaultValue, result)
  override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
    asil.onGeolocationPermissionsShowPrompt(origin, callback)
  override fun onConsoleMessage(consoleMessage: ConsoleMessage) = asil.onConsoleMessage(consoleMessage)
  override fun onReceivedTitle(view: WebView, title: String) = asil.onReceivedTitle(view, title)
}
