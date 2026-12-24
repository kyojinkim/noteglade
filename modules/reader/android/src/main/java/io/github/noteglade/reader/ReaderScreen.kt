package io.github.noteglade.reader

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlinx.coroutines.*
import org.json.JSONObject

@Composable
fun ReaderScreen(page: JSONObject, blocks: org.json.JSONArray, send: Send) {
  val kind = page.optString("kind")
  val busy = page.optBoolean("busy", false)
  val colors = readerColors()
  val account = kind == "connect" || kind == "signIn"
  val grouped = account || kind in listOf("settings","vaults","saved","library","home","consent")
  MaterialExpressiveTheme(colorScheme = colors) {
    if (kind in listOf("choices","pages","storage")) {
      key(kind,page.optString("title")) { ReaderSheet(page,send) }
      return@MaterialExpressiveTheme
    }
    Surface(Modifier.fillMaxSize(), color = if (grouped) colors.surfaceContainerLowest else colors.surface) {
      val outer = kind in listOf("connect","signIn","vaults","home","consent") || page.optBoolean("preview") ||
        (kind == "status" && page.optString("icon") != "house")
      val pad = if (kind in listOf("bar","tabs")) 0 else if (account) 24 else 16
      // The library host ends above the RN tab bar and safe area. Only pad
      // for the part of the window-wide IME that overlaps this host.
      val insets = when {
        outer -> Modifier.safeDrawingPadding()
        kind == "library" -> {
          val view = LocalView.current
          var below by remember { mutableIntStateOf(0) }
          Modifier.onGloballyPositioned { layout ->
            val bottom = layout.positionInWindow().y.roundToInt() + layout.size.height
            below = (view.rootView.height - bottom).coerceAtLeast(0)
          }.consumeWindowInsets(WindowInsets(bottom = below))
        }
        else -> Modifier
      }
      Column(Modifier.fillMaxSize().then(insets).imePadding().padding(horizontal = pad.dp)) {
        if (!account && kind != "status" && kind != "reader" && busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (!account && kind !in listOf("status", "vaults", "library", "home", "saved") && page.optString("error").isNotBlank()) {
          Text(page.optString("error"), color = colors.error)
        }
        when (kind) {
          "connect","signIn" -> Account(page,busy,send)
          "reader" -> key(page.optBoolean("raw"),page.optString("title")) {
            val full = page.optBoolean("full")
            val loading = page.optBoolean("loading")
            val reading = !loading && !full && !page.optBoolean("preview") && blocks.length() > 0 &&
              page.optString("error").isBlank() && page.optString("linkError").isBlank()
            var hidden by remember(reading, blocks) { mutableStateOf(false) }
            val scroll = remember(reading, blocks) {
              object : NestedScrollConnection {
                override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
                  // Observe vertical drags only. Don't intercept table scrolling or react to restored positions.
                  if (reading && source == NestedScrollSource.UserInput) {
                    if (consumed.y < 0f) hidden = true
                    else if (consumed.y > 0f || available.y > 0f) hidden = false
                  }
                  return Offset.Zero
                }
              }
            }
            if (!full) AnimatedVisibility(!hidden, enter = expandVertically(expandFrom = Alignment.Top),
              exit = shrinkVertically(shrinkTowards = Alignment.Top)) { Header(page,send) }
            if (loading) {
              Box(Modifier.fillMaxWidth().padding(top = 80.dp), contentAlignment = Alignment.TopCenter) {
                CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
              }
            } else {
              if (page.optBoolean("empty")) Text("This note is empty.")
              if (page.optString("error").isNotBlank()) TextButton({ send("retry","","") }) { Text("Retry") }
              if (page.optString("linkError").isNotBlank()) TextButton({ send("linkError","","") }) { Text(page.optString("linkError")) }
              if (blocks.length() > 0 && page.optString("error").isBlank()) Box(Modifier.fillMaxSize().nestedScroll(scroll)) {
                Document(page,blocks,send)
              }
            }
          }
          else -> Panel(page,send)
        }
      }
    }
  }
}
