import Foundation

// Where a [[link]] of a note leads. Without a connection the phone cannot find that out.
struct WikiTarget: Codable {
  let path: String
  let id: String?
}

struct StoredEntry: Codable {
  let id: String
  let kind: String
  let path: String
  let name: String
  let title: String?
  let updatedAt: Double?
  var longNoteAssets: Bool?
  let wiki: [String: WikiTarget]?
}

struct StoredAsset: Codable {
  let path: String
  let blob: String
  let digest: String
  let size: Int
  let kind: String
  // The document that these bytes belong to, if there is one.
  var file: String?
  var pending: Bool?
  var handle: String?
}

struct SavedItem: Encodable {
  let entry: StoredEntry
  let checkedAt: Int
  let bytes: Int
  let partial: Bool
  let pending: Bool
  let assets: [StoredAsset]
}

struct StoredNote: Encodable {
  let content: String
  let checkedAt: Int
  let path: String
  // What the text was saved with. The app reads it together with the text, because a newer copy can follow.
  var assets: [KeptAsset]?
  var wiki: [String: WikiTarget]?
}

struct KeptAsset: Encodable {
  let path: String
  let file: String?
  // Hidden until the server gives the file again. The app must not take it for the one to show.
  let pending: Bool?
}

struct DashboardApproval: Codable {
  let id, path, digest: String
  let scripts: [String]
}

struct LibraryCommand: Decodable {
  let op: String
  let base: String
  let account: String
  var vault: String?
  var name: String?
  var entry: StoredEntry?
  var ids: [String]?
  var content: String?
  var htmlText: String?
  var assets: [StoredAsset]?
  var checkedAt: Int?
  var partial: Bool?
  var checking: Bool?
  var pinned: Bool?
  var blob: String?
  var digest: String?
  var kind: String?
  var path: String?
  var words: [String]?
  var dashboard: String?
  var approval: DashboardApproval?
}

// A saved file is copied out of the library to be shown. On a full disk that copy stays in memory instead, under the
// same kind of handle, until the app lets it go.
enum OfflineMemory {
  static let limit = 256 << 20
  private static let lock = NSLock()
  private static var copies: [String: Data] = [:]

  // Before the file is read. The library works on one command at a time, so no other copy comes in between.
  static func check(_ size: Int) throws {
    lock.lock()
    defer { lock.unlock() }
    guard copies.values.reduce(size, { $0 + $1.count }) <= limit else { throw OfflineFailure.full }
  }
  static func keep(_ handle: String, _ data: Data) throws {
    try check(data.count)
    lock.lock()
    defer { lock.unlock() }
    copies[handle] = data
  }
  static func data(_ handle: String) -> Data? {
    lock.lock()
    defer { lock.unlock() }
    return copies[handle]
  }
  static func discard(_ handle: String) {
    lock.lock()
    defer { lock.unlock() }
    copies[handle] = nil
  }
  static func clear() {
    lock.lock()
    defer { lock.unlock() }
    copies = [:]
  }
}

func encodeJSON<T: Encodable>(_ item: T) throws -> String {
  String(decoding: try JSONEncoder().encode(item), as: UTF8.self)
}

func decodeJSON<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
  try JSONDecoder().decode(type, from: Data(json.utf8))
}

func foldedText(_ value: String) -> String {
  value.precomposedStringWithCanonicalMapping.lowercased().precomposedStringWithCanonicalMapping
}
