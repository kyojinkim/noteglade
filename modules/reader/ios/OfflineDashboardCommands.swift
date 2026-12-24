import Foundation

extension OfflineLibrary {
  func dashboardCommand(_ command: LibraryCommand, scope: Int) throws -> String {
    // A vault that waits to be deleted gives no approval, as it gives no document.
    let kept = "NOT EXISTS (SELECT 1 FROM cleanup c WHERE c.scope=d.scope AND c.operation IN ('clearAccount','clearVault'))"
    switch command.op {
    case "dashboards":
      return try encodeJSON(db.rows("""
        SELECT item,path FROM dashboardApprovals d WHERE scope=? AND \(kept) ORDER BY path COLLATE NOCASE
        """, [scope]) { ["id": $0.text(0), "path": $0.text(1)] })
    case "dashboardApproval":
      guard let item = command.dashboard else { throw OfflineFailure.storage }
      let rows = try db.rows("""
        SELECT path,digest,scripts FROM dashboardApprovals d WHERE scope=? AND item=? AND \(kept)
        """, [scope, item]) { row in
        DashboardApproval(id: item, path: row.text(0), digest: row.text(1),
                          scripts: try decodeJSON([String].self, row.text(2)))
      }
      return try encodeJSON(rows.first)
    case "approveDashboard":
      // Only an existing vault can receive an approval. A late write after
      // membership loss or sign-out must never recreate a deleted vault.
      guard scope > 0, let approval = command.approval, !approval.id.isEmpty,
            approval.path.utf8.count <= 4096, approval.scripts.count <= 128,
            ([approval.digest] + approval.scripts).allSatisfy({ digest in
              digest.utf8.count == 64 && digest.allSatisfy { $0.isHexDigit }
            }) else { throw OfflineFailure.storage }
      try db.execute("""
        INSERT INTO dashboardApprovals(scope,item,path,digest,scripts) VALUES(?,?,?,?,?)
        ON CONFLICT(scope,item) DO UPDATE SET path=excluded.path,digest=excluded.digest,scripts=excluded.scripts
        """, [scope, approval.id, approval.path, approval.digest, try encodeJSON(approval.scripts)])
    case "revokeDashboard":
      guard let item = command.dashboard else { throw OfflineFailure.storage }
      try db.execute("DELETE FROM dashboardApprovals WHERE scope=? AND item=?", [scope, item])
    default: throw OfflineFailure.storage
    }
    return "null"
  }
}
