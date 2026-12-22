import Foundation

// This service never accepts an absolute path. Only ReaderIO's short-lived UUID handles
// can cross between its protected transfer directory and this library.
struct OfflineLibrary {
  // Access is confirmed and the user asked to keep it.
  static let visible = """
    i.pinned=1 AND i.pending=0 AND (i.kind='note' OR EXISTS
      (SELECT 1 FROM links l WHERE l.scope=i.scope AND l.kind=i.kind AND l.item=i.item AND l.pending=0))
    """

  let db: OfflineDatabase
  let media: URL
  let cacheLimit: Int

  init(directory: URL, media: URL, cacheLimit: Int = 64 * 1024 * 1024) throws {
    db = try OfflineDatabase(directory: directory)
    self.media = media
    self.cacheLimit = cacheLimit
  }

  func run(_ json: String) throws -> String {
    let command = try decodeJSON(LibraryCommand.self, json)
    let account = [command.base, command.account]
    // Commit a small denial record before potentially expensive BLOB cleanup.
    // A crash here or during the deletion must not re-enable reads on restart.
    let removal = ["remove", "clearAccount", "clearVault", "revokeAsset"].contains(command.op)
    try processCleanup(command, account: account, removal: removal)
    if removal { return "null" }
    let result = try db.transaction { try execute(command, account: account) }
    if command.op == "put" || command.op == "unpin" {
      db.releaseSpace()
    }
    return result
  }

  var now: Int { Int(Date().timeIntervalSince1970 * 1000) }

  private func execute(_ command: LibraryCommand, account: [String]) throws -> String {
    let accountWhere = "scope IN (SELECT scope FROM vaults WHERE base=? AND account=?)"
    switch command.op {
    case "vaultIds":
      return try encodeJSON(db.rows("SELECT vault FROM vaults WHERE base=? AND account=?", account) { $0.text(0) })
    case "vaults":
      return try encodeJSON(db.rows("""
        SELECT vault,name FROM vaults v WHERE base=? AND account=?
           AND EXISTS (SELECT 1 FROM items i WHERE i.scope=v.scope AND \(Self.visible))
        ORDER BY name COLLATE NOCASE
        """, account) { ["id": $0.text(0), "name": $0.text(1)] })
    case "pendingAccount":
      try db.execute("UPDATE items SET pending=1 WHERE " + accountWhere, account)
      try db.execute("UPDATE links SET pending=1 WHERE " + accountWhere, account)
      return "null"
    default: break
    }

    guard let vault = command.vault else { throw OfflineFailure.storage }
    let scopeKeys = account + [vault]
    if command.op == "remember" || command.op == "put" {
      try db.execute("""
        INSERT INTO vaults(base,account,vault,name) VALUES(?,?,?,?)
        ON CONFLICT(base,account,vault) DO UPDATE SET name=excluded.name WHERE ?=1
        """, scopeKeys + [command.name ?? vault] + [command.name == nil ? 0 : 1] as [Any])
    }
    let scope = try db.integer("SELECT scope FROM vaults WHERE base=? AND account=? AND vault=?", scopeKeys)
    switch command.op {
    case "remember": break
    case "dashboards", "dashboardApproval", "approveDashboard", "revokeDashboard":
      return try dashboardCommand(command, scope: scope)
    case "items":
      return try encodeJSON(savedItems(scope))
    case "pendingNotes":
      guard let ids = command.noteIds else { throw OfflineFailure.storage }
      // A dashboard may have seen an entire graph. Bind one array so the
      // access change is atomic even for more IDs than SQLite's bind limit.
      let filter = " WHERE scope=? AND kind='note' AND item IN (SELECT value FROM json_each(?))"
      let args: [Any] = [scope, try encodeJSON(ids)]
      try db.execute("UPDATE items SET pending=1" + filter, args)
      try db.execute("UPDATE links SET pending=1" + filter, args)
    case "pending":
      if let entry = command.entry {
        let key: [Any] = [scope, entry.kind, entry.id]
        try db.execute("UPDATE items SET pending=1 WHERE scope=? AND kind=? AND item=?", key)
        try db.execute("UPDATE links SET pending=1 WHERE scope=? AND kind=? AND item=?", key)
      } else {
        try db.execute("UPDATE items SET pending=1 WHERE scope=?", [scope])
        try db.execute("UPDATE links SET pending=1 WHERE scope=?", [scope])
      }
    case "hasAsset", "openVerified":
      return try assetCommand(command, scope: scope)
    case "search":
      return try encodeJSON(search(command.words ?? [], scope))
    default:
      return try itemCommand(command, scope: scope)
    }
    return "null"
  }

  private func savedItems(_ scope: Int) throws -> [SavedItem] {
    var links = [Int: [StoredAsset]]()
    _ = try db.rows("""
      SELECT i.rowid,l.path,l.blob,a.digest,a.size,a.kind,l.pending FROM items i
      JOIN links l USING(scope,kind,item) JOIN assets a ON l.scope=a.scope AND l.blob=a.blob
      WHERE i.scope=? AND i.pinned=1 ORDER BY i.rowid,l.path
      """, [scope]) { row in
        links[row.number(0), default: []].append(StoredAsset(path: row.text(1), blob: row.text(2),
          digest: row.text(3), size: row.number(4), kind: row.text(5), pending: row.number(6) != 0))
      }
    return try db.rows("""
      SELECT rowid, entry, checkedAt, bodySize, partial, pending FROM items
      WHERE scope=? AND pinned=1 ORDER BY checkedAt DESC
      """, [scope]) { row in
        let entry = try decodeJSON(StoredEntry.self, row.text(1))
        let assets = links[row.number(0)] ?? []
        let blocked = assets.contains { $0.pending == true }
        var counted = Set<String>()
        let bytes = assets.reduce(row.number(3)) { $0 + (counted.insert($1.blob).inserted ? $1.size : 0) }
        return SavedItem(entry: entry, checkedAt: row.number(2), bytes: bytes, partial: row.number(4) != 0 || blocked,
          pending: row.number(5) != 0 || entry.kind == "file" && (blocked || assets.isEmpty), assets: assets)
      }
  }
}
