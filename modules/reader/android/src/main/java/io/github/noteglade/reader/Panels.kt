@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
internal fun Panel(p: JSONObject, send: Send) {
  val kind = p.optString("kind")
  @Composable fun action(label: String, id: String, value: String = "", enabled: Boolean = true) {
    TextButton({ send(id, value, "") }, enabled = enabled) { Text(label) }
  }
  @Composable fun heading(label: String) {
    Text(label, Modifier.padding(vertical = 10.dp), style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
  }
  if (kind == "vaults") return VaultChooser(p, send)
  if (kind == "settings") {
    Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
      VaultHeading("Settings", p.optString("vault"))
    }
  }
  when (kind) {
    "status" -> Column(
      Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(vertical = 24.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically)
    ) {
      if (p.optString("icon") == "house") Glyph("home", size = 44)
      if (p.optBoolean("busy")) CircularProgressIndicator()
      if (p.optString("title").isNotBlank()) Text(p.getString("title"), style = MaterialTheme.typography.headlineSmall,
        textAlign = androidx.compose.ui.text.style.TextAlign.Center)
      if (!p.optBoolean("busy")) {
        if (p.optString("detail").isNotBlank()) Text(p.getString("detail"),
          color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        if (p.optString("error").isNotBlank()) Text(p.getString("error"),
          color = MaterialTheme.colorScheme.error, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
        for (item in p.optJSONArray("actions")?.rows().orEmpty()) {
          val id = item.getString("id")
          val label = item.getString("label")
          if (item.optString("role") == "primary") {
            Button({ send(id, "", "") }, Modifier.heightIn(min = ButtonDefaults.MediumContainerHeight)) { Text(label) }
          } else action(label, id)
        }
      }
    }
    "tabs" -> NavigationBar(windowInsets = WindowInsets(0)) {
      listOf("home","browse","gallery","settings","search").forEach { tab ->
        val selected = p.optString("selected") == tab || (tab == "settings" && p.optString("selected") == "saved")
        NavigationBarItem(selected = selected,onClick = { send("select",tab,"") },
          icon = { Glyph(tab,LocalContentColor.current) },
          label = { Text(tab.replaceFirstChar { it.uppercase() },maxLines = 1) })
      }
    }
    "bar" -> ReaderTools(p,send)
    "header" -> Header(p, send)
    "saved", "library", "home" -> LibraryPanel(p, send)
    else -> Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      when (kind) {
        "consent" -> {
          heading("Allow access to other notes?")
          Text("“" + p.optString("document") + "” wants to read other notes in “" + p.optString("vault") + "”. Only allow dashboards you trust. Revoke access in Settings.")
          action("Don’t allow","deny")
          action("Allow","allow")
        }
        "settings" -> Preferences(p, send)
      }
    }
  }
}
