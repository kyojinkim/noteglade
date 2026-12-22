@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import org.json.JSONObject

@Composable
internal fun ReaderTools(page: JSONObject,send: Send) {
  val groups = page.getJSONArray("groups")
  val buttons = remember(groups) { (0 until groups.length()).flatMap { groups.getJSONArray(it).rows() } }
  Box(Modifier.fillMaxSize(),contentAlignment = Alignment.Center) {
    if (buttons.singleOrNull()?.optString("id") == "done") {
      FilledIconButton({ send("done","","") },Modifier.semantics { contentDescription = "Exit full screen" }) {
        Glyph("close",LocalContentColor.current)
      }
    } else HorizontalFloatingToolbar(expanded = true,contentPadding = PaddingValues(horizontal = 4.dp)) {
      Row(Modifier.horizontalScroll(rememberScrollState()),verticalAlignment = Alignment.CenterVertically) {
        buttons.forEach { item ->
          val id = item.getString("id")
          val label = item.getString("label")
          val text = item.optString("text",mapOf("previous" to "‹","next" to "›","out" to "−","in" to "+")[id] ?: label)
          TextButton({ send(id,"","") },modifier = Modifier.widthIn(min = 48.dp).semantics { contentDescription = label },
            enabled = !item.optBoolean("disabled"),contentPadding = PaddingValues(horizontal = 8.dp)) {
            Text(text,style = if (item.has("text")) MaterialTheme.typography.labelLarge else MaterialTheme.typography.titleLarge)
          }
        }
      }
    }
  }
}

// Reader choices share their symbol identifiers with iOS.
private val choiceIcons = mapOf(
  "chevron.left.forwardslash.chevron.right" to "code",
  "doc.richtext" to "file",
  "doc.on.doc" to "copy",
  "textformat.size" to "textSize",
  "arrow.clockwise" to "refresh",
  "arrow.down.circle" to "downloadCircle",
  "arrow.down.circle.dotted" to "save",
  "checkmark.circle.fill" to "savedCircle",
  "house" to "home",
  "arrow.uturn.backward" to "return",
  "list.bullet" to "list",
  "shield.slash" to "shieldOff",
  "1.magnifyingglass" to "originalSize",
  "arrow.down.right.and.arrow.up.left" to "fit",
)

@Composable
internal fun ReaderSheet(page: JSONObject,send: Send) {
  val context = LocalContext.current
  var replied by remember { mutableStateOf(false) }
  fun finish(action: String,value: String = "") {
    if (replied) return
    replied = true
    send(action,value,"")
  }
  ModalBottomSheet(onDismissRequest = { finish("close") },
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = page.optString("kind") == "choices")) {
    val pages = page.optString("kind") == "pages"
    val current = page.optInt("current",1)
    val choices = page.optJSONArray("choices")?.rows().orEmpty()
    val count = if (pages) page.getInt("count") else choices.size
    val state = androidx.compose.foundation.lazy.rememberLazyListState(if (pages) (current-1).coerceAtLeast(0) else 0)
    LazyColumn(state = state,modifier = Modifier.fillMaxWidth(),contentPadding = PaddingValues(bottom = 24.dp)) {
      item {
        Column(Modifier.padding(horizontal = 24.dp,vertical = 8.dp)) {
          Text(if (pages) "Go to page" else page.optString("title"),style = MaterialTheme.typography.titleLarge)
          page.optJSONObject("info")?.let { Caption(it.optString("path")); DocumentStatus(it) }
        }
      }
      if (page.optString("kind") == "storage") {
        item {
          Text(page.optString("amount"),Modifier.padding(horizontal = 24.dp),style = MaterialTheme.typography.headlineMedium)
          page.getJSONArray("parts").rows().forEach { part ->
            ListItem(trailingContent = { Text(part.getString("size")) }) { Text(part.getString("name")) }
          }
          TextButton({ finish("settings") },Modifier.padding(horizontal = 16.dp)) { Text("Settings") }
        }
      }
      items(count) { index ->
        val option = choices.getOrNull(index)
        val icon = option?.optString("icon")?.let(choiceIcons::get)
        val label = option?.getString("label") ?: "Page " + (index + 1)
        val selected = option?.optBoolean("selected") ?: (current == index + 1)
        ListItem(onClick = {
          if (option?.has("copy") == true) {
            val text = option.getString("copy")
            // Leave room for parcel metadata and concurrent Binder transactions.
            if (text.length > 250_000) {
              android.widget.Toast.makeText(context, "Note too large to copy", android.widget.Toast.LENGTH_SHORT).show()
              return@ListItem
            }
            try {
              context.getSystemService(android.content.ClipboardManager::class.java)
                .setPrimaryClip(android.content.ClipData.newPlainText(label, text))
            } catch (_: RuntimeException) {
              android.widget.Toast.makeText(context, "Could not copy note", android.widget.Toast.LENGTH_SHORT).show()
              return@ListItem
            }
          }
          if (pages) finish("page",(index + 1).toString()) else finish("choose",label)
        }, leadingContent = if (icon != null) ({ Glyph(icon) }) else null,
          trailingContent = if (selected) ({ Glyph("check") }) else null) { Text(label) }
      }
    }
  }
}

@Composable
private fun DocumentStatus(info: JSONObject) {
  val facts = info.optString("facts")
  val checked = info.optString("checked").takeUnless { info.isNull("checked") || it.isBlank() }
  if (checked == null) {
    Caption(facts)
    return
  }
  Row(Modifier.clearAndSetSemantics { contentDescription = "$facts, checked $checked" },
    horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
    Caption("$facts ·", Modifier.weight(1f, fill = false))
    Glyph("refresh", MaterialTheme.colorScheme.onSurfaceVariant, 15)
    Caption(checked)
  }
}

@Composable
internal fun DocumentHeading(title: String, detail: String, info: JSONObject) {
  val path = info.getString("path")
  val context = LocalContext.current
  key(path) {
    val state = rememberTooltipState(isPersistent = true)
    val scope = rememberCoroutineScope()
    TooltipBox(
      positionProvider = TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Below),
      state = state,
      focusable = true,
      hasAction = true,
      enableUserInput = false,
      onDismissRequest = { state.dismiss() },
      tooltip = {
        RichTooltip(
          caretShape = TooltipDefaults.caretShape(),
          shape = MaterialTheme.shapes.large,
          modifier = Modifier.widthIn(max = 320.dp),
        ) {
          Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 6.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            var copied by remember { mutableStateOf(false) }
            Row(verticalAlignment = Alignment.CenterVertically) {
              androidx.compose.foundation.text.selection.SelectionContainer(Modifier.weight(1f)) {
                Caption(path)
              }
              IconButton(onClick = {
                try {
                  context.getSystemService(android.content.ClipboardManager::class.java)
                    .setPrimaryClip(android.content.ClipData.newPlainText("Document path", path))
                  copied = true
                } catch (_: RuntimeException) {
                  android.widget.Toast.makeText(context, "Could not copy path", android.widget.Toast.LENGTH_SHORT).show()
                }
              }, modifier = Modifier.semantics { contentDescription = if (copied) "Copied" else "Copy path" }) {
                Glyph(if (copied) "check" else "copy", size = 20)
              }
            }
            DocumentStatus(info)
          }
        }
      },
    ) {
      Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
        .semantics { stateDescription = if (state.isVisible) "Expanded" else "Collapsed" }
        .clickable(role = Role.Button, onClickLabel = "Document details") {
          scope.launch { state.show() }
        }, verticalAlignment = Alignment.CenterVertically) {
        VaultHeading(title, detail, expanded = state.isVisible)
      }
    }
  }
}
