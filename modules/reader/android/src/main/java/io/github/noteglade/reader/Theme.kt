@file:OptIn(androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)

package io.github.noteglade.reader

import androidx.compose.foundation.Image
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.core.graphics.drawable.toBitmap
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.size
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

// Use the same blue seed across devices, with separate surface and selection tones.
@Composable
internal fun readerColors(): ColorScheme {
  val dark = isSystemInDarkTheme()
  fun tone(light: Long, night: Long) = Color(if (dark) night else light)
  val primary = tone(0xff005bc5,0xffacc7ff)
  val ink = tone(0xff181c24,0xffe2e5ef)
  val paper = tone(0xfff9f9ff,0xff11141b)
  return (if (dark) darkColorScheme() else expressiveLightColorScheme()).copy(
    primary = primary, onPrimary = tone(0xffffffff,0xff002f6a), surfaceTint = primary,
    primaryContainer = tone(0xffd8e3ff,0xff004493),onPrimaryContainer = tone(0xff003f8a,0xffd8e3ff),
    secondary = tone(0xff475e83,0xffb3c8ed),onSecondary = tone(0xffffffff,0xff1c3151),
    secondaryContainer = tone(0xffdce8ff,0xff304769),onSecondaryContainer = tone(0xff0b3568,0xffdae7ff),
    tertiary = tone(0xff006a66,0xff80d5cd),onTertiary = tone(0xffffffff,0xff003735),
    background = paper,onBackground = ink,surface = paper,onSurface = ink,
    surfaceContainerLowest = tone(0xffffffff,0xff0c0f15),surfaceContainerLow = tone(0xfff2f5fc,0xff191d25),
    surfaceContainer = tone(0xffedf1fa,0xff1e222b),surfaceContainerHigh = tone(0xffe7ebf6,0xff292e38),
    surfaceContainerHighest = tone(0xffe1e6f1,0xff343943),surfaceVariant = tone(0xffe2e7f2,0xff424753),
    onSurfaceVariant = tone(0xff424957,0xffc3c7d4),outline = tone(0xff727886,0xff8d93a0),
    outlineVariant = tone(0xffc3c8d5,0xff424753))
}

// The colors of a comment in Baalda.
internal class CommentColors(val paper: Color, val text: Color, val author: Color)

@Composable
internal fun commentColors() = if (isSystemInDarkTheme()) CommentColors(Color(0x2ef0b429), Color(0xfff3dc9c), Color(0xfff2c45c))
  else CommentColors(Color(0xfffff1c7), Color(0xff5a470c), Color(0xff8a5a00))

// The color of ==text== in Baalda.
@Composable
internal fun highlightColor() = Color(if (isSystemInDarkTheme()) 0x4dffd000 else 0x66ffd000)

// The symbol and the color of each kind of callout. An unknown kind is a note.
@Composable
internal fun calloutStyle(kind: String): Pair<String, Color> {
  val dark = isSystemInDarkTheme()
  return when (kind) {
    "tip" -> "savedCircle" to Color(if (dark) 0xff3cb883 else 0xff1f7a4f)
    "warning" -> "partial" to Color(if (dark) 0xfff0b429 else 0xff9a5b00)
    "danger" -> "close" to MaterialTheme.colorScheme.error
    "quote" -> "quote" to MaterialTheme.colorScheme.onSurfaceVariant
    else -> "info" to MaterialTheme.colorScheme.primary
  }
}

@Composable
internal fun BrandMark() {
  val context = LocalContext.current
  val logo = remember(context) {
    context.packageManager.getApplicationIcon(context.packageName).toBitmap(192,192).asImageBitmap()
  }
  Image(logo,null,Modifier.size(60.dp).clip(MaterialShapes.Cookie9Sided.toShape()))
}
