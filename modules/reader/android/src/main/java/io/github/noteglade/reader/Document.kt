package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*
import org.json.JSONObject

@Composable
internal fun Document(page: JSONObject, blocks: org.json.JSONArray, send: Send) {
  val images = page.optJSONArray("images")
  val entries = remember(blocks) {
    buildList {
      blocks.rows().forEachIndexed { index, block ->
        val table = block.optJSONArray("rows")
        if (table == null) add(Triple(index,0,block))
        else for (r in 0 until table.length()) {
          add(Triple(index,r,block))
        }
      }
    }
  }
  val state = androidx.compose.foundation.lazy.rememberLazyListState(entries.indexOfFirst {
    it.first == page.optInt("start") && it.second == page.optInt("startRow")
  }.coerceAtLeast(0))
  LaunchedEffect(state, entries) {
    snapshotFlow { state.firstVisibleItemIndex }.collect { i ->
      entries.getOrNull(i)?.let { send("position",it.first.toString() + ":" + it.second,"") }
    }
  }
  val offsets = remember(blocks) { mutableMapOf<Int,ScrollState>() }
  SelectionContainer {
    LazyColumn(state = state, verticalArrangement = Arrangement.spacedBy(14.dp), contentPadding = PaddingValues(vertical = 16.dp)) {
      items(entries.size) { i ->
        val block = entries[i].third
        val rows = block.optJSONArray("rows")
        if (rows == null) BlockContent(block,page,images,send)
        else {
          val (index,r) = entries[i]
          val row = rows.getJSONArray(r)
          val scroll = offsets.getOrPut(index) { ScrollState(0) }
          Row(Modifier.horizontalScroll(scroll)) {
            for (c in 0 until row.length()) {
              val cell = remember(row,c) { JSONObject().put("kind","cell").put("runs",row.getJSONArray(c)) }
              Column(Modifier.width(164.dp).padding(horizontal = 6.dp)) {
                BlockContent(cell,page,images,send,r == 0)
              }
            }
          }
          HorizontalDivider()
        }
      }
    }
  }
}

@Composable
private fun InlineImage(index: Int, caption: String, link: Int, images: org.json.JSONArray?, send: Send) {
  val file = images?.optJSONObject(index) ?: return
  val handle = file.optString("handle")
  val context = androidx.compose.ui.platform.LocalContext.current
  // A refresh can replace an image at the same slot while both handles are empty.
  val decoded by key(file.optString("path"), index, handle, file.has("error")) {
    produceState<Result<Frame>?>(null) {
      if (handle.isNotBlank()) value = withContext(Dispatchers.IO) { runCatching { decode(context,handle,0,1280) } }
      else if (!file.has("error")) send("load",index.toString(),"")
    }
  }
  if (file.has("error") || decoded?.isFailure == true) {
    TextButton({ send("reload",index.toString(),"") }) { Text("Reload image") }
    return
  }
  decoded?.getOrNull()?.let {
    Image(it.image.asImageBitmap(),caption,Modifier.fillMaxWidth().heightIn(max = 420.dp).clickable {
      if (link >= 0) send("link",link.toString(),"") else send("image",index.toString() + "\n" + caption,"")
    })
  }
}


@Composable
private fun BlockContent(block: JSONObject, page: JSONObject, images: org.json.JSONArray?, send: Send, header: Boolean = false) {
  val accent = MaterialTheme.colorScheme.primary
  if (block.optString("kind") == "image") InlineImage(block.optInt("target"),block.optString("text"),block.optInt("link",-1),images,send)
  block.optJSONArray("runs")?.rows()?.filter { it.has("image") }?.forEach {
    InlineImage(it.getInt("image"),it.optString("text"),it.optInt("link",-1),images,send)
  }
  val kind = block.getString("kind")
  if (kind == "rule") { HorizontalDivider(); return }
  val text = buildAnnotatedString {
    fun part(run: JSONObject, link: Int) {
      val label = (if (run.has("image") || kind == "image") "[Image] " else "") + run.optString("text")
      if (link >= 0) {
        withLink(LinkAnnotation.Clickable(link.toString(), TextLinkStyles(
          SpanStyle(color = accent, textDecoration = TextDecoration.Underline)
        )) { send("link", link.toString(), "") }) { append(label) }
      } else append(label)
    }
    if (block.optBoolean("quote")) append("│  ")
    if (block.has("checked")) append(if (block.getBoolean("checked")) "☑  " else "☐  ")
    else if (block.has("marker")) append(block.getString("marker") + "  ")
    part(block, block.optInt(if (kind == "link") "target" else "link", -1))
    val runs = block.optJSONArray("runs")
    if (runs != null) for (j in 0 until runs.length()) {
      val run = runs.getJSONObject(j)
      withStyle(SpanStyle(
        fontWeight = if (run.optBoolean("bold")) FontWeight.Bold else null,
        fontStyle = if (run.optBoolean("italic")) FontStyle.Italic else null,
        fontFamily = if (run.optBoolean("code")) FontFamily.Monospace else null,
        textDecoration = if (run.optBoolean("strike")) TextDecoration.LineThrough else null
      )) { part(run, run.optInt("link", -1)) }
    }
  }
  val type = MaterialTheme.typography
  val style = when {
    block.optInt("heading") == 1 -> type.headlineMedium.copy(fontWeight = FontWeight.Bold)
    block.has("heading") -> type.titleLarge.copy(fontWeight = FontWeight.SemiBold)
    kind == "code" || kind == "source" -> type.bodyMedium.copy(fontFamily = FontFamily.Monospace)
    else -> type.bodyLarge.copy(fontSize = page.optInt("fontSize",17).sp)
  }
  Text(text, Modifier.padding(start = (block.optInt("depth", 1) - 1).coerceAtLeast(0).times(12).dp), style = if (header) style.copy(fontWeight = FontWeight.Bold) else style)
}
