package io.github.noteglade.reader

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.util.LruCache
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.nio.ByteBuffer
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

// Drawn once for each appearance, so a diagram that scrolls back keeps its height.
internal object Diagrams {
  // `diagram` is null when Mermaid could not draw it.
  class Outcome(val diagram: Diagram?)
  private val cache = object : LruCache<String, Outcome>(24 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Outcome) = key.length * 2 + (value.diagram?.png?.size ?: 0) + 100
  }
  private var renderer: DiagramRenderer? = null

  private fun key(source: String, dark: Boolean) = (if (dark) "dark\n" else "light\n") + source
  fun known(source: String, dark: Boolean): Outcome? = cache.get(key(source, dark))

  suspend fun draw(context: Context, source: String, dark: Boolean): Outcome {
    known(source, dark)?.let { return it }
    val app = context.applicationContext
    val renderer = renderer ?: DiagramRenderer(app, plugins = { app.assets.open("plugins.js").use { it.readBytes() } }) { app.assets.open("mermaid.min.js").use { it.readBytes() } }.also { renderer = it }
    return try { Outcome(renderer.draw(source, dark)).also { cache.put(key(source, dark), it) } }
    catch (e: CancellationException) { throw e }
    catch (e: Exception) {
      // Another try can help when the web view closed, but not when the text is wrong or takes too long.
      Outcome(null).also { if ((e as? DiagramFailure)?.problem != DiagramProblem.UNAVAILABLE) cache.put(key(source, dark), it) }
    }
  }
}

// `edge`: no more pixels than this on the longer side.
@Composable
private fun picture(diagram: Diagram, edge: Int) = produceState<Bitmap?>(null, diagram, edge) {
  value = withContext(Dispatchers.IO) {
    runCatching {
      ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(diagram.png))) { decoder, info, _ ->
        val scale = edge.toFloat() / max(info.size.width, info.size.height)
        if (scale < 1f) decoder.setTargetSize(max(1, (info.size.width * scale).toInt()), max(1, (info.size.height * scale).toInt()))
      }
    }.getOrNull()
  }
}

// The diagram of a code block. Its code takes its place when Mermaid cannot draw it.
@Composable
internal fun NoteDiagram(source: String, size: Int, code: @Composable () -> Unit) {
  val context = LocalContext.current
  val dark = isSystemInDarkTheme()
  val outcome by key(source, dark) {
    produceState(Diagrams.known(source, dark)) { if (value == null) value = Diagrams.draw(context, source, dark) }
  }
  // The diagram in the other appearance stays until the new one is drawn, so the enlarged one stays open.
  val shown = remember(source) { mutableStateOf<Diagrams.Outcome?>(null) }
  val current = outcome ?: shown.value
  SideEffect { shown.value = current }
  when {
    current == null -> Box(Modifier.fillMaxWidth().height(200.dp).background(MaterialTheme.colorScheme.surfaceContainer, RoundedCornerShape(12.dp))
      .semantics { contentDescription = "Drawing the diagram" }, contentAlignment = Alignment.Center) {
      CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
    }
    current.diagram == null -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      code()
      Text("This diagram couldn’t be drawn.", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
    }
    else -> DisableSelection { DiagramCard(source, current.diagram, size, code) }
  }
}

@Composable
private fun DiagramCard(source: String, diagram: Diagram, size: Int, code: @Composable () -> Unit) {
  val label = if (diagram.title.isEmpty()) "Diagram" else "Diagram, " + diagram.title
  var enlarged by remember { mutableStateOf(false) }
  BoxWithConstraints(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceContainer)) {
    // The letters of Mermaid have 16 points. They become a little smaller than the text of the note,
    // and smaller again to fit the width, but a very wide diagram scrolls instead.
    val room = maxWidth
    val density = LocalDensity.current
    val natural = with(density) { size.sp.toDp().value } * 0.9f / 16
    val scale = min(natural, max(natural * 0.65f, (room.value - 28) / diagram.width))
    val width = (diagram.width * scale).dp
    val height = (diagram.height * scale).dp
    val edge = with(density) { ceil(max(width.toPx(), height.toPx())).toInt() }
    val image by picture(diagram, edge)
    // A diagram that reaches the corner starts below the button.
    val top = if (room - width < 104.dp) 48.dp else 14.dp
    Box(Modifier.horizontalScroll(rememberScrollState()).widthIn(min = room).padding(start = 14.dp, end = 14.dp, top = top, bottom = 14.dp),
      contentAlignment = Alignment.Center) {
      Box(Modifier.size(width, height)) {
        image?.let { Image(it.asImageBitmap(), label, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds) }
      }
    }
    // Only this button enlarges. A tap on the diagram itself is often a scroll that did not move.
    IconButton({ enlarged = true }, Modifier.align(Alignment.TopEnd).size(48.dp).semantics { contentDescription = "Enlarge diagram" }) {
      Box(Modifier.size(32.dp).background(MaterialTheme.colorScheme.surfaceContainerHighest.copy(alpha = 0.9f), CircleShape), contentAlignment = Alignment.Center) {
        Glyph("expand", MaterialTheme.colorScheme.onSurfaceVariant, 16)
      }
    }
  }
  if (enlarged) DiagramViewer(source, diagram, label, code) { enlarged = false }
}

// Starts with the whole diagram on the screen.
@Composable
private fun DiagramViewer(source: String, diagram: Diagram, label: String, code: @Composable () -> Unit, close: () -> Unit) {
  var coded by remember { mutableStateOf(false) }
  var zoomed by remember { mutableStateOf(false) }
  Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
    DialogBars()
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
      Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        Box(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp)) {
          IconButton(close, Modifier.align(Alignment.CenterStart).size(48.dp).semantics { contentDescription = "Close" }) { Glyph("close", MaterialTheme.colorScheme.onSurface) }
          SingleChoiceSegmentedButtonRow(Modifier.align(Alignment.Center).padding(horizontal = 52.dp)) {
            listOf("Diagram", "Code").forEachIndexed { i, name ->
              SegmentedButton(selected = coded == (i == 1), onClick = { coded = i == 1 }, shape = SegmentedButtonDefaults.itemShape(i, 2), icon = {}) {
                Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
            }
          }
        }
        Box(Modifier.fillMaxSize()) {
          // Stays below the code, so it keeps its zoom and its place. Another text starts again, another appearance does not.
          Box(if (coded) Modifier.clearAndSetSemantics {} else Modifier) { key(source) { DiagramZoom(diagram, label) { zoomed = true } } }
          ZoomHint(zoomed, coded, Modifier.align(Alignment.BottomCenter))
          if (coded) Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.surface) {
            SelectionContainer { Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) { code() } }
          }
        }
      }
    }
  }
}

// Once, when the first diagram is enlarged. Who zooms before that needs no hint.
@Composable
private fun ZoomHint(zoomed: Boolean, coded: Boolean, modifier: Modifier) {
  val context = LocalContext.current
  var hint by remember { mutableStateOf(false) }
  // The code ends the hint. Before the hint comes, it only waits for the diagram again.
  LaunchedEffect(coded) {
    hint = false
    if (coded) return@LaunchedEffect
    val seen = context.getSharedPreferences("reader", Context.MODE_PRIVATE)
    val spoken = context.getSystemService(AccessibilityManager::class.java).isTouchExplorationEnabled
    if (spoken || seen.getBoolean("diagramZoomHintSeen", false)) return@LaunchedEffect
    // The view is still coming up.
    delay(500)
    seen.edit().putBoolean("diagramZoomHintSeen", true).apply()
    hint = true
    delay(2000)
    hint = false
  }
  AnimatedVisibility(hint && !zoomed, modifier.padding(bottom = 16.dp).clearAndSetSemantics {}, enter = fadeIn(), exit = fadeOut()) {
    Text("Pinch to zoom", Modifier.background(MaterialTheme.colorScheme.inverseSurface.copy(alpha = 0.9f), CircleShape).padding(horizontal = 16.dp, vertical = 10.dp),
      color = MaterialTheme.colorScheme.inverseOnSurface, style = MaterialTheme.typography.labelLarge)
  }
}

@Composable
private fun DiagramZoom(diagram: Diagram, label: String, zoomed: () -> Unit) {
  val image by picture(diagram, 4096)
  var viewport by remember { mutableStateOf(IntSize.Zero) }
  var zoom by remember { mutableFloatStateOf(1f) }
  var at by remember { mutableStateOf(Offset.Zero) }
  // Four times its own size, also for a diagram that starts much smaller to fit the screen.
  val density = LocalDensity.current.density
  val fit = if (viewport == IntSize.Zero) 1f else min(viewport.width / diagram.width, viewport.height / diagram.height) / density
  val largest = max(4f, 4f / fit)
  // Keeps the point under the fingers in its place, and the diagram on the screen.
  fun move(factor: Float, center: Offset, pan: Offset) {
    val next = (zoom * factor).coerceIn(1f, largest)
    val from = center - Offset(viewport.width / 2f, viewport.height / 2f)
    val moved = from - (from - at) * (next / zoom) + pan
    val limit = PanBounds(viewport.width, viewport.height, max(1, diagram.width.toInt()), max(1, diagram.height.toInt()), next)
    zoom = next
    at = Offset(moved.x.coerceIn(-limit.x, limit.x), moved.y.coerceIn(-limit.y, limit.y))
  }
  LaunchedEffect(viewport) { if (viewport != IntSize.Zero) move(1f, Offset.Zero, Offset.Zero) }
  Box(Modifier.fillMaxSize().padding(12.dp).clipToBounds().onSizeChanged { viewport = it }
    .pointerInput(diagram, largest) { detectTransformGestures { center, pan, factor, _ -> if (factor != 1f) zoomed(); move(factor, center, pan) } }
    .pointerInput(diagram, largest) { detectTapGestures(onDoubleTap = { zoomed(); move(if (zoom > 1.01f) 1f / zoom else min(largest, max(2f, 1f / fit)), it, Offset.Zero) }) },
    contentAlignment = Alignment.Center) {
    image?.let {
      Image(it.asImageBitmap(), label, Modifier.fillMaxSize().graphicsLayer {
        scaleX = zoom; scaleY = zoom; translationX = at.x; translationY = at.y
      })
    } ?: CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
  }
}
