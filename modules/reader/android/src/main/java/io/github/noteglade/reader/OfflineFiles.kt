package io.github.noteglade.reader

import android.content.Context
import android.system.ErrnoException
import android.system.OsConstants
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import org.json.JSONObject

internal fun failure(code: String): Nothing = throw CodedException(code, code, null)
// The system names a full disk in the cause, or only in the text.
private fun outOfSpace(error: Throwable) = generateSequence(error) { it.cause }.take(8).any {
  (it is ErrnoException && (it.errno == OsConstants.ENOSPC || it.errno == OsConstants.EDQUOT)) ||
    (it is java.io.IOException && it.message.orEmpty().let { text -> "ENOSPC" in text || "No space left on device" in text })
}
internal fun <T> storing(work: () -> T): T = try { work() } catch (error: Exception) {
  if (outOfSpace(error)) failure("FULL")
  throw error
}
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
  // On a full disk a handle stands for the saved file itself instead of a copy.
  private val saved = mutableMapOf<String, File>()
  // Those of them that no copy names any more. Each one goes with its last handle, because a viewer still reads it.
  private val unnamed = mutableSetOf<File>()
  fun dir(context: Context) = File(context.cacheDir, "reader").apply { mkdirs() }
  @Synchronized fun file(context: Context, id: String): File {
    if (UUID.fromString(id).toString() != id) failure("MISSING")
    return saved[id] ?: File(dir(context), id)
  }
  fun create(context: Context) = file(context, UUID.randomUUID().toString())
  @Synchronized fun keep(id: String, file: File) { saved[id] = file }
  // The storage deletes a saved file only through this, and says here that a copy names it again.
  @Synchronized fun drop(file: File) {
    unnamed.add(file)
    release(file)
  }
  @Synchronized fun name(file: File) { unnamed.remove(file) }
  private fun release(file: File) { if (file in unnamed && file !in saved.values && unnamed.remove(file)) file.delete() }
  @Synchronized fun discard(context: Context, id: String) { saved.remove(id)?.let(::release) ?: file(context, id).delete() }
  @Synchronized fun clear(context: Context) {
    val shown = saved.values.toSet()
    saved.clear()
    shown.forEach(::release)
    dir(context).listFiles()?.forEach { it.delete() }
  }
  fun read(context: Context, id: String): String {
    val f = file(context, id)
    if (f.length() > 8388608) failure("LIMIT")
    return Base64.encodeToString(f.readBytes(), Base64.NO_WRAP)
  }
}

// What the server refused, but a full disk kept out of the list of copies. The file has its whole size from the start.
// A new text takes the place of the old one inside it, which needs no space.
internal object OfflineOwed {
  const val SIZE = 256 * 1024
  private fun file(context: Context) = File(context.noBackupFilesDir, "notes/owed")

  // Before the first copy is saved, because there may be no space for it later.
  @Synchronized fun prepare(context: Context) {
    val file = file(context)
    if (file.length() == SIZE.toLong()) return
    OfflineFiles(context, file.parentFile!!).replace(file) { it.write(ByteArray(SIZE) { 32 }) }
  }
  @Synchronized fun read(context: Context): String = try {
    String(java.nio.file.Files.readAllBytes(file(context).toPath())).trim()
  } catch (_: java.nio.file.NoSuchFileException) { "" }
  @Synchronized fun write(context: Context, text: String) {
    val bytes = text.toByteArray()
    if (bytes.size > SIZE) failure("LIMIT")
    prepare(context)
    java.io.RandomAccessFile(file(context), "rw").use {
      it.write(bytes + ByteArray(SIZE - bytes.size) { 32 })
      it.fd.sync()
    }
  }
}

// Space for a removal on a full disk, because the new list of copies is written before anything is deleted. Each account
// has its own next to its list, so the removal of one never uses up what another one needs.
internal object OfflineRoom {
  private const val SIZE = 4L shl 20
  fun file(dir: File) = File(dir, "room")
  // Enough for the list as it is, and for some more documents. Takes what is missing, and on a full disk as much of it as
  // there is. A small copy hardly brings space back, so every part that is left here counts for the next removal.
  fun prepare(dir: File, list: Long) {
    val file = file(dir)
    if (file.length() >= maxOf(SIZE, list + (1 shl 20))) return
    val size = maxOf(SIZE, list * 2)
    java.io.FileOutputStream(file, true).use { out ->
      var part = 512 shl 10
      while (file.length() < size) try {
        out.write(ByteArray(minOf(part.toLong(), size - file.length()).toInt()) { 32 })
      } catch (error: java.io.IOException) {
        part /= 2
        if (!outOfSpace(error) || part < 4096) throw error
        // The system can take a moment to give the space back.
        Thread.sleep(10)
      }
      out.fd.sync()
    }
  }
  // Gives back what was taken for a copy that could not be saved.
  fun shrink(dir: File, size: Long) {
    val file = file(dir)
    if (file.length() > size) java.io.RandomAccessFile(file, "rw").use { it.setLength(size) }
  }
  // Runs the work again without that file, if the work finds no space.
  fun using(dir: File, work: () -> Unit) {
    try { return work() } catch (error: java.io.IOException) {
      if (!outOfSpace(error) || !file(dir).delete()) throw error
    }
    // The system can take a moment to give the space back.
    repeat(50) {
      try { return work() } catch (error: java.io.IOException) { if (!outOfSpace(error)) throw error }
      Thread.sleep(20)
    }
    work()
  }
}

internal class OfflineFiles(private val context: Context, private val dir: File) {
  fun blob(hash: String): File {
    if (!hash.matches(Regex("[a-f0-9]{64}"))) failure("INTEGRITY")
    return File(dir, hash)
  }
  // The new file takes the place of the old one only when all of it is on the disk. AtomicFile only logs that it
  // could not do so, and then the files that the old manifest names would be deleted.
  fun replace(target: File, write: (java.io.FileOutputStream) -> Unit) {
    val next = File(dir, target.name + ".new")
    try {
      next.outputStream().use {
        write(it)
        it.channel.force(true)
      }
      move(next, target)
    } finally { next.delete() }
  }
  // Unlike File.renameTo, this tells the reason of a failure.
  private fun move(from: File, to: File) {
    java.nio.file.Files.move(from.toPath(), to.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
  }
  fun store(hash: String, write: (File) -> Unit) {
    val target = blob(hash)
    MediaFiles.name(target)
    if (target.exists() && target.digest() == hash) return
    val temp = File.createTempFile("new", ".part", dir)
    try {
      write(temp)
      if (temp.digest() != hash) failure("INTEGRITY")
      move(temp, target)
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
    // The saved file was just read whole, so what fails is the copy.
    try { file.copyTo(temp) } catch (_: java.io.IOException) {
      temp.delete()
      MediaFiles.keep(temp.name, file)
    }
    return temp.name
  }
}
