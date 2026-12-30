import Foundation

extension OfflineLibrary {
  func processCleanup(_ command: LibraryCommand, account: [String], removal: Bool) throws {
    if removal {
      try carryOut { try record(command, account: account) }
      return
    }
    do { try finishCleanup() } catch {
      // The other copies stay readable. A new copy could be one that waits to be deleted, so it has to wait too.
      if Self.additions.contains(command.op) || !Self.reads.contains(command.op) && !outOfSpace(error) { throw error }
    }
  }

  private func record(_ command: LibraryCommand, account: [String]) throws {
    guard command.op == "clearAccount" || command.vault != nil,
          command.op != "remove" || command.entry != nil,
          command.op != "revokeAsset" || command.blob != nil else { throw OfflineFailure.storage }
    let all = command.op == "clearAccount"
    let target = command.op == "remove" ? command.entry?.id : command.blob
    let args = [command.op, command.entry?.kind ?? "", target ?? ""] + account
    try db.execute("""
      INSERT INTO cleanup(scope,operation,kind,subject)
      SELECT scope,?,?,? FROM vaults WHERE base=? AND account=?
      """ + (all ? "" : " AND vault=?"), args + (all ? [] : [command.vault ?? ""]))
  }

  // Deletes in small steps, because each one first writes down what it changes. The records go last, so a step that
  // fails leaves nothing readable, and the next command goes on from there.
  func finishCleanup() throws {
    guard try db.integer("SELECT 1 FROM cleanup LIMIT 1") == 1 else { return }
    try db.transaction {
      let revoked = try db.rows("SELECT scope,subject FROM cleanup WHERE operation='revokeAsset'") { [$0.number(0), $0.text(1)] as [Any] }
      for asset in revoked {
        let linked = "FROM items WHERE scope=? AND kind=? AND item IN (SELECT item FROM links WHERE scope=items.scope AND kind=items.kind AND blob=?)"
        try db.execute("INSERT INTO cleanup SELECT scope,'remove',kind,item " + linked, [asset[0], "file", asset[1]])
        try db.execute("UPDATE items SET partial=1 WHERE rowid IN (SELECT rowid \(linked))", [asset[0], "note", asset[1]])
        try db.execute("DELETE FROM main.links WHERE scope=? AND blob=?", asset)
      }
    }
    let cleared = "scope IN (SELECT scope FROM cleanup WHERE operation IN ('clearAccount','clearVault'))"
    // Twice, because a file can have counted for the copy that is gone. Now it can be too much for the cache.
    for last in [false, true] {
      try db.erase("items", ["entry", "path", "body", "searchable"], where: """
        \(cleared) OR EXISTS (SELECT 1 FROM cleanup c WHERE c.operation='remove' AND c.scope=items.scope AND c.kind=items.kind AND c.subject=items.item)
        """)
      if !last { try db.transaction(pruneCache) }
    }
    try db.erase("assets", ["digest", "data"], where: Self.loose)
    try db.transaction {
      try db.execute("DELETE FROM vaults WHERE " + cleared)
      try db.execute("DELETE FROM cleanup")
    }
    db.releaseSpace()
  }

  // Commits what the reader or the server wants to be gone, and deletes it.
  func carryOut<T>(_ work: () throws -> T) throws -> T {
    var result: T?
    do {
      try makingRoom {
        if result == nil { result = try db.transaction(work) }
        try finishCleanup()
      }
    } catch {
      // It counts from the commit on. What is left to delete is hidden, and every later command tries again.
      guard result != nil, outOfSpace(error) else { throw error }
    }
    return result!
  }

  // On a full disk, even a deletion needs some space for as long as it runs.
  private func makingRoom<T>(_ work: () throws -> T) throws -> T {
    do { return try work() } catch where outOfSpace(error) {
      guard room.release() else { throw error }
      defer { try? waiting(5, room.prepare) }
      return try waiting(50, work)
    }
  }

  // The system can take a moment to give space back.
  private func waiting<T>(_ times: Int, _ work: () throws -> T) throws -> T {
    for _ in 0..<times {
      do { return try work() } catch where outOfSpace(error) { usleep(20_000) }
    }
    return try work()
  }
}
