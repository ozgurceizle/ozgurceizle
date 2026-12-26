package com.ozgurceizle.app

import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class AudioEffectsProcessorTest {
  private fun processor(set: AudioEffectsProcessor.() -> Unit) = AudioEffectsProcessor().apply {
    set()
    configure(AudioProcessor.AudioFormat(1_000, 2, C.ENCODING_PCM_16BIT))
    flush()
  }

  private fun AudioEffectsProcessor.run(vararg samples: Int): List<Int> {
    val input = ByteBuffer.allocateDirect(samples.size * 2).order(ByteOrder.nativeOrder())
    samples.forEach { input.putShort(it.toShort()) }
    input.flip()
    queueInput(input)
    assertEquals(0, input.remaining())
    val out = output
    return List(out.remaining() / 2) { out.short.toInt() }
  }

  @Test
  fun neutralPassesThrough() = assertEquals(listOf(100, -200, 300, 400), processor {}.run(100, -200, 300, 400))

  @Test
  fun monoAndBalance() {
    assertEquals(listOf(200, 200), processor { mono = true }.run(100, 300))
    assertEquals(listOf(100, 0), processor { balance = -100 }.run(100, 300))
    assertEquals(listOf(50, 300), processor { balance = 50 }.run(100, 300))
  }

  @Test
  fun boostNeverWraps() {
    assertEquals(listOf(300, -300), processor { boost = 300 }.run(100, -100))
    val (loud, low) = processor { boost = 300 }.run(30_000, -30_000)
    assertTrue(loud in 28_000..32_767)
    assertEquals(-loud, low)
  }

  @Test
  fun delayAddsSilenceOnceAndGivesItBack() {
    val p = processor { delayMs = 2 }
    assertEquals(listOf(0, 0, 0, 0, 1, 1), p.run(1, 1))
    assertEquals(listOf(2, 2), p.run(2, 2))
    p.delayMs = 1
    assertEquals(listOf(4, 4), p.run(3, 3, 4, 4))
    // A seek flushes the chain: the delay is put in again.
    p.flush()
    assertEquals(listOf(0, 0, 5, 5), p.run(5, 5))
  }
}
