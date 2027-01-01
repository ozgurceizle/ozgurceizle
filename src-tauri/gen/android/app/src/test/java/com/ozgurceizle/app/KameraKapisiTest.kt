package com.ozgurceizle.app

import android.webkit.WebChromeClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KameraKapisiTest {
  private val kamera = arrayOf("android.webkit.resource.VIDEO_CAPTURE")
  private val biz = "http://tauri.localhost/"
  private var an = 0L
  private val izin = KameraIzni { an }

  @Test
  fun cameraIsGrantedOncePerOpening() {
    assertFalse(izin.verilir(biz, kamera))
    izin.ac()
    assertTrue(izin.verilir(biz, kamera))
    assertFalse(izin.verilir(biz, kamera))
  }

  @Test
  fun closingOrWaitingShutsTheGate() {
    izin.ac()
    izin.kapat()
    assertFalse(izin.verilir(biz, kamera))
    izin.ac()
    an += 60_000
    assertFalse(izin.verilir(biz, kamera))
  }

  @Test
  fun otherOriginsNeverGetTheCamera() {
    for (kaynak in listOf(
      "https://www.youtube.com/", "http://127.0.0.1:8080/", "http://tauri.localhost.evil.com/", "http://tauri.localhost:81/",
      "http://a@tauri.localhost/", "http://x.tauri.localhost/", "http://localhost/", "null", "", null,
    )) {
      izin.ac()
      assertFalse("$kaynak", izin.verilir(kaynak, kamera))
    }
    // Yabancı istek, sayfanın kendi sırasını da harcamaz.
    assertTrue(izin.verilir(biz, kamera))
  }

  @Test
  fun cameraIsNotGrantedTogetherWithAnythingElse() {
    izin.ac()
    assertFalse(izin.verilir(biz, kamera + "android.webkit.resource.AUDIO_CAPTURE"))
  }

  /** wry yeni bir olayı karşılamaya başlarsa kapı onu yutmasın. */
  @Test
  fun everyEventOfTheGeneratedClientIsForwarded() {
    val olaylar = WebChromeClient::class.java.declaredMethods.map { it.name to it.parameterTypes.toList() }.toSet()
    fun karsilanan(sinif: Class<*>) = sinif.declaredMethods.map { it.name to it.parameterTypes.toList() }.filter { it in olaylar }.toSet()
    val bizimki = karsilanan(KameraKapisi::class.java)
    assertEquals(emptySet<Any>(), karsilanan(RustWebChromeClient::class.java) - bizimki)
    assertTrue("onPermissionRequest" in bizimki.map { it.first })
  }
}
