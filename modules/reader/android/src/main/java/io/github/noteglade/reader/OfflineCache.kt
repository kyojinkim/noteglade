package io.github.noteglade.reader

import org.json.JSONObject

internal const val CACHE_BYTES = 64L * 1024 * 1024
private const val CACHE_ENTRIES = 1000

// All vaults in one account share a manifest. Bound metadata even for empty notes.
internal fun pruneCache(vaults: JSONObject) {
  val cached = vaults.objects().flatMap { vault ->
    val items = vault.getJSONObject("items")
    items.objects().filterNot { it.optBoolean("pinned") }.map { items to it }
  }.sortedByDescending { (_, item) -> item.getLong("checkedAt") }

  var remaining = CACHE_BYTES
  cached.forEachIndexed { index, (items, item) ->
    remaining -= item.getLong("bytes")
    if (index >= CACHE_ENTRIES || remaining < 0) {
      val entry = item.getJSONObject("entry")
      items.remove(entry.key())
    }
  }
}
