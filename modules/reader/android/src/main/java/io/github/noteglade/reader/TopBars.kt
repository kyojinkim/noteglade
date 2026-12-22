@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
internal fun SectionBar(title: String, actions: @Composable RowScope.() -> Unit = {}) {
  Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
    VaultHeading(title)
    actions()
  }
}

@Composable
internal fun BarAction(icon: String, label: String, click: () -> Unit) {
  IconButton(click, Modifier.semantics { contentDescription = label }) {
    Glyph(icon, LocalContentColor.current, 22)
  }
}

@Composable
internal fun RowScope.VaultHeading(title: String, subtitle: String = "", expanded: Boolean? = null) {
  Column(Modifier.weight(1f)) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(title, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.titleLarge,
        fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
      if (expanded != null) {
        Glyph("down", modifier = Modifier.size(20.dp).rotate(if (expanded) 180f else 0f))
      }
    }
    if (subtitle.isNotBlank()) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1, overflow = TextOverflow.Ellipsis)
  }
}

@Composable
internal fun Header(p: JSONObject, send: Send) {
  val mode = p.optString("mode")
  val preview = p.optBoolean("preview")
  Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
    val info = p.optJSONObject("info")
    if (!preview && info != null) {
      // TooltipBox applies its modifier to an inner anchor. Weight the direct Row child.
      Box(Modifier.weight(1f)) {
        DocumentHeading(p.optString("title"), p.optString("detail"), info)
      }
    } else {
      VaultHeading(if (preview) "Preview" else p.optString("title"), p.optString("detail"))
    }
    if (preview) {
      TextButton({ send("source","","") }) { Text(if (p.optBoolean("raw")) "Read note" else "View source") }
      BarAction("close", "Close preview") { send("back", "", "") }
    } else if (mode != "empty") {
      BarAction("expand", "Full screen") { send("full","","") }
      BarAction("more", "Options") { send("options","","") }
    }
  }
}
