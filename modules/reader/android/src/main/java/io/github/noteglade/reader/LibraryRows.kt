@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject

internal fun documentSpacing(galleryCards: Boolean) = if (galleryCards) 12.dp else 8.dp

@Composable
internal fun LibraryRow(icon: String, name: String, detail: String, count: String? = null, saved: String = "", open: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  Row(
    Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = open)
      .heightIn(min = 52.dp).padding(vertical = 5.dp),
    horizontalArrangement = Arrangement.spacedBy(12.dp),
    verticalAlignment = Alignment.CenterVertically
  ) {
    Box(Modifier.size(32.dp).background(colors.primaryContainer, RoundedCornerShape(8.dp)),
      contentAlignment = Alignment.Center) { Glyph(icon, colors.onPrimaryContainer, 19) }
    Column(Modifier.weight(1f)) {
      Text(name, style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
      if (detail.isNotBlank()) Text(detail, style = MaterialTheme.typography.bodySmall,
        color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    SavedMark(saved, 18)
    if (count != null) {
      Caption(count)
      Box(Modifier.rotate(-90f)) { Glyph("down", colors.onSurfaceVariant, 16) }
    }
  }
}

@Composable
internal fun LibraryHeading(title: String, modifier: Modifier = Modifier, trailing: @Composable () -> Unit) {
  Row(modifier.fillMaxWidth().padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
    Text(title, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
    trailing()
  }
}

@Composable
internal fun CountHeading(title: String, count: String) {
  LibraryHeading(title) {
    Text(count, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

// Marks a document that has a copy on this phone. Where every row is a copy, the page sends only "partial".
@Composable
internal fun SavedMark(saved: String, size: Int, onPhoto: Boolean = false) {
  val partial = saved == "partial"
  if (!partial && saved != "saved") return
  val warning = if (onPhoto || isSystemInDarkTheme()) Color(0xffffb454) else Color(0xffb35c00)
  val tint = if (partial) warning else if (onPhoto) Color.White else MaterialTheme.colorScheme.onSurfaceVariant
  Glyph(if (partial) "partial" else if (onPhoto) "arrowDown" else "downloadCircle", tint, size,
    Modifier.size(size.dp).semantics { contentDescription = if (partial) "Partially saved" else "Saved offline" })
}

@Composable
internal fun DocumentRow(row: JSONObject, folder: String, single: Boolean, galleryCards: Boolean, send: Send) {
  val colors = MaterialTheme.colorScheme
  val grid = row.optString("kind") == "grid"
  Row(Modifier.fillMaxWidth().then(if (grid) Modifier.height(IntrinsicSize.Max) else Modifier),
    horizontalArrangement = Arrangement.spacedBy(documentSpacing(galleryCards))) {
    for (field in listOf("item","other")) {
      val doc = row.optJSONObject(field)
      if (doc == null) {
        if (grid && !single) Spacer(Modifier.weight(1f))
        continue
      }
      val path = doc.optString("folder").takeUnless { it == folder }.orEmpty()
      val type = doc.optString("type")
      val saved = doc.optString("saved")
      val open = { send("open",doc.getString("id"),"") }
      if (galleryCards && grid) {
        GalleryCard(doc, Modifier.weight(1f).fillMaxHeight(), open)
      } else if (grid) {
        Surface(onClick = open, modifier = Modifier.weight(1f).fillMaxHeight(),
          shape = MaterialTheme.shapes.large, color = colors.surfaceContainer) {
          Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(doc.getString("name"), style = MaterialTheme.typography.titleMedium,
              fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (doc.has("preview")) Preview(doc)
            Spacer(Modifier.weight(1f))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
              Text(if (path.isEmpty()) type else "$type · ${path.substringAfterLast('/')}", Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
              SavedMark(saved, 16)
            }
          }
        }
      } else {
        val detail = if (type == "Note") path else listOf(type, path).filter { it.isNotBlank() }.joinToString(" · ")
        LibraryRow("file", doc.getString("name"), detail, saved = saved, open = open)
      }
    }
  }
}
