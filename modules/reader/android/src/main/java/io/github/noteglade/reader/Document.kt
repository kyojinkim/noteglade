package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.BaselineShift
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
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
  // The HTML boxes that show their code, each with that code. An index can belong to another box after the note changes.
  val code = remember { mutableStateMapOf<Int, String>() }
  val coded by remember(blocks) { derivedStateOf { code.filter { (box, text) -> blocks.optJSONObject(box)?.optString("text") == text }.keys } }
  // What is drawn from that code is hidden then.
  val shown by remember(entries) { derivedStateOf { entries.filter { (index, _, block) -> boxOf(block) == index || boxOf(block) !in coded } } }
  val state = androidx.compose.foundation.lazy.rememberLazyListState(shown.indexOfFirst {
    it.first == page.optInt("start") && it.second == page.optInt("startRow")
  }.coerceAtLeast(0))
  LaunchedEffect(state, entries) {
    snapshotFlow { shown.getOrNull(state.firstVisibleItemIndex) }.collect { entry ->
      entry?.let { send("position",it.first.toString() + ":" + it.second,"") }
    }
  }
  // The block that stands in the note itself: for a part of an HTML box, the box.
  fun outer(i: Int) = shown.getOrNull(i)?.third?.let { if (it.has("box")) blocks.getJSONObject(it.getInt("box")) else it }
  // Blocks of one callout follow each other, up to the title of the next.
  fun joined(above: Int) = outer(above)?.optString("callout").let { kind ->
    val below = outer(above + 1)
    !kind.isNullOrEmpty() && kind == below?.optString("callout") && !below.optBoolean("title")
  }
  val offsets = remember(blocks) { mutableMapOf<Int,ScrollState>() }
  SelectionContainer {
    // The whole width scrolls, also beside text of only short lines.
    LazyColumn(Modifier.fillMaxSize(), state, verticalArrangement = Arrangement.spacedBy(blockGap),
      // The text goes on below the system buttons, but its end stops above them.
      contentPadding = PaddingValues(top = 16.dp, bottom = (16 + page.optDouble("bottom", 0.0)).dp)) {
      // With a key, each block keeps its own state, as how far its code is scrolled, when blocks above it hide.
      items(shown.size, { shown[it].first.toString() + ":" + shown[it].second }) { i ->
        val entry = shown[i]
        val box = boxOf(entry.third)
        val around = outer(i)!!
        val content = @Composable {
          if (box < 0) Entry(entry, page, images, offsets, send)
          else HtmlBox(around, page.optInt("fontSize", 17), entry.first == box, shown.getOrNull(i + 1)?.let { boxOf(it.third) } != box,
            box in coded, { if (box in coded) code.remove(box) else code[box] = around.optString("text") }) { Entry(entry, page, images, offsets, send) }
        }
        if (around.has("callout")) Callout(around.getString("callout"), joined(i - 1), joined(i)) { content() }
        else content()
      }
    }
  }
}

// The index of the HTML box that a block is drawn from, or -1. The box has its own index.
private fun boxOf(block: JSONObject) = block.optInt("box", -1)

// One block of an HTML box: its header, or its code, or a part of what is drawn from that code.
@Composable
private fun HtmlBox(head: JSONObject, size: Int, first: Boolean, last: Boolean, coded: Boolean, swap: () -> Unit, content: @Composable () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val bar = colors.onSurfaceVariant
  val line = colors.outlineVariant
  val quoted = head.optBoolean("quote") && !head.has("callout")
  // A bar and a border also fill the space before the next block of the box.
  fun DrawScope.full() = this.size.height + if (last) 0 else blockGap.roundToPx()
  Box(Modifier.fillMaxWidth()
    .then(if (quoted) Modifier.drawBehind { drawRect(bar, size = Size(1.dp.toPx(), full())) }.padding(start = 14.dp) else Modifier)
    .padding(start = (head.optInt("depth", 1) - 1).coerceAtLeast(0).times(12).dp)) {
    if (coded) { CodeBox(head, head.optString("text"), size, swap); return@Box }
    val border = Modifier.fillMaxWidth().drawBehind {
      val radius = 12.dp.toPx()
      val edge = 1.dp.toPx()
      // The round corners of the blocks above and below are cut off.
      clipRect(bottom = full()) {
        drawRoundRect(line, Offset(edge / 2, if (first) edge / 2 else -radius * 2),
          Size(this.size.width - edge, full() - edge + (if (first) 0f else radius * 2 + edge / 2) + if (last) 0f else radius * 2),
          CornerRadius(radius), Stroke(edge))
      }
    }
    if (first) Box(border) { CodeHeader(head.optString("lang"), size) { CodeSwitch(false, swap) } }
    else Column(border.padding(start = 14.dp, end = 14.dp, bottom = if (last) 14.dp else 0.dp)) { content() }
  }
}

// A color and a bar behind the blocks of one callout. They also fill the space before the next block.
@Composable
private fun Callout(kind: String, joinedAbove: Boolean, joinedBelow: Boolean, content: @Composable ColumnScope.() -> Unit) {
  val color = calloutStyle(kind).second
  Column(Modifier.fillMaxWidth().drawBehind {
    val height = size.height + if (joinedBelow) blockGap.roundToPx() else 0
    drawRect(color.copy(alpha = 0.1f), size = Size(size.width, height))
    drawRect(color, size = Size(3.dp.toPx(), height))
  }.padding(start = 14.dp, end = 10.dp, top = if (joinedAbove) 0.dp else 12.dp, bottom = if (joinedBelow) 0.dp else 12.dp), content = content)
}

private val blockGap = 14.dp

// One block, or one row of a table.
@Composable
private fun Entry(entry: Triple<Int, Int, JSONObject>, page: JSONObject, images: org.json.JSONArray?, offsets: MutableMap<Int, ScrollState>, send: Send) {
  val (index, r, block) = entry
  val rows = block.optJSONArray("rows")
  if (rows == null) { BlockContent(block,page,images,send); return }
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

@Composable
private fun InlineImage(index: Int, caption: String, link: Int, web: Int, images: org.json.JSONArray?, send: Send) {
  val file = images?.optJSONObject(index) ?: return
  val handle = file.optString("handle")
  val context = androidx.compose.ui.platform.LocalContext.current
  val decoded by key(file.optString("key"), index, handle, file.has("error")) {
    produceState<Result<Frame>?>(null) {
      if (handle.isNotBlank()) value = withContext(Dispatchers.IO) { runCatching { decode(MediaFiles.file(context, handle), 0, 1280) } }
      else if (!file.has("error")) send("load",index.toString(),"")
    }
  }
  if (file.has("error") || decoded?.isFailure == true) {
    TextButton({ send("reload",index.toString(),"") }) { Text("Reload image") }
    return
  }
  decoded?.getOrNull()?.let {
    Image(it.image.asImageBitmap(),caption,Modifier.fillMaxWidth().heightIn(max = 420.dp).clickable {
      if (web >= 0) send("web",web.toString(),"")
      else if (link >= 0) send("link",link.toString(),"") else send("image",index.toString() + "\n" + caption,"")
    })
  }
}

// The mark of a link: "saved", "partial", "unsaved" or empty.
private fun linkState(page: JSONObject, link: Int) = if (link < 0) "" else page.optJSONArray("links")?.optString(link) ?: ""
private fun offline(page: JSONObject) = page.optJSONObject("info")?.optBoolean("offline") == true

// A link alone on its line.
@Composable
private fun LinkRow(block: JSONObject, page: JSONObject, send: Send) {
  val colors = MaterialTheme.colorScheme
  val target = block.optInt("target", -1)
  val state = linkState(page, target)
  // Without a connection this document cannot open.
  val closed = state == "unsaved" && offline(page)
  Row(
    Modifier.padding(start = (block.optInt("depth", 1) - 1).coerceAtLeast(0).times(12).dp).fillMaxWidth()
      .background(colors.surfaceContainerHigh, RoundedCornerShape(12.dp))
      .clickable(role = Role.Button) { send("link", target.toString(), "") }
      .heightIn(min = 50.dp).padding(horizontal = 14.dp, vertical = 10.dp),
    horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
  ) {
    val marker = block.optString("marker")
    if (marker.isNotEmpty() && marker != "•") Text(marker, color = colors.onSurfaceVariant)
    Glyph("file", if (closed) colors.onSurfaceVariant else colors.primary, 18)
    Text(block.optString("text"), Modifier.weight(1f), color = if (closed) colors.onSurfaceVariant else colors.onSurface,
      style = MaterialTheme.typography.bodyLarge.copy(fontSize = page.optInt("fontSize", 17).sp, fontWeight = FontWeight.Medium))
    if (state == "unsaved") Text("Not saved", Modifier.semantics { contentDescription = "Not saved offline" },
      color = colors.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
    else SavedMark(state, 18)
  }
}

@Composable
private fun BlockContent(block: JSONObject, page: JSONObject, images: org.json.JSONArray?, send: Send, header: Boolean = false) {
  val accent = MaterialTheme.colorScheme.primary
  if (block.optString("kind") == "image") InlineImage(block.optInt("target"),block.optString("text"),block.optInt("link",-1),block.optInt("web",-1),images,send)
  block.optJSONArray("runs")?.rows()?.filter { it.has("image") }?.forEach {
    InlineImage(it.getInt("image"),it.optString("text"),it.optInt("link",-1),it.optInt("web",-1),images,send)
  }
  val kind = block.getString("kind")
  if (kind == "rule") { HorizontalDivider(); return }
  if (kind == "code") { CodeBlock(block,page.optInt("fontSize",17)); return }
  if (kind == "link" && !block.optBoolean("quote")) { LinkRow(block,page,send); return }
  val gray = MaterialTheme.colorScheme.onSurfaceVariant
  val away = offline(page)
  val note = commentColors()
  val highlight = highlightColor()
  val closed = mutableListOf<String>()
  val text = buildAnnotatedString {
    fun small(run: JSONObject) = run.optBoolean("note") || run.optBoolean("sup") || run.optBoolean("sub")
    fun part(run: JSONObject, link: Int) {
      val label = (if (run.has("image") || kind == "image") "[Image] " else "") + run.optString("text")
      val missing = run.optBoolean("missing")
      val web = run.optInt("web", -1)
      if (web >= 0) {
        withLink(LinkAnnotation.Clickable("web$web", TextLinkStyles(
          SpanStyle(color = accent, textDecoration = TextDecoration.Underline)
        )) { send("web", web.toString(), "") }) { append(label) }
      } else if (away && (missing || linkState(page, link) == "unsaved")) {
        // Not on this phone, or not in the vault: offline they look the same. A tap says so.
        closed += label
        withLink(LinkAnnotation.Clickable("missing", TextLinkStyles(SpanStyle(color = gray))) {
          send("link", if (link >= 0) link.toString() else "missing", "")
        }) { append(label) }
      } else if (link >= 0) {
        withLink(LinkAnnotation.Clickable(link.toString(), TextLinkStyles(
          SpanStyle(color = accent, textDecoration = TextDecoration.Underline)
        )) { send("link", link.toString(), "") }) { append(label) }
      } else if (missing) withStyle(SpanStyle(color = gray)) { append(label) }
      else append(label)
    }
    // The space does not break, so the mark stays on the line of its link.
    // Offline the gray link says enough, and a cloud would claim that the document is on the server.
    fun mark(link: Int) {
      val state = linkState(page, link)
      if (state.isEmpty() || (away && state == "unsaved")) return
      append("\u00A0"); appendInlineContent(state, " ")
    }
    if (block.optBoolean("quote") && !block.has("callout")) append("│  ")
    if (block.has("checked")) append(if (block.getBoolean("checked")) "☑  " else "☐  ")
    else if (block.has("marker")) append(block.getString("marker") + "  ")
    val own = block.optInt(if (kind == "link") "target" else "link", -1)
    part(block, own)
    mark(own)
    val runs = block.optJSONArray("runs")
    if (runs != null) for (j in 0 until runs.length()) {
      val run = runs.getJSONObject(j)
      val bold = run.optBoolean("bold")
      val comment = run.optBoolean("comment")
      withStyle(SpanStyle(
        color = if (!comment) Color.Unspecified else if (bold) note.author else note.text,
        background = if (comment) note.paper else if (run.optBoolean("mark")) highlight else Color.Unspecified,
        fontSize = if (small(run)) 0.7.em else TextUnit.Unspecified,
        baselineShift = if (!small(run)) null else if (run.optBoolean("sub")) BaselineShift.Subscript else BaselineShift.Superscript,
        fontWeight = if (bold) FontWeight.Bold else if (comment) FontWeight.Normal else null,
        fontStyle = if (run.optBoolean("italic")) FontStyle.Italic else null,
        fontFamily = if (run.optBoolean("code")) FontFamily.Monospace else null,
        textDecoration = TextDecoration.combine(listOfNotNull(TextDecoration.LineThrough.takeIf { run.optBoolean("strike") },
          TextDecoration.Underline.takeIf { run.optBoolean("underline") })).takeIf { it != TextDecoration.None }
      )) { part(run, run.optInt("link", -1)) }
      // One link can have several styles. Its mark comes after the last one.
      val link = run.optInt("link", -1)
      if (runs.optJSONObject(j + 1)?.optInt("link", -1) != link) mark(link)
    }
  }
  val type = MaterialTheme.typography
  val style = when {
    block.optInt("heading") == 1 -> type.headlineMedium.copy(fontWeight = FontWeight.Bold)
    block.has("heading") -> type.titleLarge.copy(fontWeight = FontWeight.SemiBold)
    kind == "source" -> type.bodyMedium.copy(fontFamily = FontFamily.Monospace)
    else -> type.bodyLarge.copy(fontSize = page.optInt("fontSize",17).sp)
  }
  val title = block.optBoolean("title")
  // TalkBack cannot see that a link is gray.
  val words = @Composable { Text(text, Modifier.padding(start = (block.optInt("depth", 1) - 1).coerceAtLeast(0).times(12).dp)
    .semantics { if (closed.isNotEmpty()) stateDescription = "Not saved offline: " + closed.joinToString() },
    inlineContent = linkMarks, style = if (header || title) style.copy(fontWeight = FontWeight.Bold) else style) }
  if (!title) { words(); return }
  val callout = block.optString("callout")
  val (symbol, color) = calloutStyle(callout)
  Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
    Glyph(symbol, color, modifier = Modifier.size(20.dp).semantics { contentDescription = callout.replaceFirstChar(Char::uppercase) })
    words()
  }
}

private val linkMarks = listOf("saved", "partial", "unsaved").associateWith { state ->
  InlineTextContent(Placeholder(0.9.em, 0.9.em, PlaceholderVerticalAlign.TextCenter)) {
    val size = with(androidx.compose.ui.platform.LocalDensity.current) { LocalTextStyle.current.fontSize.toDp() * 0.9f }
    if (state == "unsaved") Glyph("cloud", MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.fillMaxSize().semantics { contentDescription = "Not saved offline" })
    else SavedMark(state, size.value.toInt())
  }
}
