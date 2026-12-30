import Foundation

extension OfflineLibrary {
  func itemCommand(_ command: LibraryCommand, scope: Int) throws -> String {
    guard let entry = command.entry, entry.kind == "note" || entry.kind == "file" else {
      throw OfflineFailure.storage
    }
    let key: [Any] = [scope, entry.kind, entry.id]
    switch command.op {
    case "auditRead", "auditResult":
      // Only an unchanged legacy copy may be classified. Never revive a
      // pending record, replace a newer download or touch its last-use time.
      guard entry.kind == "note", let checkedAt = command.checkedAt else { throw OfflineFailure.storage }
      // A copy that waits to be deleted is not there any more.
      guard try db.integer("SELECT 1 FROM items i WHERE i.scope=? AND i.kind=? AND i.item=? AND NOT \(Self.deleted)", key) == 1
      else { throw OfflineFailure.missing }
      let match = """
        scope=? AND kind=? AND item=? AND path=? AND checkedAt=?
        AND pinned=1 AND pending=0 AND partial=0
        """
      let args = key + [entry.path, checkedAt]
      guard var stored = try db.rows("SELECT entry FROM items WHERE " + match, args, result: {
        try decodeJSON(StoredEntry.self, $0.text(0))
      }).first, stored.longNoteAssets == nil else { throw OfflineFailure.missing }
      if command.op == "auditRead" {
        guard let body = try db.rows("SELECT body FROM items WHERE " + match, args, result: {
          StoredNote(content: $0.text(0), checkedAt: checkedAt, path: entry.path)
        }).first else { throw OfflineFailure.missing }
        return try encodeJSON(body)
      }
      guard let partial = command.partial else { throw OfflineFailure.storage }
      stored.longNoteAssets = !partial
      try db.execute("UPDATE items SET entry=?, partial=? WHERE " + match,
                     [try encodeJSON(stored), partial ? 1 : 0] + args)
    case "put":
      try put(command, scope, entry)
    case "unpin":
      // A formerly pinned document can exceed the entire automatic cache.
      // Drop just its ownership. Other references still protect shared bytes.
      let size = try db.integer("""
        SELECT i.bodySize + coalesce((SELECT sum(a.size) FROM assets a
          WHERE a.scope=i.scope AND a.blob IN (SELECT l.blob FROM links l
            WHERE l.scope=i.scope AND l.kind=i.kind AND l.item=i.item)), 0)
        FROM items i WHERE i.scope=? AND i.kind=? AND i.item=?
        """, key)
      // The search text stays, because only a copy that is kept is searched. Without it the whole row is written again.
      let action = size > cacheLimit ? "INSERT INTO cleanup SELECT scope,'remove',kind,item FROM items" : "UPDATE items SET pinned=0"
      try db.execute(action + " WHERE scope=? AND kind=? AND item=?", key)
      try pruneCache()
    case "read", "open":
      let identity = "i.scope=? AND i.kind=? AND i.item=? AND i.path=?"
      if command.op == "read" {
        guard entry.kind == "note", var note = try db.rows("""
          SELECT i.body,i.checkedAt,i.entry FROM items i WHERE \(identity) AND \(Self.visible)
          """, key + [entry.path], result: {
            StoredNote(content: $0.text(0), checkedAt: $0.number(1), path: entry.path,
              wiki: try decodeJSON(StoredEntry.self, $0.text(2)).wiki)
          }).first else { throw OfflineFailure.missing }
        // As in the list of copies: a file that waits to be deleted is not there to read.
        note.assets = try db.rows("""
          SELECT l.path,l.file,max(l.pending,\(Self.revoked)) FROM links l
          WHERE l.scope=? AND l.kind=? AND l.item=? AND l.pending<2 ORDER BY l.path
          """, key) {
          KeptAsset(path: $0.text(0), file: $0.text(1).isEmpty ? nil : $0.text(1), pending: $0.number(2) == 0 ? nil : true)
        }
        return try encodeJSON(note)
      }
      guard let path = command.path, let asset = try db.rows("""
        SELECT a.rowid,a.digest,a.size,a.blob,l.file FROM items i
        JOIN links l USING(scope,kind,item) JOIN assets a ON a.scope=l.scope AND a.blob=l.blob
        WHERE \(identity) AND \(Self.visible) AND l.path=? AND l.pending=0 AND NOT \(Self.revoked)
        """, key + [entry.path, path], result: { (($0.number(0), $0.text(1), $0.number(2)), $0.text(3), $0.text(4)) }).first
      else { throw OfflineFailure.missing }
      let (bytes, blob, file) = asset
      return try encodeJSON(["handle": export(bytes), "blob": blob, "digest": bytes.1].merging(file.isEmpty ? [:] : ["file": file]) { $1 })
    default: throw OfflineFailure.storage
    }
    return "null"
  }

  func export(_ asset: (Int, String, Int)) throws -> String {
    let handle = UUID().uuidString
    let file = media.appendingPathComponent(handle)
    do {
      try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true)
      #if os(iOS)
      try Data().write(to: file, options: [.withoutOverwriting, .completeFileProtection])
      #else
      try Data().write(to: file, options: .withoutOverwriting)
      #endif
      let copy = try FileHandle(forWritingTo: file)
      defer { try? copy.close() }
      try db.transfer(rowID: asset.0, digest: asset.1, size: asset.2, take: { try copy.write(contentsOf: $0) })
    } catch {
      try? FileManager.default.removeItem(at: file)
      guard outOfSpace(error) else { throw error }
      try OfflineMemory.check(asset.2)
      var copy = Data(capacity: asset.2)
      try db.transfer(rowID: asset.0, digest: asset.1, size: asset.2, take: { copy.append($0) })
      try OfflineMemory.keep(handle, copy)
    }
    return handle
  }
}
