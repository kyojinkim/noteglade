import CryptoKit
import Foundation
import SQLite3

enum OfflineFailure: Error {
  case storage, missing, integrity, limit, newerSchema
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

  init(directory: URL) throws {
    var root = directory
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    var flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW
    #if os(iOS)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: root.path)
    flags |= SQLITE_OPEN_FILEPROTECTION_COMPLETE
    #endif
    // Apple's container root may start with /var, which aliases /private/var.
    // Resolve only the trusted parent. SQLite still refuses a symlink at the DB filename.
    guard let parent = realpath(root.path, nil) else { throw OfflineFailure.storage }
    defer { free(parent) }
    let path = String(cString: parent) + "/library.sqlite"
    var opened: OpaquePointer?
    guard sqlite3_open_v2(path, &opened, flags, nil) == SQLITE_OK, let pointer = opened else {
      sqlite3_close_v2(opened)
      throw OfflineFailure.storage
    }
    db = pointer
    sqlite3_busy_timeout(pointer, 5000)
    try prepareSchema()
  }

  deinit { sqlite3_close_v2(db) }

  func transaction<T>(_ work: () throws -> T) throws -> T {
    try script("BEGIN IMMEDIATE")
    do {
      let result = try work()
      try script("COMMIT")
      return result
    } catch {
      try? script("ROLLBACK")
      throw error
    }
  }

  func script(_ sql: String) throws {
    guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw OfflineFailure.storage }
  }

  func releaseSpace() { try? script("PRAGMA incremental_vacuum") }

  func rows<T>(_ sql: String, _ args: [Any] = [], result: (OfflineRow) throws -> T) throws -> [T] {
    var prepared: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &prepared, nil) == SQLITE_OK, let statement = prepared else {
      throw OfflineFailure.storage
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
      default: throw OfflineFailure.storage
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
  func transfer(rowID: Int, file: URL, digest: String, size: Int, writing: Bool) throws {
    var pointer: OpaquePointer?
    guard sqlite3_blob_open(db, "main", "assets", "data", Int64(rowID), writing ? 1 : 0, &pointer) == SQLITE_OK,
          let blob = pointer else { throw OfflineFailure.storage }
    defer { sqlite3_blob_close(blob) }
    guard size > 0, sqlite3_blob_bytes(blob) == size else { throw OfflineFailure.integrity }
    let handle = try writing ? FileHandle(forReadingFrom: file) : FileHandle(forWritingTo: file)
    defer { try? handle.close() }
    var digestState = SHA256()
    var offset = 0
    while offset < size {
      let length = min(256 * 1024, size - offset)
      let bytes: Data
      let status: Int32
      if writing {
        guard let chunk = try handle.read(upToCount: length), chunk.count == length else {
          throw OfflineFailure.integrity
        }
        bytes = chunk
        status = chunk.withUnsafeBytes { sqlite3_blob_write(blob, $0.baseAddress, Int32(length), Int32(offset)) }
      } else {
        var chunk = Data(count: length)
        status = chunk.withUnsafeMutableBytes { sqlite3_blob_read(blob, $0.baseAddress, Int32(length), Int32(offset)) }
        bytes = chunk
      }
      guard status == SQLITE_OK else { throw OfflineFailure.storage }
      if !writing { try handle.write(contentsOf: bytes) }
      digestState.update(data: bytes)
      offset += length
    }
    if writing, let rest = try handle.read(upToCount: 1), !rest.isEmpty { throw OfflineFailure.integrity }
    guard digestState.finalize().map({ String(format: "%02x", $0) }).joined() == digest else {
      throw OfflineFailure.integrity
    }
  }
}
