package io.github.noteglade.reader

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import expo.modules.kotlin.exception.CodedException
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
      assets: JSONArray = JSONArray(), account: String = "ana", vault: String = "work", html: String? = null) =
    call("put", account, vault) {
      put("entry", entry).put("content", content ?: JSONObject.NULL).put("pinned", pinned).put("checkedAt", checkedAt)
        .put("partial", partial).put("assets", assets).put("htmlText", html ?: JSONObject.NULL)
    }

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
    call("pendingNotes") { put("noteIds", JSONArray(listOf("a"))) }
    assertEquals("MISSING", code { read(a) })
    assertEquals(0, search("alpha").length())
    assertEquals("beta", read(b).getString("content"))
    put(a, "alpha")
    assertEquals("alpha", read(a).getString("content"))
    call("pendingAccount")
    assertEquals("MISSING", code { read(b) })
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

  @Test fun `an attachment is stored by digest and exported as a verified copy`() {
    val note = entry("n1", "Plan.md")
    val bytes = "picture".toByteArray()
    val image = asset("img/a.png", bytes)
    put(note, "text", assets = JSONArray().put(JSONObject(image.toString()).put("handle", handle(bytes))))
    val same: JSONObject.() -> Unit = { put("blob", image.getString("blob")).put("digest", image.getString("digest")) }
    assertEquals("true", call("hasAsset", more = same))
    assertEquals("false", call("hasAsset") { same(); put("digest", sha(byteArrayOf(9))) })
    assertEquals("true", call("hasAsset") { same(); put("kind", "asset") })
    assertEquals("false", call("hasAsset") { same(); put("kind", "pdf") })
    val copy = JSONArray("[" + call("openVerified", more = same) + "]").getString(0)
    assertTrue(MediaFiles.file(context, copy).readBytes().contentEquals(bytes))
    val opened = JSONArray("[" + call("open") { put("entry", note).put("path", "img/a.png") } + "]").getString(0)
    assertTrue(MediaFiles.file(context, opened).readBytes().contentEquals(bytes))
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
    put(note, "v2", partial = true)
    assertEquals("v2", read(note).getString("content"))
    assertEquals("MISSING", code { call("open") { put("entry", note).put("path", "a.png") } })
    assertTrue(File(folder(), image.getString("digest")).exists())
    assertTrue(JSONArray(call("items")).getJSONObject(0).getBoolean("partial"))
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
}
