package com.ozgurceizle.app

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.tanh

/**
 * Mono, left / right balance, delay and volume boost on decoded 16-bit sound, like the web
 * player's audio chain (web `player/audioGraph.ts`). The fields are set from the main thread
 * and read per buffer on the playback thread, so a change is heard without a restart.
 * Surround passed through to a receiver never reaches it.
 */
@OptIn(UnstableApi::class)
internal class AudioEffectsProcessor : BaseAudioProcessor() {
  @Volatile var mono = false
  /** Percent, -100 (left only) … 100 (right only). */
  @Volatile var balance = 0
  @Volatile var delayMs = 0
  /** Percent, 100 = unchanged. */
  @Volatile var boost = 100

  /** Frames of silence put in front of the sound since the last flush. */
  private var delayedFrames = 0

  override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat =
    if (inputAudioFormat.encoding == C.ENCODING_PCM_16BIT) inputAudioFormat else AudioProcessor.AudioFormat.NOT_SET

  override fun queueInput(inputBuffer: ByteBuffer) {
    val channels = inputAudioFormat.channelCount
    val frameSize = channels * 2
    var frames = inputBuffer.remaining() / frameSize
    if (frames == 0) return
    // The player's clock counts what was put in, so silence in front makes the sound late by that much.
    val wanted = (delayMs * inputAudioFormat.sampleRate.toLong() / 1000).toInt()
    var silence = 0
    if (wanted > delayedFrames) {
      silence = wanted - delayedFrames
      delayedFrames = wanted
    } else if (wanted < delayedFrames) {
      val dropped = minOf(delayedFrames - wanted, frames)
      inputBuffer.position(inputBuffer.position() + dropped * frameSize)
      delayedFrames -= dropped
      frames -= dropped
    }
    val out = replaceOutputBuffer((silence + frames) * frameSize)
    repeat(silence * channels) { out.putShort(0) }

    val gain = boost / 100f
    val toMono = mono && channels > 1
    val left = minOf(1f, 1f - balance / 100f)
    val right = minOf(1f, 1f + balance / 100f)
    if (gain == 1f && !toMono && balance == 0) {
      out.put(inputBuffer)
    } else {
      repeat(frames) {
        val at = inputBuffer.position()
        var mix = 0
        if (toMono) for (c in 0 until channels) mix += inputBuffer.getShort(at + c * 2)
        for (c in 0 until channels) {
          val sample = if (toMono) mix.toFloat() / channels else inputBuffer.getShort(at + c * 2).toFloat()
          // Front left / right; the other channels of a surround track stay as they are.
          val side = if (c == 0 && channels > 1) left else if (c == 1) right else 1f
          out.putShort(limit(sample * gain * side))
        }
        inputBuffer.position(at + frameSize)
      }
    }
    out.flip()
  }

  override fun onFlush() {
    delayedFrames = 0
  }

  override fun onReset() {
    delayedFrames = 0
  }

  companion object {
    private const val KNEE = 28_000f
    private const val ROOM = Short.MAX_VALUE - KNEE

    /** Boosted peaks bend towards the ceiling instead of being cut off flat. */
    internal fun limit(sample: Float): Short {
      val size = abs(sample)
      if (size <= KNEE) return sample.roundToInt().toShort()
      val bent = KNEE + ROOM * tanh((size - KNEE) / ROOM)
      return (if (sample < 0) -bent else bent).roundToInt().toShort()
    }
  }
}
