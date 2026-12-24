package io.github.noteglade.reader

import android.content.Context
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

internal fun failure(code: String): Nothing = throw CodedException(code, code, null)
internal fun sha(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).hex()
internal fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
internal fun File.digest(): String {
  val hash = MessageDigest.getInstance("SHA-256")
  inputStream().buffered().use { stream ->
    val buffer = ByteArray(65536)
    while (true) {
      val n = stream.read(buffer)
      if (n < 0) break
      hash.update(buffer, 0, n)
    }
  }
  return hash.digest().hex()
}

internal object MediaFiles {
  fun dir(context: Context) = File(context.cacheDir, "reader").apply { mkdirs() }
  fun file(context: Context, id: String): File {
    if (UUID.fromString(id).toString() != id) failure("MISSING")
    return File(dir(context), id)
  }
  fun create(context: Context) = file(context, UUID.randomUUID().toString())
  fun read(context: Context, id: String): String {
    val f = file(context, id)
    if (f.length() > 8388608) failure("LIMIT")
    return Base64.encodeToString(f.readBytes(), Base64.NO_WRAP)
  }
}

internal class OfflineFiles(private val context: Context, private val dir: File) {
  fun blob(hash: String): File {
    if (!hash.matches(Regex("[a-f0-9]{64}"))) failure("INTEGRITY")
    return File(dir, hash)
  }
  fun store(hash: String, write: (File) -> Unit) {
    val target = blob(hash)
    if (target.exists() && target.digest() == hash) return
    val temp = File.createTempFile("new", ".part", dir)
    try {
      write(temp)
      if (temp.digest() != hash) failure("INTEGRITY")
      if (!temp.renameTo(target)) failure("STORAGE")
    } finally { temp.delete() }
  }
  fun body(item: JSONObject): String {
    val bytes = blob(item.getString("body")).readBytes()
    if (sha(bytes) != item.getString("body")) failure("INTEGRITY")
    return String(bytes)
  }
  fun export(asset: JSONObject): String {
    val hash = asset.getString("digest")
    val file = blob(hash)
    if (!file.exists()) failure("MISSING")
    if (file.length() != asset.getLong("size") || file.digest() != hash) failure("INTEGRITY")
    val temp = MediaFiles.create(context)
    try { file.copyTo(temp) } catch (error: Exception) {
      temp.delete()
      throw error
    }
    return temp.name
  }
}
