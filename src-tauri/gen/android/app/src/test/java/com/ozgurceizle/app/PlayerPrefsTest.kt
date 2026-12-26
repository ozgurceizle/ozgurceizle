package com.ozgurceizle.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlayerPrefsTest {
  @Test
  fun defaultsMatchTheDesktopPlayer() {
    assertEquals(SubtitleLook(size = 100, color = "white", background = 62, position = 18, bold = true), SubtitleLook())
    assertEquals(PlayerPrefs.FIT_SMART, PlayerPrefs().videoFit)
    assertEquals(1f, PlayerPrefs().rate)
  }

  @Test
  fun valuesAreClamped() {
    val look = SubtitleLook(size = 900, color = "pink", background = 140, position = -3).clamped()
    assertEquals(SubtitleLook(size = 200, color = "white", background = 100, position = 0), look)
    assertEquals(0, SubtitleLook(background = -5).clamped().background)
  }

  @Test
  fun backgroundOpacityBecomesAlpha() {
    assertEquals(0, SubtitleLook(background = 0).backgroundColor)
    assertEquals(0xFF000000.toInt(), SubtitleLook(background = 100).backgroundColor)
    assertEquals(158, SubtitleLook().backgroundColor ushr 24)
    assertEquals(0, SubtitleLook().backgroundColor and 0xFFFFFF)
  }

  @Test
  fun sliderStepsLandOnRoundValues() {
    val range = 0..100
    assertEquals(65, stepValue(62, up = true, step = 5, range = range))
    assertEquals(60, stepValue(62, up = false, step = 5, range = range))
    assertEquals(65, stepValue(60, up = true, step = 5, range = range))
    assertEquals(55, stepValue(60, up = false, step = 5, range = range))
    assertEquals(100, stepValue(100, up = true, step = 5, range = range))
    assertEquals(0, stepValue(0, up = false, step = 5, range = range))
    assertEquals(-50, stepValue(0, up = false, step = 50, range = -100..100))
  }

  @Test
  fun subtitlesStayOnTheVisiblePart() {
    // Frame as tall as the screen, a letterboxed one, and one cropped by "fill".
    assertEquals(0.18f, subtitleBottomFraction(0, 1000, 1000, 18), 0.001f)
    assertEquals(0.18f, subtitleBottomFraction(100, 900, 1000, 18), 0.001f)
    assertEquals((125 + 40) / 1250f, subtitleBottomFraction(-125, 1125, 1000, 4), 0.001f)
  }

  private fun frame(bar: Int): IntArray =
    IntArray(96 * 54) { i -> if (i / 96 < bar || i / 96 >= 54 - bar) 0xFF000000.toInt() else 0xFF808080.toInt() }

  @Test
  fun smartFitCropsOnlyBakedInBars() {
    val wide = 16f / 9f
    assertEquals(wide, contentAspect(frame(0), 96, 54, wide)!!, 0.001f)
    val cinema = contentAspect(frame(7), 96, 54, wide)!!
    assertEquals(2.4f, cinema, 0.01f)
    assertNull(contentAspect(IntArray(96 * 54), 96, 54, wide))
    // A 20:9 phone zooms in; a 16:9 TV has nothing to gain; a plain 16:9 picture is never cropped.
    assertEquals(1.25f, smartScale(2000, 900, wide, cinema), 0.001f)
    assertEquals(1f, smartScale(1920, 1080, wide, cinema), 0.001f)
    assertEquals(1f, smartScale(2000, 900, wide, wide), 0.001f)
  }
}
