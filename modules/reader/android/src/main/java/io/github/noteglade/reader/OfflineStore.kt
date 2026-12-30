package io.github.noteglade.reader

import android.content.Context
import java.io.File
import java.text.Normalizer
import org.json.JSONArray
import org.json.JSONObject

internal fun JSONObject.objects() = keys().asSequence().toList().map { getJSONObject(it) }
internal fun JSONArray.rows() = (0 until length()).map { getJSONObject(it) }
private fun JSONObject.entry() = getJSONObject("entry")
private fun JSONObject.assets() = getJSONArray("assets").rows()
internal fun JSONObject.key() = getString("kind") + ":" + getString("id")
private fun JSONObject.visible() = !optBoolean("pending") && optBoolean("pinned")
private fun pending(item: JSONObject) {
  item.put("pending", true)
  item.assets().forEach { it.put("pending", true) }
}
// Only a list that is not there is an empty one. After any other failure, the next write would delete every copy.
private fun stored(manifest: File) = try { JSONObject(String(java.nio.file.Files.readAllBytes(manifest.toPath()))) }
  catch (_: java.nio.file.NoSuchFileException) { JSONObject() }
private val refusals = setOf("pendingAccount", "pending", "clearVault", "revokeAsset")
private val removals = setOf("remove", "unpin", "clearVault", "revokeAsset")
private fun fold(value: String) = Normalizer.normalize(
  Normalizer.normalize(value, Normalizer.Form.NFC).lowercase(), Normalizer.Form.NFC)

// A single atomic manifest per account makes account-wide permission changes
// indivisible. Bodies and attachments are immutable, private content-addressed files.
internal object OfflineStore {
  @Synchronized fun run(context: Context, input: String): String {
    val c = JSONObject(input)
    val op = c.getString("op")
    val account = JSONArray().put(c.getString("base")).put(c.getString("account"))
    val dir = File(context.noBackupFilesDir, "notes/" + sha(account.toString().toByteArray()))
    if (op == "clearAccount") {
      if (dir.exists() && !dir.deleteRecursively()) failure("STORAGE")
      return "null"
    }
    // What the server refused is not known any more, so every copy of every account waits for it.
    if (op == "pendingAll") {
      val notes = File(context.noBackupFilesDir, "notes")
      // A folder that cannot be listed is not an empty one.
      val folders = notes.listFiles { it: File -> it.isDirectory } ?: if (notes.exists()) failure("STORAGE") else emptyArray()
      for (folder in folders) {
        val list = File(folder, "index")
        // Nothing can be read through a damaged list either.
        val all = try { stored(list) } catch (_: org.json.JSONException) { continue }
        if (all.length() == 0) continue
        all.objects().forEach { v -> v.getJSONObject("items").objects().forEach(::pending) }
        OfflineFiles(context, folder).replace(list) { it.write(all.toString().toByteArray()) }
      }
      return "null"
    }
    // Without space for the folder there is nothing to read, and a write says so.
    val made = runCatching { java.nio.file.Files.createDirectories(dir.toPath()) }
    val files = OfflineFiles(context, dir)
    val manifest = File(dir, "index")
    // Deletes the files that no copy names.
    fun sweep(named: JSONObject) {
      val live = mutableSetOf<String>()
      for (v in named.objects()) for (item in v.getJSONObject("items").objects()) {
        live.add(item.getString("body"))
        live.add(item.optString("search"))
        item.assets().forEach { live.add(it.getString("digest")) }
      }
      dir.listFiles()?.filter { it.name.length == 64 && it.name !in live }?.forEach(MediaFiles::drop)
    }
    val vaults = try { stored(manifest) } catch (error: org.json.JSONException) {
      // Nothing can be read through a damaged list, so what the server refuses is hidden already.
      if (op in refusals) return "null"
      // Signing out asks for the names first, and then deletes the list.
      if (op == "vaultIds") return "[]"
      throw error
    }
    val id = c.optString("vault")
    val vault = vaults.optJSONObject(id) ?: JSONObject().put("id", id).put("name", id)
      .put("items", JSONObject()).put("approvals", JSONObject())
    val items = vault.getJSONObject("items")
    val approvals = vault.getJSONObject("approvals")
    val entry = c.optJSONObject("entry")
    val key = entry?.key().orEmpty()
    val previous = items.optJSONObject(key)
    val room = OfflineRoom.file(dir).length()
    // Version 0.0.1 also kept files that cannot be shown.
    fun damaged(asset: JSONObject, kind: String): Boolean {
      val file = files.blob(asset.getString("digest"))
      return kind != "asset" && file.exists() && !opens(file, kind)
    }
    try {
      if (op == "remember" || op == "put") made.getOrThrow()
      // Without a place for what the server refuses later, no copy is saved. The name comes first at every check of a vault.
      if (op == "put") OfflineOwed.prepare(context)
      if (op == "remember") runCatching { OfflineOwed.prepare(context) }
      when (op) {
        "vaultIds" -> return JSONArray(vaults.keys().asSequence().toList()).toString()
        "vaults" -> return JSONArray(vaults.objects().filter { v -> v.getJSONObject("items").objects().any { it.visible() } }
          .map { JSONObject().put("id", it.getString("id")).put("name", it.getString("name")) }).toString()
        "remember" -> vaults.put(id, vault.put("name", c.getString("name")))
        "clearVault" -> vaults.remove(id)
        "pendingAccount" -> vaults.objects().forEach { v -> v.getJSONObject("items").objects().forEach(::pending) }
        "pending" -> if (!c.has("ids")) items.objects().forEach(::pending) else {
          val kind = c.getString("kind")
          val ids = c.getJSONArray("ids").let { list -> (0 until list.length()).mapTo(mutableSetOf()) { list.getString(it) } }
          ids.forEach { items.optJSONObject("$kind:$it")?.let(::pending) }
          // A note that shows one of these files keeps a version of it too.
          if (kind == "file") for (item in items.objects()) {
            val shown = item.assets().filter { it.optString("file") in ids }
            shown.forEach { it.put("pending", true) }
            if (shown.isNotEmpty()) item.put("partial", true)
          }
        }
        "items" -> return JSONArray(items.objects().filter { it.optBoolean("pinned") }.sortedByDescending { it.getLong("checkedAt") }).toString()
        "dashboards" -> return JSONArray(approvals.objects().map { JSONObject().put("id", it.getString("id")).put("path", it.getString("path")) }).toString()
        "dashboardApproval" -> return approvals.optJSONObject(c.getString("dashboard"))?.toString() ?: "null"
        "approveDashboard" -> {
          if (!vaults.has(id)) failure("MISSING")
          val approval = c.getJSONObject("approval")
          approvals.put(approval.getString("id"), approval)
        }
        "revokeDashboard" -> approvals.remove(c.getString("dashboard"))
        "remove" -> items.remove(key)
        "unpin" -> previous?.let {
          it.put("pinned",false)
          it.remove("search")
          if (it.getLong("bytes") > CACHE_BYTES) items.remove(key)
        }
        "revokeAsset" -> {
          for (item in items.objects()) {
            val keep = item.assets().filter { it.getString("blob") != c.getString("blob") }
            if (keep.size == item.assets().size) continue
            if (item.entry().getString("kind") == "file") items.remove(item.entry().key())
            else item.put("partial", true).put("assets", JSONArray(keep))
              .put("bytes", item.getLong("bodySize") + keep.distinctBy { it.getString("blob") }.sumOf { it.getLong("size") })
          }
        }
        "hasAsset", "openVerified" -> {
          val found = items.objects().asSequence().flatMap { it.assets().asSequence() }.firstOrNull {
            it.getString("blob") == c.getString("blob") && it.getString("digest") == c.getString("digest") &&
              (!c.has("path") || it.getString("path") == c.getString("path")) &&
              (!c.has("kind") || it.getString("kind") == c.getString("kind") ||
                (c.getString("kind") == "asset" && it.getString("kind") == "image" && it.getLong("size") <= 8388608))
          }
          if (op == "hasAsset") return (found != null && files.blob(found.getString("digest")).exists()).toString()
          if (found == null) failure("MISSING")
          // The download that follows says that the file cannot be shown.
          if (damaged(found, c.getString("kind"))) failure("MISSING")
          return JSONObject.quote(files.export(found))
        }
        "read", "open" -> {
          val item = previous?.takeIf { it.visible() && it.entry().getString("path") == entry?.getString("path") } ?: failure("MISSING")
          if (op == "read") return JSONObject().put("content", files.body(item)).put("path", item.entry().getString("path"))
            .put("checkedAt", item.getLong("checkedAt"))
            // The app reads these together with the text, because a newer copy can follow.
            .put("assets", JSONArray(item.assets().filter { !it.optBoolean("old") })).putOpt("wiki", item.entry().opt("wiki")).toString()
          val asset = item.assets().firstOrNull { !it.optBoolean("pending") && it.getString("path") == c.getString("path") }
            ?: failure("MISSING")
          if (damaged(asset, asset.getString("kind"))) failure("MISSING")
          return JSONObject().put("handle", files.export(asset)).put("blob", asset.getString("blob"))
            .put("digest", asset.getString("digest")).putOpt("file", asset.opt("file")).toString()
        }
        "search" -> {
          val input = c.getJSONArray("words")
          val words = (0 until minOf(32, input.length())).map { fold(input.getString(it)) }.filter { it.isNotEmpty() }
          if (words.isEmpty()) return "[]"
          val result = JSONArray()
          for (item in items.objects().filter { it.visible() }.sortedByDescending { it.getLong("checkedAt") }) {
            val e = item.entry()
            val path = e.getString("path")
            val suffix = path.substringAfterLast('.', "").lowercase()
            val file = e.getString("kind") == "file"
            val html = !file && suffix in listOf("html", "htm")
            val type = when {
              file -> if (suffix == "pdf") "PDF" else "Image"
              html -> "HTML"
              else -> "Note"
            }
            val content = when {
              file -> ""
              html -> if (item.has("search")) files.blob(item.getString("search")).readText() else ""
              else -> files.body(item)
            }
            val title = if (e.isNull("title")) e.getString("name") else e.getString("title")
            val text = fold(listOf(title, path, type, content).joinToString("\n"))
            if (words.all { word ->
                val searchable = if (word == "md") text.replace(".md\n", "\n") else text
                searchable.contains(word)
              }) result.put(e)
          }
          return result.toString()
        }
        "put" -> {
          val pinned = c.getBoolean("pinned")
          val kept = previous?.optBoolean("pinned") == true
          if (!pinned && kept) return "null"
          val e = c.entry()
          // Without its file such a copy only says that it lacks it. One that is gone by now does not come back.
          if (e.getString("kind") == "file" && c.assets().isEmpty() && !kept) return "null"
          if (e.getString("kind") == "note") e.put("longNoteAssets", true)
          val bytes = (if (c.isNull("content")) "" else c.getString("content")).toByteArray()
          if (bytes.size > 10485760) failure("LIMIT")
          // A partial refresh publishes the text before the attachment checks
          // finish. Preserve old links privately, without granting offline access.
          // They are marked as old, because they do not belong to the new text.
          val old = previous?.assets().orEmpty().associateBy { it.getString("path") }
          val assets = c.assets().mapNotNull { asset ->
            if (asset.has("handle")) asset
            else {
              if (!asset.optBoolean("pending")) failure("MISSING")
              old[asset.getString("path")]?.takeIf { it.getString("blob") == asset.getString("blob") }
                ?.put("pending", true)?.apply { remove("old") }
            }
          }.toMutableList()
          if (c.optBoolean("checking")) {
            val paths = assets.mapTo(mutableSetOf()) { it.getString("path") }
            for ((path, asset) in old) if (path !in paths) assets.add(asset.put("pending", true).put("old", true))
          }
          val size = bytes.size + assets.distinctBy { it.getString("blob") }.sumOf { it.getLong("size") }
          if (!pinned && size > CACHE_BYTES) return "null"
          for (asset in assets) {
            val hash = asset.getString("digest")
            val handle = asset.remove("handle") as? String
            if (handle != null) files.store(hash) { MediaFiles.file(context, handle).copyTo(it, overwrite = true) }
            if (files.blob(hash).length() != asset.getLong("size")) failure("INTEGRITY")
          }
          val hash = sha(bytes)
          files.store(hash) { it.writeBytes(bytes) }
          val item = JSONObject().put("entry", e).put("body", hash).put("bodySize", bytes.size).put("bytes", size)
            .put("checkedAt", c.getLong("checkedAt")).put("pinned", pinned).put("pending", false)
            .put("partial", c.getBoolean("partial") || assets.any { it.optBoolean("pending") }).put("assets", JSONArray(assets))
          if (!c.isNull("htmlText")) {
            val text = c.getString("htmlText").toByteArray()
            val index = sha(text)
            files.store(index) { it.writeBytes(text) }
            item.put("search", index)
          }
          items.put(key, item)
          vaults.put(id, vault)
        }
        else -> failure("STORAGE")
      }
      if (op == "put" || op == "unpin") pruneCache(vaults)
      val list = vaults.toString().toByteArray()
      // Without space for its removal, no copy is saved either.
      if (op == "put") OfflineRoom.prepare(dir, list.size.toLong())
      if (op == "remember") runCatching { OfflineRoom.prepare(dir, list.size.toLong()) }
      val write = { files.replace(manifest) { it.write(list) } }
      if (op in removals) OfflineRoom.using(dir, write) else write()
    } catch (error: Exception) {
      // A write that fails leaves every copy as it was. What it stored before belongs to none of them.
      if (op == "put") {
        runCatching { sweep(stored(manifest)) }
        runCatching { OfflineRoom.shrink(dir, room) }
      }
      throw error
    }
    sweep(vaults)
    if (op in removals) runCatching { OfflineRoom.prepare(dir, manifest.length()) }
    return "null"
  }
}
