package io.github.noteglade.reader

import android.content.Context
import android.graphics.*
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.util.Base64
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.layout.onSizeChanged
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import kotlinx.coroutines.*
import okhttp3.*
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlin.math.*

internal class Downloads {
  private val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
    .callTimeout(120, TimeUnit.SECONDS).build()
  private data class Pending(val call: Call, val options: JSONObject)
  private val calls = ConcurrentHashMap<String, Pending>()
  // Register synchronously, before Expo schedules the asynchronous work.
  fun prepare(c: JSONObject): String {
    val request = Request.Builder().url(c.getString("url")).header("Accept-Encoding", "identity")
    if (c.has("token")) request.header("Authorization", "Bearer " + c.getString("token"))
    val call = client.newCall(request.build())
    require(call.request().url.isHttps)
    val id = java.util.UUID.randomUUID().toString()
    calls[id] = Pending(call, c)
    return id
  }

  fun cancel(id: String) { calls.remove(id)?.call?.cancel() }
  fun cancelAll() { calls.keys.forEach { cancel(it) } }

  suspend fun fetch(context: Context, id: String): String {
    val pending = calls[id] ?: failure("CANCELLED")
    try {
      return withContext(Dispatchers.IO) {
        if (pending.call.isCanceled()) failure("CANCELLED")
        storing { execute(context, pending) }
      }
    } finally { calls.remove(id, pending) }
  }

  private fun execute(context: Context, pending: Pending): String {
    val (call, c) = pending
    val file = MediaFiles.create(context)
    try {
      call.execute().use { response ->
        val result = JSONObject().put("status", response.code)
          .put("headers", JSONObject().put("retry-after", response.header("Retry-After")))
        if (response.code != 200) return result.put("error", response.peekBody(65536).string()).toString()
        val limit = c.getLong("limit")
        val buffer = ByteArray(65536)
        response.body!!.byteStream().use { stream ->
          file.outputStream().use { out ->
            var total = 0L
            while (true) {
              val n = stream.read(buffer)
              if (n < 0) break
              total += n
              if (total > limit) failure("LIMIT")
              out.write(buffer, 0, n)
            }
          }
        }
        if (file.length() != limit || file.digest() != c.getString("digest")) failure("INTEGRITY")
        val kind = c.getString("kind")
        if (kind != "asset" && !opens(file, kind)) failure("MEDIA")
        if (call.isCanceled()) failure("CANCELLED")
        return result.put("handle", file.name).toString()
      }
    } catch (e: Exception) {
      file.delete()
      throw e
    }
  }
}

internal data class Frame(val image: Bitmap, val pages: Int, val size: String)

// A version that cannot be shown must not take the place of a saved one that can.
internal fun opens(file: File, kind: String) = runCatching { decode(file, 0, 64) }
  .getOrNull()?.let { (it.pages > 0) == (kind == "pdf") } ?: false

internal fun decode(file: File, index: Int, edge: Int): Frame {
  val pdf = file.inputStream().use { String(it.readBytesPrefix(1024), Charsets.ISO_8859_1).contains("%PDF-") }
  if (pdf) {
    ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { fd ->
      PdfRenderer(fd).use { renderer ->
        renderer.openPage(index).use { page ->
          val scale = edge.toFloat() / max(page.width, page.height)
          val bitmap = Bitmap.createBitmap(max(1, (page.width * scale).roundToInt()),
            max(1, (page.height * scale).roundToInt()), Bitmap.Config.ARGB_8888)
          bitmap.eraseColor(Color.WHITE)
          page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          return Frame(bitmap, renderer.pageCount, renderer.pageCount.toString() + " pages")
        }
      }
    }
  }
  // ImageDecoder applies EXIF rotation and reflection before display and thumbnail encoding.
  var size = ""
  val image = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
    val (width, height) = info.size.run { width to height }
    size = "$width × $height"
    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    val scale = edge.toFloat() / max(width, height)
    if (scale < 1f) decoder.setTargetSize(max(1, (width * scale).roundToInt()),
      max(1, (height * scale).roundToInt()))
  }
  return Frame(image, 0, size)
}

private fun java.io.InputStream.readBytesPrefix(count: Int): ByteArray {
  val bytes = ByteArray(count)
  read(bytes)
  return bytes
}

internal fun thumbnail(context: Context, handle: String): String? {
  val image = decode(MediaFiles.file(context, handle), 0, 480).image
  val out = ByteArrayOutputStream()
  image.compress(Bitmap.CompressFormat.JPEG, 75, out)
  if (out.size() > 65536) return null
  return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
}

class ReaderMediaView(context: Context, appContext: AppContext) : ComposeHost(context, appContext) {
  private val onViewportChange by EventDispatcher()
  var handle by mutableStateOf("")
  var inset by mutableFloatStateOf(0f)
  var index by mutableIntStateOf(0)
  var zoom by mutableFloatStateOf(1f)

  init {
    mount {
      if (handle.isEmpty()) return@mount
      val current = handle
      val at = index
      var frame by remember(current, at) { mutableStateOf<Frame?>(null) }
      var failed by remember(current, at) { mutableStateOf(false) }
      var x by remember(current, at) { mutableFloatStateOf(0f) }
      var y by remember(current, at) { mutableFloatStateOf(0f) }
      var viewport by remember { mutableStateOf(IntSize.Zero) }
      fun move(size: IntSize, dx: Float, dy: Float) {
        val image = frame?.image ?: return
        val limit = PanBounds(size.width, size.height, image.width, image.height, zoom)
        x = (x + dx).coerceIn(-limit.x, limit.x)
        y = (y + dy).coerceIn(-limit.y, limit.y)
      }
      LaunchedEffect(current, at) {
        frame = withContext(Dispatchers.IO) { runCatching { decode(MediaFiles.file(context, current), at, 2500) }.getOrNull() }
        failed = frame == null
      }
      LaunchedEffect(frame, viewport, zoom) { move(viewport, 0f, 0f) }
      LaunchedEffect(frame, zoom) {
        val f = frame ?: return@LaunchedEffect
        onViewportChange(mapOf("page" to at + 1, "pages" to f.pages, "percent" to (zoom * 100).roundToInt(), "metadata" to f.size))
      }
      Box(Modifier.fillMaxSize().padding(top = inset.dp).background(androidx.compose.ui.graphics.Color.DarkGray)
        .onSizeChanged { viewport = it }
        .pointerInput(current, at) {
          detectTransformGestures { _, pan, factor, _ ->
            zoom = (zoom * factor).coerceIn(1f, 5f)
            move(size, pan.x, pan.y)
          }
        }, contentAlignment = Alignment.Center) {
        if (failed) Text("Could not open this file.", color = androidx.compose.ui.graphics.Color.White)
        else frame?.let {
          Image(it.image.asImageBitmap(), "Page ${at + 1}", Modifier.fillMaxSize().graphicsLayer {
            scaleX = zoom; scaleY = zoom; translationX = x; translationY = y
          })
        } ?: CircularProgressIndicator()
      }
    }
  }
}
