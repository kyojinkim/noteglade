package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject

internal enum class SettingIndicator { Navigate, Dropdown }

@Composable
internal fun Setting(
  icon: String, title: String, value: String = "",
  indicator: SettingIndicator? = null, onClick: () -> Unit
) {
  ListItem(onClick = onClick,leadingContent = { Glyph(icon) },
    colors = ListItemDefaults.colors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    trailingContent = if (indicator == null) null else ({
      val rotation = when {
        indicator == SettingIndicator.Dropdown -> 0f
        LocalLayoutDirection.current == LayoutDirection.Rtl -> 90f
        else -> -90f
      }
      Box(Modifier.rotate(rotation)) { Glyph("down", MaterialTheme.colorScheme.onSurfaceVariant, 18) }
    }),
    supportingContent = if (value.isEmpty()) null else ({ Text(value,maxLines = 2,overflow = TextOverflow.Ellipsis) })
  ) { Text(title) }
}

@Composable
internal fun Preferences(page: JSONObject, send: Send) {
  val colors = MaterialTheme.colorScheme
  val email = page.optString("email")
  val inset = Modifier.padding(horizontal = 16.dp)
  @Composable fun section(title: String) { Text(title,inset.padding(top = 14.dp),style = MaterialTheme.typography.titleSmall,color = colors.primary) }

  Surface(shape = MaterialTheme.shapes.large,color = colors.secondaryContainer,modifier = Modifier.fillMaxWidth()) {
    Row(Modifier.padding(18.dp),verticalAlignment = Alignment.CenterVertically,horizontalArrangement = Arrangement.spacedBy(15.dp)) {
      Box(Modifier.size(52.dp).background(colors.primary,CircleShape),contentAlignment = Alignment.Center) {
        Text(email.take(1).uppercase(),color = colors.onPrimary,fontSize = 23.sp,fontWeight = FontWeight.SemiBold)
      }
      Column {
        Text(email,fontWeight = FontWeight.SemiBold)
        Caption(if (page.optBoolean("cloud")) "Baalda Cloud" else "Self-hosted")
        Caption(page.optString("host"))
      }
    }
  }
  section("Vault & Home")
  Group {
    Setting("vault","Vault",page.optString("vault"), indicator = SettingIndicator.Navigate) { send("switch","","") }
    Setting("home","Home",page.optString("home"), indicator = SettingIndicator.Navigate) { send("home","","") }
    if (page.optBoolean("personal")) {
      Setting("back","Use vault default") { send("resetHome","","") }
    }
    Setting("refresh","Refresh vault") { send("refresh","","") }
  }
  val dashboards = page.getJSONArray("dashboards").rows()
  section("Dashboard access")
  when (page.optString("access")) {
    "loading" -> Caption("Loading…", inset)
    "failed" -> Group {
      Setting("refresh", "Retry loading permissions") { send("reload", "", "") }
    }
    else -> if (dashboards.isEmpty()) Caption("No approved dashboards", inset) else {
      Group {
        dashboards.forEach { doc ->
          key(doc.getString("id"), doc.getString("path")) { DashboardPermission(doc, send) }
        }
      }
      Caption("These dashboards can read notes you can open in ${page.optString("vault")}. " +
        "A change to the HTML or scripts requires approval again.", inset)
    }
  }
  val downloads = page.getJSONObject("downloads")
  val enabled = downloads.optBoolean("allowed")
  section("Offline access")
  Group {
    ListItem(
      modifier = Modifier.toggleable(value = enabled, role = Role.Switch) {
        send("downloads", if (it) "on" else "off", "")
      },
      leadingContent = { Glyph("save") },
      headlineContent = { Text("Allow downloads") },
      trailingContent = { Switch(checked = enabled, onCheckedChange = null) },
      colors = ListItemDefaults.colors(containerColor = colors.surfaceContainerLow)
    )
    Setting("browse","Saved items",downloads.optString("usage"), indicator = SettingIndicator.Navigate) { send("saved","","") }
  }
  Caption(if (enabled) "You choose what to save. Turning off downloads won’t remove saved files."
    else "New downloads are off. You can still open saved files on this phone.",inset)
  section("When the app restarts")
  val returning = page.getJSONObject("returning")
  val choices = returning.getJSONArray("choices").rows()
  val current = choices.find { it.getString("id") == returning.optString("limit") }
  var open by remember { mutableStateOf(false) }
  Group {
    Setting("bookmark","Return to last place",current?.getString("label") ?: "…", indicator = SettingIndicator.Dropdown) { open = current != null }
    DropdownMenu(open,{ open = false }) {
      choices.forEach { item ->
        DropdownMenuItem({ Text(item.getString("label")) },{ open = false; send("return",item.getString("id"),"") })
      }
    }
  }
  Caption(returning.optString("note"),inset)
  section("On this phone")
  var clear by remember { mutableStateOf(false) }
  if (page.optInt("recent") > 0) {
    Group { Setting("file","Clear recently opened") { clear = true } }
    if (clear) AlertDialog(onDismissRequest = { clear = false },title = { Text("Clear recently opened?") },
      text = { Text("Your files will stay in the vault.") },
      confirmButton = { TextButton({ clear = false; send("clear","","") }) { Text("Clear",color = colors.error) } },
      dismissButton = { TextButton({ clear = false }) { Text("Cancel") } })
  } else Caption("No recent documents",inset)
  section("About")
  var licenses by remember { mutableStateOf(false) }
  Group {
    ListItem(
      headlineContent = { Text(page.optString("version")) },
      leadingContent = { Glyph("info") },
      colors = ListItemDefaults.colors(containerColor = colors.surfaceContainerLow)
    )
    Setting("book", "Open-source licenses", indicator = SettingIndicator.Navigate) { licenses = true }
  }
  if (licenses) LicenseDialog { licenses = false }
  Group {
    ListItem(onClick = { send("signOut", "", "") },
      leadingContent = { Glyph("logout", colors.error) },
      colors = ListItemDefaults.colors(containerColor = colors.surfaceContainerLow)
    ) { Text("Sign out", color = colors.error) }
  }
  Spacer(Modifier.height(12.dp))
}

@Composable
private fun DashboardPermission(doc: JSONObject, send: Send) {
  val path = doc.getString("path")
  val colors = MaterialTheme.colorScheme
  var confirming by remember { mutableStateOf(false) }
  ListItem(
    leadingContent = { Glyph("shield") },
    headlineContent = { Text(doc.getString("title")) },
    supportingContent = { Text(path) },
    trailingContent = {
      TextButton(onClick = { confirming = true },
        modifier = Modifier.semantics { contentDescription = "Revoke access for $path" }) {
        Text("Revoke", color = colors.error)
      }
    },
    colors = ListItemDefaults.colors(containerColor = colors.surfaceContainerLow)
  )
  if (confirming) AlertDialog(
    onDismissRequest = { confirming = false },
    title = { Text("Revoke note access?") },
    text = { Text("$path will ask again before reading other notes.") },
    confirmButton = {
      TextButton(onClick = { confirming = false; send("revoke", doc.getString("id"), "") }) {
        Text("Revoke", color = colors.error)
      }
    },
    dismissButton = { TextButton(onClick = { confirming = false }) { Text("Cancel") } }
  )
}
