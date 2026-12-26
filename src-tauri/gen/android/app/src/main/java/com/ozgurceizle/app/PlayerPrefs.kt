package com.ozgurceizle.app

import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Subtitle look, the same record as the desktop player's (web `player/subtitleStyle.ts`):
 * same fields, defaults and limits. [background] is the opacity of the box behind the text.
 */
internal data class SubtitleLook(
  val size: Int = 100,
  val color: String = "white",
  val background: Int = 62,
  val position: Int = 18,
  val bold: Boolean = true,
) {
  /** Every field inside its limits; an unknown colour becomes white. */
  fun clamped() = copy(
    size = size.coerceIn(SIZE),
    color = if (color in COLORS) color else "white",
    background = background.coerceIn(BACKGROUND),
    position = position.coerceIn(POSITION),
  )

  val textColor: Int get() = COLORS[color] ?: WHITE

  /** Black at the chosen opacity: 0 % is fully transparent, 100 % solid. */
  val backgroundColor: Int get() = (background.coerceIn(BACKGROUND) * 255f / 100f).roundToInt() shl 24

  companion object {
    val SIZE = 50..200
    val BACKGROUND = 0..100
    val POSITION = 0..80
    private const val WHITE = 0xFFFFFFFF.toInt()
    val COLORS = linkedMapOf("white" to WHITE, "yellow" to 0xFFFFE66D.toInt(), "cyan" to 0xFF8DE8FF.toInt())
  }
}

/** Settings shared with the desktop player, handed over in the payload's `settings` (web `nativePlayerSettings.ts`). */
internal data class PlayerPrefs(
  val english: Boolean = false,
  val videoFit: String = FIT_SMART,
  val rateScope: String = "other",
  val rate: Float = 1f,
  val subtitle: SubtitleLook = SubtitleLook(),
  val normalize: Boolean = false,
  val night: Boolean = false,
  val mono: Boolean = false,
  val delayMs: Int = 0,
  /** Percent: -100 left only, 0 centre, 100 right only. */
  val balance: Int = 0,
) {
  companion object {
    const val FIT_SMART = "smart"
    const val FIT_FIT = "fit"
    const val FIT_FILL = "fill"
    val RATES = listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)
    const val MAX_DELAY_MS = 500

    fun from(payload: JSONObject): PlayerPrefs {
      val d = PlayerPrefs()
      val s = payload.optJSONObject("settings") ?: return d.copy(night = payload.optBoolean("night", false))
      val sub = s.optJSONObject("subtitle") ?: JSONObject()
      val audio = s.optJSONObject("audio") ?: JSONObject()
      return PlayerPrefs(
        english = s.optString("language") == "en",
        videoFit = s.optString("videoFit").takeIf { it == FIT_FIT || it == FIT_FILL } ?: FIT_SMART,
        rateScope = s.optString("rateScope", d.rateScope),
        rate = s.optDouble("rate", 1.0).toFloat().takeIf { it in RATES } ?: 1f,
        subtitle = SubtitleLook(
          size = sub.optInt("size", d.subtitle.size),
          color = sub.optString("color", d.subtitle.color),
          background = sub.optInt("background", d.subtitle.background),
          position = sub.optInt("position", d.subtitle.position),
          bold = sub.optBoolean("bold", d.subtitle.bold),
        ).clamped(),
        normalize = audio.optBoolean("normalize", false),
        night = audio.optBoolean("night", false),
        mono = audio.optBoolean("mono", false),
        delayMs = audio.optInt("delayMs", 0).coerceIn(0, MAX_DELAY_MS),
        balance = (audio.optDouble("balance", 0.0).takeIf { !it.isNaN() } ?: 0.0).let { (it * 100).roundToInt().coerceIn(-100, 100) },
      )
    }
  }
}

/** Next stop of a slider in one direction: 62 goes to 65 or 60 with steps of 5. */
internal fun stepValue(value: Int, up: Boolean, step: Int, range: IntRange): Int {
  val steps = value - range.first
  val next = if (up) Math.floorDiv(steps, step) + 1 else -Math.floorDiv(-steps, step) - 1
  return (range.first + next * step).coerceIn(range)
}

/**
 * Bottom padding (share of the video frame's height) that puts subtitles [position] percent
 * above the bottom of the part of the frame that is on screen. In "fill" the frame is taller
 * than the screen, and padding measured from its own edge would push low subtitles off screen.
 */
internal fun subtitleBottomFraction(frameTop: Int, frameBottom: Int, viewHeight: Int, position: Int): Float {
  val frameHeight = frameBottom - frameTop
  if (frameHeight <= 0 || viewHeight <= 0) return position / 100f
  val visible = min(frameBottom, viewHeight) - max(frameTop, 0)
  val hidden = max(0, frameBottom - viewHeight)
  return ((hidden + visible * position / 100f) / frameHeight).coerceIn(0f, 1f)
}

/**
 * Shape of the picture without the black bars baked into it, from a small copy of the frame
 * (web `aspectFit.ts` measureContentAspect). Null when the frame is too dark to tell.
 */
internal fun contentAspect(pixels: IntArray, width: Int, height: Int, videoAspect: Float): Float? {
  fun isDark(y: Int): Boolean {
    for (x in 2 until width - 2) {
      val p = pixels[y * width + x]
      if (0.299f * (p shr 16 and 0xFF) + 0.587f * (p shr 8 and 0xFF) + 0.114f * (p and 0xFF) >= 28f) return false
    }
    return true
  }
  var top = 0
  while (top < height / 2 && isDark(top)) top++
  var bottom = 0
  while (bottom < height / 2 && isDark(height - 1 - bottom)) bottom++
  if (top + bottom >= height - 4) return null
  // Uneven bars are a dark floor or a caption, not a letterbox.
  if (abs(top - bottom) > 2) return videoAspect
  return videoAspect * height / (height - 2 * min(top, bottom))
}

/** Zoom that crops only the baked-in bars (web `aspectFit.ts` smartScale). */
internal fun smartScale(boxW: Int, boxH: Int, videoAspect: Float, contentAspect: Float): Float {
  if (boxW <= 0 || boxH <= 0 || videoAspect <= 0f || contentAspect <= 0f) return 1f
  val drawnW = min(boxW.toFloat(), boxH * videoAspect)
  val drawnH = drawnW / videoAspect
  val contentW = if (contentAspect >= videoAspect) drawnW else drawnH * contentAspect
  val contentH = if (contentAspect >= videoAspect) drawnW / contentAspect else drawnH
  val scale = min(boxW / contentW, boxH / contentH)
  return if (scale < 1.02f) 1f else min(scale, 1.6f)
}
