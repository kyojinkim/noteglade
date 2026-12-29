@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import java.text.NumberFormat
import org.json.JSONObject

@Composable
private fun ResultsContainer(library: Boolean, refreshing: Boolean, send: Send, content: @Composable () -> Unit) {
  if (library) {
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = { if (!refreshing) send("refresh", "", "") }, modifier = Modifier.fillMaxSize()) {
      content()
    }
  } else content()
}

@Composable
internal fun LibraryPanel(p: JSONObject, send: Send) {
  val kind = p.optString("kind")
  @Composable fun action(label: String, id: String, value: String = "", enabled: Boolean = true) {
    TextButton({ send(id, value, "") }, enabled = enabled) { Text(label) }
  }
  val saved = kind == "saved"
  val picker = kind == "home"
  val rows = remember(p) { p.optJSONArray("rows")?.rows().orEmpty() }
  val locale = LocalConfiguration.current.locales[0]
  val numbers = remember(locale) { NumberFormat.getIntegerInstance(locale) }
  fun JSONObject.countLabel() = numbers.format(optInt("count"))
  val scope = p.optString("searchScope")
  val folder = p.optString("folder")
  val title = if (saved) "Saved offline" else if (picker) "Choose Home" else p.optString("title")
  val colors = MaterialTheme.colorScheme
  if (kind == "library") LibraryBar(p, rows.any { it.optString("kind") == "folders" }, send)
  else SectionBar(title) {
    BarAction("close", "Close") { send(if (saved) "back" else "close", "", "") }
  }
  if (saved && p.optInt("total") > 0) action(p.optString("summary"),"storage")
  LibrarySearch(p, send)
  val error = p.optString("error").takeUnless { p.isNull("error") || it.isBlank() }
  val hidden = if (saved) p.optInt("hidden") else 0
  // One button is enough for both notices, because it checks everything again.
  @Composable fun notice(text: String, icon: String, retry: Boolean = true) {
    Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically) {
      Glyph(icon, colors.onSurfaceVariant, 20)
      Text(text, Modifier.weight(1f))
      if (retry && !p.optBoolean("busy")) action(if (p.optBoolean("offline")) "Retry connection" else "Retry", "retry")
    }
  }
  val full = saved && p.optBoolean("full")
  if (full) notice("Not enough storage to update", "partial")
  if (hidden > 0) notice("$hidden ${if (hidden == 1) "item" else "items"} hidden until access is confirmed", "lock", !full)
  val galleryCards = p.optString("tab") == "gallery" && p.optBoolean("grid")
  val spacing = documentSpacing(galleryCards)
  ResultsContainer(kind == "library", p.optBoolean("refreshing"), send) {
    key(folder, p.optBoolean("history"), p.optInt("reset"), p.optString("term"), p.optString("order")) {
      LazyColumn(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(if (saved || p.optBoolean("grid")) spacing else 0.dp),
        contentPadding = PaddingValues(bottom = 16.dp)) {
        if (rows.isEmpty()) item {
          when {
            p.optBoolean("missing") -> {
              Text("Folder unavailable")
              action("Browse", "root")
            }
            p.optBoolean("loading") -> LinearProgressIndicator(Modifier.fillMaxWidth())
            error != null -> {
              Text(error, color = colors.error)
              action("Retry", "retry")
            }
            p.optString("tab") == "search" && p.optString("term").isBlank() -> {
              Column(Modifier.fillMaxWidth().padding(vertical = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Glyph("search", colors.onSurfaceVariant, 32)
                Text(p.optString("prompt"), style = MaterialTheme.typography.titleMedium)
                Caption(when (scope) {
                  "saved" -> "Search items saved on this phone."
                  "folder" -> "Includes subfolders."
                  else -> "Search your notes and files."
                })
              }
            }
            !saved -> Text(p.optString("blank"))
            p.optInt("total") > 0 -> action("Clear filter", "clear")
            hidden == 0 -> action("No saved items · Continue", "empty",
              enabled = !p.optBoolean("busy") || !p.optBoolean("offline"))
          }
        }
        items(rows.size) { index ->
          val row = rows[index]
          val dir = row.optJSONObject("folder")
          when {
            saved -> Row(Modifier.clip(RoundedCornerShape(18.dp)).background(MaterialTheme.colorScheme.surface),
              verticalAlignment = Alignment.CenterVertically) {
              ListItem(onClick = { send("open",row.getString("id"),"") },modifier = Modifier.weight(1f),
                supportingContent = {
                  Text(row.optString("status"))
                  if (row.has("warning")) Text(row.optString("warning"),color = MaterialTheme.colorScheme.error)
                }) { Text(row.optString("title")) }
              action("Manage","manage",row.getString("id"))
            }
            dir != null -> LibraryRow("browse", dir.getString("name"), dir.optString("place"), dir.countLabel()) {
              send("folder", dir.getString("path"), "")
            }
            row.has("item") -> DocumentRow(row, folder, p.optBoolean("single"), galleryCards, send)
            row.optString("kind") == "heading" -> CountHeading(p.optString("heading"), p.countLabel())
            row.optString("kind") == "folders" -> {
              val folded = p.optBoolean("folded")
              LibraryHeading("Folders",
                Modifier.clickable(role = Role.Button) { send("fold", "", "") }
                  .semantics { stateDescription = if (folded) "Collapsed" else "Expanded" }
              ) {
                Box(Modifier.rotate(if (folded) -90f else 0f)) {
                  Glyph("down", colors.onSurfaceVariant, 20)
                }
              }
            }
            row.optString("kind") == "recent" -> action("Recently opened","recent")
            row.optString("kind") == "blank" -> Text(p.optString("blank"))
            row.optString("kind") == "notice" -> {
              val notice = row.getJSONObject("notice")
              Text(notice.optString("text"))
              if (notice.has("action")) action(notice.optString("label"),notice.getString("action"))
            }
            row.optString("kind") == "more" -> action("Show more (${row.countLabel()})", "more")
            row.optString("kind") == "places" -> CountHeading("Folders", row.countLabel())
            row.optString("kind") == "morePlaces" -> action("Show more folders (${row.countLabel()})", "places")
          }
        }
      }
    }
  }
}
