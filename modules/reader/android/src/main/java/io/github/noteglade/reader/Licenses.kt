package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

private data class LicenseEntry(val name: String, val detail: String, val paragraphs: org.json.JSONArray)

private fun loadLicenses(context: android.content.Context): List<LicenseEntry> {
  val json = context.assets.open("licenses.json").bufferedReader().use { it.readText() }
  val data = JSONObject(json)
  val own = data.getJSONObject("own")
  val texts = data.getJSONArray("texts")
  return buildList {
    add(LicenseEntry("License", "Apache-2.0", own.getJSONArray("license")))
    add(LicenseEntry("Notice", "Includes code adapted from Baalda", own.getJSONArray("notice")))
    // scripts/licenses.mjs marks a library that only one platform contains.
    for (pkg in data.getJSONArray("packages").rows().filter { it.optString("platform", "android") == "android" }) {
      val detail = listOf(pkg.optString("version"), pkg.optString("license"))
        .filter { it.isNotBlank() }.joinToString(" · ")
      add(LicenseEntry(pkg.getString("name"), detail, texts.getJSONArray(pkg.getInt("text"))))
    }
  }
}

// Makes the system icons readable on a dialog that fills the screen.
@Composable
internal fun DialogBars() {
  val view = LocalView.current
  val light = !isSystemInDarkTheme()
  SideEffect {
    (view.parent as? DialogWindowProvider)?.window?.let { window ->
      WindowCompat.getInsetsController(window, view).apply {
        isAppearanceLightStatusBars = light
        isAppearanceLightNavigationBars = light
      }
    }
  }
}

@Composable
internal fun LicenseDialog(close: () -> Unit) {
  val context = LocalContext.current
  val result by produceState<Result<List<LicenseEntry>>?>(null, context) {
    value = withContext(Dispatchers.IO) { runCatching { loadLicenses(context) } }
  }
  val list = rememberLazyListState()
  var selection by remember { mutableStateOf<LicenseEntry?>(null) }
  val entry = selection
  val back = { if (entry == null) close() else selection = null }
  Dialog(onDismissRequest = back, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
    DialogBars()
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
      Column(Modifier.safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(horizontal = 16.dp),
          verticalAlignment = Alignment.CenterVertically) {
          BarAction("back", "Back", back)
          VaultHeading(entry?.name ?: "Open-source licenses", entry?.detail ?: "Settings")
        }
        val entries = result?.getOrNull()
        when {
          result == null -> LinearProgressIndicator(Modifier.fillMaxWidth())
          entries == null -> Caption("The licenses could not be loaded.", Modifier.padding(16.dp))
          entry != null -> SelectionContainer {
            LazyColumn(contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 16.dp),
              verticalArrangement = Arrangement.spacedBy(12.dp)) {
              items(entry.paragraphs.length()) { i ->
                Text(entry.paragraphs.getString(i), style = MaterialTheme.typography.bodyMedium)
              }
            }
          }
          else -> LazyColumn(state = list, contentPadding = PaddingValues(
            start = 16.dp, end = 16.dp, top = 8.dp, bottom = 16.dp)) {
            items(entries.size) { i ->
              if (i == 0 || i == 2) {
                Text(if (i == 0) "NoteGlade" else "Libraries",
                  Modifier.padding(start = 16.dp, top = if (i == 0) 0.dp else 20.dp, bottom = 8.dp)
                    .semantics { heading() },
                  style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
              }
              val item = entries[i]
              val top = if (i == 0 || i == 2) 16.dp else 0.dp
              val bottom = if (i == 1 || i == entries.lastIndex) 16.dp else 0.dp
              Surface(onClick = { selection = item }, shape = RoundedCornerShape(top, top, bottom, bottom),
                color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                  verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                  Column(Modifier.weight(1f)) {
                    Text(item.name, style = MaterialTheme.typography.bodyLarge)
                    Caption(item.detail)
                  }
                  Box(Modifier.rotate(if (LocalLayoutDirection.current == LayoutDirection.Rtl) 90f else -90f)) {
                    Glyph("down", MaterialTheme.colorScheme.onSurfaceVariant, 18)
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
