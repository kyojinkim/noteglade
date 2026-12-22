import Foundation

struct StoredEntry: Codable {
  let id: String
  let kind: String
  let path: String
  let name: String
  let title: String?
  let updatedAt: Double?
  var longNoteAssets: Bool?
}

struct StoredAsset: Codable {
  let path: String
  let blob: String
  let digest: String
  let size: Int
  let kind: String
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
  var noteIds: [String]?
  var content: String?
  var htmlText: String?
  var assets: [StoredAsset]?
  var checkedAt: Int?
  var partial: Bool?
  var pinned: Bool?
  var blob: String?
  var digest: String?
  var kind: String?
  var path: String?
  var words: [String]?
  var dashboard: String?
  var approval: DashboardApproval?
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
