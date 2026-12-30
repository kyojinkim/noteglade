import Foundation

// Writing saved items and the automatic cache. Callers hold the transaction.
extension OfflineLibrary {
  func put(_ command: LibraryCommand, _ scope: Int, _ entry: StoredEntry) throws {
    let key: [Any] = [scope, entry.kind, entry.id]
    let assets = command.assets ?? []
    let pinned = command.pinned == true
    let partial = command.partial == true
    let file = entry.kind == "file"
    guard let checkedAt = command.checkedAt, checkedAt > 0, file == (command.content == nil),
          !file || (assets.count == 1 && assets.first?.path == entry.path),
          Set(assets.map(\.path)).count == assets.count else { throw OfflineFailure.storage }
    if !pinned, try db.integer("SELECT pinned FROM items WHERE scope=? AND kind=? AND item=?", key) == 1 {
      return
    }
    let body = command.content ?? ""
    guard body.utf8.count <= 10 * 1024 * 1024 else { throw OfflineFailure.limit }
    // An ordinary read uses its temporary handle directly. Skip the SQLite
    // copy altogether when this item could never fit, even in an empty cache.
    if !pinned {
      guard body.utf8.count <= cacheLimit else { return }
      var remaining = cacheLimit - body.utf8.count
      var counted = Set<String>()
      for asset in assets where counted.insert(asset.blob).inserted {
        guard asset.size > 0 else { throw OfflineFailure.limit }
        guard asset.size <= remaining else { return }
        remaining -= asset.size
      }
    }
    let suffix = (entry.path as NSString).pathExtension.lowercased()
    let html = ["htm", "html"].contains(suffix)
    let type = file ? (suffix == "pdf" ? "PDF" : "Image") : (html ? "HTML" : "Note")
    let search = pinned ? foldedText([entry.title ?? entry.name, entry.path, type,
                                  html ? command.htmlText ?? "" : body].joined(separator: "\n")) : ""
    // Old pinned notes may have skipped attachments above the former token limit.
    var stored = entry
    stored.longNoteAssets = pinned && !file ? true : nil
    let args: [Any] = [entry.path, try encodeJSON(stored), command.content as Any? ?? NSNull(), body.utf8.count,
                        search, checkedAt, now, pinned ? 1 : 0, partial ? 1 : 0]
    try db.execute("""
      INSERT INTO items(scope,kind,item,path,entry,body,bodySize,searchable,checkedAt,lastUse,pinned,partial,pending)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0)
      ON CONFLICT(scope,kind,item) DO UPDATE SET path=excluded.path,entry=excluded.entry,body=excluded.body,
        bodySize=excluded.bodySize,searchable=excluded.searchable,checkedAt=excluded.checkedAt,
        lastUse=excluded.lastUse,pinned=excluded.pinned,partial=excluded.partial,pending=0
      """, key + args)

    // Old references remain hidden while the attachments of the new text are checked. Each
    // parent must be approved independently even if another saved note has the same blob.
    // They keep pending=2, because they do not belong to the text that is stored now.
    try db.execute("UPDATE links SET pending=2 WHERE scope=? AND kind=? AND item=?", key)
    for asset in assets {
      // A failed check can report the old digest after another item already replaced
      // that shared blob. Keep only the existing, hidden reference in that case.
      if asset.pending == true, asset.handle == nil {
        try db.execute("""
          UPDATE links SET pending=1 WHERE scope=? AND kind=? AND item=? AND path=? AND blob=?
          """, key + [asset.path, asset.blob])
        continue
      }
      try adopt(asset, scope)
      try db.execute("""
        INSERT INTO links(scope,kind,item,path,blob,pending,file) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(scope,kind,item,path) DO UPDATE SET blob=excluded.blob,pending=excluded.pending,file=excluded.file
        """, key + [asset.path, asset.blob, asset.pending == true ? 1 : 0, asset.file as Any? ?? NSNull()])
    }
    if command.checking != true { try db.execute("DELETE FROM links WHERE scope=? AND kind=? AND item=? AND pending=2", key) }
    try pruneCache()
  }

  private func adopt(_ asset: StoredAsset, _ scope: Int) throws {
    guard ["image", "pdf", "asset"].contains(asset.kind), asset.size > 0,
          asset.size <= (asset.kind == "asset" ? 8 : 128) * 1024 * 1024 else { throw OfflineFailure.limit }
    let key: [Any] = [scope, asset.blob]
    let sameBytes = try db.rows("""
      SELECT kind FROM assets WHERE scope=? AND blob=? AND digest=? AND size=?
      """, key + [asset.digest, asset.size]) { $0.text(0) }.first
    // A validated image is also suitable for a page. In the other direction we
    // require a fresh image-validated handle before sharing the same bytes.
    if sameBytes == asset.kind || (sameBytes == "image" && asset.kind == "asset") {
      if asset.handle == nil, try db.integer("SELECT 1 FROM links WHERE scope=? AND blob=? AND path=? LIMIT 1",
                                            key + [asset.path]) == 0 { throw OfflineFailure.missing }
      return
    }
    guard let handle = asset.handle, UUID(uuidString: handle) != nil else { throw OfflineFailure.missing }
    if sameBytes == nil {
      try db.execute("UPDATE links SET pending=1 WHERE scope=? AND blob=? AND pending=0", key)
    }
    try db.execute("""
      INSERT INTO assets(scope,blob,digest,size,kind,data) VALUES(?,?,?,?,?,zeroblob(?))
      ON CONFLICT(scope,blob) DO UPDATE SET digest=excluded.digest,size=excluded.size,
        kind=excluded.kind,data=excluded.data
      """, key + [asset.digest, asset.size, asset.kind, asset.size])
    let rowID = try db.integer("SELECT rowid FROM assets WHERE scope=? AND blob=?", key)
    if var copy = OfflineMemory.data(handle) {
      try db.transfer(rowID: rowID, digest: asset.digest, size: asset.size, next: { count in
        defer { copy = copy.dropFirst(count) }
        return Data(copy.prefix(count))
      })
      return
    }
    let file = try FileHandle(forReadingFrom: media.appendingPathComponent(handle))
    defer { try? file.close() }
    try db.transfer(rowID: rowID, digest: asset.digest, size: asset.size, next: { try file.read(upToCount: $0) })
  }

  // The files that no copy keeps.
  static let loose = "NOT EXISTS (SELECT 1 FROM links l WHERE l.scope=assets.scope AND l.blob=assets.blob)"

  // Only records what has to go. It is deleted after the commit, in steps that need little space.
  func pruneCache() throws {
    // Charge each blob to its most recently used owner, with any pinned owner taking precedence.
    let order = try db.rows("""
      WITH owners AS (
        SELECT a.rowid AS assetID, a.size AS bytes, i.rowid AS owner,
          row_number() OVER (PARTITION BY a.rowid ORDER BY i.pinned DESC,i.lastUse DESC,i.rowid DESC) AS n
        FROM assets a JOIN links l ON a.scope=l.scope AND a.blob=l.blob
          JOIN items i ON i.scope=l.scope AND i.kind=l.kind AND i.item=l.item
      )
      SELECT i.rowid, i.bodySize + coalesce(sum(o.bytes),0) FROM items i
      LEFT JOIN owners o ON i.rowid=o.owner AND o.n=1 WHERE i.pinned=0
      GROUP BY i.rowid ORDER BY i.lastUse DESC,i.rowid DESC
      """) { ($0.number(0), $0.number(1)) }
    var bytes = 0
    for (offset, item) in order.enumerated() {
      bytes += item.1
      if bytes > cacheLimit || offset >= 1000 {
        try db.execute("INSERT INTO cleanup SELECT scope,'remove',kind,item FROM items WHERE rowid=? AND pinned=0", [item.0])
      }
    }
    try db.execute("INSERT INTO cleanup SELECT scope,'revokeAsset','',blob FROM assets WHERE \(Self.loose) AND NOT EXISTS (SELECT 1 FROM cleanup c WHERE c.scope=assets.scope AND c.operation='revokeAsset' AND c.subject=assets.blob)")
  }
}
