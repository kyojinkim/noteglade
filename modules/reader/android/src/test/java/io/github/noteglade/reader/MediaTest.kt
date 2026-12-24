package io.github.noteglade.reader

import android.graphics.Bitmap
import java.io.ByteArrayOutputStream
import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MediaTest {
  private fun opens(bytes: ByteArray, kind: String) = File.createTempFile("media", null).run {
    writeBytes(bytes)
    opens(this, kind).also { delete() }
  }

  @Test fun `a download is good only when it can be shown`() {
    val picture = ByteArrayOutputStream().also {
      Bitmap.createBitmap(300, 200, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.JPEG, 90, it)
    }.toByteArray()
    assertTrue(opens(picture, "image"))
    assertFalse(opens(picture.copyOf(picture.size / 2), "image"))
    assertFalse(opens("text".toByteArray(), "image"))
    assertFalse(opens(picture, "pdf"))
    assertFalse(opens("%PDF-1.7 locked".toByteArray(), "pdf"))
  }
}
