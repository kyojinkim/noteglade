import Foundation

// This service never accepts an absolute path. Only ReaderIO's short-lived UUID handles
// can cross between its protected transfer directory and this library.
struct OfflineLibrary {
  // A deletion counts from the moment it is recorded, also while a full disk keeps it from being carried out.
  static let deleted = """
    EXISTS (SELECT 1 FROM cleanup c WHERE c.scope=i.scope AND (c.operation IN ('clearAccount','clearVault')
      OR (c.operation='remove' AND c.kind=i.kind AND c.subject=i.item)))
    """
  // The same for the bytes of a file, whatever copy asks for them: `a` is one of `assets`, `l` one of `links`.
  static let erased = """
    EXISTS (SELECT 1 FROM cleanup c WHERE c.scope=a.scope AND (c.operation IN ('clearAccount','clearVault')
      OR (c.operation='revokeAsset' AND c.subject=a.blob)))
    """
  static let unlinked = "EXISTS (SELECT 1 FROM cleanup c WHERE c.scope=l.scope AND c.operation='remove' AND c.kind=l.kind AND c.subject=l.item)"
  static let revoked = "EXISTS (SELECT 1 FROM cleanup c WHERE c.scope=l.scope AND c.operation='revokeAsset' AND c.subject=l.blob)"
  // Access is confirmed and the user asked to keep it.
  static let visible = """
    i.pinned=1 AND i.pending=0 AND NOT \(deleted) AND (i.kind='note' OR EXISTS
      (SELECT 1 FROM links l WHERE l.scope=i.scope AND l.kind=i.kind AND l.item=i.item AND l.pending=0 AND NOT \(revoked)))
    """
  static let reads: Set = ["vaultIds", "vaults", "items", "read", "auditRead", "open", "search", "hasAsset", "openVerified",
    "dashboards", "dashboardApproval"]

  static let additions: Set = ["remember", "put", "approveDashboard"]

  let db: OfflineDatabase
  // There is no library yet, and no space for one. That must not keep the app from the server.
  let homeless: Bool
  let owed: OfflineOwed
  let room: OfflineRoom
  let media: URL
  let cacheLimit: Int

  init(directory: URL, media: URL, cacheLimit: Int = 64 * 1024 * 1024) throws {
    do {
      db = try OfflineDatabase(directory: directory)
      homeless = false
    } catch where outOfSpace(error) && OfflineDatabase.isEmpty(directory) {
      db = try OfflineDatabase()
      homeless = true
    }
    owed = OfflineOwed(directory: directory)
    room = OfflineRoom(directory: directory)
    self.media = media
    self.cacheLimit = cacheLimit
  }

  func run(_ json: String) throws -> String {
    let command = try decodeJSON(LibraryCommand.self, json)
    if homeless && Self.additions.contains(command.op) { throw OfflineFailure.full }
    let account = [command.base, command.account]
    // Commit a small denial record before potentially expensive BLOB cleanup.
    // A crash here or during the deletion must not re-enable reads on restart.
    let removal = ["remove", "clearAccount", "clearVault", "revokeAsset"].contains(command.op)
    try processCleanup(command, account: account, removal: removal)
    if removal { return "null" }
    // Without a place for what the server refuses later, no copy is saved. The name comes first at every check of a vault.
    if command.op == "put" {
      try owed.prepare()
      try room.prepare()
    }
    if command.op == "remember" {
      try? owed.prepare()
      try? room.prepare()
    }
    let work = { try execute(command, account: account) }
    let result = try command.op == "unpin" ? carryOut(work) : db.transaction(growing: command.op == "put", work)
    if command.op == "put" {
      try? finishCleanup()
      db.releaseSpace()
    }
    // Only decides which temporary copy goes first. On a full disk it fails, and the copy is read all the same.
    if command.op == "read" || command.op == "open", let entry = command.entry, let vault = command.vault {
      try? db.execute("""
        UPDATE items SET lastUse=? WHERE kind=? AND item=?
          AND scope=(SELECT scope FROM vaults WHERE base=? AND account=? AND vault=?)
        """, [now, entry.kind, entry.id] + account + [vault])
    }
    if command.op == "openVerified", let blob = command.blob, let path = command.path, let vault = command.vault {
      try? db.execute("""
        UPDATE items SET lastUse=? WHERE scope=(SELECT scope FROM vaults WHERE base=? AND account=? AND vault=?) AND EXISTS
          (SELECT 1 FROM links l WHERE l.scope=items.scope AND l.kind=items.kind AND l.item=items.item
            AND l.blob=? AND l.path=?)
        """, [now] + account + [vault, blob, path])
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
      try db.execute("UPDATE links SET pending=max(pending,1) WHERE " + accountWhere, account)
      return "null"
    // What the server refused is not known any more, so every copy of every account waits for it.
    case "pendingAll":
      try db.execute("UPDATE items SET pending=1")
      try db.execute("UPDATE links SET pending=max(pending,1)")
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
    case "pending":
      if let ids = command.ids {
        guard let kind = command.kind else { throw OfflineFailure.storage }
        // A list can lack very many documents. Bind one array so the
        // access change is atomic even for more IDs than SQLite's bind limit.
        let list = try encodeJSON(ids), within = " IN (SELECT value FROM json_each(?))"
        let filter = " WHERE scope=? AND kind=? AND item" + within
        try db.execute("UPDATE items SET pending=1" + filter, [scope, kind, list])
        try db.execute("UPDATE links SET pending=max(pending,1)" + filter, [scope, kind, list])
        // A note that shows one of these files keeps a version of it too.
        if kind == "file" { try db.execute("UPDATE links SET pending=max(pending,1) WHERE scope=? AND file" + within, [scope, list]) }
      } else {
        try db.execute("UPDATE items SET pending=1 WHERE scope=?", [scope])
        try db.execute("UPDATE links SET pending=max(pending,1) WHERE scope=?", [scope])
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
      SELECT i.rowid,l.path,l.blob,a.digest,a.size,a.kind,max(l.pending,\(Self.revoked)),l.file FROM items i
      JOIN links l USING(scope,kind,item) JOIN assets a ON l.scope=a.scope AND l.blob=a.blob
      WHERE i.scope=? AND i.pinned=1 ORDER BY i.rowid,l.path
      """, [scope]) { row in
        links[row.number(0), default: []].append(StoredAsset(path: row.text(1), blob: row.text(2),
          digest: row.text(3), size: row.number(4), kind: row.text(5), file: row.text(7).isEmpty ? nil : row.text(7),
          pending: row.number(6) != 0))
      }
    return try db.rows("""
      SELECT i.rowid, i.entry, i.checkedAt, i.bodySize, i.partial, i.pending FROM items i
      WHERE i.scope=? AND i.pinned=1 AND NOT \(Self.deleted) ORDER BY i.checkedAt DESC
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
