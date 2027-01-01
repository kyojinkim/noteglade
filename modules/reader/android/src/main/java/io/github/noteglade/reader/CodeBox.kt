package io.github.noteglade.reader

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.json.JSONObject

// False when the text did not reach the clipboard. The reader has been told why.
internal fun copyText(context: Context, label: String, text: String, what: String): Boolean {
  // Leave room for parcel metadata and concurrent Binder transactions.
  if (text.length > 250_000) {
    Toast.makeText(context, "$what too large to copy", Toast.LENGTH_SHORT).show()
    return false
  }
  return try {
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(label, text))
    true
  } catch (_: RuntimeException) {
    Toast.makeText(context, "Could not copy " + what.lowercase(), Toast.LENGTH_SHORT).show()
    false
  }
}

private fun codeStyle(color: String, dark: Boolean): SpanStyle? {
  fun tone(light: Long, night: Long) = Color(if (dark) night else light)
  return when (color) {
    "keyword" -> SpanStyle(tone(0xff8a1fa3, 0xffd9adff))
    "string" -> SpanStyle(tone(0xff1b6630, 0xff93d8a0))
    "number" -> SpanStyle(tone(0xff914500, 0xffffba80))
    "comment" -> SpanStyle(tone(0xff596071, 0xffa7aebc))
    "name" -> SpanStyle(tone(0xff004fb0, 0xffa0c7ff))
    "attr" -> SpanStyle(tone(0xff005f66, 0xff84d8dc))
    "added" -> SpanStyle(tone(0xff145a29, 0xff9be3ab), background = tone(0x2622a04a, 0x3322a04a))
    "removed" -> SpanStyle(tone(0xff96161f, 0xffffb8b5), background = tone(0x1fd03038, 0x40d03038))
    else -> null
  }
}

// The text in parts of whole lines. One very long Text is slow to lay out.
internal fun codeParts(text: AnnotatedString, lines: Int = 200): List<AnnotatedString> = buildList {
  var from = 0
  var count = 0
  for (i in text.indices) if (text[i] == '\n' && ++count == lines) {
    add(text.subSequence(from, i))
    from = i + 1
    count = 0
  }
  add(text.subSequence(from, text.length))
}

// Code, or the diagram that it describes, beside the marker of its list item.
@Composable
internal fun CodeBlock(block: JSONObject, size: Int) {
  val text = block.optString("text")
  val marker = block.optString("marker")
  val bar = MaterialTheme.colorScheme.onSurfaceVariant
  val quoted = block.optBoolean("quote") && !block.has("callout")
  Row(Modifier.fillMaxWidth()
    .then(if (quoted) Modifier.drawBehind { drawRect(bar, size = Size(1.dp.toPx(), this.size.height)) }.padding(start = 14.dp) else Modifier)
    .padding(start = (block.optInt("depth", 1) - 1).coerceAtLeast(0).times(12).dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    if (marker.isNotEmpty()) Text(marker, Modifier.padding(top = 12.dp), color = bar, style = MaterialTheme.typography.bodyLarge.copy(fontSize = size.sp))
    Box(Modifier.weight(1f)) {
      if (block.optBoolean("diagram")) NoteDiagram(text, size) { CodeBox(block, text, size) } else CodeBox(block, text, size)
    }
  }
}

// With `preview`, the code of an HTML box, which goes back to what is drawn from it.
@Composable
internal fun CodeBox(block: JSONObject, text: String, size: Int, preview: (() -> Unit)? = null) {
  val dark = isSystemInDarkTheme()
  val parts = remember(block, dark) {
    codeParts(buildAnnotatedString {
      val runs = block.optJSONArray("runs")
      if (runs == null) append(text)
      else for (run in runs.rows()) {
        val style = codeStyle(run.optString("color"), dark)
        if (style == null) append(run.optString("text")) else withStyle(style) { append(run.optString("text")) }
      }
    })
  }
  val style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace,
    fontSize = (size * 0.84f).sp, lineHeight = (size * 1.26f).sp)
  val lang = block.optString("lang")
  val box = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(12.dp))
  val code: @Composable (Modifier) -> Unit = { modifier ->
    Column(modifier) { parts.forEach { Text(it, softWrap = false, style = style) } }
  }
  // The button never covers the code: it is beside the language, or beside the code when the note names none.
  if (lang.isEmpty()) Row(box) {
    code(Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(start = 14.dp, top = 13.dp, bottom = 13.dp, end = 4.dp))
    CopyButton(text)
  } else Column(box) {
    CodeHeader(lang, size) {
      CopyButton(text)
      // Last, so the button that turns the code on and off stays in one place.
      if (preview != null) CodeSwitch(true, preview)
    }
    code(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 14.dp, bottom = 13.dp, end = 14.dp))
  }
}

@Composable
internal fun CodeHeader(lang: String, size: Int, buttons: @Composable () -> Unit) {
  Row(verticalAlignment = Alignment.CenterVertically) {
    DisableSelection {
      Text(lang, Modifier.weight(1f).padding(start = 14.dp), color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
        overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium.copy(fontSize = (size * 0.76f).sp))
    }
    buttons()
  }
}

// Changes an HTML box between its code and what is drawn from it.
@Composable
internal fun CodeSwitch(on: Boolean, click: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  IconButton(click, Modifier.size(48.dp).semantics { contentDescription = if (on) "Show preview" else "Show code" }) {
    Glyph("code", if (on) colors.primary else colors.onSurfaceVariant, 18)
  }
}

@Composable
private fun CopyButton(text: String) {
  val context = LocalContext.current
  // Grows with each copy, so a second tap starts the time again.
  var copies by remember(text) { mutableIntStateOf(0) }
  var copied by remember(text) { mutableStateOf(false) }
  LaunchedEffect(copies) {
    if (copies == 0) return@LaunchedEffect
    copied = true
    delay(1500)
    copied = false
  }
  val colors = MaterialTheme.colorScheme
  IconButton({ if (copyText(context, "Code", text, "Code")) copies++ },
    Modifier.size(48.dp).semantics { contentDescription = if (copied) "Copied" else "Copy code" }) {
    Glyph(if (copied) "check" else "copy", if (copied) colors.primary else colors.onSurfaceVariant, 18)
  }
}
