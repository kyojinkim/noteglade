import SwiftUI

// Rows are projected from the authorized JS catalog. Never pass download handles,
// credentials, or document bodies to the tab controller.
struct VaultPage: Decodable {
  struct Document: Decodable, Identifiable {
    let id, name, folder, type: String
    let updatedAt: Double?
    let preview: String?
    // "saved" or "partial" for a copy on this phone. Where every row is a copy, only "partial" is sent.
    let saved: String?

    var symbol: String {
      switch type {
      case "HTML": "chevron.left.forwardslash.chevron.right"
      case "Image": "photo"
      case "PDF": "doc.richtext"
      case "Note": "doc.text"
      default: "doc"
      }
    }
  }
  struct Folder: Decodable {
    let path, name: String
    let count: Int
    // Set in search results, which come from many folders.
    let place: String?
  }
  struct Notice: Decodable {
    let text: String
    let busy: Bool?
    let action, label: String?
  }
  struct Row: Decodable, Identifiable {
    let id, kind: String
    let count: Int?
    let notice: Notice?
    let folder: Folder?
    let item, other: Document?
  }

  let title, vault, folder, term, prompt, heading: String
  let searchScope, scopeFolder: String?
  let order, filter, blank: String
  let orders, filters: [String]
  let reset, count: Int
  let folded, history, grid, single, loading, missing, offline: Bool
  let error: String?
  let rows: [Row]
}
