import Foundation

extension OfflineLibrary {
  func assetCommand(_ command: LibraryCommand, scope: Int) throws -> String {
    switch command.op {
    case "hasAsset":
      guard let blob = command.blob, let digest = command.digest else { throw OfflineFailure.storage }
      var args: [Any] = [scope, blob, digest]
      var sql = "SELECT 1 FROM assets WHERE scope=? AND blob=? AND digest=?"
      if let path = command.path {
        sql += " AND EXISTS(SELECT 1 FROM links WHERE scope=? AND blob=? AND path=?)"
        args += [scope, blob, path]
      }
      return try encodeJSON(db.integer(sql, args) == 1)
    case "openVerified":
      // The caller just re-authorized this exact asset with the server. This may reuse
      // pending bytes but never unblocks any saved parent or its other links.
      guard let blob = command.blob, let digest = command.digest, let path = command.path,
            let kind = command.kind, let asset = try db.rows("""
        SELECT a.rowid,a.digest,a.size FROM assets a JOIN links l ON a.scope=l.scope AND a.blob=l.blob
        WHERE a.scope=? AND a.blob=? AND a.digest=? AND l.path=?
          AND (a.kind=? OR (?='asset' AND a.kind='image' AND a.size<=8388608)) LIMIT 1
        """, [scope, blob, digest, path, kind, kind], result: { ($0.number(0), $0.text(1), $0.number(2)) }).first
      else { throw OfflineFailure.missing }
      try db.execute("""
        UPDATE items SET lastUse=? WHERE scope=? AND EXISTS
          (SELECT 1 FROM links l WHERE l.scope=items.scope AND l.kind=items.kind AND l.item=items.item
            AND l.blob=? AND l.path=?)
        """, [now, scope, blob, path])
      return try encodeJSON(export(asset))
    default: throw OfflineFailure.storage
    }
  }
}
