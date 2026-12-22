import Foundation

extension OfflineLibrary {
  // Every word must be present, in any order and place. A phrase would miss text
  // that is split by a line break, Markdown or another word.
  func search(_ words: [String], _ scope: Int) throws -> [StoredEntry] {
    let words = words.prefix(32).map(foldedText).filter { !$0.isEmpty }
    guard !words.isEmpty else { return [] }
    let conditions = words.map { word in
      // Nearly every path ends in .md, and that line says nothing about the note.
      let text = word == "md" ? "replace(i.searchable, '.md' || char(10), char(10))" : "i.searchable"
      return " AND instr(\(text),?)>0"
    }.joined()
    return try db.rows("""
      SELECT i.entry FROM items i WHERE i.scope=? AND \(Self.visible)\(conditions) ORDER BY i.checkedAt DESC
      """, [scope] + words as [Any]) { try decodeJSON(StoredEntry.self, $0.text(0)) }
  }
}
