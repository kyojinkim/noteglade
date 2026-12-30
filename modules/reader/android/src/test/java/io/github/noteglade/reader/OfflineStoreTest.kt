package io.github.noteglade.reader

import android.content.Context
import android.graphics.Bitmap
import androidx.test.core.app.ApplicationProvider
import expo.modules.kotlin.exception.CodedException
import java.io.ByteArrayOutputStream
import java.io.File
import java.text.Normalizer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

// From mobile/android: ./gradlew :reader:testDebugUnitTest
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OfflineStoreTest {
  private val context: Context = ApplicationProvider.getApplicationContext()

  private fun call(op: String, account: String = "ana", vault: String = "work", more: JSONObject.() -> Unit = {}) =
    OfflineStore.run(context, JSONObject().put("op", op).put("base", "https://notes.example").put("account", account)
      .put("vault", vault).apply(more).toString())

  private fun code(block: () -> Unit) = try { block(); "" } catch (error: CodedException) { error.code }

  private fun entry(id: String, path: String, kind: String = "note") = JSONObject().put("kind", kind).put("id", id)
    .put("path", path).put("name", path.substringAfterLast('/')).put("title", JSONObject.NULL)

  private fun put(entry: JSONObject, content: String?, pinned: Boolean = true, checkedAt: Long = 1, partial: Boolean = false,
      assets: JSONArray = JSONArray(), account: String = "ana", vault: String = "work", html: String? = null,
      checking: Boolean = false) =
    call("put", account, vault) {
      put("entry", entry).put("content", content ?: JSONObject.NULL).put("pinned", pinned).put("checkedAt", checkedAt)
        .put("partial", partial).put("assets", assets).put("htmlText", html ?: JSONObject.NULL)
        .put("checking", checking)
    }

  private fun picture() = ByteArrayOutputStream().also {
    Bitmap.createBitmap(100, 100, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it)
  }.toByteArray()

  private fun handle(bytes: ByteArray) = MediaFiles.create(context).apply { writeBytes(bytes) }.name

  private fun asset(path: String, bytes: ByteArray, kind: String = "image", blob: String = "blob-$path") = JSONObject()
    .put("path", path).put("blob", blob).put("digest", sha(bytes)).put("size", bytes.size).put("kind", kind)

  private fun read(entry: JSONObject, account: String = "ana", vault: String = "work") =
    JSONObject(call("read", account, vault) { put("entry", entry) })

  private fun search(vararg words: String) = JSONArray(call("search") { put("words", JSONArray(words.toList())) })

  private fun folder(account: String = "ana") = File(context.noBackupFilesDir,
    "notes/" + sha(JSONArray().put("https://notes.example").put(account).toString().toByteArray()))

  @Test fun `a saved note is read back with its path and time`() {
    val note = entry("n1", "Plan.md")
    put(note, "first", checkedAt = 7)
    val saved = read(note)
    assertEquals("first", saved.getString("content"))
    assertEquals("Plan.md", saved.getString("path"))
    assertEquals(7, saved.getLong("checkedAt"))
    assertEquals(1, JSONArray(call("items")).length())
    assertEquals("work", JSONArray(call("vaults")).getJSONObject(0).getString("id"))
  }

  @Test fun `a saved note keeps where its links lead`() {
    val wiki = JSONObject().put("Pass", JSONObject().put("path", "Trip/Pass.pdf").put("id", "file:3"))
    put(entry("n1", "Plan.md").put("wiki", wiki), "[[Pass]]")
    val saved = JSONArray(call("items")).getJSONObject(0).getJSONObject("entry")
    assertEquals(wiki.toString(), saved.getJSONObject("wiki").toString())
  }

  @Test fun `a cached note is not offered as a saved copy`() {
    val note = entry("n1", "Plan.md")
    put(note, "cached", pinned = false)
    assertEquals("MISSING", code { read(note) })
    assertEquals(0, JSONArray(call("items")).length())
    assertEquals(0, JSONArray(call("vaults")).length())
    put(note, "saved")
    put(note, "cached again", pinned = false)
    assertEquals("saved", read(note).getString("content"))
  }

  @Test fun `accounts and vaults do not see each other`() {
    val note = entry("n1", "Plan.md")
    put(note, "mine")
    assertEquals("MISSING", code { read(note, account = "ben") })
    assertEquals("MISSING", code { read(note, vault = "home") })
    assertEquals(0, JSONArray(call("vaultIds", account = "ben")).length())
    call("clearAccount", account = "ben")
    assertEquals("mine", read(note).getString("content"))
    call("clearAccount")
    assertFalse(folder().exists())
  }

  @Test fun `a note marked pending is hidden until it is saved again`() {
    val a = entry("a", "A.md")
    val b = entry("b", "B.md")
    put(a, "alpha")
    put(b, "beta")
    call("pending") { put("kind", "note").put("ids", JSONArray(listOf("unknown", "a"))) }
    assertEquals("MISSING", code { read(a) })
    assertEquals(0, search("alpha").length())
    assertEquals("beta", read(b).getString("content"))
    put(a, "alpha")
    assertEquals("alpha", read(a).getString("content"))
    call("pendingAccount")
    assertEquals("MISSING", code { read(b) })
  }

  @Test fun `every account waits when it is not known what was refused`() {
    val note = entry("n1", "Plan.md")
    put(note, "mine")
    put(note, "theirs", account = "ben")
    File(folder("carl").apply { mkdirs() }, "index").writeText("{")
    call("pendingAll", account = "dora")
    assertEquals("MISSING", code { read(note) })
    assertEquals("MISSING", code { read(note, account = "ben") })
    put(note, "mine")
    assertEquals("mine", read(note).getString("content"))
    assertEquals("MISSING", code { read(note, account = "ben") })
  }

  @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun `a refused file is hidden in the notes that show it too`() {
    val note = entry("n1", "Plan.md")
    val bytes = picture()
    fun shown() = asset("a.png", bytes).put("file", "photo").put("handle", handle(bytes))
    fun open(path: String) = JSONObject(call("open") { put("entry", note).put("path", path) })
    put(note, "text", assets = JSONArray().put(shown()).put(asset("b.png", bytes).put("handle", handle(bytes))))
    assertEquals("photo", open("a.png").getString("file"))
    assertFalse(open("b.png").has("file"))
    call("pending") { put("kind", "file").put("ids", JSONArray(listOf("unknown", "photo"))) }
    val item = JSONArray(call("items")).getJSONObject(0)
    assertTrue(item.getBoolean("partial"))
    assertFalse(item.getBoolean("pending"))
    assertEquals("MISSING", code { open("a.png") })
    open("b.png")
    assertEquals("text", read(note).getString("content"))
    // The text names the files that it was saved with, and where its links lead.
    val linked = entry("n2", "Linked.md").put("wiki", JSONObject().put("B", JSONObject().put("path", "B.md").put("id", "note:b")))
    put(linked, "text", assets = JSONArray().put(shown()))
    assertEquals("photo", read(linked).getJSONArray("assets").getJSONObject(0).getString("file"))
    assertEquals("note:b", read(linked).getJSONObject("wiki").getJSONObject("B").getString("id"))
    // A note with the same ID as the file is another document.
    put(note, "text", assets = JSONArray().put(shown()))
    call("pending") { put("kind", "note").put("ids", JSONArray(listOf("photo"))) }
    open("a.png")
  }

  @Test fun `search folds case and composed accents, and needs every word`() {
    put(entry("n1", "Viagem/Lisboa.md"), "Café em São Paulo")
    put(entry("n2", "Other.md"), "nothing here")
    val decomposed = Normalizer.normalize("são", Normalizer.Form.NFD)
    assertEquals(1, search("CAFÉ").length())
    assertEquals(1, search(decomposed, "paulo").length())
    assertEquals(0, search("café", "missing").length())
    assertEquals(1, search("lisboa").length())
    assertEquals(0, search("md", "lisboa.md").length())
    assertEquals(2, search("note").length())
    assertEquals(0, search().length())
  }

  @Test fun `search reads the text of an HTML page and the type of a file`() {
    put(entry("h1", "Board.html"), "<p>markup</p>", html = "quarterly totals")
    val bytes = byteArrayOf(1, 2, 3)
    put(entry("f1", "Scan.pdf", kind = "file"), null, assets = JSONArray().put(asset("Scan.pdf", bytes, "pdf").put("handle", handle(bytes))))
    assertEquals(1, search("quarterly").length())
    assertEquals(0, search("markup").length())
    assertEquals("f1", search("pdf").getJSONObject(0).getString("id"))
  }

  @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun `an attachment is stored by digest and exported as a verified copy`() {
    val note = entry("n1", "Plan.md")
    val bytes = picture()
    val image = asset("img/a.png", bytes)
    put(note, "text", assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
    val same: JSONObject.() -> Unit = { put("blob", image.getString("blob")).put("digest", image.getString("digest")) }
    assertEquals("true", call("hasAsset", more = same))
    assertEquals("false", call("hasAsset") { same(); put("digest", sha(byteArrayOf(9))) })
    assertEquals("true", call("hasAsset") { same(); put("kind", "asset") })
    assertEquals("false", call("hasAsset") { same(); put("kind", "pdf") })
    val copy = JSONArray("[" + call("openVerified") { same(); put("kind", "asset") } + "]").getString(0)
    assertTrue(MediaFiles.file(context, copy).readBytes().contentEquals(bytes))
    val opened = JSONObject(call("open") { put("entry", note).put("path", "img/a.png") })
    assertTrue(MediaFiles.file(context, opened.getString("handle")).readBytes().contentEquals(bytes))
    for (name in listOf("blob", "digest")) assertEquals(image.getString(name), opened.getString(name))
  }

  @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun `a saved file opens when there is no space for a copy`() {
    val note = entry("n1", "Plan.md")
    val bytes = picture()
    val image = asset("a.png", bytes)
    put(note, "text", assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
    fun open() = JSONObject(call("open") { put("entry", note).put("path", "a.png") }).getString("handle")
    // Something else in the place of the folder stands in for a full disk.
    val copies = File(context.cacheDir, "reader").apply { deleteRecursively(); writeText("") }
    val first = open()
    val second = open()
    assertTrue(MediaFiles.file(context, first).readBytes().contentEquals(bytes))
    assertTrue(opens(MediaFiles.file(context, first), "image"))
    copies.delete()
    // Only the handle goes. The saved file stays.
    MediaFiles.discard(context, first)
    assertFalse(MediaFiles.file(context, first).exists())
    put(note, "text", assets = JSONArray().put(JSONObject(image.toString()).put("handle", second)))
    // The file can also be saved for another account from there.
    put(note, "text", assets = JSONArray().put(JSONObject(image.toString()).put("handle", second)), account = "ben")
    assertTrue(File(folder("ben"), image.getString("digest")).readBytes().contentEquals(bytes))
    MediaFiles.clear(context)
    assertFalse(MediaFiles.file(context, second).exists())
    assertTrue(MediaFiles.file(context, open()).readBytes().contentEquals(bytes))
  }

  @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun `an open file stays until it is closed when its copy goes`() {
    val note = entry("n1", "Plan.md")
    val bytes = picture()
    val image = asset("a.png", bytes)
    fun save(text: String) = put(note, text, assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
    // Something else in the place of the folder stands in for a full disk.
    fun open(op: String = "open"): String {
      val copies = File(context.cacheDir, "reader").apply { deleteRecursively(); writeText("") }
      val answer = call(op) {
        put("entry", note)
        for (field in listOf("blob", "digest", "path", "kind")) put(field, image.getString(field))
      }
      copies.delete()
      return if (op == "open") JSONObject(answer).getString("handle") else JSONArray("[$answer]").getString(0)
    }
    val file = File(folder(), image.getString("digest"))
    fun shown(handle: String) = MediaFiles.file(context, handle).let { it.exists() && it.readBytes().contentEquals(bytes) }
    val ways = mapOf<String, () -> Unit>("removed" to { call("remove") { put("entry", note) } },
      "replaced" to { put(note, "a newer text without it") },
      "refused" to { call("revokeAsset") { put("blob", image.getString("blob")) } })
    for ((name, away) in ways) {
      save("first")
      val first = open()
      val second = open("openVerified")
      away()
      // The storage does not give it any more, but both viewers can still turn their pages.
      assertEquals(name, "MISSING", code { call("open") { put("entry", note).put("path", "a.png") } })
      assertTrue(name, shown(first) && shown(second))
      MediaFiles.discard(context, first)
      assertTrue(name, shown(second))
      MediaFiles.discard(context, second)
      assertFalse(name, file.exists())
    }
    // A copy that is saved again keeps the file, also after the viewer is closed.
    save("first")
    val again = open()
    call("remove") { put("entry", note) }
    save("second")
    MediaFiles.discard(context, again)
    assertTrue(file.exists())
    // A restart of the screen closes every viewer.
    open()
    call("remove") { put("entry", note) }
    assertTrue(file.exists())
    MediaFiles.clear(context)
    assertFalse(file.exists())
  }

  @Test fun `a removal on a full disk uses the space that is kept for it`() {
    val note = entry("n1", "Plan.md")
    put(note, "text")
    val room = OfflineRoom.file(folder())
    assertTrue(room.length() > 1 shl 20)
    val full = java.io.IOException("write failed: ENOSPC (No space left on device)")
    var runs = 0
    OfflineRoom.using(folder()) {
      runs++
      if (room.exists() || runs < 4) throw full
    }
    assertEquals(4, runs)
    // Without that space the reason reaches the app. Any other failure says nothing about space.
    assertEquals(full, runCatching { OfflineRoom.using(folder()) { throw full } }.exceptionOrNull())
    call("remove") { put("entry", note) }
    assertTrue(room.exists())
    val other = java.io.IOException("broken")
    assertEquals(other, runCatching { OfflineRoom.using(folder()) { throw other } }.exceptionOrNull())
    assertTrue(room.exists())
  }

  @Test fun `the space for a removal grows with the list of copies`() {
    // Also when one document makes the list much longer.
    for (id in 1..3) {
      put(entry("n$id", "Plan.md").put("title", "x".repeat(id * 2 shl 20)), "text")
      assertTrue(OfflineRoom.file(folder()).length() > File(folder(), "index").length())
    }
    assertTrue(OfflineRoom.file(folder()).delete())
    call("remove") { put("entry", entry("n1", "Plan.md")) }
    assertTrue(OfflineRoom.file(folder()).length() > File(folder(), "index").length())
  }

  @Test fun `each account keeps its own space for a removal`() {
    val note = entry("n1", "Plan.md")
    put(note.put("title", "x".repeat(6 shl 20)), "text")
    val size = OfflineRoom.file(folder()).length()
    put(note.put("title", "short"), "text", account = "ben")
    assertTrue(OfflineRoom.file(folder("ben")).delete())
    call("remove", "ben") { put("entry", note) }
    assertTrue(OfflineRoom.file(folder("ben")).exists())
    assertEquals(size, OfflineRoom.file(folder()).length())
    call("clearAccount", "ben")
    assertFalse(folder("ben").exists())
    assertEquals(size, OfflineRoom.file(folder()).length())
  }

  @Test fun `a copy that could not be saved keeps no space for its removal`() {
    val note = entry("n1", "Plan.md")
    put(note, "text")
    val size = OfflineRoom.file(folder()).length()
    // The new list cannot be written, because a folder has its name.
    File(folder(), "index.new/block").mkdirs()
    val long = entry("n2", "Long.md").put("title", "x".repeat(6 shl 20))
    assertTrue(runCatching { put(long, "text") }.isFailure)
    assertEquals(size, OfflineRoom.file(folder()).length())
    File(folder(), "index.new").deleteRecursively()
    put(long, "text")
    assertTrue(OfflineRoom.file(folder()).length() > size)
  }

  @Test fun `copies that cannot be listed are not taken for none`() {
    put(entry("n1", "Plan.md"), "text")
    // Something else in the place of the folder stands in for one that cannot be read.
    val notes = File(context.noBackupFilesDir, "notes")
    val away = File(context.noBackupFilesDir, "away")
    assertTrue(notes.renameTo(away))
    assertEquals("null", call("pendingAll"))
    notes.writeText("")
    assertEquals("STORAGE", code { call("pendingAll") })
    assertTrue(notes.delete() && away.renameTo(notes))
    assertEquals("null", call("pendingAll"))
    assertEquals("MISSING", code { read(entry("n1", "Plan.md")) })
  }

  @Test fun `a refusal for a damaged list does not hold back the others`() {
    val note = entry("n1", "Plan.md")
    put(note, "text", account = "ben")
    File(folder("ben"), "index").writeText("{\"work\":")
    for (op in listOf("pendingAccount", "pending", "clearVault", "revokeAsset"))
      assertEquals("null", call(op, "ben") { put("blob", "b") })
    // The list stays as it is. Nothing is read through it, and a new copy does not take its place.
    assertTrue(runCatching { read(note, "ben") }.isFailure && runCatching { put(note, "new", account = "ben") }.isFailure)
    assertEquals("{\"work\":", File(folder("ben"), "index").readText())
    assertEquals("[]", call("vaultIds", "ben"))
    call("clearAccount", "ben")
    put(note, "new", account = "ben")
    assertEquals("new", read(note, "ben").getString("content"))
  }

  @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
  fun `a kept file that cannot be shown is not used again`() {
    val good = picture()
    for ((name, bytes) in mapOf("good.png" to good, "bad.png" to good.copyOf(good.size / 2))) {
      val image = asset(name, bytes)
      put(entry(name, name, "file"), null, pinned = false, assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
      val reuse = code { call("openVerified") {
        for (field in listOf("blob", "digest", "path", "kind")) put(field, image.getString(field))
      } }
      assertEquals(if (name == "good.png") "" else "MISSING", reuse)
      val file = entry(name, name, "file")
      put(file, null, assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
      val open = code { call("open") { put("entry", file).put("path", name) } }
      assertEquals(if (name == "good.png") "" else "MISSING", open)
      // The app then keeps the entry without the file.
      put(file, null, partial = true)
      val saved = JSONArray(call("items")).rows().single { it.getJSONObject("entry").getString("id") == name }
      assertTrue(saved.getBoolean("partial"))
      assertEquals(0, saved.getJSONArray("assets").length())
      assertFalse(File(folder(), image.getString("digest")).exists())
      // A refusal or the reader deleted the copy just before.
      call("remove") { put("entry", file) }
      put(file, null, partial = true)
      assertTrue(JSONArray(call("items")).rows().none { it.getJSONObject("entry").getString("id") == name })
    }
  }

  @Test fun `a wrong digest or size is refused and the note is not saved`() {
    val note = entry("n1", "Plan.md")
    val bytes = "picture".toByteArray()
    val wrong = asset("a.png", bytes).put("digest", sha(byteArrayOf(1))).put("handle", handle(bytes))
    assertEquals("INTEGRITY", code { put(note, "text", assets = JSONArray().put(wrong)) })
    val short = asset("a.png", bytes).put("size", 1).put("handle", handle(bytes))
    assertEquals("INTEGRITY", code { put(note, "text", assets = JSONArray().put(short)) })
    assertEquals("MISSING", code { put(note, "text", assets = JSONArray().put(asset("a.png", bytes))) })
    assertEquals("MISSING", code { read(note) })
    val outside = asset("a.png", bytes).put("digest", "../index").put("handle", handle(bytes))
    assertEquals("INTEGRITY", code { put(note, "text", assets = JSONArray().put(outside)) })
    assertEquals("false", call("hasAsset") { put("blob", "b").put("digest", "../index") })
  }

  @Test fun `a copy that could not be saved leaves no file behind`() {
    val note = entry("n1", "Plan.md")
    val kept = "kept".toByteArray()
    val fresh = "fresh".toByteArray()
    val lost = "lost".toByteArray()
    put(note, "first", assets = JSONArray().put(asset("a.png", kept).put("handle", handle(kept))))
    val before = folder().list()!!.toSet()
    // The first file of the new copy is stored before the second one fails.
    assertEquals("INTEGRITY", code { put(note, "second", assets = JSONArray().put(asset("b.png", fresh).put("handle", handle(fresh)))
      .put(asset("c.png", lost).put("size", 1).put("handle", handle(lost)))) })
    assertEquals(before, folder().list()!!.toSet())
    assertEquals("first", read(note).getString("content"))
  }

  @Test fun `a changed file on disk is detected when it is read`() {
    val note = entry("n1", "Plan.md")
    put(note, "original")
    File(folder(), sha("original".toByteArray())).writeText("tampered")
    assertEquals("INTEGRITY", code { read(note) })
  }

  @Test fun `revoking an attachment keeps the note text and removes a file entry`() {
    val note = entry("n1", "Plan.md")
    val bytes = "picture".toByteArray()
    val image = asset("a.png", bytes, blob = "shared")
    put(note, "text", assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
    put(entry("f1", "a.png", kind = "file"), null, assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
    call("revokeAsset") { put("blob", "shared") }
    val items = JSONArray(call("items"))
    assertEquals(1, items.length())
    assertTrue(items.getJSONObject(0).getBoolean("partial"))
    assertEquals(4, items.getJSONObject(0).getLong("bytes"))
    assertEquals("text", read(note).getString("content"))
    assertFalse(File(folder(), image.getString("digest")).exists())
  }

  @Test fun `a partial refresh keeps old attachments private until they are checked`() {
    val note = entry("n1", "Plan.md")
    val bytes = "picture".toByteArray()
    val image = asset("a.png", bytes)
    put(note, "v1", assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
    put(note, "v2", partial = true, checking = true)
    assertEquals("v2", read(note).getString("content"))
    assertEquals(0, read(note).getJSONArray("assets").length())
    assertEquals("MISSING", code { call("open") { put("entry", note).put("path", "a.png") } })
    assertTrue(File(folder(), image.getString("digest")).exists())
    assertTrue(JSONArray(call("items")).getJSONObject(0).getBoolean("partial"))
    // The server did not answer about it, but the new text still shows it.
    put(note, "v2", partial = true, assets = JSONArray().put(JSONObject(image.toString()).put("pending", true)))
    assertEquals(1, read(note).getJSONArray("assets").length())
    put(note, "v3", partial = true, checking = true)
    put(note, "v3", partial = true)
    assertEquals(0, read(note).getJSONArray("assets").length())
    assertFalse(File(folder(), image.getString("digest")).exists())
  }

  @Test fun `dashboard approvals belong to a known vault and can be revoked`() {
    val approval = JSONObject().put("id", "plan").put("path", "Plan.html").put("digest", "d")
    assertEquals("MISSING", code { call("approveDashboard") { put("approval", approval) } })
    call("remember") { put("name", "Work") }
    call("approveDashboard") { put("approval", approval) }
    assertEquals("Plan.html", JSONArray(call("dashboards")).getJSONObject(0).getString("path"))
    assertEquals("d", JSONObject(call("dashboardApproval") { put("dashboard", "plan") }).getString("digest"))
    assertEquals("null", call("dashboardApproval", vault = "home") { put("dashboard", "plan") })
    assertEquals("null", call("dashboardApproval", account = "ben") { put("dashboard", "plan") })
    call("revokeDashboard") { put("dashboard", "plan") }
    assertEquals("null", call("dashboardApproval") { put("dashboard", "plan") })
    call("approveDashboard") { put("approval", approval) }
    call("clearVault")
    assertEquals("null", call("dashboardApproval") { put("dashboard", "plan") })
  }

  @Test fun `removed and replaced content is deleted from disk`() {
    val note = entry("n1", "Plan.md")
    put(note, "first")
    put(note, "second")
    assertFalse(File(folder(), sha("first".toByteArray())).exists())
    call("remove") { put("entry", note) }
    assertFalse(File(folder(), sha("second".toByteArray())).exists())
    assertEquals("MISSING", code { read(note) })
  }

  @Test fun `the cache keeps saved notes and drops the oldest cached ones`() {
    put(entry("keep", "Keep.md"), "saved")
    for (i in 1..1002) put(entry("c$i", "C$i.md"), "", pinned = false, checkedAt = i.toLong())
    val index = JSONObject(File(folder(), "index").readText()).getJSONObject("work").getJSONObject("items")
    assertEquals(1001, index.length())
    assertTrue(index.has("note:keep"))
    assertFalse(index.has("note:c1"))
    assertFalse(index.has("note:c2"))
    assertTrue(index.has("note:c3"))
    call("unpin") { put("entry", entry("keep", "Keep.md")) }
    assertEquals("MISSING", code { read(entry("keep", "Keep.md")) })
  }

  @Test fun `an unknown command and an oversized note are refused`() {
    assertEquals("STORAGE", code { call("drop") })
    assertEquals("LIMIT", code { put(entry("big", "Big.md"), "x".repeat(10485761)) })
  }

  @Test fun `a copy stays readable when the list of copies cannot be replaced`() {
    val note = entry("n1", "Plan.md")
    put(note, "old")
    val index = File(folder(), "index")
    val kept = index.readBytes()
    // A folder that is not empty cannot be replaced by a file.
    index.delete()
    File(index, "block").mkdirs()
    val error = runCatching { OfflineFiles(context, folder()).replace(index) { it.write(1) } }.exceptionOrNull()
    assertTrue(error is java.io.IOException)
    assertFalse(File(folder(), "index.new").exists())
    index.deleteRecursively()
    index.writeBytes(kept)
    // The new list cannot be written, because a folder has its name.
    File(folder(), "index.new/block").mkdirs()
    assertTrue(runCatching { put(note, "new") }.isFailure)
    assertEquals("old", read(note).getString("content"))
    File(folder(), "index.new").deleteRecursively()
    put(note, "new")
    assertEquals("new", read(note).getString("content"))
  }

  @Test fun `a list of copies that cannot be read is no empty list`() {
    val note = entry("n1", "Plan.md")
    put(note, "kept")
    val index = File(folder(), "index")
    index.setReadable(false)
    assertTrue(runCatching { call("items") }.isFailure)
    assertTrue(runCatching { call("remember") { put("name", "Work") } }.isFailure)
    index.setReadable(true)
    assertEquals("kept", read(note).getString("content"))
  }

  @Test fun `what a full disk kept out of the list is written inside a file of a fixed size`() {
    assertEquals("", OfflineOwed.read(context))
    put(entry("n1", "Plan.md"), "text")
    val file = File(context.noBackupFilesDir, "notes/owed")
    for (text in listOf("first", "x".repeat(OfflineOwed.SIZE), "é", "")) {
      OfflineOwed.write(context, text)
      assertEquals(text, OfflineOwed.read(context))
      assertEquals(OfflineOwed.SIZE.toLong(), file.length())
    }
    assertEquals("LIMIT", code { OfflineOwed.write(context, "x".repeat(OfflineOwed.SIZE + 1)) })
    call("clearAccount")
    assertTrue(file.exists())
    // Without a place for it, no copy is saved.
    file.delete()
    File(file, "block").mkdirs()
    assertTrue(runCatching { put(entry("n2", "Next.md"), "text") }.isFailure)
    assertEquals(0, JSONArray(call("items")).length())
    call("remember") { put("name", "Work") }
  }

  @Test fun `a full disk is told apart from other failures`() {
    val system = android.system.ErrnoException("write", android.system.OsConstants.ENOSPC)
    for (error in listOf(java.io.IOException("write failed", system), java.io.IOException("No space left on device"),
      java.nio.file.FileSystemException("index.new", "index", "No space left on device"),
      java.io.IOException("Failed to create new file", java.io.FileNotFoundException("open failed: ENOSPC (No space left on device)")))) {
      assertEquals("FULL", code { storing { throw error } })
    }
    assertEquals("LIMIT", code { storing { failure("LIMIT") } })
    val other = java.io.IOException("Connection reset")
    assertEquals(other, runCatching { storing { throw other } }.exceptionOrNull())
    assertEquals("kept", storing { "kept" })
  }
}
