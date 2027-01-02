import SwiftUI

struct NotePage: Decodable {
  struct File: Decodable, Equatable { let key: String; let handle, error: String? }
  let title, detail: String
  let info: DocumentInfo
  let home, full, loading, empty, raw: Bool
  let fontSize: Double
  let error, linkError: String?
  let start, startRow: Int?
  let images: [File]
  // For each link target: "saved", "partial", "unsaved" or nothing to say.
  let links: [String]?

  func link(_ index: Int?) -> LinkMark? {
    guard let index, let links, links.indices.contains(index) else { return nil }
    return LinkMark(rawValue: links[index])
  }
}

enum LinkMark: String {
  case saved, partial, unsaved

  var copy: SavedMark? { SavedMark(rawValue: rawValue) }
  var label: String { copy?.label ?? "Not saved offline" }
}

struct NoteBlock: Decodable {
  struct Run: Decodable {
    let text: String
    let bold, italic, strike, code, mark, note, sup, sub, underline, missing, comment: Bool?
    // The color of a part of a code block.
    let color: String?
    let link, web, image: Int?
  }
  let kind: String
  let runs: [Run]?
  // The language of code, as the note has it.
  let text, marker, lang: String?
  let target, heading, depth, link, web: Int?
  // The index of the `html` block that this block is drawn from. That block has its own index.
  let box: Int?
  let quote, pdf, checked, diagram, title: Bool?
  let callout: Callout?
  let rows: Table?

  // Measure once when the block arrives. Image updates and scrolling reuse these widths.
  struct Table: Decodable {
    let values: [[[Run]]]
    let columns: [Column]

    struct Column {
      var points: CGFloat = 0
      var hasImage = false
      var links: Set<Int> = []

      func width(at size: CGFloat) -> CGFloat {
        min(240, max(hasImage ? 200 : 32, ceil(points * size / 16) + 4))
      }
    }

    init(from decoder: Decoder) throws {
      values = try [[[Run]]](from: decoder)
      var widths = [Column](repeating: Column(), count: values.map(\.count).max() ?? 0)
      let regular = UIFont.systemFont(ofSize: 16)
      let bold = UIFont.boldSystemFont(ofSize: 16)
      let code = UIFont.monospacedSystemFont(ofSize: 14, weight: .regular)
      for (row, cells) in values.enumerated() {
        for (index, runs) in cells.enumerated() {
          var line: CGFloat = 0
          for run in runs {
            if let link = run.link { widths[index].links.insert(link) }
            if run.image != nil {
              widths[index].hasImage = true
              line = 0
            } else {
              let font = run.code == true ? code : (row == 0 || run.bold == true ? bold : regular)
              line += (run.text as NSString).size(withAttributes: [.font: font]).width
              widths[index].points = max(widths[index].points, line)
            }
          }
        }
      }
      columns = widths
    }
  }
}
