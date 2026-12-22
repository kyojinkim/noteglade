@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
internal fun LibraryBar(p: JSONObject, hasFolders: Boolean, send: Send) {
  val tab = p.optString("tab")
  val search = tab == "search"
  val gallery = tab == "gallery"
  val folder = p.optString("folder")
  val history = p.optBoolean("history")
  val root = folder.isEmpty() && !history
  val parent = folder.substringBeforeLast('/', "")
  val colors = MaterialTheme.colorScheme
  Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
    if (!search && !root) BarAction("back", "Back") {
      send("ancestor", parent, "")
    }
    VaultHeading(p.optString("title"), if (p.optBoolean("offline")) "Offline · Saved items only" else p.optString("vault"))
    if (!search && parent.isNotEmpty()) {
      var open by remember(parent) { mutableStateOf(false) }
      Box {
        BarAction("browse", "Go to folder") { open = true }
        DropdownMenu(open, { open = false }) {
          DropdownMenuItem({ Text("Browse") }, { open = false; send("ancestor", "", "") })
          val parts = parent.split('/')
          parts.forEachIndexed { index, name ->
            DropdownMenuItem({ Text(name) }, {
              open = false
              send("ancestor", parts.take(index + 1).joinToString("/"), "")
            })
          }
        }
      }
    }
    if (!search || p.optString("term").isNotEmpty()) {
      val filters = !history && (!root || tab != "browse")
      val sorts = gallery || hasFolders
      if (filters || sorts) {
        var open by remember(tab, folder, history) { mutableStateOf(false) }
        val label = if (!filters) "Sort folders" else if (sorts) "Filter and sort" else "Filter documents"
        val active = filters && p.optString("filter") != p.optJSONArray("filters")?.optString(0)
        Box {
          CompositionLocalProvider(LocalContentColor provides if (active) colors.primary else colors.onSurface) {
            val selection = listOfNotNull(
              p.optString("filter").takeIf { filters },
              p.optString("order").takeIf { sorts }
            ).joinToString(", ")
            IconButton({ open = true }, Modifier.semantics {
              contentDescription = label
              stateDescription = selection
            }) { Glyph("filter", LocalContentColor.current, 22) }
          }
          DropdownMenu(open, { open = false }) {
            if (filters) MenuChoices(p, "Show", "filters", "filter") { open = false; send("filter", it, "") }
            if (filters && sorts) HorizontalDivider()
            if (sorts) MenuChoices(p, if (gallery) "Sort" else "Sort folders", "orders", "order") {
              open = false
              send("sort", it, "")
            }
          }
        }
      }
      if (search || !root || gallery) {
        val grid = p.optBoolean("grid")
        BarAction(if (grid) "list" else "gallery", if (grid) "Show list" else "Show previews") {
          send("layout", "", "")
        }
      }
    }
  }
}

@Composable
internal fun MenuChoices(p: JSONObject, title: String, key: String, selection: String, choose: (String) -> Unit) {
  val values = p.optJSONArray(key) ?: return
  Text(title, Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
  for (index in 0 until values.length()) {
    val value = values.getString(index)
    val checked = value == p.optString(selection)
    DropdownMenuItem({ Text(value) }, { choose(value) },
      modifier = Modifier.semantics { selected = checked },
      leadingIcon = { if (checked) Glyph("check", MaterialTheme.colorScheme.primary) else Spacer(Modifier.size(24.dp)) })
  }
}
