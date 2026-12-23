@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package io.github.noteglade.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject

@Composable
internal fun Preview(doc: JSONObject) {
  val value = doc.optString("preview")
  if (doc.optString("type") == "Note") Text(value,maxLines = 3)
  else {
    val image = previewBitmap(value)
    if (image != null) Image(image,null,Modifier.fillMaxWidth().height(104.dp))
  }
}

private fun shortAge(timestamp: Long, locale: java.util.Locale): String {
  val now = System.currentTimeMillis()
  val elapsed = now - timestamp
  return when (elapsed) {
    in 0L until 3600000L -> "${(elapsed / 60000).coerceAtLeast(1)}m"
    in 3600000L until 86400000L -> "${elapsed / 3600000}h"
    in 86400000L until 604800000L -> "${elapsed / 86400000}d"
    else -> {
      val zone = java.time.ZoneId.systemDefault()
      val date = java.time.Instant.ofEpochMilli(timestamp).atZone(zone)
      val skeleton = if (date.year == java.time.Instant.ofEpochMilli(now).atZone(zone).year) "MMMd" else "yMMM"
      val pattern = android.text.format.DateFormat.getBestDateTimePattern(locale, skeleton)
      date.format(java.time.format.DateTimeFormatter.ofPattern(pattern, locale))
    }
  }
}

@Composable
internal fun GalleryCard(doc: JSONObject, modifier: Modifier, open: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  val type = doc.optString("type")
  val preview = doc.optString("preview")
  val thumbnail = if (type == "Image" || type == "PDF") previewBitmap(preview) else null
  val saved = doc.optString("saved")
  Surface(onClick = open, modifier = modifier, shape = RoundedCornerShape(16.dp), color = colors.surfaceContainer) {
    Column(Modifier.heightIn(min = 112.dp).padding(12.dp)) {
      if (thumbnail != null) {
        Box {
          Image(thumbnail, null, Modifier.fillMaxWidth().height(64.dp).clip(RoundedCornerShape(9.dp)),
            alignment = if (type == "PDF") Alignment.TopCenter else Alignment.Center, contentScale = ContentScale.Crop)
          // A thumbnail replaces the line that carries the mark on the other cards.
          if (saved.isNotEmpty()) Box(Modifier.align(Alignment.TopEnd).padding(5.dp).size(20.dp)
            .background(Color.Black.copy(alpha = 0.45f), CircleShape), contentAlignment = Alignment.Center) {
            SavedMark(saved, 13, onPhoto = true)
          }
        }
      } else {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
          val (icon, tint) = when (type) {
            "HTML" -> "code" to Color(0xff20b2aa)
            "Image" -> "photo" to Color(0xffa374ef)
            "PDF" -> "file" to colors.error
            else -> "file" to Color(0xff328aff)
          }
          Box(Modifier.size(28.dp).background(tint.copy(alpha = 0.18f), RoundedCornerShape(7.dp)),
            contentAlignment = Alignment.Center) { Glyph(icon, tint, 16) }
          Text(type, Modifier.padding(start = 8.dp).weight(1f), style = MaterialTheme.typography.bodySmall,
            color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
          SavedMark(saved, 16)
          if (!doc.isNull("updatedAt")) {
            if (saved.isNotEmpty()) Spacer(Modifier.width(6.dp))
            val locale = LocalConfiguration.current.locales[0]
            val timestamp = doc.getLong("updatedAt")
            Text(remember(timestamp, locale) { shortAge(timestamp, locale) },
              style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
              maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
        }
        if (type == "Note" && preview.isNotBlank()) {
          Text(preview, Modifier.padding(top = 8.dp), style = MaterialTheme.typography.bodySmall,
            color = colors.onSurfaceVariant, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
      }
      Spacer(Modifier.height(10.dp))
      Spacer(Modifier.weight(1f))
      Text(doc.getString("name"), style = MaterialTheme.typography.titleSmall.copy(fontSize = 15.sp),
        fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
      Text(doc.optString("folder").ifEmpty { "Vault root" }, Modifier.padding(top = 2.dp),
        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
        maxLines = 1, overflow = TextOverflow.StartEllipsis)
    }
  }
}

@Composable
private fun previewBitmap(value: String) = remember(value) {
  if (value.isBlank()) null else runCatching {
    val bytes = android.util.Base64.decode(value, android.util.Base64.DEFAULT)
    android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
  }.getOrNull()
}
