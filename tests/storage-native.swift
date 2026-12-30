// Run on macOS from mobile with swiftc modules/reader/ios/Offline*.swift tests/storage-native.swift -o /tmp/storage-tests && /tmp/storage-tests
import CryptoKit
import Foundation
import SQLite3

private typealias Fields = [String: Any]
private let personal: Fields = ["base": "https://example.invalid/personal", "account": "mine", "vault": "vault"]
private let note: Fields = ["kind": "note", "id": "1", "name": "Plan.md", "path": "Travel/Zürich/Plan.md"]
private let image: Fields = ["kind": "file", "id": "1", "name": "Map.png", "path": "Travel/Map.png"]
private let body = "a\u{0}b: Genève Café".decomposedStringWithCanonicalMapping

private func check(_ condition: @autoclosure () throws -> Bool, line: Int = #line) throws {
  if try !condition() { fatalError("Storage assertion failed at line \(line)") }
}

private func fails(_ expected: OfflineFailure, line: Int = #line, _ test: () throws -> Void) throws {
  do { try test() }
  catch let error as OfflineFailure where error == expected { return }
  fatalError("Expected \(expected) at line \(line)")
}

private func add(_ first: Fields, _ extra: Fields) -> Fields { first.merging(extra) { _, newer in newer } }

private struct Fixture {
  let directory: URL
  let media: URL
  var scope = personal
  var limit = 64 * 1024 * 1024

  @discardableResult func request(_ op: String, _ input: Fields = [:]) throws -> Any {
    // Each call reopens the library, as it would after an app restart.
    let store = try OfflineLibrary(directory: directory, media: media, cacheLimit: limit)
    let bytes = try JSONSerialization.data(withJSONObject: add(add(scope, input), ["op": op]))
    let output = try store.run(String(decoding: bytes, as: UTF8.self))
    return try JSONSerialization.jsonObject(with: Data(output.utf8), options: .fragmentsAllowed)
  }

  func records(_ op: String = "items", _ input: Fields = [:]) throws -> [Fields] {
    try request(op, input) as! [Fields]
  }

  func put(_ entry: Fields = note, _ content: Any = body, _ assets: [Fields] = [],
           pinned: Bool = true, partial: Bool = false, checking: Bool = false) throws {
    try request("put", ["entry": entry, "content": content, "assets": assets, "checkedAt": 123456789,
                        "pinned": pinned, "partial": partial, "checking": checking])
  }

  func open(_ entry: Fields, _ asset: Fields) throws -> Data {
    let copy = try request("open", ["entry": entry, "path": asset["path"]!]) as! [String: String]
    return try Data(contentsOf: media.appendingPathComponent(copy["handle"]!))
  }

  func blob(_ data: Data, id: String = "blob") throws -> Fields {
    let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    let handle = UUID().uuidString
    try data.write(to: media.appendingPathComponent(handle))
    return ["blob": id, "size": data.count, "path": image["path"]!, "kind": "image", "digest": digest, "handle": handle]
  }

  func count(_ table: String) throws -> Int {
    try OfflineDatabase(directory: directory).integer("SELECT count(*) FROM " + table)
  }
}

// A small disk of its own, which can really be full.
private final class Volume {
  let url: URL
  private(set) var file: FileHandle
  private let filler: URL

  init(_ root: URL, _ name: String, megabytes: Int) throws {
    let image = root.appendingPathComponent(name + ".dmg").path
    url = root.appendingPathComponent(name)
    filler = url.appendingPathComponent("filler")
    try Self.hdiutil("create", "-size", "\(megabytes)m", "-fs", "APFS", "-volname", "NoteGladeTest", image)
    try Self.hdiutil("attach", "-nobrowse", "-mountpoint", url.path, image)
    try check(FileManager.default.createFile(atPath: filler.path, contents: nil))
    file = try FileHandle(forWritingTo: filler)
  }

  func fill() {
    var size = 1 << 20
    while size >= 512 {
      do { try file.write(contentsOf: Data(count: size)); try file.synchronize() } catch { size /= 2 }
    }
  }
  func empty() throws {
    // A disk without any space cannot shorten a file, only delete it. The space comes back a moment later.
    try file.close()
    try FileManager.default.removeItem(at: filler)
    let probe = url.appendingPathComponent("probe")
    for _ in 0..<100 {
      if (try? Data(count: 10 << 20).write(to: probe)) != nil { break }
      usleep(20_000)
    }
    try FileManager.default.removeItem(at: probe)
    try check(FileManager.default.createFile(atPath: filler.path, contents: nil))
    file = try FileHandle(forWritingTo: filler)
  }
  func detach() { try? Self.hdiutil("detach", "-force", url.path) }

  private static func hdiutil(_ arguments: String...) throws {
    let tool = Process()
    tool.executableURL = URL(fileURLWithPath: "/usr/bin/hdiutil")
    tool.arguments = arguments
    tool.standardOutput = FileHandle.nullDevice
    tool.standardError = FileHandle.nullDevice
    try tool.run()
    tool.waitUntilExit()
    try check(tool.terminationStatus == 0)
  }
}

@main private enum StorageTests {
  static func main() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let media = root.appendingPathComponent("media")
    try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true)
    try migration(root)
    try halfMade(root.appendingPathComponent("half"))
    try audit(Fixture(directory: root.appendingPathComponent("audit"), media: media))
    try visibility(Fixture(directory: root.appendingPathComponent("offline"), media: media))
    try reuse(Fixture(directory: root.appendingPathComponent("cache"), media: media))
    try oversized(Fixture(directory: root.appendingPathComponent("oversized"), media: media, limit: 8))
    try pendingFile(Fixture(directory: root.appendingPathComponent("file"), media: media))
    try pendingNotes(Fixture(directory: root.appendingPathComponent("pending"), media: media))
    try fullDisk(Fixture(directory: root.appendingPathComponent("full"), media: media))
    try noSpace(Fixture(directory: root.appendingPathComponent("space"), media: media))
    try fullVolume(root, media: media)
    try smallSpace(root, media: media)
    try erasure(Fixture(directory: root.appendingPathComponent("erasure"), media: media, limit: 3 << 20))
    try leftovers(Fixture(directory: root.appendingPathComponent("leftovers"), media: media))
    try dashboardApprovals(Fixture(directory: root.appendingPathComponent("approvals"), media: media))
    print("Offline storage tests passed")
  }

  static func audit(_ local: Fixture) throws {
    try local.request("remember")
    // The place for what the server refuses is there before the first copy.
    try check(OfflineOwed(directory: local.directory).read().isEmpty)
    try check(FileManager.default.fileExists(atPath: OfflineOwed(directory: local.directory).file.path))
    try check(FileManager.default.fileExists(atPath: OfflineRoom(directory: local.directory).file.path))
    try local.put(note, "legacy")
    let db = try OfflineDatabase(directory: local.directory)
    try db.execute("UPDATE items SET entry=?", [String(decoding: try JSONSerialization.data(withJSONObject: note), as: UTF8.self)])
    let input: Fields = ["entry": note, "checkedAt": 123456789, "partial": true]
    try fails(.missing) { _ = try local.request("auditResult", add(input, ["checkedAt": 42])) }
    try check((local.request("auditRead", input) as? Fields)?["content"] as? String == "legacy")
    try local.request("auditResult", input)
    let row = try local.records()[0]
    try check(row["partial"] as? Bool == true)
    try check((row["entry"] as? Fields)?["longNoteAssets"] as? Bool == false)
    try fails(.missing) { _ = try local.request("auditRead", input) }
    try local.put(note, "refreshed")
    try fails(.missing) { _ = try local.request("auditResult", input) }
    try check(local.records()[0]["partial"] as? Bool == false)
  }

  // Version 0.0.3 could leave only some of the tables when the disk was full.
  static func halfMade(_ directory: URL) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let path = directory.appendingPathComponent("library.sqlite").path
    func run(_ sql: String) throws {
      var db: OpaquePointer?
      defer { sqlite3_close_v2(db) }
      try check(sqlite3_open(path, &db) == SQLITE_OK && sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK)
    }
    try check(OfflineDatabase.isEmpty(directory))
    try run("PRAGMA auto_vacuum = INCREMENTAL; PRAGMA user_version = 0")
    try check(OfflineDatabase.isEmpty(directory))
    try run("CREATE TABLE items(scope); PRAGMA user_version = 2")
    try check(OfflineDatabase.isEmpty(directory))
    try run("INSERT INTO items VALUES(1)")
    try check(!OfflineDatabase.isEmpty(directory))
  }

  // While the attachments of a new text are checked, those of the older one stay hidden and belong to no text.
  static func leftovers(_ local: Fixture) throws {
    let map = add(try local.blob(Data([1, 2]), id: "map"), ["file": "map-file"])
    let known = add(map.filter { $0.key != "handle" }, ["pending": true])
    func attached() throws -> [[String: Any]] {
      (try local.request("read", ["entry": note]) as! Fields)["assets"] as! [[String: Any]]
    }
    try local.request("remember")
    try local.put(note, "old text", [map])
    try check(attached().count == 1)
    try local.put(note, "new text", [], partial: true, checking: true)
    try check(attached().isEmpty)
    try check(local.count("assets") == 1)
    // A hold does not turn the leftover into an attachment of the new text.
    try local.request("pending", ["kind": "file", "ids": ["map-file"]])
    try check(attached().isEmpty)
    // The server did not answer about it, but the new text still shows it.
    try local.put(note, "new text", [known], partial: true)
    try check(attached().count == 1)
    try local.put(note, "newer text", [], partial: true, checking: true)
    try local.put(note, "newer text", [], partial: true)
    try check(attached().isEmpty)
    try check(local.count("assets") == 0)
  }

  static func dashboardApprovals(_ local: Fixture) throws {
    let page: Fields = ["id":"plan", "path":"Work/Plan.html", "digest":String(repeating:"a", count:64),
                        "scripts":[String(repeating:"b", count:64)]]
    let other = add(page, ["id":"home", "path":"Home.html"])
    try local.request("remember")
    try local.request("approveDashboard", ["approval":page])
    try local.request("approveDashboard", ["approval":other])
    let loaded = try local.request("dashboardApproval", ["dashboard":"plan"]) as! Fields
    try check(loaded as NSDictionary == page as NSDictionary)
    try check(local.records("dashboards").count == 2)
    try check(local.records("items").isEmpty)
    for key in ["base", "account", "vault"] {
      var separate = local
      separate.scope[key] = "different"
      try check(separate.request("dashboardApproval", ["dashboard":"plan"]) is NSNull)
      try check(separate.records("dashboards").isEmpty)
    }
    try local.request("revokeDashboard", ["dashboard":"plan"])
    try check(local.request("dashboardApproval", ["dashboard":"plan"]) is NSNull)
    try check(local.records("dashboards").count == 1)
    try local.request("clearVault")
    try check(local.count("dashboardApprovals") == 0)
    try fails(.storage) { try local.request("approveDashboard", ["approval":page]) }
    try local.request("remember")
    try local.request("approveDashboard", ["approval":page])
    try local.request("clearAccount")
    try check(local.count("dashboardApprovals") == 0)
  }

  static func oversized(_ local: Fixture) throws {
    let small = try local.blob(Data(repeating: 1, count: 6), id: "small")
    let pdf = add(image, ["id": "pdf", "path": "Travel/Large.pdf", "name": "Large.pdf"])
    let bytes = Data(repeating: 2, count: local.limit + 1)
    let large = add(try local.blob(bytes, id: "large"), ["path": "Travel/Large.pdf", "kind": "pdf"])
    try local.put(note, "pinned")
    try check((local.records().first?["entry"] as? Fields)?["longNoteAssets"] as? Bool == true)
    // A copy keeps where its links lead. A target without an entry has no ID.
    let wiki: Fields = ["Pass": ["path": "Trip/Pass.pdf", "id": "file:3"], "attachments/a.png": ["path": "attachments/a.png"]]
    try local.put(add(note, ["wiki": wiki]), "pinned")
    try check((local.records().first?["entry"] as? Fields)?["wiki"] as? NSDictionary == wiki as NSDictionary)
    try local.put(image, NSNull(), [small], pinned: false)
    try local.put(pdf, NSNull(), [large], pinned: false)
    try check(local.request("hasAsset", small) as? Bool == true)
    try check(local.request("hasAsset", large) as? Bool == false)
    try check(local.records().count == 1)
    try local.put(pdf, NSNull(), [large])
    try check(local.open(pdf, large) == bytes)
    try local.request("unpin", ["entry": pdf])
    try check(local.request("hasAsset", small) as? Bool == true)
    try check(local.request("hasAsset", large) as? Bool == false)
    try check(local.records().count == 1)
    // A note and its linked assets can also exceed the budget together.
    let bundle = add(note, ["id": "bundle"])
    let part = try local.blob(Data(repeating: 1, count: 5), id: "part")
    try local.put(bundle, "body", [part], pinned: false)
    try check(local.request("hasAsset", small) as? Bool == true)
    try check(local.request("hasAsset", part) as? Bool == false)
    try local.put(bundle, "body", [part])
    try local.request("unpin", ["entry": bundle])
    try check(local.request("hasAsset", small) as? Bool == true)
    try check(local.count("assets") == 1)
  }

  // A note keeps the files that it shows. The refusal of one of them hides it there too, and only there.
  static func pendingFile(_ local: Fixture) throws {
    let shown = add(try local.blob(Data([1]), id: "a"), ["file": "photo", "path": "Travel/A.png"])
    let other = add(try local.blob(Data([2]), id: "b"), ["path": "Travel/B.png"])
    try local.put(note, "text", [shown, other])
    let copy = try local.request("open", ["entry": note, "path": "Travel/A.png"]) as! Fields
    try check(copy["file"] as? String == "photo")
    try check((local.request("open", ["entry": note, "path": "Travel/B.png"]) as! Fields)["file"] == nil)
    var separate = local
    separate.scope["vault"] = "other"
    try separate.put(note, "text", [add(try local.blob(Data([1]), id: "a"), ["file": "photo", "path": "Travel/A.png"])])
    try local.request("pending", ["kind": "file", "ids": ["unknown", "photo"]])
    let row = try local.records()[0]
    try check(row["pending"] as? Bool == false && row["partial"] as? Bool == true)
    let assets = row["assets"] as! [Fields]
    try check(assets.map { $0["file"] as? String } == ["photo", nil])
    try check(assets.map { $0["pending"] as? Bool } == [true, false])
    // The text names the files that it was saved with, and where its links lead.
    let linked = add(note, ["wiki": ["B": ["path": "Travel/B.md", "id": "note:b"]]])
    try local.put(linked, "text", [other])
    let text = try local.request("read", ["entry": note]) as! Fields
    try check((text["assets"] as! [Fields]).map { $0["path"] as? String } == ["Travel/B.png"])
    try check((text["wiki"] as? [String: [String: String]])?["B"]?["id"] == "note:b")
    try local.put(note, "text", [add(try local.blob(Data([1]), id: "a"), ["file": "photo", "path": "Travel/A.png"]), other])
    try local.request("pending", ["kind": "file", "ids": [String]()])
    try check(((local.request("read", ["entry": note]) as! Fields)["assets"] as! [Fields]).map { $0["file"] as? String } == ["photo", nil])
    try local.request("pending", ["kind": "file", "ids": ["photo"]])
    // The text says which of its files are hidden.
    try check(((local.request("read", ["entry": note]) as! Fields)["assets"] as! [Fields]).map { $0["pending"] as? Bool } == [true, nil])
    try fails(.missing) { _ = try local.open(note, shown) }
    try check(local.open(note, other) == Data([2]))
    try check(separate.open(note, shown) == Data([1]))
    // A note with the same ID as the file is another document.
    try local.put(note, "text", [add(try local.blob(Data([1]), id: "a"), ["file": "photo", "path": "Travel/A.png"])])
    try local.request("pending", ["kind": "note", "ids": ["photo"]])
    try check(local.open(note, shown) == Data([1]))
  }

  static func pendingNotes(_ local: Fixture) throws {
    var other = local
    other.scope["vault"] = "other"
    let second = add(note, ["id": "second", "path": "Travel/second.md"])
    let asset = try local.blob(Data([3]))
    try local.put(note, "hidden", [asset])
    try local.put(second, "hidden again")
    try local.put(image, NSNull(), [asset])
    try other.put(note, "still visible")
    try local.request("pending", ["kind": "note", "ids": ["1", "second", "unknown", "1"]])
    try check(local.records("search", ["words": ["hidden"]]).isEmpty)
    try fails(.missing) { try local.request("read", ["entry": second]) }
    try fails(.missing) { _ = try local.open(note, asset) }
    try check(local.records().filter { $0["pending"] as? Bool == true }.count == 2)
    try check(local.open(image, asset) == Data([3]))
    try check(other.records("search", ["words": ["still", "visible"]]).count == 1)
    try check(local.count("items") == 4)
    try check(local.count("assets") == 1)
  }

  // A write without space says so, whichever part finds out. Other failures do not.
  static func noSpace(_ local: Fixture) throws {
    try local.put(note, "kept")
    let db = try OfflineDatabase(directory: local.directory)
    try db.script("PRAGMA max_page_count=\(db.integer("PRAGMA page_count"))")
    let large = String(repeating: "a", count: 100_000)
    try fails(.full) { try db.execute("UPDATE items SET body=?", [large]) }
    try fails(.full) { try db.transaction { try db.script("UPDATE items SET body='\(large)'") } }
    try fails(.storage) { try db.script("UPDATE nothing SET body=1") }
    db.full = true
    try fails(.full) { try db.script("UPDATE nothing SET body=1") }
    try check((local.request("read", ["entry": note]) as? Fields)?["content"] as? String == "kept")
    let posix = NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
    try check(outOfSpace(posix) && outOfSpace(CocoaError(.fileWriteOutOfSpace)) && outOfSpace(OfflineFailure.full))
    try check(outOfSpace(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError, userInfo: [NSUnderlyingErrorKey: posix])))
    try check(!outOfSpace(CocoaError(.fileWriteNoPermission)) && !outOfSpace(OfflineFailure.storage))
  }

  // A small volume that is really full. A copy that does not fit must not close the ones that are there.
  static func fullVolume(_ root: URL, media: URL) throws {
    func full(_ work: () throws -> Void) -> Bool {
      do { try work() } catch { return outOfSpace(error) }
      return false
    }
    let volume = try Volume(root, "volume", megabytes: 120)
    defer { volume.detach() }
    let large = try Fixture(directory: volume.url, media: media).blob(Data(count: 20 << 20), id: "large")
    // The space that is left, in MB: none, less than the reserve, and enough for the reserve but not for the copies.
    let cases = [0, 1, 5, 7, 12, 18].map { (Fixture(directory: volume.url.appendingPathComponent("library\($0)"), media: media), $0) }
    let photo: Fields = ["kind": "file", "id": "photo", "path": "Photo.png", "name": "Photo.png"]
    let saved = Data(repeating: 0xC8, count: 700_001)
    let map = add(try cases[0].0.blob(saved, id: "map"), ["path": photo["path"]!])
    for (local, space) in cases {
      try local.put(note, "kept")
      try local.put(photo, NSNull(), [map])
      try Data(count: space << 20).write(to: volume.url.appendingPathComponent("space\(space)"))
    }
    // A file that is only in memory can be saved from there.
    let kept = UUID().uuidString, first = cases[0].0
    try OfflineMemory.keep(kept, saved)
    try first.request("remove", ["entry": photo])
    try first.put(photo, NSNull(), [add(map, ["handle": kept])])
    OfflineMemory.discard(kept)
    try check(first.open(photo, map) == saved)
    let sizes = stride(from: 0, through: 256, by: 8)
    for size in sizes {
      let directory = volume.url.appendingPathComponent("new\(size)")
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      try Data(count: size << 10).write(to: directory.appendingPathComponent("space"))
    }
    // Without a library, and without space for one, nothing is saved. Reading says so, and a write says why.
    let started = volume.url.appendingPathComponent("started")
    try FileManager.default.createDirectory(at: started, withIntermediateDirectories: true)
    volume.fill()
    for directory in [started, volume.url.appendingPathComponent("absent")] {
      let local = Fixture(directory: directory, media: media)
      try check(local.records("vaults").isEmpty && local.records().isEmpty)
      try local.request("clearVault")
      try fails(.full) { try local.put(note, "text") }
      try fails(.full) { try local.request("remember", ["name": "Personal"]) }
    }
    for (local, space) in cases {
      volume.fill()
      // A download meets the full disk in the same way.
      try check(full { try volume.file.write(contentsOf: Data(count: 1 << 20)) })
      try check(full { try Data(count: 1 << 20).write(to: volume.url.appendingPathComponent("download"), options: .withoutOverwriting) })
      try FileManager.default.removeItem(at: volume.url.appendingPathComponent("space\(space)"))
      let second = add(note, ["id": "second", "path": "second.md"])
      try fails(.full) { try local.put(second, String(repeating: "a", count: 10 << 20)) }
      // A file grows the library far beyond the reserve before the disk is full.
      try fails(.full) { try local.put(second, "text", [large]) }
      try check(local.records().count == 2)
      try check((local.request("read", ["entry": note]) as? Fields)?["content"] as? String == "kept")
      // A saved file opens without space for a copy, whether its folder is there or not.
      volume.fill()
      for name in ["media", "no-media"] {
        if name == "media" { try? FileManager.default.createDirectory(at: volume.url.appendingPathComponent(name), withIntermediateDirectories: true) }
        let shown = Fixture(directory: local.directory, media: volume.url.appendingPathComponent(name))
        let opened = try shown.request("open", ["entry": photo, "path": map["path"]!]) as! [String: String]
        let verified = try shown.request("openVerified", map.filter { $0.key != "handle" }) as! String
        for handle in [opened["handle"]!, verified] {
          try check(OfflineMemory.data(handle) == saved)
          OfflineMemory.discard(handle)
          try check(OfflineMemory.data(handle) == nil)
        }
        try check(((try? FileManager.default.contentsOfDirectory(atPath: shown.media.path)) ?? []).isEmpty)
      }
      // What the server refuses can be kept all the same, as often as needed, also while the library cannot take it.
      let owed = OfflineOwed(directory: local.directory)
      try check(owed.read().isEmpty)
      for text in ["first", String(repeating: "x", count: OfflineOwed.size), "é", ""] {
        volume.fill()
        try owed.write(text)
        try check(owed.read() == text)
      }
      try fails(.limit) { try owed.write(String(repeating: "x", count: OfflineOwed.size + 1)) }
    }
    // Any amount of space gives a whole library or none, and neither keeps the app from starting.
    for size in sizes {
      let local = Fixture(directory: volume.url.appendingPathComponent("new\(size)"), media: media)
      volume.fill()
      try FileManager.default.removeItem(at: local.directory.appendingPathComponent("space"))
      try check(local.records("vaults").isEmpty)
      do { try local.request("remember", ["name": "Personal"]) } catch { try check(outOfSpace(error)) }
      try check(local.records("vaults").isEmpty)
    }
  }

  // A copy goes also when it is larger than the space that is left, and nothing stands in the way of the others then.
  static func smallSpace(_ root: URL, media: URL) throws {
    let volume = try Volume(root, "small", megabytes: 70)
    defer { volume.detach() }
    let film: Fields = ["kind": "file", "id": "film", "path": "Film.pdf", "name": "Film.pdf"]
    let bytes = Data(repeating: 0x5A, count: 8 << 20), text = String(repeating: "long ", count: 200_000)
    let small = add(note, ["id": "small", "path": "small.md"])
    for (index, op) in ["remove", "unpin", "clearVault", "clearAccount", "revokeAsset"].enumerated() {
      // The space that is left: none, and one that is smaller than the copy.
      for space in [0, 2] {
        let local = Fixture(directory: volume.url.appendingPathComponent("\(op)\(space)"), media: media, limit: 1 << 20)
        let asset = add(try local.blob(bytes, id: "film"), ["path": film["path"]!, "kind": "pdf"])
        try local.put(film, NSNull(), [asset])
        try local.put(note, text)
        try local.put(small, "small")
        try Data(count: space << 20).write(to: volume.url.appendingPathComponent("space"))
        volume.fill()
        try FileManager.default.removeItem(at: volume.url.appendingPathComponent("space"))
        try local.request(op, op == "revokeAsset" ? ["blob": "film"] : ["entry": film])
        let left = ["clearVault", "clearAccount"].contains(op) ? 0 : 2
        try check(local.records().count == left && local.count("items") == left)
        try check(local.count("assets") == 0 && local.count("cleanup") == 0)
        let library = local.directory.appendingPathComponent("library.sqlite").path
        try check((FileManager.default.attributesOfItem(atPath: library)[.size] as! Int) < 4 << 20)
        if index == 0 {
          try local.request("remove", ["entry": note])
          try check(local.records().count == 1)
        }
        // The space is there again for the next time, as often as needed.
        try check(FileManager.default.fileExists(atPath: OfflineRoom(directory: local.directory).file.path))
        for id in 0..<(index + space == 0 ? 5 : 0) {
          let next = add(note, ["id": "next\(id)", "path": "next\(id).md"])
          try local.put(next, "next")
          volume.fill()
          try local.request("remove", ["entry": next])
          try check(local.count("cleanup") == 0 && local.records("search", ["words": ["next"]]).isEmpty)
          try volume.empty()
        }
        try local.put(small, "small again")
        try local.request("clearAccount")
        try volume.empty()
        try FileManager.default.removeItem(at: local.directory)
      }
    }
    // Small copies give back less space than their removal needs. That must not use up what the next one needs.
    let few = Fixture(directory: volume.url.appendingPathComponent("few"), media: media)
    let ids = (0..<8).map { add(note, ["id": "few\($0)", "path": "few\($0).md"]) }
    for entry in ids { try few.put(entry, "small") }
    for (index, entry) in ids.enumerated() {
      volume.fill()
      try few.request(index % 2 == 0 ? "remove" : "unpin", ["entry": entry])
      try check(few.records().count == ids.count - index - 1)
    }
    volume.fill()
    try few.request("clearAccount")
    try check(few.count("items") == 0)
    try volume.empty()
    // An older library needs less space than a new one to be read and removed.
    let old = Fixture(directory: volume.url.appendingPathComponent("old"), media: media)
    try old.put(note, "old")
    try OfflineDatabase(directory: old.directory).script("DROP TABLE dashboardApprovals; ALTER TABLE links DROP COLUMN file; PRAGMA user_version = 2")
    try check(OfflineRoom(directory: old.directory).release())
    try Data(count: 1 << 20).write(to: volume.url.appendingPathComponent("space"))
    volume.fill()
    try FileManager.default.removeItem(at: volume.url.appendingPathComponent("space"))
    try check(old.records().count == 1 && (old.request("read", ["entry": note]) as? Fields)?["content"] as? String == "old")
    try old.request("clearAccount")
    try check(old.count("items") == 0)
  }

  // Nothing of a deleted text or file stays in the library, whatever its size is.
  static func erasure(_ local: Fixture) throws {
    let library = local.directory.appendingPathComponent("library.sqlite")
    func holds(_ text: String) throws -> Bool { try Data(contentsOf: library).range(of: Data(text.utf8)) != nil }
    func long(_ word: String, _ count: Int) -> String { String(repeating: word + " ", count: count) }
    try local.put(add(note, ["id": "stays", "path": "stays.md"]), long("remains", 30_000))
    for (size, count) in [("small", 3), ("page", 900), ("large", 90_000)] {
      let secret = add(note, ["id": "secret-id-\(size)", "path": "secret-path-\(size).md", "title": "secret-title-\(size)"])
      let file = add(try local.blob(Data(long("secret-file", count).utf8), id: "secret-blob-\(size)"), ["path": "secret-image-\(size).png"])
      for op in ["remove", "clearVault"] {
        var other = local
        other.scope["vault"] = "other"
        let owner = op == "remove" ? local : other
        let again = try add(owner.blob(Data(long("secret-file", count).utf8), id: "secret-blob-\(size)"), ["path": file["path"]!])
        try owner.put(secret, long("secret-text", count), [again])
        try check(holds("secret-text") && holds("secret-file") && holds("secret-title"))
        try owner.request(op, ["entry": secret])
        try check(!holds("secret"))
      }
      // The automatic cache lets the oldest copies go.
      try local.put(secret, long("secret-text", count), [file], pinned: false)
      for id in ["a", "b"] { try local.put(add(note, ["id": id, "path": id + ".md"]), long(id, 1_400_000), pinned: false) }
      try check(!holds("secret"))
    }
    try check((local.request("read", ["entry": add(note, ["id": "stays", "path": "stays.md"])]) as? Fields)?["content"] as? String == long("remains", 30_000))
    try check(OfflineDatabase(directory: local.directory).rows("PRAGMA integrity_check") { $0.text(0) } == ["ok"])
    // A file that counted for a kept copy counts for the cache when that one goes, and a shorter text gives its space back.
    let free = { try OfflineDatabase(directory: local.directory).integer("PRAGMA freelist_count") }
    let shared = Data(repeating: 9, count: 2 << 20)
    for (id, pinned) in [("kept", true), ("one", false)] {
      let map = add(try local.blob(shared, id: "shared"), ["path": "shared.png"])
      try local.put(add(note, ["id": id, "path": id + ".md"]), id == "one" ? long("one", 400_000) : "text", [map], pinned: pinned)
    }
    try check(local.count("assets") == 1)
    try local.request("remove", ["entry": add(note, ["id": "kept", "path": "kept.md"])])
    try check(local.count("assets") == 0 && local.records("vaults").count == 1)
    try local.put(add(note, ["id": "stays", "path": "stays.md"]), "short")
    try check(free() == 0)
    // A copy that is too large for memory is refused before it is read.
    try fails(.full) { try OfflineMemory.check(OfflineMemory.limit + 1) }
  }

  // A trigger stands in for a write that finds no space.
  static func fullDisk(_ local: Fixture) throws {
    var other = local
    other.scope["vault"] = "other"
    let second = add(note, ["id": "second", "path": "second.md"]), map = try local.blob(Data([1]))
    try local.put(note, "kept", [map])
    try local.put(image, NSNull(), [map])
    let own = add(try local.blob(Data([2]), id: "own"), ["path": "own.png"])
    try local.put(second, "removed", [own])
    try other.put(note, "cleared")
    // A copy from version 0.0.1, which the app reads once more to see what it lacks.
    let legacy: Fields = ["entry": note, "checkedAt": 123456789]
    func found(_ asset: Fields) throws -> Bool { try local.request("hasAsset", asset) as? Bool == true }
    let page: Fields = ["id":"plan", "path":"Plan.html", "digest":String(repeating:"a", count:64), "scripts":[String]()]
    try other.request("approveDashboard", ["approval":page])
    try local.request("approveDashboard", ["approval":page])
    let db = try OfflineDatabase(directory: local.directory)
    try db.execute("UPDATE items SET entry=? WHERE scope=(SELECT scope FROM vaults WHERE vault='other')",
                   [String(decoding: try JSONSerialization.data(withJSONObject: note), as: UTF8.self)])
    try check((other.request("auditRead", legacy) as? Fields)?["content"] as? String == "cleared")
    try check(found(own) && found(map))
    try db.script("CREATE TRIGGER clock BEFORE UPDATE OF lastUse ON items BEGIN SELECT RAISE(ABORT, 'full'); END")
    try check((local.request("read", ["entry": note]) as? Fields)?["content"] as? String == "kept")
    try check(local.open(note, map) == Data([1]))
    // The deletion is recorded, but there is no space to carry it out.
    for table in ["items", "links"] {
      try db.script("CREATE TRIGGER \(table)Deletion BEFORE DELETE ON \(table) BEGIN SELECT RAISE(ABORT, 'full'); END")
    }
    try fails(.storage) { try local.request("remove", ["entry": second]) }
    try fails(.storage) { try other.request("clearVault") }
    try check(Set(local.records().compactMap { ($0["entry"] as? Fields)?["path"] as? String }) == [note["path"] as! String, image["path"] as! String])
    try check(local.records("search", ["words": ["removed"]]).isEmpty)
    try fails(.missing) { try local.request("read", ["entry": second]) }
    try check((local.request("read", ["entry": note]) as? Fields)?["content"] as? String == "kept")
    try check(other.records().isEmpty)
    try fails(.missing) { try other.request("read", ["entry": note]) }
    // Nothing else gives what waits to be deleted: not the text for the check of an old copy, not the bytes of a file.
    try fails(.missing) { try other.request("auditRead", legacy) }
    try check(!found(own) && found(map))
    // Also when the caller does not say where the file is kept.
    try check(!found(own.filter { $0.key != "path" }) && found(map.filter { $0.key != "path" }))
    try fails(.missing) { try local.request("openVerified", own) }
    // The approval of a page goes with its vault. Another vault keeps its own.
    try check(other.records("dashboards").isEmpty)
    try check(other.request("dashboardApproval", ["dashboard":"plan"]) is NSNull)
    try check(local.records("dashboards").count == 1)
    try check(!(local.request("dashboardApproval", ["dashboard":"plan"]) is NSNull))
    try check(local.records("vaults").compactMap { $0["id"] as? String } == ["vault"])
    try fails(.storage) { try other.put(note, "a new copy would be deleted too") }
    try fails(.storage) { try local.request("revokeAsset", ["blob": "blob"]) }
    try fails(.missing) { _ = try local.open(note, map) }
    try fails(.missing) { _ = try local.open(image, map) }
    // Trying again adds nothing to what waits.
    let waiting = try local.count("cleanup")
    _ = try local.records()
    try check(local.count("cleanup") == waiting)
    // The text of the note says so too, like the list of copies.
    let kept = (try local.request("read", ["entry": note]) as? Fields)?["assets"] as? [Fields]
    try check(kept?.count == 1 && kept?.first?["pending"] as? Bool == true)
    try check(!found(map))
    try fails(.missing) { try local.request("openVerified", map) }
    try check(local.records("search", ["words": ["map"]]).isEmpty)
    let row = try local.records().first { ($0["entry"] as? Fields)?["kind"] as? String == "note" }
    try check(row?["partial"] as? Bool == true && row?["pending"] as? Bool == false)
    try check(local.count("items") == 4)
    try db.script("DROP TRIGGER itemsDeletion; DROP TRIGGER linksDeletion")
    try check(local.records().count == 1)
    try check(local.count("items") == 1)
    try check(local.count("cleanup") == 0)
  }

  static func migration(_ root: URL) throws {
    let url = root.appendingPathComponent("library.sqlite")
    var db: OpaquePointer?
    try check(sqlite3_open(url.path, &db) == SQLITE_OK)
    defer { sqlite3_close_v2(db) }
    try check(sqlite3_exec(db, "CREATE TABLE links(collision INTEGER)", nil, nil, nil) == SQLITE_OK)
    try fails(.storage) { _ = try OfflineDatabase(directory: root) }
    // If any earlier DDL survived the collision, creating the library after removing it will fail.
    try check(sqlite3_exec(db, "DROP TABLE links", nil, nil, nil) == SQLITE_OK)
    try check(OfflineDatabase(directory: root).integer("PRAGMA user_version") == 4)
    try check(sqlite3_exec(db, """
      INSERT INTO vaults(base,account,vault,name) VALUES('https://example.invalid','one','saved','Preserved');
      INSERT INTO items SELECT scope,'note','1','Plan.md','{"kind":"note","id":"1","name":"Plan.md","path":"Plan.md"}','text',4,'text',1,1,1,0,0 FROM vaults;
      INSERT INTO assets SELECT scope,'a','\(SHA256.hash(data: Data([1])).map { String(format: "%02x", $0) }.joined())',1,'image',x'01' FROM vaults;
      INSERT INTO links SELECT scope,'note','1','A.png','a',0,NULL FROM vaults;
      ALTER TABLE links DROP COLUMN file;
      PRAGMA user_version = 3;
      """, nil, nil, nil) == SQLITE_OK)
    let local = Fixture(directory: root, media: root.appendingPathComponent("media"),
      scope: ["base": "https://example.invalid", "account": "one", "vault": "saved"])
    let old: Fields = ["kind": "note", "id": "1", "name": "Plan.md", "path": "Plan.md"]
    func preserved() throws -> Bool {
      let rows = try local.records(), text = try local.request("read", ["entry": old]) as? Fields
      return try rows.count == 1 && (rows[0]["entry"] as? Fields)?["path"] as? String == "Plan.md" && rows[0]["pending"] as? Bool == false
        && (rows[0]["assets"] as? [Fields])?.first?["file"] == nil && text?["content"] as? String == "text"
        && local.open(old, ["path": "A.png"]) == Data([1])
    }
    // Without space for the change it is readable all the same. No file of this process can grow here.
    var space = rlimit()
    getrlimit(RLIMIT_FSIZE, &space)
    signal(SIGXFSZ, SIG_IGN)
    var none = rlimit(rlim_cur: 0, rlim_max: space.rlim_max)
    try check(setrlimit(RLIMIT_FSIZE, &none) == 0)
    try check(local.records().count == 1)
    try check((local.request("read", ["entry": old]) as? Fields)?["content"] as? String == "text")
    try check(local.records("search", ["words": ["text"]]).count == 1)
    try fails(.storage) { try local.request("pending", ["kind": "note", "ids": ["1"]]) }
    try check(setrlimit(RLIMIT_FSIZE, &space) == 0)
    // What version 0.0.1 saved is still there, and readable.
    try check(preserved())
    try check(sqlite3_exec(db, """
      DROP TABLE dashboardApprovals;
      ALTER TABLE links DROP COLUMN file;
      PRAGMA user_version = 2;
      """, nil, nil, nil) == SQLITE_OK)
    try check(OfflineDatabase(directory: root).integer("SELECT count(*) FROM dashboardApprovals") == 0)
    try check(OfflineDatabase(directory: root).integer("PRAGMA user_version") == 4)
    try check(sqlite3_exec(db, """
      DROP TABLE cleanup;
      ALTER TABLE links DROP COLUMN file;
      PRAGMA user_version = 1;
      """, nil, nil, nil) == SQLITE_OK)
    try check(OfflineDatabase(directory: root).integer("SELECT count(*) FROM cleanup") == 0)
    try check(OfflineDatabase(directory: root).integer("SELECT count(*) FROM vaults WHERE name='Preserved'") == 1)
    try check(preserved())
    try check(sqlite3_exec(db, "PRAGMA user_version = 999", nil, nil, nil) == SQLITE_OK)
    try fails(.newerSchema) { _ = try OfflineDatabase(directory: root) }
  }

  static func searchWords(_ local: Fixture) throws {
    let food = add(note, ["id": "food", "name": "Lunch.md", "path": "Notes/Lunch.md"])
    try local.put(food, "**Zürich** meilleurs\nbistrós 100%")
    func ids(_ words: String...) throws -> [String] {
      try local.records("search", ["words": words]).compactMap { $0["id"] as? String }
    }
    try check(ids("Zürich", "bistrós") == ["food"])
    try check(ids("bistrós", "Zürich", "lunch") == ["food"])
    try check(ids("bistrós", "bâle").isEmpty)
    // Neither SQL wildcards, an empty query nor the usual extension may match everything.
    try check(ids("100%") == ["food"])
    try check(ids("%").count == 1)
    try check(ids("_").isEmpty)
    try check(ids().isEmpty)
    try check(ids("").isEmpty)
    try check(ids("md").isEmpty)
    try check(ids("lunch.md") == ["food"])
    try local.request("remove", ["entry": food])
  }

  static func visibility(_ local: Fixture) throws {
    var work = local, otherAccount = local, otherVault = local
    work.scope["base"] = "https://example.invalid/work"
    otherAccount.scope["account"] = "other"
    otherVault.scope["vault"] = "second"
    let bytes = Data(repeating: 0xC8, count: 300001)
    let asset = try local.blob(bytes)
    let reused = asset.filter { $0.key != "handle" }
    try local.request("remember", ["name": "Personal"])
    try local.put(note, body, [asset])
    try local.put(image, NSNull(), [reused])
    try check(local.count("assets") == 1)
    try check(local.open(note, asset) == bytes)
    try check(local.open(image, asset) == bytes)
    // The answer names the version that was opened.
    let copy = try local.request("open", ["entry": note, "path": asset["path"]!]) as! [String: String]
    try check(copy["blob"] == asset["blob"] as? String && copy["digest"] == asset["digest"] as? String)
    try check(Data(contentsOf: local.media.appendingPathComponent(asset["handle"] as! String)) == bytes)
    try check(local.records("vaults").first?["name"] as? String == "Personal")
    try check(local.records("search", ["words": ["Genève", "CAFÉ"]]).count == 1)
    try check(local.records("search", ["words": ["travel"]]).count == 2)
    try check(local.records("search", ["words": ["Image"]]).count == 1)
    try searchWords(local)
    try check((local.request("read", ["entry": note]) as! Fields)["content"] as? String == body)
    try fails(.missing) { _ = try local.open(add(note, ["path": "renamed.md"]), asset) }
    try local.put(note, "ordinary cached update", [], pinned: false)
    try check(local.records("search", ["words": ["Genève"]]).count == 1)
    try check(local.open(note, asset) == bytes)
    let modified = add(asset, ["digest": String(repeating: "0", count: 64)])
    try fails(.integrity) { try local.put(note, "invalid", [modified]) }
    try fails(.integrity) { try local.put(note, "truncated", [add(asset, ["size": bytes.count - 1])]) }
    try check(local.open(note, asset) == bytes)
    try check(local.records("search", ["words": ["Genève"]]).count == 1)
    try fails(.missing) { try work.put(note, body, [reused]) }
    try work.put(note, "different", [work.blob(Data([1]))])
    try otherAccount.put(note, "separate")
    try otherVault.put(note, "more")
    try check(work.open(note, asset) == Data([1]))
    try check(work.records("search", ["words": ["Genève"]]).isEmpty)
    try check(local.count("assets") == 2)
    try local.request("pendingAccount")
    try check(otherAccount.records().allSatisfy { $0["pending"] as? Bool == false })
    try check(local.records().allSatisfy { $0["pending"] as? Bool == true })
    try check(local.records("vaults").isEmpty)
    try check(local.records("search", ["words": ["Genève"]]).isEmpty)
    try fails(.missing) { try local.request("read", ["entry": note]) }
    try fails(.missing) { _ = try local.open(image, asset) }
    try check(work.open(note, asset) == Data([1]))
    try check(otherAccount.records("vaults").count == 1)
    try check(local.request("hasAsset", reused) as? Bool == true)
    try check(local.request("hasAsset", add(reused, ["path": "Other/Map.png"])) as? Bool == false)
    try fails(.missing) { try local.request("openVerified", add(reused, ["kind": "pdf"])) }
    try fails(.missing) { try local.request("openVerified", modified) }
    let temporary = try local.request("openVerified", reused) as! String
    try check(Data(contentsOf: local.media.appendingPathComponent(temporary)) == bytes)
    try fails(.missing) { _ = try local.open(image, asset) }
    try local.put(note, body, [], partial: true)
    try check(local.records("search", ["words": ["Genève"]]).count == 1)
    try check(local.records().contains { $0["partial"] as? Bool == true && $0["pending"] as? Bool == false })
    try fails(.missing) { _ = try local.open(note, asset) }
    try local.put(note, body, [add(reused, ["pending": true])])
    try fails(.missing) { _ = try local.open(note, asset) }
    try local.put(note, body, [reused])
    try check(local.open(note, asset) == bytes)
    try fails(.missing) { _ = try local.open(image, asset) }
    try local.put(image, NSNull(), [reused])
    try local.request("pending", ["kind": "note", "ids": [note["id"]!]])
    try fails(.missing) { _ = try local.open(note, asset) }
    try check(local.open(image, asset) == bytes)
    try local.request("remove", ["entry": note])
    try check(local.open(image, asset) == bytes)
    try local.put(note, body, [reused])
    try local.request("revokeAsset", ["blob": "blob"])
    try check(local.count("assets") == 1)
    try check(local.records().count == 1)
    try check(local.records().first?["partial"] as? Bool == true)
    try check(local.records("search", ["words": ["Genève"]]).count == 1)
    try fails(.missing) { _ = try local.open(note, asset) }
    try local.request("clearAccount")
    try check(local.records().isEmpty)
    try check(otherVault.records().isEmpty)
    try check(otherAccount.records().count == 1)
    try check(work.open(note, asset) == Data([1]))
    // It is not known any more whose copy the server refused.
    try local.request("pendingAll")
    try fails(.missing) { _ = try work.open(note, asset) }
    try check(otherAccount.records("vaults").isEmpty)
    try work.request("clearVault")
    try check(work.count("assets") == 0)
  }

  static func reuse(_ store: Fixture) throws {
    var local = store
    local.limit = 7
    let asset = try local.blob(Data(repeating: 1, count: 7))
    try local.put(image, NSNull(), [asset], pinned: false)
    try check(local.records().isEmpty)
    try fails(.missing) { _ = try local.open(image, asset) }
    try local.put(image, NSNull(), [asset.filter { $0.key != "handle" }])
    try check(local.count("assets") == 1)
    try local.put(note, "pinned")
    try local.request("unpin", ["entry": image])
    try check(local.records().count == 1)
    try fails(.missing) { _ = try local.open(image, asset) }
    try check(local.request("hasAsset", asset) as? Bool == true)
    try local.put(add(note, ["id": "other"]), "123", [], pinned: false)
    try check(local.count("items") == 2)
    try check(local.count("assets") == 0)
    try check(local.records().count == 1)
    try local.put(image, NSNull(), [asset])
    try local.request("remove", ["entry": image])
    try check(local.count("assets") == 0)
    try local.request("unpin", ["entry": note])
    try check(local.records("search", ["words": ["pinned"]]).isEmpty)
    try check(local.records().isEmpty)
    // Sharing one validated image between an HTML page and an image pin must
    // not hide the other owner or create another copy of the file.
    let html = add(note, ["path": "Travel/Page.html", "name": "Page.html"])
    try local.put(html, "<img src='Map.png'>", [add(asset, ["kind": "asset"])])
    try fails(.missing) { _ = try local.request("openVerified", asset) }
    try local.put(image, NSNull(), [asset])
    try check(local.count("assets") == 1)
    try check(local.open(html, asset) == local.open(image, asset))
    try local.put(html, "<img src='Map.png'>", [add(asset, ["kind": "asset"])])
    try check(local.open(html, asset) == local.open(image, asset))
    let replacement = try local.blob(Data([2]))
    try local.put(image, NSNull(), [replacement])
    let stale = add(asset.filter { $0.key != "handle" }, ["pending": true])
    try local.put(html, "<img src='Map.png'>", [stale], partial: true)
    try fails(.missing) { _ = try local.open(html, asset) }
    try check(local.open(image, asset) == Data([2]))
    // Simulate a kill after the denial was committed, before cleanup started.
    try OfflineDatabase(directory: local.directory).execute("""
      INSERT INTO cleanup(scope,operation,kind,subject) SELECT scope,'revokeAsset','','blob' FROM vaults
      """)
    try fails(.missing) { _ = try local.open(image, asset) }
    try check(local.count("cleanup") == 0)
    try check(local.count("assets") == 0)
    try check(local.records().count == 1)
  }
}
