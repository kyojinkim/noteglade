import CryptoKit
import Foundation
import SQLite3

enum OfflineFailure: Error {
  case storage, full, missing, integrity, limit, newerSchema
}

// Whether something failed because the disk has no space left.
func outOfSpace(_ error: Error) -> Bool {
  if case OfflineFailure.full = error { return true }
  let error = error as NSError
  switch error.domain {
  case NSCocoaErrorDomain where error.code == NSFileWriteOutOfSpaceError: return true
  case NSPOSIXErrorDomain: return noSpace(Int32(error.code))
  default: return (error.userInfo[NSUnderlyingErrorKey] as? Error).map(outOfSpace) ?? false
  }
}

private func noSpace(_ code: Int32) -> Bool { code == ENOSPC || code == EDQUOT }

// Space that is held for as long as this object lives. It has no name, so nothing of it stays after a crash.
final class SpareRoom {
  private let file: Int32

  init(_ bytes: Int, in directory: String) throws {
    let path = directory + "/" + UUID().uuidString
    file = open(path, O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard file >= 0 else { throw noSpace(errno) ? OfflineFailure.full : .storage }
    unlink(path)
    var room = fstore_t(fst_flags: UInt32(F_ALLOCATEALL), fst_posmode: F_PEOFPOSMODE, fst_offset: 0,
                        fst_length: off_t(bytes), fst_bytesalloc: 0)
    if fcntl(file, F_PREALLOCATE, &room) == -1, noSpace(errno) { throw OfflineFailure.full }
  }

  deinit { if file >= 0 { close(file) } }
}

// What the server refused, but a full disk kept out of the library. The file has its whole size from the start. A new
// text takes the place of the old one inside it, which needs no space.
struct OfflineOwed {
  static let size = 256 * 1024
  let file: URL

  init(directory: URL) { file = directory.appendingPathComponent("owed") }

  // Before the first copy is saved, because there may be no space for it later.
  func prepare() throws {
    var info = stat()
    if stat(file.path, &info) == 0, info.st_size == Self.size { return }
    try Data(repeating: 32, count: Self.size).write(to: file, options: .atomic)
  }

  func read() throws -> String {
    var info = stat()
    if stat(file.path, &info) != 0, errno == ENOENT { return "" }
    return String(decoding: try Data(contentsOf: file), as: UTF8.self).trimmingCharacters(in: .whitespaces)
  }

  func write(_ text: String) throws {
    var bytes = Data(text.utf8)
    guard bytes.count <= Self.size else { throw OfflineFailure.limit }
    try prepare()
    bytes.append(Data(repeating: 32, count: Self.size - bytes.count))
    let handle = try FileHandle(forUpdating: file)
    defer { try? handle.close() }
    try handle.write(contentsOf: bytes)
    try handle.synchronize()
  }
}

// Space for a deletion on a full disk. It is given back while one runs, and taken again after it.
struct OfflineRoom {
  static let size = 4 << 20
  let file: URL

  init(directory: URL) { file = directory.appendingPathComponent("room") }

  // Takes what is missing, and on a full disk as much of it as there is. A small copy hardly brings space back, so
  // every part that is left here counts for the next removal.
  func prepare() throws {
    var info = stat()
    var length = stat(file.path, &info) == 0 ? Int(info.st_size) : 0
    guard length < Self.size else { return }
    let room = open(file.path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600)
    guard room >= 0 else { throw noSpace(errno) ? OfflineFailure.full : .storage }
    defer { close(room) }
    var part = 512 * 1024
    while length < Self.size {
      let written = Data(repeating: 32, count: min(part, Self.size - length)).withUnsafeBytes { write(room, $0.baseAddress, $0.count) }
      if written > 0 {
        length += written
        continue
      }
      guard noSpace(errno) else { throw OfflineFailure.storage }
      part /= 2
      guard part >= 4096 else { throw OfflineFailure.full }
      // The system can take a moment to give the space back.
      usleep(10_000)
    }
  }

  func release() -> Bool { unlink(file.path) == 0 }
}

private let copied = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

struct OfflineRow {
  let stmt: OpaquePointer

  func number(_ i: Int32) -> Int { Int(sqlite3_column_int64(stmt, i)) }
  func text(_ i: Int32) -> String {
    guard let start = sqlite3_column_text(stmt, i) else { return "" }
    // A note may contain NUL characters. Its bytes must survive an offline round trip.
    let bytes = UnsafeBufferPointer(start: start, count: Int(sqlite3_column_bytes(stmt, i)))
    return String(decoding: bytes, as: UTF8.self)
  }
}

// One connection per operation on ReaderIO's serial worker. Rows, body text, search
// entries and file bytes commit together. No asset path is supplied by a document.
final class OfflineDatabase {
  private let db: OpaquePointer
  // None for a library in memory.
  private let directory: String?
  // Set when the disk had no space to bring the tables up to date. Reading works, and every write fails for that reason.
  var full = false

  private var failure: OfflineFailure {
    switch sqlite3_errcode(db) & 0xff {
    case SQLITE_FULL: return .full
    // SQLite does not tell that a full disk kept it from making its journal.
    case SQLITE_IOERR, SQLITE_CANTOPEN: return noSpace(sqlite3_system_errno(db)) || !Self.hasRoom(directory) ? .full : .storage
    default: return full ? .full : .storage
    }
  }

  private static func hasRoom(_ directory: String?) -> Bool {
    guard let directory else { return true }
    do { _ = try SpareRoom(64 * 1024, in: directory) } catch { return !outOfSpace(error) }
    return true
  }

  init(directory: URL) throws {
    var root = directory
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW
    #if os(iOS)
    // Only once: these are writes, and on a full disk they would keep the saved copies from being read.
    if try root.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup != true {
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try root.setResourceValues(values)
    }
    if try FileManager.default.attributesOfItem(atPath: root.path)[.protectionKey] as? FileProtectionType != .complete {
      try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: root.path)
    }
    flags |= SQLITE_OPEN_FILEPROTECTION_COMPLETE
    #endif
    // Apple's container root may start with /var, which aliases /private/var.
    // Resolve only the trusted parent. SQLite still refuses a symlink at the DB filename.
    guard let parent = realpath(root.path, nil) else { throw OfflineFailure.storage }
    defer { free(parent) }
    let path = String(cString: parent)
    self.directory = path
    var opened: OpaquePointer?
    guard sqlite3_open_v2(path + "/library.sqlite", &opened, flags, nil) == SQLITE_OK, let pointer = opened else {
      sqlite3_close_v2(opened)
      throw Self.hasRoom(path) ? OfflineFailure.storage : .full
    }
    db = pointer
    sqlite3_busy_timeout(pointer, 5000)
    try prepareSchema()
  }

  // An empty library in memory, for a disk without the space to make one.
  init() throws {
    directory = nil
    var opened: OpaquePointer?
    guard sqlite3_open_v2(":memory:", &opened, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil) == SQLITE_OK, let pointer = opened else {
      sqlite3_close_v2(opened)
      throw OfflineFailure.storage
    }
    db = pointer
    try prepareSchema()
  }

  // Nothing is saved here. On a full disk, the file can also be there without its tables or without a copy.
  static func isEmpty(_ directory: URL) -> Bool {
    guard let parent = realpath(directory.path, nil) else { return errno == ENOENT }
    defer { free(parent) }
    let path = String(cString: parent) + "/library.sqlite"
    var info = stat()
    guard stat(path, &info) == 0 else { return errno == ENOENT }
    if info.st_size == 0 { return true }
    var opened: OpaquePointer?
    defer { sqlite3_close_v2(opened) }
    guard sqlite3_open_v2(path, &opened, SQLITE_OPEN_READONLY | SQLITE_OPEN_NOFOLLOW, nil) == SQLITE_OK else { return false }
    func none(_ sql: String) -> Bool {
      var statement: OpaquePointer?
      defer { sqlite3_finalize(statement) }
      return sqlite3_prepare_v2(opened, sql, -1, &statement, nil) == SQLITE_OK && sqlite3_step(statement) == SQLITE_DONE
    }
    return none("SELECT 1 FROM sqlite_schema WHERE name='items'") || none("SELECT 1 FROM items LIMIT 1")
  }

  deinit { sqlite3_close_v2(db) }

  // A write that fills the disk needs some space to be undone.
  func transaction<T>(growing: Bool = false, _ work: () throws -> T) throws -> T {
    var spare = try growing ? directory.map { try SpareRoom(4 * 1024 * 1024, in: $0) } : nil
    defer { withExtendedLifetime(spare) {} }
    try script("BEGIN IMMEDIATE")
    do {
      let result = try work()
      try script("COMMIT")
      return result
    } catch {
      spare = nil
      try? script("ROLLBACK")
      // SQLite undoes a write on a full disk by itself, while the space was still held, and then cannot shorten its
      // file. The next lock does the rest, but the system can take a moment to give the space back. Without this, no
      // saved copy could be read.
      for _ in 0..<50 where growing {
        if (try? script("BEGIN IMMEDIATE; ROLLBACK")) != nil { break }
        usleep(20_000)
      }
      throw error
    }
  }

  func script(_ sql: String) throws {
    guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw failure }
  }

  // In steps too, because the last pages move to the free places.
  func releaseSpace() {
    var free = Int.max
    while let left = try? integer("PRAGMA freelist_count"), left > 0, left < free {
      free = left
      guard (try? script("PRAGMA incremental_vacuum(64)")) != nil else { return }
    }
  }

  // Deletes rows and leaves nothing of their text on the disk. SQLite keeps the old state of all that one step changes,
  // so a large row would need its own size in free space. Its text is overwritten part by part instead.
  func erase(_ table: String, _ columns: [String], where filter: String) throws {
    let sizes = columns.map { "coalesce(octet_length(\($0)),0)" }
    let found = try rows("SELECT rowid,\(sizes.joined(separator: ",")) FROM \(table) WHERE \(filter)") { row in
      (row.number(0), columns.indices.map { row.number(Int32($0 + 1)) })
    }
    let delete = "DELETE FROM \(table) WHERE rowid=?"
    var batch = [Int](), bytes = 0
    func flush() throws {
      try transaction { for row in batch { try execute(delete, [row]) } }
      (batch, bytes) = ([], 0)
    }
    for (row, sizes) in found {
      let size = sizes.reduce(0, +)
      guard size > Self.step else {
        batch.append(row)
        // A small row still changes a page of the table and of its indexes.
        bytes += size + 8192
        if bytes > Self.step { try flush() }
        continue
      }
      if table == "items" {
        try execute("DELETE FROM main.links WHERE (scope,kind,item)=(SELECT scope,kind,item FROM items WHERE rowid=?)", [row])
      }
      for (column, size) in zip(columns, sizes) {
        for offset in stride(from: 0, to: size, by: Self.step) {
          try transaction { try overwrite(table, column, row, offset, min(Self.step, size - offset)) }
        }
      }
      // The pages of the text are empty now, so they go without being written once more. The rest of the row is small.
      try script("PRAGMA secure_delete = FAST")
      defer { try? script("PRAGMA secure_delete = ON") }
      try execute("UPDATE \(table) SET \(columns.map { $0 + "=''" }.joined(separator: ",")) WHERE rowid=?", [row])
      try script("PRAGMA secure_delete = ON")
      try execute(delete, [row])
    }
    try flush()
  }

  private static let step = 512 * 1024

  private func overwrite(_ table: String, _ column: String, _ row: Int, _ offset: Int, _ count: Int) throws {
    var pointer: OpaquePointer?
    guard sqlite3_blob_open(db, "main", table, column, Int64(row), 1, &pointer) == SQLITE_OK, let blob = pointer else { throw failure }
    defer { sqlite3_blob_close(blob) }
    let zeros = Data(count: count)
    let status = zeros.withUnsafeBytes { sqlite3_blob_write(blob, $0.baseAddress, Int32(count), Int32(offset)) }
    guard status == SQLITE_OK else { throw failure }
  }

  func rows<T>(_ sql: String, _ args: [Any] = [], result: (OfflineRow) throws -> T) throws -> [T] {
    var prepared: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &prepared, nil) == SQLITE_OK, let statement = prepared else {
      throw failure
    }
    defer { sqlite3_finalize(statement) }
    guard sqlite3_bind_parameter_count(statement) == args.count else { throw OfflineFailure.storage }
    for (offset, arg) in args.enumerated() {
      let position = Int32(offset + 1)
      let status: Int32
      switch arg {
      case let value as Int:
        status = sqlite3_bind_int64(statement, position, Int64(value))
      case let value as String:
        status = sqlite3_bind_text(statement, position, value, Int32(value.utf8.count), copied)
      case is NSNull:
        status = sqlite3_bind_null(statement, position)
      default:
        throw OfflineFailure.storage
      }
      guard status == SQLITE_OK else { throw OfflineFailure.storage }
    }
    var output = [T]()
    while true {
      switch sqlite3_step(statement) {
      case SQLITE_ROW: output.append(try result(OfflineRow(stmt: statement)))
      case SQLITE_DONE: return output
      default: throw failure
      }
    }
  }

  func execute(_ sql: String, _ args: [Any] = []) throws {
    _ = try rows(sql, args) { _ in () }
  }

  func integer(_ sql: String, _ args: [Any] = []) throws -> Int {
    try rows(sql, args) { $0.number(0) }.first ?? 0
  }

  // Stream large media through SQLite's incremental BLOB API. Record changes are rolled
  // back if a transfer is interrupted, the input length differs or either digest fails.
  // Gives the bytes of a saved file to `take`, or stores the ones that `next` gives.
  func transfer(rowID: Int, digest: String, size: Int, take: ((Data) throws -> Void)? = nil, next: ((Int) throws -> Data?)? = nil) throws {
    var pointer: OpaquePointer?
    guard sqlite3_blob_open(db, "main", "assets", "data", Int64(rowID), next == nil ? 0 : 1, &pointer) == SQLITE_OK,
          let blob = pointer else { throw failure }
    defer { sqlite3_blob_close(blob) }
    guard size > 0, sqlite3_blob_bytes(blob) == size else { throw OfflineFailure.integrity }
    var digestState = SHA256()
    var offset = 0
    while offset < size {
      let length = min(256 * 1024, size - offset)
      let bytes: Data
      let status: Int32
      if let next {
        guard let chunk = try next(length), chunk.count == length else {
          throw OfflineFailure.integrity
        }
        bytes = chunk
        status = chunk.withUnsafeBytes { sqlite3_blob_write(blob, $0.baseAddress, Int32(length), Int32(offset)) }
      } else {
        var chunk = Data(count: length)
        status = chunk.withUnsafeMutableBytes { sqlite3_blob_read(blob, $0.baseAddress, Int32(length), Int32(offset)) }
        bytes = chunk
      }
      guard status == SQLITE_OK else { throw failure }
      try take?(bytes)
      digestState.update(data: bytes)
      offset += length
    }
    if let rest = try next?(1), !rest.isEmpty { throw OfflineFailure.integrity }
    guard digestState.finalize().map({ String(format: "%02x", $0) }).joined() == digest else {
      throw OfflineFailure.integrity
    }
  }
}
