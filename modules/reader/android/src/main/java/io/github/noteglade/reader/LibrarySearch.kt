@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
internal fun LibrarySearch(p: JSONObject, send: Send) {
  val picker = p.optString("kind") == "home"
  val saved = p.optString("kind") == "saved"
  val scope = p.optString("searchScope")
  val folder = p.optString("folder")
  val colors = MaterialTheme.colorScheme
  if (scope.isNotEmpty() || picker) {
    // The tab already owns the results. Keep focus here instead of
    // transferring it to an expanded search dialog.
    var term by remember(p.optString("reset"),folder,p.optBoolean("history")) { mutableStateOf(p.optString("term")) }
    val focus = androidx.compose.ui.platform.LocalFocusManager.current
    Surface(Modifier.fillMaxWidth(),shape = SearchBarDefaults.inputFieldShape,color = colors.surfaceContainerHigh) {
      TextField(value = term,onValueChange = { term = it; send("query",it,"") },
        singleLine = true,modifier = Modifier.fillMaxWidth(),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
        colors = TextFieldDefaults.colors(focusedContainerColor = Color.Transparent,unfocusedContainerColor = Color.Transparent,
          focusedIndicatorColor = Color.Transparent,unfocusedIndicatorColor = Color.Transparent),
        leadingIcon = { Glyph("search",colors.onSurfaceVariant,21) },
        trailingIcon = if (term.isNotEmpty()) ({
          IconButton({ term = ""; send("query","","") },Modifier.semantics { contentDescription = "Clear search" }) {
            Glyph("close",colors.onSurfaceVariant,20)
          }
        }) else null,placeholder = { Text(p.optString("prompt","Search")) })
    }
  }
  FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
    val scopes = listOfNotNull(if (!p.optBoolean("offline")) "vault" else null,
      if (p.has("scopeFolder")) "folder" else null,"saved")
    if (scope.isNotEmpty() && !picker && scopes.size > 1) {
      scopes.forEach { v ->
        FilterChip(selected = scope == v,onClick = { send("scope",v,"") },
          label = { Text(v.replaceFirstChar { it.uppercase() }) })
      }
    }
    if (saved && p.has("filters")) {
      var open by remember { mutableStateOf(false) }
      val current = p.optString("filter")
      Box {
        FilterChip(selected = current != "All types", onClick = { open = true },
          label = { Text(current) }, trailingIcon = { Glyph("down", LocalContentColor.current, 18) })
        DropdownMenu(open, { open = false }) {
          MenuChoices(p, "Show", "filters", "filter") { open = false; send("filter", it, "") }
        }
      }
    }
  }
}
