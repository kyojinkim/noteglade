@file:OptIn(androidx.compose.material3.ExperimentalMaterial3ExpressiveApi::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject

@Composable
internal fun Group(content: @Composable ColumnScope.() -> Unit) {
  Column(Modifier.fillMaxWidth().clip(MaterialTheme.shapes.large),verticalArrangement = Arrangement.spacedBy(2.dp),content = content)
}

@Composable
internal fun Caption(text: String, modifier: Modifier = Modifier) {
  Text(text,modifier,color = MaterialTheme.colorScheme.onSurfaceVariant,fontSize = 14.sp,lineHeight = 19.sp)
}

@Composable
private fun Field(label: String, hint: String, text: String, keyboard: KeyboardType, enabled: Boolean,
                  focus: FocusRequester, change: (String) -> Unit, next: Boolean = false, submit: () -> Unit) {
  var reveal by remember { mutableStateOf(false) }
  val password = keyboard == KeyboardType.Password
  OutlinedTextField(value = text,onValueChange = change,modifier = Modifier.fillMaxWidth().focusRequester(focus),
    label = { Text(label) },placeholder = if (hint != label) ({ Text(hint) }) else null,
    enabled = enabled,singleLine = true,shape = MaterialTheme.shapes.medium,
    trailingIcon = if (password) ({
      TextButton({ reveal = !reveal },enabled = enabled) { Text(if (reveal) "Hide" else "Show") }
    }) else null,
    visualTransformation = if (password && !reveal) PasswordVisualTransformation() else VisualTransformation.None,
    keyboardOptions = KeyboardOptions(keyboardType = keyboard,autoCorrectEnabled = false,
      imeAction = if (next) ImeAction.Next else ImeAction.Go),
    keyboardActions = KeyboardActions(onNext = { submit() },onGo = { submit() }))
}

@Composable
internal fun ColumnScope.Account(page: JSONObject, busy: Boolean, send: Send) {
  val login = page.optString("kind") == "signIn"
  var cloud by remember(login,page.optBoolean("cloud")) { mutableStateOf(page.optBoolean("cloud")) }
  var url by remember(page.optString("initial")) { mutableStateOf(page.optString("initial")) }
  var email by remember(page.optString("email")) { mutableStateOf(page.optString("email")) }
  var password by remember(login) { mutableStateOf("") }
  var invalid by remember(login) { mutableStateOf(false) }
  val submitted = page.optString("submitted")
  val focus = LocalFocusManager.current
  val primary = remember { FocusRequester() }
  val secret = remember { FocusRequester() }
  val preview = { send("preview", url, if (cloud) "cloud" else "server") }
  val destination = if (cloud) "cloud" else "server:$url"
  val colors = MaterialTheme.colorScheme
  fun submit() {
    if (busy) return
    if (login && (email.isBlank() || password.isEmpty())) { invalid = true; return }
    focus.clearFocus()
    if (!login && !cloud) url = completeServerAddress(url)
    if (login) { send("signIn",email,password); password = "" }
    else send(if (cloud) "cloud" else "server",if (cloud) "" else url,"")
  }
  val error = when {
    invalid -> "Enter your email and password."
    submitted.isEmpty() || submitted == destination -> page.optString("error")
    else -> ""
  }
  val compact = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 560 ||
    WindowInsets.ime.getBottom(androidx.compose.ui.platform.LocalDensity.current) > 0
  Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 12.dp)) {
    if (login) IconButton({ send("back","","") },Modifier.semantics { contentDescription = "Change server" },enabled = !busy) {
      Glyph("back",colors.onSurface)
    } else if (!compact) {
      Row(Modifier.padding(top = 28.dp,bottom = 22.dp),verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        BrandMark()
        Text("NoteGlade",style = MaterialTheme.typography.titleLarge,fontWeight = FontWeight.Medium)
      }
    }
    Text(if (login) "Sign in" else "Connect to Baalda",Modifier.padding(top = 6.dp,bottom = 8.dp),
      style = MaterialTheme.typography.headlineLarge,fontWeight = FontWeight.SemiBold)
    if (login) {
      if (page.optBoolean("expired")) Caption("Session expired. Sign in again to check access to this account.",Modifier.padding(bottom = 16.dp))
      ListItem(modifier = Modifier.padding(vertical = 12.dp).clip(MaterialTheme.shapes.large),
        colors = ListItemDefaults.colors(containerColor = colors.surfaceContainer),
        leadingContent = { Glyph(if (cloud) "cloud" else "server") },
        overlineContent = { Text(if (cloud) "Baalda Cloud" else "Self-hosted") }) { Text(page.getString("host")) }
      Field("Email","Email",email,KeyboardType.Email,!busy,primary,{ email = it; invalid = false },true) { secret.requestFocus() }
      Spacer(Modifier.height(10.dp))
      key(busy) {
        Field("Password","Password",password,KeyboardType.Password,!busy,secret,{ password = it; invalid = false }) { submit() }
      }
    } else {
      Text("Where do you sync your notes?",Modifier.padding(bottom = 22.dp),
        color = colors.onSurfaceVariant,style = MaterialTheme.typography.bodyLarge)
      Column(Modifier.selectableGroup(),verticalArrangement = Arrangement.spacedBy(3.dp)) {
        listOf("Self-hosted","Baalda Cloud").forEachIndexed { index, title ->
          val managed = index == 1
          val selected = managed == cloud
          SegmentedListItem(selected = selected,enabled = !busy,
            onClick = { focus.clearFocus(); cloud = managed },
            shapes = ListItemDefaults.segmentedShapes(index,2),
            modifier = Modifier.heightIn(min = 80.dp),verticalAlignment = Alignment.CenterVertically,
            leadingContent = { Glyph(if (managed) "cloud" else "server",LocalContentColor.current) },
            trailingContent = { RadioButton(selected,null,enabled = !busy) },
            supportingContent = { Text(if (managed) "Use your cloud account." else "Use your own server address.") }
          ) { Text(title,fontWeight = FontWeight.SemiBold) }
        }
      }
      Spacer(Modifier.height(18.dp))
      if (cloud) Caption("No server address needed. Cloud sign-in is unverified in this build.")
      else {
        Field("Server URL","https://notes.example.org",url,KeyboardType.Uri,!busy,primary,{ url = it }) { submit() }
        if (error.isBlank()) Caption("Use your Baalda HTTPS address.",Modifier.padding(start = 12.dp,top = 6.dp))
      }
    }
    if (error.isNotBlank()) Text(error,Modifier.padding(vertical = 8.dp),color = colors.error)
    if (compact) {
      if (login) Spacer(Modifier.height(16.dp))
      Confirm(login,page,busy,preview,::submit)
    }
  }
  if (!compact) Confirm(login,page,busy,preview,::submit)
}

@Composable
private fun ColumnScope.Confirm(login: Boolean,page: JSONObject,busy: Boolean,preview: () -> Unit,submit: () -> Unit) {
  if (!login) TextButton(preview,Modifier.align(Alignment.CenterHorizontally),enabled = !busy) {
    Glyph("book",size = 18)
    Spacer(Modifier.width(8.dp))
    Text("Preview a note")
  }
  val height = ButtonDefaults.MediumContainerHeight
  Button(onClick = submit,shapes = ButtonDefaults.shapesFor(height),
    modifier = Modifier.fillMaxWidth().heightIn(min = height),enabled = !busy) {
    if (busy) LoadingIndicator(Modifier.size(28.dp))
    else {
      Text(if (!login) "Continue to sign in" else if (page.optBoolean("expired")) "Sign in again" else "Sign in",
        style = ButtonDefaults.textStyleFor(height))
      Spacer(Modifier.width(12.dp))
      Glyph("next",LocalContentColor.current,22)
    }
  }
  Text(if (login) "Your password is sent only to the server above." else "Read-only access · No edits or uploads",
    Modifier.fillMaxWidth().padding(vertical = 14.dp),textAlign = TextAlign.Center,
    color = MaterialTheme.colorScheme.onSurfaceVariant,style = MaterialTheme.typography.bodySmall)
}

internal fun completeServerAddress(input: String): String {
  val value = input.trim()
  if (value.isEmpty() || value.startsWith("/")) return value
  // Leave a missing scheme colon for validation instead of probing a host named "https".
  if (value.startsWith("https//", ignoreCase = true) || value.startsWith("http//", ignoreCase = true)) return value
  // A host followed by a numeric port is not a URL scheme.
  if (Regex("^[A-Za-z][A-Za-z0-9+.-]*:(?![0-9]+(?:/|$))").containsMatchIn(value)) return value
  return "https://$value"
}
