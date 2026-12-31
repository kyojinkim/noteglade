package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp

private val symbols = mapOf(
  "next" to "M4 12H20M13 5L20 12L13 19",
  "down" to "M6 9L12 15L18 9",
  "logout" to "M10 4H4V20H10 M10 12H21 M16 7L21 12L16 17",
  "info" to "M3 12A9 9 0 1 0 21 12A9 9 0 1 0 3 12 M12 11V16 M12 8V8.2",
  "lock" to "M5 10H19V21H5Z M8 10V7A4 4 0 0 1 16 7V10 M12 14V17",
  "offline" to "M3 3L21 21 M2 8Q4 6 6 6 M10 5Q17 4 22 8 M5 12Q8 9 10 10 M15 10Q17 10 19 12 M8 16Q12 13 16 16 M12 19V20",
  "external" to "M13 3H21V11 M21 3L11 13 M9 5H4V20H19V15",
  "shield" to "M12 2L21 6V11Q21 18 12 22Q3 18 3 11V6Z M8 12L11 15L16 9",
  "close" to "M6 6L18 18M18 6L6 18",
  "more" to "M12 5v.5M12 12v.5M12 19v.5",
  "book" to "M4 5Q4 3 6 3H19V21H6Q4 21 4 19Z M4 19Q4 17 6 17H19 M9 3V11L12 9L15 11V3",
  "save" to "M12 3V15M7 10L12 15L17 10M3 15V20H21V15",
  "bookmark" to "M5 3H19V21L12 16L5 21Z",
  "recent" to "M3 12A9 9 0 1 0 12 3A9 9 0 0 0 3 12Z M12 7V12L16 14",
  "refresh" to "M20 10A8 8 0 1 0 20 15M20 4V10H14",
  "copy" to "M8 8H21V21H8Z M15 5V3H3V15H5",
  "textSize" to "M2 19L6 9L10 19 M4 16H8 M10 19L16 4L22 19 M12 14H20",
  "downloadCircle" to "M2 12A10 10 0 1 0 22 12A10 10 0 1 0 2 12 M12 7V17 M8 13L12 17L16 13",
  "arrowDown" to "M12 4V20 M5 13L12 20L19 13",
  "partial" to "M12 3L22 20H2Z M12 10V14 M12 17V17.2",
  "savedCircle" to "M2 12A10 10 0 1 0 22 12A10 10 0 1 0 2 12 M7 12L10 15L17 8",
  "shieldOff" to "M3 3L21 21 M7 4L12 2L21 6V11Q21 14 19 16 M3 7V11Q3 18 12 22L16 19",
  "originalSize" to "M2 10A8 8 0 1 0 18 10A8 8 0 1 0 2 10 M16 16L22 22 M8 8L10 6V14",
  "fit" to "M3 3L10 10 M4 10H10V4 M21 21L14 14 M20 14H14V20",
  "return" to "M8 3L3 8L8 13 M3 8H14Q21 8 21 15V20",
  "code" to "M7 6L1 12L7 18 M17 6L23 12L17 18 M14 3L10 21",
  "photo" to "M3 4H21V20H3Z M3 17L9 11L14 16L17 13L21 17 M16 8H17",
  "file" to "M5 2H14L20 8V22H5Z M14 2V8H20M9 12H16M9 16H14",
  "expand" to "M4 10V4H10M14 4H20V10M20 14V20H14M10 20H4V14",
  "server" to "M3 3H21V9H3Z M3 15H21V21H3Z M6 6H7 M6 18H7 M17 6H18 M17 18H18 M6 9V15 M18 9V15",
  "cloud" to "M6 19C0 19 0 11 5 10C5 2 16 1 18 9C25 9 25 19 18 19Z",
  "filter" to "M2 6H22M6 12H18M10 18H14",
  "quote" to "M4 7H10V13Q10 17 6 18 M4 7V13H10 M14 7H20V13Q20 17 16 18 M14 7V13H20",
  "check" to "M5 12L10 17L19 7",
  "back" to "M20 12H4M11 5L4 12L11 19",
  "home" to "M2 11L12 2L22 11 M5 9V21H10V14H14V21H19V9",
  "work" to "M3 7H21V20H3Z M8 7V4H16V7 M3 11Q12 15 21 11 M12 12V15",
  "vault" to "M11 2.5Q12 2 13 2.5L21 6.5Q22 7 21 7.5L13 11.5Q12 12 11 11.5L3 7.5Q2 7 3 6.5Z M2.5 12L11 16.25Q12 16.75 13 16.25L21.5 12 M2.5 17L11 21.25Q12 21.75 13 21.25L21.5 17",
  "browse" to "M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18Z M2 10H22",
  "list" to "M3 5H4 M8 5H21 M3 12H4 M8 12H21 M3 19H4 M8 19H21",
  "gallery" to "M3 3H10V10H3Z M14 3H21V10H14Z M3 14H10V21H3Z M14 14H21V21H14Z",
  "search" to "M18 10.5A7.5 7.5 0 1 1 3 10.5A7.5 7.5 0 1 1 18 10.5M16 16L22 22",
  "settings" to "M10 2H14L15 5L17 6L20 5L22 9L20 11V13L22 15L20 19L17 18L15 19L14 22H10L9 19L7 18L4 19L2 15L4 13V11L2 9L4 5L7 6L9 5Z M16 12A4 4 0 1 1 8 12A4 4 0 1 1 16 12"
)

@Composable
internal fun Glyph(key: String, tint: Color = MaterialTheme.colorScheme.primary, size: Int = 24, modifier: Modifier = Modifier.size(size.dp)) {
  val path = remember(key) { PathParser().parsePathString(symbols.getValue(key)).toPath() }
  Canvas(modifier) {
    scale(this.size.width / 24f, pivot = androidx.compose.ui.geometry.Offset.Zero) {
      drawPath(path,tint,style = Stroke(width = if (key == "check" || key == "more") 3f else 1.8f,cap = StrokeCap.Round,join = StrokeJoin.Round))
    }
  }
}
