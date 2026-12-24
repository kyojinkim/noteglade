import Foundation

extension OfflineLibrary {
  func processCleanup(_ command: LibraryCommand, account: [String], removal: Bool) throws {
    if removal {
      try db.transaction {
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
    }
    if try db.integer("SELECT 1 FROM cleanup LIMIT 1") == 1 {
      do {
        try db.transaction { try finishCleanup() }
        db.releaseSpace()
      } catch {
        // What is left to delete is hidden, so the other copies stay readable.
        if !Self.reads.contains(command.op) { throw error }
      }
    }
  }

  private func finishCleanup() throws {
    let queued = try db.rows("SELECT scope,operation,kind,subject FROM cleanup") {
      ($0.number(0), $0.text(1), $0.text(2), $0.text(3))
    }
    for (scope, operation, kind, subject) in queued {
      switch operation {
      case "clearAccount", "clearVault":
        try db.execute("DELETE FROM vaults WHERE scope=?", [scope])
      case "remove":
        try db.execute("DELETE FROM items WHERE scope=? AND kind=? AND item=?", [scope, kind, subject])
      case "revokeAsset":
        let linked = "scope=? AND item IN (SELECT item FROM links WHERE scope=? AND kind=items.kind AND blob=?)"
        let args: [Any] = [scope, scope, subject]
        try db.execute("DELETE FROM items WHERE kind='file' AND " + linked, args)
        try db.execute("UPDATE items SET partial=1 WHERE kind='note' AND " + linked, args)
        try db.execute("DELETE FROM assets WHERE scope=? AND blob=?", [scope, subject])
      default: throw OfflineFailure.storage
      }
    }
    try db.execute("DELETE FROM cleanup")
    try pruneCache()
  }
}
