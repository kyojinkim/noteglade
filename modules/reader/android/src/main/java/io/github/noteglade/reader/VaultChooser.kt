@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import org.json.JSONObject

@Composable
internal fun VaultChooser(page: JSONObject, send: Send) {
  val switching = page.optBoolean("switching")
  val colors = MaterialTheme.colorScheme
  val busy = page.optBoolean("busy")
  val host = page.optString("host")
  val offline = page.optBoolean("offline")
  val vaults = page.optJSONArray("vaults")?.rows().orEmpty()
  val error = page.optString("error")
  Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), verticalAlignment = Alignment.CenterVertically) {
    if (switching) BarAction("back", "Back") { send("back", "", "") }
    VaultHeading(if (switching) "Switch vault" else "Choose a vault")
    IconButton(onClick = { send("reload", "", "") }, enabled = !busy,
      modifier = Modifier.semantics { contentDescription = "Reload vaults" }) {
      Glyph("refresh", LocalContentColor.current, 22)
    }
  }
  Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = 16.dp)) {
    if (error.isNotBlank()) {
      Text(error, color = colors.error)
      TextButton(onClick = { send("reload", "", "") }, enabled = !busy) { Text("Try again") }
    }
    Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 12.dp)) {
      Text(page.optString("email"), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
      Caption(host + if (offline) " · Available offline" else "")
    }
    if (vaults.isEmpty() && error.isBlank()) {
      Caption(when {
        busy -> "Checking access…"
        offline -> "No downloads are available. Reconnect to verify access or save a file."
        else -> "There are no accessible vaults for this account."
      }, Modifier.padding(horizontal = 16.dp))
    }
    Group {
      vaults.forEach { vault ->
        val id = vault.getString("id")
        val current = id == page.optString("current")
        val work = vault.optBoolean("work")
        Row(Modifier.fillMaxWidth().background(colors.surfaceContainerLow)
          .clickable(enabled = !busy, role = Role.Button) { send("open", id, "") }
          .semantics { selected = current }
          .heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
          if (work) Glyph("work", if (isSystemInDarkTheme()) Color(0xff66ce87) else Color(0xff187542))
          else Glyph("vault")
          Text(vault.getString("name"), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold)
          if (current) Glyph("check", colors.primary, 20)
          else Box(Modifier.rotate(-90f)) { Glyph("down", colors.onSurfaceVariant, 16) }
        }
      }
    }
    if (!switching) {
      TextButton(onClick = { send("signOut", "", "") }, modifier = Modifier.padding(top = 12.dp)) {
        Glyph("logout", colors.error, 20)
        Spacer(Modifier.width(8.dp))
        Text("Sign out", color = colors.error)
      }
    }
  }
}
