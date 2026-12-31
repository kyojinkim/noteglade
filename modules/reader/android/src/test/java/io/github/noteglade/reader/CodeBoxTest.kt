package io.github.noteglade.reader

import androidx.compose.ui.text.AnnotatedString
import org.junit.Assert.assertEquals
import org.junit.Test

class CodeBoxTest {
  @Test fun longCodeIsCutBetweenLinesOnly() {
    for (text in listOf("", "a", "a\nb", "a\nb\n", "\n\n\n\n", (1..1001).joinToString("\n"))) {
      val parts = codeParts(AnnotatedString(text), 2)
      assertEquals(text, parts.joinToString("\n") { it.text })
      assertEquals(true, parts.all { it.text.count { c -> c == '\n' } < 2 })
    }
  }
}
